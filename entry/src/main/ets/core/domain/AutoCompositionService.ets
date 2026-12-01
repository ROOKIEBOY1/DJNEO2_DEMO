import { bytesEqual, concatBytes, toHex } from '../protocol/Bytes';
import { selfieShotHalfBodyConfig, selfieShotPause, selfieShotSelection, selfieShotStart, selfieShotStop,
  validateSelfieShotRequest } from '../protocol/SelfieShotCodec';
import { DroneSession } from './DroneSession';
import { FlightCommandService } from './FlightCommandService';
import { CancellationToken, ErrorLayer, failure, OperationResult, success } from './OperationResult';

export interface AutoCompositionSnapshot {
  stage: string;
  message: string;
  active: boolean;
  taskMayBeActive: boolean;
}

interface CompositionCycle {
  sessionId: number;
  sessionGeneration: number;
  flightGeneration: number;
  active: boolean;
  cancelled: boolean;
  taskMayBeActive: boolean;
  stopRequest?: Promise<number>;
  stopWork?: Promise<OperationResult<string>>;
}

const HOVER_TIMEOUT_MS: number = 8000;
// The recorded half-body run entered countdown about 15 seconds after startup.
const COUNTDOWN_TIMEOUT_MS: number = 24000;
const PAUSE_TIMEOUT_MS: number = 2500;
const STOP_TIMEOUT_MS: number = 3000;
const HOVER_SETTLE_MS: number = 250;
const TELEMETRY_FRESH_MS: number = 1000;
const COMPOSITION_MODE: number = 0x0b;
const COMPOSITION_TERMINAL: string = '0000000101';

export class AutoCompositionService {
  private readonly session: DroneSession;
  private readonly flight: FlightCommandService;
  private readonly log: (message: string) => void;
  private readonly changed: () => void;
  private owner?: CompositionCycle;
  private stage: string = 'idle';
  private message: string = '';

  constructor(session: DroneSession, flight: FlightCommandService,
    log: (message: string) => void, changed: () => void) {
    this.session = session;
    this.flight = flight;
    this.log = log;
    this.changed = changed;
  }

  snapshot(): AutoCompositionSnapshot {
    const cycle = this.owner;
    return { stage: this.stage, message: this.message, active: cycle?.active === true,
      taskMayBeActive: cycle?.taskMayBeActive === true && this.sameAircraft(cycle) };
  }

