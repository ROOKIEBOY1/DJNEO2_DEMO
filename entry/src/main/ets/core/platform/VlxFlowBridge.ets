import { BusinessError } from '@kit.BasicServicesKit';
import { webSocket } from '@kit.NetworkKit';

export interface VlxFlowEvent {
  type: string;
  text: string;
  receivedAtMs: number;
}

export type VlxFlowVideoState = 'starting' | 'live' | 'recovering';
export type VlxFlowCloudReadState = 'waiting' | 'reading';
type RecoveryReason = 'queue_overflow' | 'queue_timeout' | 'invalid_payload' | 'reset' | 'server_recovering';

export interface VlxFlowUploadSnapshot {
  lastSentAtMs?: number;
  lastSendDurationMs?: number;
  keyframeRequests: number;
  recoveries: number;
  lastRecoveryReason?: RecoveryReason;
  maxQueueWaitMs: number;
  maxQueueDepth: number;
  sendBatches: number;
  maxBatchFrames: number;
  maxSendDurationMs: number;
}

export interface VlxFlowSnapshot {
  phase: string;
  label: string;
  events: VlxFlowEvent[];
  sentFrames: number;
  droppedFrames: number;
}

export interface VlxFlowObservationListener {
  onVideoInput: (acceptFrames: boolean) => void;
  onEvent: (event: VlxFlowEvent) => void;
  onClosed: (reason: string) => void;
  onVideoState?: (state: VlxFlowVideoState) => void;
  onCloudReadState?: (state: VlxFlowCloudReadState) => void;
}

interface QueuedBlock {
  bytes: ArrayBuffer;
  queuedAtMs: number;
}

interface UploadBatch {
  bytes: ArrayBuffer;
  frames: number;
  recoveryFrame?: ArrayBuffer;
}

interface BridgeConnection {
  socket: webSocket.WebSocket;
  opened: boolean;
  acceptingFrames: boolean;
  sending: boolean;
  pending: QueuedBlock[];
  queuedBytes: number;
  queueTimer?: number;
  sendTimer?: number;
  videoGeneration: number;
  waitingForKey: boolean;
  startTimer: number;
  startupKeyframeRetry?: number;
  videoState?: VlxFlowVideoState;
  pcVideoState?: VlxFlowVideoState;
  cloudReadState?: VlxFlowCloudReadState;
  recoveryFrame?: ArrayBuffer;
  listener?: VlxFlowObservationListener;
}

interface BridgeMessage {
  type?: string;
  text?: string;
  acceptFrames?: boolean;
  stopped?: boolean;
  videoState?: string;
  cloudReadState?: string;
}

const MAX_FRAME_BYTES: number = 2 * 1024 * 1024;
const MAX_PARAMETER_BYTES: number = 64 * 1024;
const MAX_QUEUED_BYTES: number = 4 * 1024 * 1024;
const MAX_QUEUED_FRAMES: number = 12;
const MAX_QUEUE_WAIT_MS: number = 120;
const MAX_BATCH_FRAMES: number = 3;
const MAX_BATCH_BLOCK_BYTES: number = 512 * 1024;
const SEND_TIMEOUT_MS: number = 2000;
const MAX_EVENTS: number = 30;
const STARTUP_KEYFRAME_RETRY_MS: number = 5500;

export class VlxFlowBridge {
  private connection?: BridgeConnection;
  private phase: string = 'idle';
  private label: string = '等待启动';
  private readonly events: VlxFlowEvent[] = [];
  private sentFrames: number = 0;
  private droppedFrames: number = 0;
  private parameters: Uint8Array[] = [];
  private readonly requestKeyframe?: () => void;
  private lastKeyframeRequestedAt?: number;
  private lastSentAtMs?: number;
  private lastSendDurationMs?: number;
  private keyframeRequests: number = 0;
  private recoveries: number = 0;
  private lastRecoveryReason?: RecoveryReason;
  private maxQueueWaitMs: number = 0;
  private maxQueueDepth: number = 0;
  private sendBatches: number = 0;
  private maxBatchFrames: number = 0;
  private maxSendDurationMs: number = 0;

