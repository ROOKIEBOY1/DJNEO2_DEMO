import { BusinessError } from '@kit.BasicServicesKit';
import { webSocket } from '@kit.NetworkKit';
import { VlxFlowEvent, VlxFlowObservationListener, VlxFlowSnapshot } from './VlxFlowBridge';

export interface MossFrame {
  bytes: ArrayBuffer;
  capturedAtMs: number;
}

interface MossMessage {
  type?: string;
  seq_no?: number;
  max_frame_bytes?: number;
  response_id?: string;
  turn_id?: number;
  next_turn_id?: number;
  delta?: string;
  finish_reason?: string;
  reason?: string;
  code?: string;
}

interface MossResponse {
  text: string;
  discarded: boolean;
}

type MossStage = 'created' | 'configured' | 'sampling' | 'frame_ready' | 'frame_accepted' |
  'frame_processed' | 'prompt_accepted';

interface MossSession {
  socket: webSocket.WebSocket;
  listener?: VlxFlowObservationListener;
  capture: () => Promise<MossFrame | undefined>;
  prompt: string;
  startedAtMs: number;
  lastProcessedMs: number;
  lastCaptureMs: number;
  stage: MossStage;
  frame?: MossFrame;
  seq: number;
  maxFrameBytes: number;
  stepTimer?: number;
  sampleTimer?: number;
  gapTimer?: number;
  ready: boolean;
  prompted: boolean;
  reading: boolean;
  responses: Map<string, MossResponse>;
  minimumTurnId: number;
  firstResponse: boolean;
}

const MOSS_ENDPOINT: string = 'wss://api.mosi.cn/v1/realtime?model=moss-vl-realtime-1.0';
const SAMPLE_INTERVAL_MS: number = 500;
const FRAME_MAX_AGE_MS: number = 1500;
const FRAME_LIMIT_BYTES: number = 2 * 1024 * 1024;
const CONNECT_TIMEOUT_MS: number = 15000;
const INPUT_TIMEOUT_MS: number = 10000;
const FRAME_GAP_MS: number = 5000;
const MAX_RESPONSE_CHARS: number = 2048;
const MAX_RESPONSE_BUFFERS: number = 8;
const MAX_EVENTS: number = 30;

export class MossRealtime {
  private connection?: MossSession;
  private phase: string = 'idle';
  private label: string = '等待启动';
  private readonly events: VlxFlowEvent[] = [];
  private sentFrames: number = 0;
  private droppedFrames: number = 0;
  private readonly log?: (message: string) => void;

  constructor(log?: (message: string) => void) {
    this.log = log;
  }

  snapshot(): VlxFlowSnapshot {
    return { phase: this.phase, label: this.label, events: this.events.slice(), sentFrames: this.sentFrames,
      droppedFrames: this.droppedFrames };
  }

  async start(apiKey: string, instruction: string, capture: () => Promise<MossFrame | undefined>,
    listener?: VlxFlowObservationListener): Promise<void> {
    if (this.connection !== undefined) return;
    const key = apiKey.trim();
    const prompt = instruction.trim();
    this.events.length = 0;
    this.sentFrames = 0;
    this.droppedFrames = 0;
    if (!key || /\s/.test(key) || !prompt) {
      this.phase = 'error';
      this.label = '请填写有效的 MOSS API Key 和观察指令';
      return;
    }
    let current: MossSession | undefined;
    try {
      const socket = webSocket.createWebSocket();
      const session: MossSession = { socket: socket, listener: listener, prompt: prompt, capture: capture,
        startedAtMs: Date.now(), lastProcessedMs: 0, lastCaptureMs: 0, stage: 'created', seq: 0,
        maxFrameBytes: 0, ready: false, prompted: false, reading: false, minimumTurnId: 0, firstResponse: false,
        responses: new Map<string, MossResponse>() };
      current = session;
      this.connection = session;
      this.phase = 'connecting';
      this.label = '正在直连 MOSS';
      socket.on('open', (error: BusinessError) => {
        if (this.connection !== session) { this.closeSocket(socket); return; }
        if (error) this.fail(session, '无法打开 MOSS 连接');
        else this.timing(session, 'WebSocket 已连接');
      });
      socket.on('message', (error: BusinessError, message: string | ArrayBuffer) => {
        if (this.connection !== session) return;
        if (error) this.fail(session, '接收 MOSS 消息失败');
        else if (typeof message === 'string') this.receive(session, message);
      });
      socket.on('error', () => this.fail(session, 'MOSS 连接异常，请检查手机外网和 API Key'));
      socket.on('close', () => this.fail(session, 'MOSS 连接已断开'));
      this.armStep(session, CONNECT_TIMEOUT_MS, '等待 MOSS 连接或会话就绪超时');
      const options: webSocket.WebSocketRequestOptions = { header: { Authorization: `Bearer ${key}` } };
      if (!await socket.connect(MOSS_ENDPOINT, options)) this.fail(session, '无法连接 MOSS');
    } catch (_) {
      if (current !== undefined) this.fail(current, '无法连接 MOSS');
      else {
        this.phase = 'error';
        this.label = '无法创建 MOSS 连接';
      }
    }
  }