  async compose(token: CancellationToken,
    restoreSubjects?: (checkCurrent: () => void) => Promise<void>, checkOwner?: () => void): Promise<OperationResult<string>> {
    const previous = this.owner;
    if (previous?.active || (previous?.taskMayBeActive && this.sameAircraft(previous))) {
      return failure(ErrorLayer.TASK, 'COMPOSITION_BUSY', '上一轮自动构图尚未结束');
    }
    const state = this.session.snapshot();
    const flight = this.flight.snapshot();
    const cycle: CompositionCycle = { sessionId: this.session.sessionId(), sessionGeneration: state.generation,
      flightGeneration: flight.generation, active: true, cancelled: false, taskMayBeActive: false };
    this.owner = cycle;
    const check = (): void => {
      this.checkCurrent(cycle, token);
      checkOwner?.();
    };
    try {
      check();
      if (!flight.takeoffSent || flight.nativeTaskMayFly || flight.landRequested || flight.landSent) {
        throw new Error('自动构图需要本轮普通起飞，且没有其他任务或降落请求');
      }
      this.update('waiting_hover', '正在确认稳定悬停');
      const requestedAt = Date.now();
      let hoverSince: number | undefined;
      let firstHoverReport: number | undefined;
      await this.waitFor(check, (): boolean => {
        const observedAt = this.session.snapshot().telemetry.flight?.observedAtMs;
        if (observedAt === undefined || observedAt < requestedAt || !this.readyToConfigure(false)) {
          hoverSince = undefined; firstHoverReport = undefined; return false;
        }
        hoverSince = hoverSince ?? Date.now(); firstHoverReport = firstHoverReport ?? observedAt;
        return Date.now() - hoverSince >= HOVER_SETTLE_MS && observedAt > firstHoverReport;
      }, requestedAt + HOVER_TIMEOUT_MS, '未确认稳定悬停或相机空闲，自动构图未启动');

      this.update('preparing', '正在准备半身自动构图');
      await this.writeAndVerify(0x17, selfieShotSelection(), token, check, false);
      for (const payload of selfieShotHalfBodyConfig()) await this.writeAndVerify(0x92, payload, token, check, true);
      check();
      if (!this.readyToConfigure(true)) throw new Error('起飞、任务或相机状态改变，自动构图未启动');

      const payload = selfieShotStart();
      validateSelfieShotRequest(0x92, 0x23, 0x13, payload);
      const startAt = Date.now();
      cycle.taskMayBeActive = true;
      this.flight.markNativeTaskMayFly(startAt);
      const deadline = startAt + COUNTDOWN_TIMEOUT_MS;
      const startReply = this.session.requestNative(0x92, 0x23, 0x13, payload, 1000, token);
      this.update('framing', '正在寻找最佳构图点');
      this.log(`自动构图开始回包=${replyText(await startReply)}`);
      const checkFraming = (): void => {
        check();
        const telemetry = this.session.snapshot().telemetry;
        const shot = telemetry.selfieShot;
        if (shot?.stateRaw === 6 && fresh(telemetry.selfieShotAgeMs) && shot.observedAtMs >= startAt) {
          throw new Error('已出现拍摄完成状态，自动构图提前退出');
        }
        if (telemetry.camera?.recordingCandidate === true && fresh(telemetry.cameraAgeMs) &&
          telemetry.camera.observedAtMs >= startAt) throw new Error('飞机已进入录像，正停止本轮自动构图');
      };
      await this.waitFor(checkFraming, (): boolean => {
        const telemetry = this.session.snapshot().telemetry;
        const task = telemetry.task; const shot = telemetry.selfieShot;
        return task !== undefined && fresh(telemetry.taskAgeMs) && task.observedAtMs >= startAt &&
          task.modeRaw === COMPOSITION_MODE && task.phaseRaw === 5 && shot !== undefined &&
          fresh(telemetry.selfieShotAgeMs) && shot.observedAtMs >= startAt && shot.stateRaw === 4 && shot.countdown;
      }, deadline, '未确认本轮飞机进入构图倒计时');

      checkFraming();
      const pauseAt = Date.now();
      this.log(`自动构图：已确认倒计时，发送暂停，时间=${pauseAt}`);
      this.log(`自动构图暂停回包=${replyText(await this.send(0x92, 0x23, 0x18, selfieShotPause(), 750, token))}`);
      await this.waitFor(checkFraming, (): boolean => {
        const telemetry = this.session.snapshot().telemetry;
        const shot = telemetry.selfieShot;
        return shot !== undefined && fresh(telemetry.selfieShotAgeMs) && shot.observedAtMs >= pauseAt && shot.stateRaw === 7;
      }, pauseAt + PAUSE_TIMEOUT_MS, '未收到本轮自动构图的暂停状态');

      const stopped = await this.stopCycle(cycle);
      check();
      if (!stopped.ok) return this.finish(cycle, stopped, 'failed');
      if (restoreSubjects !== undefined) {
        this.update('restoring_scan', '构图已结束，正在恢复主体扫描…');
        try { await restoreSubjects(check); }
        catch (error) {
          check();
          const detail = error instanceof Error ? error.message : '主体扫描恢复未确认';
          return this.finish(cycle, failure(ErrorLayer.TASK, 'COMPOSITION_SCAN_UNCONFIRMED',
            `构图已结束，${detail}`), 'failed');
        }
        check();
      }
      return this.finish(cycle, success('半身自动构图已完成'), 'completed');
    } catch (error) {
      const detail = error instanceof Error ? error.message : '自动构图状态未确认';
      const cancelled = token.isCancelled() || cycle.cancelled;
      let message = detail;
      if (cycle.taskMayBeActive) {
        const stopped = await this.stopCycle(cycle);
        if (!stopped.ok) message = `${detail}，${stopped.error?.message ?? '停止状态未确认'}`;
      }
      const result = failure<string>(ErrorLayer.TASK, cancelled ? 'COMPOSITION_CANCELLED' : 'COMPOSITION_INCOMPLETE', message);
      return this.finish(cycle, result, cancelled ? 'cancelled' : 'failed');
    }
  }

