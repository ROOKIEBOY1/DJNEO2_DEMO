export type GimbalDirection = 'up' | 'down';

export interface GimbalControlPose {
  observedAtMs: number;
  pitchRaw: number;
}

export interface GimbalControlContext {
  identity: string;
  ready: boolean;
  pose?: GimbalControlPose;
  poseAgeMs?: number;
  pendingPackets: number;
}

export interface GimbalControlPort {
  context: () => GimbalControlContext;
  sendSpeed: (speedRaw: number) => Promise<void>;
  nowMs: () => number;
  schedule: (callback: () => void, delayMs: number) => number;
  cancel: (timer: number) => void;
  log: (message: string) => void;
}

export interface GimbalControlSnapshot {
  active: boolean;
  available: boolean;
  state: string;
  message: string;
}

interface GimbalPulse {
  identity: string;
  speedRaw: number;
  deadline: number;
  lastNow: number;
  beforePitchRaw: number;
  sendPending: boolean;
  stopAt?: number;
  poseFloor: number;
  lastPoseAt: number;
  stableAt?: number;
  stablePoseAt?: number;
  stableMin: number;
  stableMax: number;
  stableSamples: number;
  tickTimer?: number;
  stopTimer?: number;
  checkTimer?: number;
  completionTimer?: number;
  runResolve?: () => void;
  runReject?: (error: Error) => void;
  runSettled: boolean;
  stopError?: Error;
}

// This controls only gimbal speed writes. Pose stability is an observation,
// not proof of the uncalibrated zero-speed candidate's stop semantics.
export class GimbalControl {
  private readonly port: GimbalControlPort;
  private owner?: GimbalPulse;
  private state: string = 'idle';
  private message: string = '云台上下调节就绪后可用';

  constructor(port: GimbalControlPort) { this.port = port; }

  snapshot(): GimbalControlSnapshot {
    const context = this.port.context();
    return { active: this.state === 'moving',
      available: this.state !== 'moving' && !this.runPending(this.owner) &&
        this.usable(context) && context.pendingPackets === 0,
      state: this.state, message: this.message };
  }

  pulse(direction: GimbalDirection, seconds: number = 0.5): void {
    this.start(direction, seconds);
  }

  run(direction: GimbalDirection, seconds: number): Promise<void> {
    return new Promise<void>((resolve: () => void, reject: (error: Error) => void): void => {
      try { this.start(direction, seconds, resolve, reject); }
      catch (error) { reject(error instanceof Error ? error : new Error(String(error))); }
    });
  }