  constructor(requestKeyframe?: () => void) {
    this.requestKeyframe = requestKeyframe;
  }

  snapshot(): VlxFlowSnapshot {
    return { phase: this.phase, label: this.label, events: this.events.slice(),
      sentFrames: this.sentFrames, droppedFrames: this.droppedFrames };
  }

  uploadSnapshot(): VlxFlowUploadSnapshot {
    return { lastSentAtMs: this.lastSentAtMs, lastSendDurationMs: this.lastSendDurationMs,
      keyframeRequests: this.keyframeRequests, recoveries: this.recoveries, lastRecoveryReason: this.lastRecoveryReason,
      maxQueueWaitMs: this.maxQueueWaitMs, maxQueueDepth: this.maxQueueDepth, sendBatches: this.sendBatches,
      maxBatchFrames: this.maxBatchFrames, maxSendDurationMs: this.maxSendDurationMs };
  }

  async start(url: string, token: string, instruction: string, listener?: VlxFlowObservationListener): Promise<void> {
    if (this.connection !== undefined) return;
    const endpoint = url.trim();
    const credential = token.trim();
    const prompt = instruction.trim();
    this.events.length = 0;
    this.sentFrames = 0;
    this.droppedFrames = 0;
    this.lastSentAtMs = undefined; this.lastSendDurationMs = undefined;
    this.keyframeRequests = 0; this.recoveries = 0; this.lastRecoveryReason = undefined;
    this.maxQueueWaitMs = 0; this.maxQueueDepth = 0; this.sendBatches = 0;
    this.maxBatchFrames = 0; this.maxSendDurationMs = 0;
    if (!/^wss?:\/\/[^\s/?#@]+(?:[/?][^\s#]*)?$/.test(endpoint) || /[\r\n]/.test(credential) || !prompt) {
      this.recordFailure('请填写有效的 ws:// 或 wss:// 中转地址和观察指令');
      return;
    }
    let current: BridgeConnection | undefined;
    try {
      const socket = webSocket.createWebSocket();
      const connection: BridgeConnection = { socket: socket, opened: false, acceptingFrames: false,
        sending: false, pending: [], queuedBytes: 0, videoGeneration: 0,
        waitingForKey: true, startTimer: -1, listener: listener };
      current = connection;
      this.connection = connection;
      socket.on('open', (error: BusinessError) => {
        if (this.connection !== connection) {
          this.closeSocket(connection.socket);
          return;
        }
        if (connection.opened) return;
        if (error) {
          this.fail(connection, '无法打开 VLX-Flow 中转连接');
          return;
        }
        connection.opened = true;
        this.sendStart(connection, prompt);
      });
      socket.on('message', (error: BusinessError, message: string | ArrayBuffer) => {
        if (this.connection !== connection) return;
        if (error) this.fail(connection, '接收 VLX-Flow 消息失败');
        else if (typeof message === 'string') this.receive(connection, message);
      });
      socket.on('error', () => this.fail(connection, 'VLX-Flow 中转连接异常'));
      socket.on('close', () => this.fail(connection, 'VLX-Flow 中转连接已断开'));
      this.phase = 'connecting';
      this.label = '正在连接 VLX-Flow 中转';
      connection.startTimer = setTimeout(() => this.fail(connection, '等待 VLX-Flow 启动确认超时'), 15000);
      const options: webSocket.WebSocketRequestOptions = {};
      if (credential) options.header = { Authorization: `Bearer ${credential}` };
      if (!await socket.connect(endpoint, options)) this.fail(connection, '无法连接 VLX-Flow 中转');
    } catch (_) {
      if (current !== undefined) this.fail(current, '无法连接 VLX-Flow 中转');
      else this.recordFailure('无法创建 VLX-Flow 中转连接');
    }
  }

  stop(): void {
    const connection = this.connection;
    if (connection === undefined) return;
    this.phase = 'stopped';
    this.label = '观察已停止';
    this.release(connection, true);
  }

  resetVideo(): void {
    this.parameters = [];
    const connection = this.connection;
    if (connection !== undefined && connection.acceptingFrames) this.recoverVideo(connection, 'reset');
    else if (connection !== undefined) this.discardPending(connection);
  }

  submit(frame: Uint8Array): void {
    const connection = this.connection;
    if (frame.byteLength === 0 || frame.byteLength > MAX_FRAME_BYTES || !validAnnexB(frame)) {
      if (connection !== undefined && connection.acceptingFrames) {
        this.droppedFrames++;
        this.recoverVideo(connection, 'invalid_payload');
      }
      return;
    }
    const keyStart = this.cacheParameters(frame);
    if (connection === undefined || !connection.acceptingFrames) return;
    const oldest = connection.pending[0];
    if (oldest !== undefined && Date.now() - oldest.queuedAtMs >= MAX_QUEUE_WAIT_MS) {
      this.recoverVideo(connection, 'queue_timeout');
      // A recovery observer can synchronously submit a newer keyframe.
      if (this.connection !== connection || !connection.acceptingFrames) return;
      if (!connection.waitingForKey) { this.droppedFrames++; return; }
    } else if (connection.pending.length >= MAX_QUEUED_FRAMES ||
      connection.queuedBytes + frame.byteLength > MAX_QUEUED_BYTES) {
      this.recoverVideo(connection, 'queue_overflow');
      if (this.connection !== connection || !connection.acceptingFrames) return;
      if (!connection.waitingForKey) { this.droppedFrames++; return; }
    }
    if (this.connection !== connection || !connection.acceptingFrames) return;

    let bytes: ArrayBuffer;
    if (connection.waitingForKey) {
      const keyFrame = this.withParameters(frame, keyStart);
      if (keyFrame === undefined) {
        this.droppedFrames++;
        return;
      }
      bytes = keyFrame;
      connection.recoveryFrame = bytes;
      connection.waitingForKey = false;
      this.clearStartupKeyframeRetry(connection);
    } else if (frame.byteLength === frame.buffer.byteLength) {
      bytes = frame.buffer as ArrayBuffer;
    } else {
      bytes = frame.slice().buffer as ArrayBuffer;
    }
    connection.pending.push({ bytes: bytes, queuedAtMs: Date.now() });
    connection.queuedBytes += bytes.byteLength;
    this.maxQueueDepth = Math.max(this.maxQueueDepth, connection.pending.length);
    this.armQueueTimer(connection);
    this.sendPending(connection);
  }

  private async sendStart(connection: BridgeConnection, instruction: string): Promise<void> {
    try {
      if (await connection.socket.send(JSON.stringify({ type: 'start', instruction: instruction }))) return;
    } catch (_) {
      // All start write failures use the same status.
    }
    this.fail(connection, '发送 VLX-Flow 启动指令失败');
  }

  private receive(connection: BridgeConnection, message: string): void {
    if (message.length > 16384) return;
    let response: BridgeMessage;
    try {
      response = JSON.parse(message) as BridgeMessage;
    } catch (_) {
      return;
    }
    if (!response) return;
    const type = response.type;
    if (type !== 'status' && type !== 'text' && type !== 'alert' && type !== 'error') return;
    const text = typeof response.text === 'string' ? response.text.slice(0, 2048) : '';
    if (type === 'error') {
      this.fail(connection, text || 'VLX-Flow 中转返回错误');
      return;
    }
    if (type === 'status') {
      if (response.stopped === true) {
        this.phase = 'stopped';
        this.label = text || '观察已停止';
        this.release(connection, false);
        return;
      }
      if (text) this.label = text;
      if (typeof response.acceptFrames === 'boolean') {
        const startingInput = response.acceptFrames && !connection.acceptingFrames;
        if (connection.acceptingFrames && !response.acceptFrames) {
          this.discardPending(connection);
          this.clearStartupKeyframeRetry(connection);
          connection.cloudReadState = undefined;
        }
        connection.acceptingFrames = response.acceptFrames;
        clearTimeout(connection.startTimer);
        this.phase = 'running';
        if (startingInput) {
          this.notifyVideoState(connection, 'starting');
          if (this.connection !== connection) return;
          this.requestStartupKeyframe(connection);
        }
        if (this.connection !== connection) return;
        connection.listener?.onVideoInput(response.acceptFrames);
        if (this.connection !== connection) return;
      }
      if (connection.acceptingFrames && (response.videoState === 'live' || response.videoState === 'recovering')) {
        const changed = connection.pcVideoState !== response.videoState;
        connection.pcVideoState = response.videoState;
        if (response.videoState === 'recovering' && changed) {
          this.recoverVideo(connection, 'server_recovering');
        } else if (response.videoState === 'live' && !connection.waitingForKey && connection.recoveryFrame === undefined) {
          this.notifyVideoState(connection, 'live');
        }
      }
      const cloudReadState = response.cloudReadState;
      if (this.connection === connection && connection.acceptingFrames &&
        (cloudReadState === 'waiting' || cloudReadState === 'reading') && connection.cloudReadState !== cloudReadState) {
        connection.cloudReadState = cloudReadState;
        connection.listener?.onCloudReadState?.(cloudReadState);
      }
    } else if (text) {
      const event: VlxFlowEvent = { type: type, text: text, receivedAtMs: Date.now() };
      this.appendEvent(event);
      if (connection.acceptingFrames) connection.listener?.onEvent(event);
    }
  }

  private requestStartupKeyframe(connection: BridgeConnection): void {
    const requestKeyframe = this.requestKeyframe;
    if (requestKeyframe === undefined || this.connection !== connection || !connection.acceptingFrames ||
      !connection.waitingForKey || connection.startupKeyframeRetry !== undefined) return;
    const now = Date.now();
    const remaining = this.lastKeyframeRequestedAt === undefined ? 0 :
      Math.max(0, STARTUP_KEYFRAME_RETRY_MS - (now - this.lastKeyframeRequestedAt));
    if (remaining === 0) {
      this.lastKeyframeRequestedAt = now; this.keyframeRequests++;
      try { requestKeyframe(); } catch (_) { /* Retry on the same bounded schedule. */ }
    }
    if (this.connection !== connection || !connection.acceptingFrames || !connection.waitingForKey) return;
    const timer = setTimeout(() => {
      if (this.connection !== connection || connection.startupKeyframeRetry !== timer) return;
      connection.startupKeyframeRetry = undefined;
      this.requestStartupKeyframe(connection);
    }, remaining > 0 ? remaining : STARTUP_KEYFRAME_RETRY_MS);
    connection.startupKeyframeRetry = timer;
  }

  private notifyVideoState(connection: BridgeConnection, state: VlxFlowVideoState): void {
    if (this.connection !== connection || connection.videoState === state) return;
    connection.videoState = state;
    connection.listener?.onVideoState?.(state);
  }

  private recoverVideo(connection: BridgeConnection, reason: RecoveryReason): void {
    if (this.connection !== connection || !connection.acceptingFrames) return;
    this.discardPending(connection);
    this.recoveries++; this.lastRecoveryReason = reason;
    this.notifyVideoState(connection, 'recovering');
    this.requestStartupKeyframe(connection);
  }

  private clearStartupKeyframeRetry(connection: BridgeConnection): void {
    if (connection.startupKeyframeRetry === undefined) return;
    clearTimeout(connection.startupKeyframeRetry);
    connection.startupKeyframeRetry = undefined;
  }

  private clearQueueTimer(connection: BridgeConnection): void {
    if (connection.queueTimer === undefined) return;
    clearTimeout(connection.queueTimer);
    connection.queueTimer = undefined;
  }

  private armQueueTimer(connection: BridgeConnection): void {
    this.clearQueueTimer(connection);
    const oldest = connection.pending[0];
    if (this.connection !== connection || !connection.acceptingFrames || oldest === undefined) return;
    const remaining = Math.max(0, MAX_QUEUE_WAIT_MS - (Date.now() - oldest.queuedAtMs));
    const timer = setTimeout((): void => {
      if (this.connection !== connection || connection.queueTimer !== timer) return;
      connection.queueTimer = undefined;
      const first = connection.pending[0];
      if (first === undefined) return;
      if (Date.now() - first.queuedAtMs >= MAX_QUEUE_WAIT_MS) this.recoverVideo(connection, 'queue_timeout');
      else this.armQueueTimer(connection);
    }, remaining);
    connection.queueTimer = timer;
  }

  private takeBatch(connection: BridgeConnection): UploadBatch | undefined {
    const first = connection.pending.shift();
    if (first === undefined) return undefined;
    const blocks: QueuedBlock[] = [first];
    let size = first.bytes.byteLength;
    while (first.bytes.byteLength <= MAX_BATCH_BLOCK_BYTES && blocks.length < MAX_BATCH_FRAMES) {
      const next = connection.pending[0];
      if (next === undefined || next.bytes.byteLength > MAX_BATCH_BLOCK_BYTES ||
        size + next.bytes.byteLength > MAX_FRAME_BYTES) break;
      blocks.push(connection.pending.shift() as QueuedBlock);
      size += next.bytes.byteLength;
    }
    connection.queuedBytes -= size;
    let recoveryFrame: ArrayBuffer | undefined;
    for (const block of blocks) {
      this.maxQueueWaitMs = Math.max(this.maxQueueWaitMs, Date.now() - block.queuedAtMs);
      if (connection.recoveryFrame === block.bytes) recoveryFrame = block.bytes;
    }
    this.armQueueTimer(connection);
    if (blocks.length === 1) return { bytes: first.bytes, frames: 1, recoveryFrame: recoveryFrame };
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const block of blocks) {
      bytes.set(new Uint8Array(block.bytes), offset);
      offset += block.bytes.byteLength;
    }
    return { bytes: bytes.buffer as ArrayBuffer, frames: blocks.length, recoveryFrame: recoveryFrame };
  }