  async stopIfNeeded(waitForHandoff: boolean = true): Promise<OperationResult<string>> {
    const cycle = this.owner;
    if (cycle === undefined || (!cycle.active && !cycle.taskMayBeActive) || !this.sameAircraft(cycle)) {
      return success('无本轮自动构图需要停止');
    }
    cycle.cancelled = true;
    if (!cycle.taskMayBeActive) return success('自动构图已取消');
    const stopped = this.stopCycle(cycle);
    if (waitForHandoff) return stopped;
    try {
      await cycle.stopRequest;
      return success('已发送自动构图退出请求，等待飞机回报');
    } catch (error) {
      const message = error instanceof Error ? error.message : '自动构图退出请求未确认';
      return failure(ErrorLayer.TASK, 'COMPOSITION_STOP_UNCONFIRMED', message);
    }
  }

  private stopCycle(cycle: CompositionCycle): Promise<OperationResult<string>> {
    if (cycle.stopWork === undefined) {
      // The operator and the composition workflow share one stop attempt and its evidence.
      cycle.stopRequest = Promise.resolve().then(() => this.requestStop(cycle));
      cycle.stopWork = this.observeStop(cycle, cycle.stopRequest);
    }
    return cycle.stopWork;
  }

  private checkStopCurrent(cycle: CompositionCycle): void {
    const flight = this.flight.snapshot();
    if (!this.sameAircraft(cycle) || !this.session.isReliableLinkFresh() || flight.landRequested || flight.landSent) {
      throw new Error('自动构图退出状态未确认，飞机连接或飞行轮次已变化');
    }
  }

  private async requestStop(cycle: CompositionCycle): Promise<number> {
    this.checkStopCurrent(cycle);
    this.update('stopping', '正在确认自动构图已退出');
    this.checkStopCurrent(cycle);
    const stopAt = Date.now();
    const stopToken = new CancellationToken(cycle.flightGeneration);
    const reply = await this.send(0x92, 0x23, 0x15, selfieShotStop(), 750, stopToken);
    this.log(`自动构图退出回包=${replyText(reply)}`);
    return stopAt;
  }

  private async observeStop(cycle: CompositionCycle, request: Promise<number>): Promise<OperationResult<string>> {
    const check = (): void => this.checkStopCurrent(cycle);
    try {
      const stopAt = await request;
      let exitAt: number | undefined;
      let hoverSince: number | undefined;
      let firstHoverReport: number | undefined;
      await this.waitFor(check, (): boolean => {
        const telemetry = this.session.snapshot().telemetry;
        const task = telemetry.task; const flight = telemetry.flight; const camera = telemetry.camera;
        const subject = telemetry.subject;
        if (task !== undefined && fresh(telemetry.taskAgeMs) && task.observedAtMs >= stopAt &&
          task.payloadHex === COMPOSITION_TERMINAL) exitAt = exitAt ?? task.observedAtMs;
        if (exitAt === undefined || task?.payloadHex !== COMPOSITION_TERMINAL || !fresh(telemetry.taskAgeMs) ||
          flight === undefined || !fresh(telemetry.flightAgeMs) || flight.observedAtMs < exitAt ||
          !flight.airborne || !flight.motorsOn || (flight.modeRaw !== 6 && !(flight.modeRaw === 26 &&
            subject?.tracking === true && subject.overlay.length === 1 && (subject.trackingAt ?? -1) >= exitAt &&
            fresh(Date.now() - (subject.trackingAt ?? -Infinity)))) ||
          camera === undefined || !fresh(telemetry.cameraAgeMs) || camera.observedAtMs < exitAt || camera.recordingCandidate) {
          hoverSince = undefined; firstHoverReport = undefined; return false;
        }
        hoverSince = hoverSince ?? Date.now(); firstHoverReport = firstHoverReport ?? flight.observedAtMs;
        return Date.now() - hoverSince >= HOVER_SETTLE_MS && flight.observedAtMs > firstHoverReport;
      }, stopAt + STOP_TIMEOUT_MS, '自动构图退出、相机空闲或稳定悬停状态未确认');
      check();
      this.flight.markNativeStopConfirmed(exitAt as number);
      const released = this.flight.releaseNativeTaskAfterHover(exitAt, true);
      if (!released.ok) throw new Error(released.error?.message ?? '自动构图已退出，尚未归还悬停控制');
      cycle.taskMayBeActive = false;
      this.log('自动构图已确认退出，已归还悬停控制');
      return success('自动构图已退出');
    } catch (error) {
      const message = error instanceof Error ? error.message : '自动构图退出状态未确认';
      this.log(`自动构图退出未确认：${message}`);
      return failure(ErrorLayer.TASK, 'COMPOSITION_STOP_UNCONFIRMED', message);
    }
  }