  stop(): void {
    const session = this.connection;
    if (session !== undefined) this.finish(session, '观察已停止', 'stopped', true);
  }

  private receive(session: MossSession, payload: string): void {
    if (payload.length > 256 * 1024) return;
    let event: MossMessage;
    try { event = JSON.parse(payload) as MossMessage; }
    catch (_) { return; }
    if (!event) return;
    switch (event.type) {
      case 'session.created':
        if (session.stage !== 'created') return;
        session.stage = 'configured';
        this.write(session, JSON.stringify({ type: 'session.configure', max_new_tokens: 128,
          temperature: 0, input_queue_capacity: 2 }));
        return;
      case 'session.configured':
        if (session.stage === 'configured' && typeof event.max_frame_bytes === 'number' &&
          Number.isSafeInteger(event.max_frame_bytes) && event.max_frame_bytes > 0) {
          session.maxFrameBytes = Math.min(event.max_frame_bytes, FRAME_LIMIT_BYTES);
        }
        return;
      case 'session.ready':
        if (session.stage === 'configured' && session.maxFrameBytes > 0) this.beginSampling(session);
        return;
      case 'session.done':
        if (event.reason === 'error') this.fail(session, 'MOSS 会话异常结束');
        else this.finish(session, 'MOSS 会话已结束', 'stopped', false);
        return;
      case 'error':
        this.fail(session, this.errorMessage(event.code));
        return;
      case 'input.frame.rejected':
        this.fail(session, 'MOSS 拒绝了图像帧');
        return;
      case 'response.text.delta':
      case 'response.done':
      case 'response.turn.interrupted':
        this.receiveResponse(session, event);
        return;
      default:
        this.receiveInput(session, event);
    }
  }

  private beginSampling(session: MossSession): void {
    session.ready = true;
    session.lastProcessedMs = Date.now();
    this.phase = 'running';
    this.label = 'MOSS 已就绪，正在准备画面';
    this.timing(session, '会话已就绪');
    session.listener?.onVideoInput(true);
    if (this.connection !== session) return;
    session.listener?.onVideoState?.('starting');
    if (this.connection !== session) return;
    session.listener?.onCloudReadState?.('waiting');
    if (this.connection === session) this.captureNext(session);
  }

  private receiveInput(session: MossSession, event: MossMessage): void {
    if (event.seq_no !== session.seq) return;
    if (event.type === 'input.frame.ready' && session.stage === 'frame_ready' && session.frame !== undefined) {
      session.stage = 'frame_accepted';
      this.armStep(session, INPUT_TIMEOUT_MS, '等待 MOSS 接收画面超时');
      this.write(session, session.frame.bytes);
    } else if (event.type === 'input.frame.accepted' && session.stage === 'frame_accepted') {
      session.stage = 'frame_processed';
      this.sentFrames++;
      if (this.sentFrames === 1) this.timing(session, '已接纳首帧');
      this.armStep(session, INPUT_TIMEOUT_MS, '等待 MOSS 处理画面超时');
    } else if (event.type === 'input.frame.processed' && session.stage === 'frame_processed') {
      this.frameProcessed(session);
    } else if (event.type === 'input.prompt.accepted' && session.stage === 'prompt_accepted') {
      session.seq++;
      session.prompted = true;
      this.captureNext(session);
    }
  }

