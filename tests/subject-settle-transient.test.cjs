const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AppController } = require('../entry/src/main/ets/core/domain/AppController.ets');

// The settle loop exists to wait for a stable, fresh hover. A brief aircraft-side
// transition report must therefore be tolerated inside that window instead of ending
// the whole subject search, which is what aborted a real flight on 2026-11-17.
function fixture(logs) {
  const c = Object.create(AppController.prototype);
  let guardCalls = 0;
  Object.assign(c, {
    log: line => logs.push(line),
    waitForSubjectSearchPicture: async () => false,
    session: { snapshot: () => ({ telemetry: {
      flight: { observedAtMs: Date.now(), modeRaw: 6 },
      task: { observedAtMs: Date.now(), phaseRaw: 0, modeRaw: 0, payloadHex: '0000000100' },
      camera: { observedAtMs: Date.now(), recordingCandidate: false },
      subject: { detectionAt: Date.now() } } }) }
  });
  return { c, calls: () => guardCalls, guard(fn) { c.ensureSubjectSearchCurrent = () => { guardCalls++; fn(guardCalls); }; } };
}

test('a single transient hover report is waited out instead of ending the search', async () => {
  const logs = [];
  const f = fixture(logs);
  // One bad sample, exactly like the flight where the aircraft briefly reported a
  // non-hover mode with a task payload the app does not expect.
  f.guard(call => {
    if (call === 1) throw new Error('飞行任务尚未恢复悬停就绪，请等待任务结束后重试');
  });
  const settledAt = await f.c.settleSubjectSearch(() => {}, Date.now() + 5000);
  assert.ok(settledAt > 0);
  assert.ok(f.calls() > 1, '稳定等待必须继续重试而不是立即失败');
  assert.equal(logs.filter(line => line.includes('悬停状态短暂变化')).length, 1);
  assert.match(logs[0], /模式=6，任务=0000000100/);
});

test('a hover state that never recovers still ends the search within the grace window', async () => {
  const logs = [];
  const f = fixture(logs);
  f.guard(() => { throw new Error('飞行任务尚未恢复悬停就绪，请等待任务结束后重试'); });
  const started = Date.now();
  await assert.rejects(f.c.settleSubjectSearch(() => {}, Date.now() + 9000), /尚未恢复悬停就绪/);
  const elapsed = Date.now() - started;
  assert.ok(f.calls() > 5, '容错窗口内应持续重试');
  assert.ok(elapsed >= 2000 && elapsed < 5000, `容错窗口应有界，实际 ${elapsed}ms`);
});

test('an unrelated guard failure is still fatal on the first sample', async () => {
  const logs = [];
  const f = fixture(logs);
  f.guard(() => { throw new Error('自动寻人已达到总时限，未开始拍摄'); });
  await assert.rejects(f.c.settleSubjectSearch(() => {}, Date.now() + 5000), /总时限/);
  assert.equal(f.calls(), 1);
  assert.equal(logs.filter(line => line.includes('悬停状态短暂变化')).length, 0);
});

test('the scan barrier waits out the takeoff handover instead of failing at once', async () => {
  const logs = [];
  const c = Object.create(AppController.prototype);
  let ready = false;
  setTimeout(() => { ready = true; }, 300);
  Object.assign(c, {
    hoverScanAttempted: false,
    log: line => logs.push(line),
    nativeTasks: { activeOrUnknown: () => false },
    session: {
      sessionId: () => 1,
      isReliableLinkFresh: () => true,
      requestNative: async () => Uint8Array.of(0),
      snapshot: () => ({ phase: 'ready', deviceVerified: true, downlinkAgeMs: 0, videoAgeMs: 0, telemetry: {
        flightAgeMs: 0, taskAgeMs: 0, cameraAgeMs: 0,
        flight: { modeRaw: ready ? 6 : 12, airborne: true, motorsOn: true },
        task: { phaseRaw: ready ? 0 : 3, modeRaw: 0, observedAtMs: Date.now(),
          payloadHex: ready ? '0000000100' : '0300000100' },
        camera: { recordingCandidate: false },
        subject: { candidateCount: 0 } } })
    },
    flight: { snapshot: () => ({ takeoffSent: true, takeoffAcknowledged: true, nativeTaskMayFly: false,
      movementActive: false, landRequested: false, landSent: false }) }
  });
  const started = Date.now();
  const result = await c.requestHoverSubjectScan({ isCancelled: () => false });
  assert.equal(result.ok, true, '交接完成后应继续发起扫描，而不是直接判定失败');
  assert.ok(Date.now() - started >= 250, '必须先等待一段交接时间');
  assert.equal(logs.filter(line => line.includes('悬停尚未就绪')).length, 1);
  assert.match(logs[0], /模式=12，任务=0300000100/);
});