  private async sendPending(connection: BridgeConnection): Promise<void> {
    if (connection.sending) return;
    connection.sending = true;
    try {
      while (this.connection === connection && connection.acceptingFrames) {
        const first = connection.pending[0];
        if (first !== undefined && Date.now() - first.queuedAtMs >= MAX_QUEUE_WAIT_MS) {
          this.recoverVideo(connection, 'queue_timeout');
          continue;
        }
        const batch = this.takeBatch(connection);
        if (batch === undefined) return;
        const startedAt = Date.now();
        const generation = connection.videoGeneration;
        const timer = setTimeout((): void => {
          if (this.connection !== connection || connection.sendTimer !== timer) return;
          this.maxSendDurationMs = Math.max(this.maxSendDurationMs, Date.now() - startedAt);
          this.fail(connection, '发送图传帧到 VLX-Flow 中转超时');
        }, SEND_TIMEOUT_MS);
        connection.sendTimer = timer;
        let sent: boolean;
        try { sent = await connection.socket.send(batch.bytes); }
        finally {
          clearTimeout(timer);
          if (connection.sendTimer === timer) connection.sendTimer = undefined;
          if (this.connection === connection) {
            this.maxSendDurationMs = Math.max(this.maxSendDurationMs, Date.now() - startedAt);
          }
        }
        if (!sent) throw new Error('VLX-Flow binary send failed');
        if (this.connection === connection) {
          if (generation === connection.videoGeneration && batch.recoveryFrame !== undefined &&
            connection.recoveryFrame === batch.recoveryFrame) connection.recoveryFrame = undefined;
          this.sentFrames += batch.frames; this.sendBatches++;
          this.maxBatchFrames = Math.max(this.maxBatchFrames, batch.frames);
          this.lastSentAtMs = Date.now();
          this.lastSendDurationMs = Math.max(0, this.lastSentAtMs - startedAt);
          this.maxSendDurationMs = Math.max(this.maxSendDurationMs, this.lastSendDurationMs);
        }
      }
    } catch (_) {
      this.fail(connection, '发送图传帧到 VLX-Flow 中转失败');
    } finally {
      connection.sending = false;
    }
  }