  private frameProcessed(session: MossSession): void {
    session.lastProcessedMs = Date.now();
    session.frame = undefined;
    session.seq++;
    if (!session.prompted) {
      this.timing(session, '已处理首帧');
      session.stage = 'prompt_accepted';
      this.armStep(session, INPUT_TIMEOUT_MS, '等待 MOSS 接收观察指令超时');
      this.write(session, JSON.stringify({ type: 'input.prompt', seq_no: session.seq,
        prompt: session.prompt, final: false }));
      return;
    }
    this.scheduleCapture(session, Math.max(0, session.lastCaptureMs + SAMPLE_INTERVAL_MS - Date.now()));
    this.armVideoGap(session);
    if (!session.reading) {
      session.reading = true;
      this.label = 'MOSS 正在读取画面';
      this.timing(session, '开始观察');
      session.listener?.onVideoState?.('live');
      if (this.connection === session) session.listener?.onCloudReadState?.('reading');
    }
  }

  private armVideoGap(session: MossSession): void {
    if (session.gapTimer !== undefined) clearTimeout(session.gapTimer);
    session.gapTimer = setTimeout((): void => {
      if (this.connection !== session) return;
      session.reading = false;
      session.responses.forEach((part: MossResponse): void => {
        part.text = '';
        part.discarded = true;
      });
      this.label = 'MOSS 正在等待新的有效画面';
      session.listener?.onVideoState?.('recovering');
      if (this.connection === session) session.listener?.onCloudReadState?.('waiting');
    }, FRAME_GAP_MS);
  }

  private scheduleCapture(session: MossSession, delayMs: number): void {
    if (session.stepTimer !== undefined) clearTimeout(session.stepTimer);
    session.stage = 'sampling';
    session.sampleTimer = setTimeout((): void => { this.captureNext(session); }, delayMs);
  }

  private async captureNext(session: MossSession): Promise<void> {
    if (this.connection !== session) return;
    session.stage = 'sampling';
    const requestedAt = Date.now();
    this.armStep(session, INPUT_TIMEOUT_MS, '等待无人机画面采集超时');
    let frame: MossFrame | undefined;
    try { frame = await session.capture(); }
    catch (_) { frame = undefined; }
    if (this.connection !== session) return;
    const now = Date.now();
    if (frame === undefined || !Number.isFinite(frame.capturedAtMs) || frame.capturedAtMs < session.startedAtMs ||
      frame.capturedAtMs <= session.lastCaptureMs || now < frame.capturedAtMs ||
      now - frame.capturedAtMs > FRAME_MAX_AGE_MS ||
      frame.bytes.byteLength < 4 || frame.bytes.byteLength > session.maxFrameBytes) {
      this.droppedFrames++;
      if (now - session.lastProcessedMs >= INPUT_TIMEOUT_MS) {
        this.fail(session, '等待无人机有效画面超时');
        return;
      }
      this.scheduleCapture(session, Math.max(0, requestedAt + SAMPLE_INTERVAL_MS - now));
      return;
    }
    session.frame = frame;
    session.lastCaptureMs = frame.capturedAtMs;
    session.stage = 'frame_ready';
    this.armStep(session, INPUT_TIMEOUT_MS, '等待 MOSS 准备接收画面超时');
    this.write(session, JSON.stringify({ type: 'input.frame', seq_no: session.seq,
      timestamp: (frame.capturedAtMs - session.startedAtMs) / 1000, mime_type: 'image/jpeg' }));
  }