  private sameAircraft(cycle: CompositionCycle): boolean {
    const state = this.session.snapshot();
    return this.owner === cycle && this.session.sessionId() === cycle.sessionId &&
      state.generation === cycle.sessionGeneration && state.phase === 'ready' && state.deviceVerified &&
      this.flight.snapshot().generation === cycle.flightGeneration;
  }

  private checkCurrent(cycle: CompositionCycle, token: CancellationToken): void {
    if (cycle.cancelled || token.isCancelled()) throw new Error('自动构图已取消');
    const flight = this.flight.snapshot();
    if (!this.sameAircraft(cycle) || token.generation() !== cycle.flightGeneration ||
      !this.session.isReliableLinkFresh() || flight.landRequested || flight.landSent || flight.movementActive) {
      throw new Error('自动构图连接或飞行状态已变化');
    }
  }

  private readyToConfigure(selected: boolean): boolean {
    const flight = this.flight.snapshot();
    const telemetry = this.session.snapshot().telemetry;
    const current = telemetry.flight; const task = telemetry.task;
    const ordinaryTask = task !== undefined && ((task.phaseRaw === 0 &&
      (task.modeRaw === 0 || (selected && task.modeRaw === COMPOSITION_MODE))) ||
      (task.modeRaw === 9 && [0, 5].includes(task.phaseRaw)));
    return this.session.isActionLinkFresh() && flight.takeoffSent && flight.takeoffAcknowledged &&
      !flight.nativeTaskMayFly && !flight.movementActive && !flight.landRequested && !flight.landSent &&
      current !== undefined && fresh(telemetry.flightAgeMs) && current.modeRaw === 6 && current.airborne && current.motorsOn &&
      telemetry.subject?.tracking !== true && fresh(telemetry.taskAgeMs) && ordinaryTask &&
      fresh(telemetry.cameraAgeMs) && telemetry.camera?.recordingCandidate === false;
  }

  private async writeAndVerify(receiver: number, payload: Uint8Array, token: CancellationToken,
    check: () => void, selected: boolean): Promise<void> {
    check();
    if (!this.readyToConfigure(selected)) throw new Error('飞机尚未保持普通悬停或相机空闲');
    const reply = await this.send(receiver, 3, 0xf9, payload, 1000, token);
    check();
    if (reply === undefined || !bytesEqual(reply, concatBytes(new Uint8Array([0]), payload))) {
      throw new Error('自动构图模式或半身参数未收到匹配回显');
    }
  }

  private send(receiver: number, set: number, id: number, payload: Uint8Array, timeout: number,
    token: CancellationToken): Promise<Uint8Array | undefined> {
    validateSelfieShotRequest(receiver, set, id, payload);
    return this.session.requestNative(receiver, set, id, payload, timeout, token);
  }

  private async waitFor(check: () => void, matches: () => boolean, deadline: number, message: string): Promise<void> {
    while (Date.now() < deadline) {
      check();
      if (matches()) return;
      await new Promise<void>((resolve: () => void) => setTimeout(resolve, Math.min(80, deadline - Date.now())));
    }
    check();
    throw new Error(message);
  }

  private finish(cycle: CompositionCycle, result: OperationResult<string>, stage: string): OperationResult<string> {
    cycle.active = false;
    if (this.owner === cycle) this.update(stage, result.data ?? result.error?.message ?? '自动构图状态未确认');
    return result;
  }

  private update(stage: string, message: string): void {
    this.stage = stage; this.message = message; this.changed();
  }
}

function fresh(age: number | undefined): boolean {
  return age !== undefined && age >= 0 && age <= TELEMETRY_FRESH_MS;
}

function replyText(reply?: Uint8Array): string { return reply === undefined ? '无回复' : toHex(reply); }