  private cacheParameters(frame: Uint8Array): number {
    let keyStart = -1;
    let start = annexBStart(frame, 0);
    while (start >= 0) {
      const header = start + (frame[start + 2] === 1 ? 3 : 4);
      if (header + 1 >= frame.byteLength) break;
      const next = annexBStart(frame, header + 2);
      const end = next < 0 ? frame.byteLength : next;
      const nalType = (frame[header] >> 1) & 63;
      if (nalType >= 32 && nalType <= 34 && end - start <= MAX_PARAMETER_BYTES) {
        this.parameters[nalType - 32] = frame.slice(start, end);
      }
      if (nalType >= 16 && nalType <= 21 && keyStart < 0) keyStart = start;
      start = next;
    }
    return keyStart;
  }

  private withParameters(frame: Uint8Array, keyStart: number): ArrayBuffer | undefined {
    if (keyStart < 0 || !this.parameters[0] || !this.parameters[1] || !this.parameters[2]) return undefined;
    const length = this.parameters[0].byteLength + this.parameters[1].byteLength + this.parameters[2].byteLength;
    const totalLength = length + frame.byteLength - keyStart;
    if (totalLength > MAX_FRAME_BYTES) return undefined;
    const keyFrame = new Uint8Array(totalLength);
    let offset = 0;
    for (const parameter of this.parameters) {
      keyFrame.set(parameter, offset);
      offset += parameter.byteLength;
    }
    keyFrame.set(frame.subarray(keyStart), offset);
    return keyFrame.buffer as ArrayBuffer;
  }