  private receiveResponse(session: MossSession, event: MossMessage): void {
    if (event.type === 'response.turn.interrupted') {
      if (typeof event.next_turn_id === 'number' && event.next_turn_id > session.minimumTurnId) {
        session.minimumTurnId = event.next_turn_id;
      }
      session.responses.clear();
      return;
    }
    if (!session.prompted || typeof event.response_id !== 'string' || !event.response_id ||
      (typeof event.turn_id === 'number' && event.turn_id < session.minimumTurnId)) return;
    const key = event.response_id;
    if (event.type === 'response.text.delta' && typeof event.delta === 'string') {
      let part = session.responses.get(key);
      if (part === undefined) {
        if (session.responses.size >= MAX_RESPONSE_BUFFERS) {
          this.fail(session, 'MOSS 未完成的回报过多');
          return;
        }
        part = { text: '', discarded: !session.reading };
      }
      if (part.text.length + event.delta.length > MAX_RESPONSE_CHARS) part.discarded = true;
      else if (!part.discarded) part.text += event.delta;
      session.responses.set(key, part);
      return;
    }
    if (event.type !== 'response.done') return;
    const complete = session.responses.get(key);
    session.responses.delete(key);
    if (!session.reading || Date.now() - session.lastProcessedMs >= FRAME_GAP_MS ||
      complete === undefined || complete.discarded || event.finish_reason !== 'stop') return;
    const text = complete.text.trim();
    if (!text) return;
    const message: VlxFlowEvent = { type: 'text', text: text, receivedAtMs: Date.now() };
    if (!session.firstResponse) {
      session.firstResponse = true;
      this.timing(session, '第一条完整回报');
    }
    if (this.events.length >= MAX_EVENTS) this.events.shift();
    this.events.push(message);
    session.listener?.onEvent(message);
  }

  private async write(session: MossSession, message: string | ArrayBuffer): Promise<void> {
    if (this.connection !== session) return;
    try { if (await session.socket.send(message)) return; }
    catch (_) {}
    this.fail(session, '发送 MOSS 消息失败');
  }

  private armStep(session: MossSession, durationMs: number, message: string): void {
    if (session.stepTimer !== undefined) clearTimeout(session.stepTimer);
    session.stepTimer = setTimeout((): void => this.fail(session, message), durationMs);
  }

  private fail(session: MossSession, message: string): void {
    this.finish(session, message, 'error', false);
  }

  private finish(session: MossSession, message: string, phase: string, abort: boolean): void {
    if (this.connection !== session) return;
    this.connection = undefined;
    this.phase = phase;
    this.label = message;
    if (session.stepTimer !== undefined) clearTimeout(session.stepTimer);
    if (session.sampleTimer !== undefined) clearTimeout(session.sampleTimer);
    if (session.gapTimer !== undefined) clearTimeout(session.gapTimer);
    session.frame = undefined;
    session.responses.clear();
    if (abort && session.ready) this.abortSocket(session.socket);
    else this.closeSocket(session.socket);
    session.listener?.onClosed(message);
  }

  private abortSocket(socket: webSocket.WebSocket): void {
    const timer = setTimeout((): void => this.closeSocket(socket), 1000);
    const close = (): void => { clearTimeout(timer); this.closeSocket(socket); };
    try { socket.send(JSON.stringify({ type: 'session.abort' })).then(close, close); }
    catch (_) { close(); }
  }

  private closeSocket(socket: webSocket.WebSocket): void {
    try { socket.close().catch(() => {}); }
    catch (_) {}
  }

  private timing(session: MossSession, stage: string): void {
    this.log?.(`MOSS ${stage}，会话耗时 ${Date.now() - session.startedAtMs}ms`);
  }

  private errorMessage(code?: string): string {
    if (code === 'session_timeout') return 'MOSS 会话超时';
    if (code === 'context_exhausted') return 'MOSS 会话已达到上下文上限';
    if (code === 'session_capacity_exceeded') return 'MOSS 当前会话已满，请稍后重试';
    if (code === 'invalid_request') return 'MOSS 拒绝了本次请求';
    return 'MOSS 平台返回了处理错误';
  }
}