  private start(direction: GimbalDirection, seconds: number, resolve?: () => void,
    reject?: (error: Error) => void): void {
    if (direction !== 'up' && direction !== 'down') throw new Error('云台只支持上下调节');
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0.1 || seconds > 10) {
      throw new Error('云台调节时长需要在0.1–10秒内');
    }
    const context = this.port.context();
    if (this.owner !== undefined && context.identity !== this.owner.identity) this.retire();
    if (this.state === 'moving' || this.runPending(this.owner)) throw new Error('上次云台调节仍在执行');
    if (!this.usable(context) || context.pendingPackets !== 0) {
      throw new Error('云台调节需要新鲜连接和姿态回传，且无待确认云台报文');
    }
    const now = this.port.nowMs();
    if (!Number.isSafeInteger(now) || now < 0) throw new Error('云台点动时钟无效');
    const pose = context.pose as GimbalControlPose;
    if (this.owner !== undefined) this.cancelTimers(this.owner);
    const durationMs = seconds * 1000;
    const owner: GimbalPulse = { identity: context.identity, speedRaw: direction === 'up' ? 100 : -100,
      deadline: now + durationMs, lastNow: now, beforePitchRaw: pose.pitchRaw, sendPending: false,
      poseFloor: pose.observedAtMs, lastPoseAt: pose.observedAtMs,
      stableMin: pose.pitchRaw, stableMax: pose.pitchRaw, stableSamples: 0,
      runResolve: resolve, runReject: reject, runSettled: resolve === undefined };
    this.owner = owner; this.state = 'moving'; this.message = direction === 'up' ? '云台向上调节' : '云台向下调节';
    // Install the hard cutoff before attempting I/O. A hung callback cannot
    // postpone the stop candidate or cause queued nonzero continuations.
    owner.stopTimer = this.port.schedule((): void => {
      owner.stopTimer = undefined;
      if (this.current(owner)) this.finish(owner, '时限结束');
    }, durationMs);
    this.scheduleTick(owner);
    this.port.log(`云台点动开始 identity=${owner.identity} speedRaw=${owner.speedRaw} durationMs=${durationMs} beforePitchRaw=${owner.beforePitchRaw}`);
    this.sendNonzero(owner);
  }

  stop(reason: string = '用户停止'): void {
    const owner = this.owner;
    if (owner === undefined) return;
    if (this.state !== 'moving') {
      this.settleRun(owner, new Error(`云台调节已取消：${reason}`)); return;
    }
    this.finish(owner, reason, new Error(`云台调节已取消：${reason}`));
  }

  private finish(owner: GimbalPulse, reason: string, error?: Error): void {
    if (!this.current(owner) || this.state !== 'moving') return;
    const context = this.port.context();
    if (context.identity !== owner.identity) { this.retire(); return; }
    this.cancelTimers(owner);
    const now = this.port.nowMs();
    owner.stopAt = Number.isSafeInteger(now) && now >= owner.lastNow ? now : owner.lastNow;
    owner.lastNow = owner.stopAt;
    owner.stopError = error ?? (this.usable(context) ? undefined :
      new Error('云台连接或姿态状态变化，调节已结束'));
    owner.poseFloor = context.pose?.observedAtMs ?? owner.lastPoseAt;
    owner.lastPoseAt = owner.poseFloor;
    this.clearStability(owner);
    this.state = 'checking'; this.message = '云台调节已结束，正在观察姿态';
    owner.checkTimer = this.port.schedule((): void => {
      owner.checkTimer = undefined;
      if (!this.current(owner)) return;
      this.observe();
      if (!this.current(owner)) return;
      this.state = 'unconfirmed'; this.message = '云台调节已结束，姿态仍待核对';
      this.cancelTimers(owner);
      this.port.log(`云台点动未确认 identity=${owner.identity} pendingPackets=${this.port.context().pendingPackets} beforePitchRaw=${owner.beforePitchRaw} afterPitchRaw=${this.port.context().pose?.pitchRaw ?? 'unknown'}`);
    }, 1500);
    this.scheduleTick(owner);
    this.port.log(`云台点动结束 identity=${owner.identity} reason=${reason} zeroCandidate=true beforePitchRaw=${owner.beforePitchRaw} afterPitchRaw=${context.pose?.pitchRaw ?? 'unknown'}`);
    // The stop write is independent of a nonzero send callback. Native camera
    // work may continue moving the gimbal after this manual stream ends.
    if (this.runPending(owner)) {
      owner.completionTimer = this.port.schedule((): void => {
        owner.completionTimer = undefined;
        if (!this.current(owner)) return;
        if (this.port.context().identity !== owner.identity) { this.retire(); return; }
        this.settleRun(owner, new Error('云台停止指令发送等待超时'));
      }, 500);
    }
    if (this.current(owner) && this.port.context().identity === owner.identity) this.send(owner, 0);
    else if (this.current(owner)) this.retire();
    if (owner.stopError !== undefined) this.settleRun(owner, owner.stopError);
  }

  observe(): void {
    const owner = this.owner;
    if (owner === undefined) return;
    const context = this.port.context();
    if (context.identity !== owner.identity) { this.retire(); return; }
    const now = this.port.nowMs();
    const clockValid = Number.isSafeInteger(now) && now >= owner.lastNow;
    if (clockValid) owner.lastNow = now;
    if (this.state === 'moving') {
      if (!clockValid || !this.usable(context)) {
        this.finish(owner, '状态变化', new Error('云台连接、姿态或时钟状态变化，调节已结束'));
      } else if (now >= owner.deadline) this.finish(owner, '时限结束');
      return;
    }
    if (!['checking', 'unconfirmed'].includes(this.state)) return;
    if (!clockValid || !this.usable(context) || context.pendingPackets !== 0) {
      this.clearStability(owner);
      // A pose received while writes were still unacknowledged must not
      // become the baseline merely because the ACK arrives later.
      const observedAt = context.pose?.observedAtMs;
      if (observedAt !== undefined && Number.isSafeInteger(observedAt)) {
        owner.lastPoseAt = Math.max(owner.lastPoseAt, observedAt);
      }
      return;
    }
    const pose = context.pose as GimbalControlPose;
    if (pose.observedAtMs <= owner.poseFloor || pose.observedAtMs <= owner.lastPoseAt) {
      if (pose.observedAtMs < owner.lastPoseAt) this.clearStability(owner);
      return;
    }
    owner.lastPoseAt = pose.observedAtMs;
    const min = Math.min(owner.stableMin, pose.pitchRaw);
    const max = Math.max(owner.stableMax, pose.pitchRaw);
    if (owner.stableAt === undefined || max - min > 2) {
      owner.stableAt = now; owner.stablePoseAt = pose.observedAtMs;
      owner.stableMin = pose.pitchRaw; owner.stableMax = pose.pitchRaw; owner.stableSamples = 1;
    } else {
      owner.stableMin = min; owner.stableMax = max; owner.stableSamples++;
    }
    if (!this.runPending(owner) && owner.stableSamples >= 3 && now - owner.stableAt >= 300 &&
      pose.observedAtMs - (owner.stablePoseAt ?? pose.observedAtMs) >= 300) {
      this.cancelTimers(owner); this.owner = undefined;
      this.state = 'settled'; this.message = '云台调节结束，已观察到姿态稳定';
      this.port.log(`云台点动姿态稳定 identity=${owner.identity} beforePitchRaw=${owner.beforePitchRaw} afterPitchRaw=${pose.pitchRaw}`);
    }
  }

  retire(): void {
    const owner = this.owner;
    this.owner = undefined;
    this.state = 'idle'; this.message = '云台续发已清理';
    if (owner !== undefined) {
      this.cancelTimers(owner);
      this.settleRun(owner, new Error('云台调节会话已变化或已清理'));
      this.port.log(`云台点动清理 identity=${owner.identity} retired=true`);
    }
  }

  private usable(context: GimbalControlContext): boolean {
    const pose = context.pose;
    return typeof context.identity === 'string' && context.identity.length > 0 &&
      context.ready === true &&
      Number.isInteger(context.pendingPackets) && context.pendingPackets >= 0 &&
      context.poseAgeMs !== undefined && Number.isFinite(context.poseAgeMs) &&
      context.poseAgeMs >= 0 && context.poseAgeMs <= 500 && pose !== undefined &&
      Number.isSafeInteger(pose.observedAtMs) && pose.observedAtMs >= 0 && Number.isFinite(pose.pitchRaw);
  }

  private current(owner: GimbalPulse): boolean { return this.owner === owner; }

  private scheduleTick(owner: GimbalPulse): void {
    if (!this.current(owner) || owner.tickTimer !== undefined) return;
    owner.tickTimer = this.port.schedule((): void => {
      owner.tickTimer = undefined;
      if (!this.current(owner)) return;
      this.observe();
      if (!this.current(owner)) return;
      if (this.state === 'moving') this.sendNonzero(owner);
      if (this.current(owner) && ['moving', 'checking'].includes(this.state)) this.scheduleTick(owner);
    }, 50);
  }

  private sendNonzero(owner: GimbalPulse): void {
    if (!this.current(owner) || this.state !== 'moving' || owner.sendPending) return;
    // Recheck the context directly before every write, including reentrant
    // changes made by the logger or scheduling adapter.
    const context = this.port.context();
    if (context.identity !== owner.identity) { this.retire(); return; }
    if (!this.usable(context)) { this.stop('发送前状态变化'); return; }
    const now = this.port.nowMs();
    if (!Number.isSafeInteger(now) || now < owner.lastNow || now >= owner.deadline) {
      if (Number.isSafeInteger(now) && now >= owner.deadline) this.finish(owner, '时限结束');
      else this.finish(owner, '时钟变化', new Error('云台调节时钟状态变化'));
      return;
    }
    owner.lastNow = now;
    owner.sendPending = true;
    this.send(owner, owner.speedRaw);
  }

  private send(owner: GimbalPulse, speedRaw: number): void {
    try {
      this.port.sendSpeed(speedRaw).then((): void => {
        if (!this.current(owner)) return;
        if (this.port.context().identity !== owner.identity) { this.retire(); return; }
        if (speedRaw !== 0) owner.sendPending = false;
        else this.settleRun(owner, owner.stopError);
      }, (error: Error): void => this.sendFailed(owner, speedRaw, error));
    } catch (error) { this.sendFailed(owner, speedRaw, error instanceof Error ? error : new Error(String(error))); }
  }

  private sendFailed(owner: GimbalPulse, speedRaw: number, error: Error): void {
    if (!this.current(owner)) return;
    if (this.port.context().identity !== owner.identity) { this.retire(); return; }
    if (speedRaw !== 0) owner.sendPending = false;
    this.port.log(`云台发送异常 identity=${owner.identity} speedRaw=${speedRaw} error=${error.message}`);
    if (this.state === 'moving') this.finish(owner, '发送异常', error);
    else this.settleRun(owner, owner.stopError ?? error);
  }

  private runPending(owner?: GimbalPulse): boolean { return owner !== undefined && !owner.runSettled; }

  private settleRun(owner: GimbalPulse, error?: Error): void {
    if (owner.runSettled) return;
    owner.runSettled = true;
    if (owner.completionTimer !== undefined) this.port.cancel(owner.completionTimer);
    owner.completionTimer = undefined;
    const resolve = owner.runResolve; const reject = owner.runReject;
    owner.runResolve = undefined; owner.runReject = undefined;
    if (error === undefined) resolve?.(); else reject?.(error);
  }

  private clearStability(owner: GimbalPulse): void {
    owner.stableAt = undefined; owner.stablePoseAt = undefined; owner.stableSamples = 0;
  }

  private cancelTimers(owner: GimbalPulse): void {
    if (owner.tickTimer !== undefined) this.port.cancel(owner.tickTimer);
    if (owner.stopTimer !== undefined) this.port.cancel(owner.stopTimer);
    if (owner.checkTimer !== undefined) this.port.cancel(owner.checkTimer);
    if (owner.completionTimer !== undefined) this.port.cancel(owner.completionTimer);
    owner.tickTimer = undefined; owner.stopTimer = undefined; owner.checkTimer = undefined;
    owner.completionTimer = undefined;
  }
}