  private discardPending(connection: BridgeConnection): void {
    this.clearQueueTimer(connection);
    connection.videoGeneration++;
    const first = connection.pending[0];
    if (this.connection === connection && first !== undefined) {
      this.maxQueueWaitMs = Math.max(this.maxQueueWaitMs, Date.now() - first.queuedAtMs);
    }
    this.droppedFrames += connection.pending.length;
    connection.pending.length = 0;
    connection.queuedBytes = 0;
    connection.waitingForKey = true;
    connection.recoveryFrame = undefined;
  }

  private appendEvent(event: VlxFlowEvent): void {
    if (this.events.length >= MAX_EVENTS) this.events.shift();
    this.events.push(event);
  }

  private recordFailure(message: string): void {
    this.phase = 'error';
    this.label = message;
  }

  private fail(connection: BridgeConnection, message: string): void {
    if (this.connection !== connection) return;
    this.recordFailure(message);
    this.release(connection, false);
  }

  private release(connection: BridgeConnection, graceful: boolean): void {
    this.connection = undefined;
    this.discardPending(connection);
    clearTimeout(connection.startTimer);
    this.clearStartupKeyframeRetry(connection);
    if (connection.sendTimer !== undefined) {
      clearTimeout(connection.sendTimer);
      connection.sendTimer = undefined;
    }
    const socket = connection.socket;
    connection.listener?.onClosed(this.label);
    if (!graceful || !connection.opened) {
      this.closeSocket(socket);
      return;
    }
    let closed = false;
    const close = (): void => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      this.closeSocket(socket);
    };
    const timer = setTimeout(close, 300);
    try {
      socket.send(JSON.stringify({ type: 'stop' })).then(close, close);
    } catch (_) {
      close();
    }
  }

  private closeSocket(socket: webSocket.WebSocket): void {
    try {
      socket.close().catch(() => {});
    } catch (_) {
      // The remote side may have already closed the socket.
    }
  }
}

function annexBStart(data: Uint8Array, from: number): number {
  for (let index = from; index + 2 < data.byteLength; index++) {
    if (data[index] === 0 && data[index + 1] === 0 && (data[index + 2] === 1 ||
      (data[index + 2] === 0 && index + 3 < data.byteLength && data[index + 3] === 1))) return index;
  }
  return -1;
}

function validAnnexB(data: Uint8Array): boolean {
  let start = annexBStart(data, 0);
  if (start < 0) return false;
  while (start >= 0) {
    const header = start + (data[start + 2] === 1 ? 3 : 4);
    if (header + 2 >= data.byteLength || (data[header] & 128) !== 0 || (data[header + 1] & 7) === 0) return false;
    start = annexBStart(data, header + 2);
  }
  return true;
}
