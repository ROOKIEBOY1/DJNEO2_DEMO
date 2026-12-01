const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AutoCompositionService } = require('../entry/src/main/ets/core/domain/AutoCompositionService.ets');
const { CancellationToken } = require('../entry/src/main/ets/core/domain/OperationResult.ets');

function fixture() {
  const commands = [];
  const releases = [];
  const marks = [];
  const phases = [];
  const state = { sessionGeneration: 4, modeRaw: 6, task: '0000000100', raw: 0, countdown: true,
    tracking: false, cameraIdle: true, acknowledged: true, nativeTaskMayFly: false, videoReady: true };
  const session = {
    sessionId: () => 12,
    isActionLinkFresh: () => state.videoReady,
    isReliableLinkFresh: () => true,
    snapshot: () => {
      const now = Date.now();
      return { generation: state.sessionGeneration, phase: 'ready', deviceVerified: true, telemetry: {
        flightAgeMs: 0, flight: { observedAtMs: now, airborne: true, motorsOn: true, modeRaw: state.modeRaw },
        cameraAgeMs: 0, camera: { observedAtMs: now, recordingCandidate: !state.cameraIdle },
        taskAgeMs: 0, task: { observedAtMs: now, phaseRaw: parseInt(state.task.slice(0, 2), 16),
          modeRaw: parseInt(state.task.slice(2, 4), 16), payloadHex: state.task },
        selfieShotAgeMs: 0, selfieShot: { observedAtMs: now, stateRaw: state.raw, countdown: state.countdown },
        subject: { tracking: state.tracking, trackingAt: now, overlay: [{ id: 7 }] }
      } };
    },
    requestNative: async (receiver, set, id, payload, _timeout, token) => {
      const bytes = Buffer.from(payload).toString('hex');
      commands.push({ receiver, set, id, bytes, cancelled: token?.isCancelled() ?? false });
      if (set === 3 && id === 0xf9) return Uint8Array.from([0, ...payload]);
      if (id === 0x13) { state.task = '050b000100'; state.raw = 4; }
      if (id === 0x18) state.raw = 7;
      if (id === 0x15) { state.task = '0000000101'; state.modeRaw = 26; state.tracking = true; }
      return undefined;
    }
  };
  const flight = {
    snapshot: () => ({ generation: 3, takeoffSent: state.acknowledged, takeoffAcknowledged: state.acknowledged,
      nativeTaskMayFly: state.nativeTaskMayFly }),
    markNativeTaskMayFly: at => { marks.push(['start', at]); state.nativeTaskMayFly = true; },
    markNativeStopConfirmed: at => marks.push(['stop', at]),
    releaseNativeTaskAfterHover: (at, allowTracking) => {
      releases.push([at, allowTracking]); state.nativeTaskMayFly = false; return { ok: true };
    }
  };
  const service = new AutoCompositionService(session, flight, () => {}, () => phases.push(service.snapshot()));
  return { service, state, session, flight, commands, releases, marks, phases, token: new CancellationToken(3) };
}

test('auto composition verifies framing, then pauses and stops on fresh aircraft evidence', async () => {
  const f = fixture();
  const result = await f.service.compose(f.token);
  assert.equal(result.ok, true);
  assert.deepEqual(f.commands.map(c => c.id), [0xf9, 0xf9, 0xf9, 0x13, 0x18, 0x15]);
  assert.deepEqual(f.commands.slice(1, 3).map(c => c.bytes), ['44ca413902000000', '257f093601']);
  assert.deepEqual(f.marks.map(m => m[0]), ['start', 'stop']);
  assert.equal(f.releases.length, 1);
  assert.equal(f.releases[0][1], true);
  assert.equal(f.service.snapshot().taskMayBeActive, false);
  assert.ok(f.phases.some(phase => phase.message === '正在寻找最佳构图点'));
});

test('auto composition refuses a mismatched parameter echo before startup', async () => {
  const f = fixture();
  const original = f.session.requestNative;
  f.session.requestNative = async (...args) => {
    const reply = await original(...args);
    return args[0] === 0x92 ? new Uint8Array([0]) : reply;
  };
  assert.equal((await f.service.compose(f.token)).ok, false);
  assert.deepEqual(f.commands.map(c => c.id), [0xf9, 0xf9]);
  assert.deepEqual(f.marks, []);
  assert.equal(f.service.snapshot().taskMayBeActive, false);
});

test('auto composition waits for the actual countdown flag after raw status 4', async () => {
  const f = fixture();
  f.state.countdown = false;
  let started;
  const startRequest = new Promise(resolve => { started = resolve; });
  const original = f.session.requestNative;
  f.session.requestNative = async (...args) => {
    const reply = await original(...args);
    if (args[2] === 0x13) started();
    return reply;
  };
  const compose = f.service.compose(f.token);
  await startRequest;
  await new Promise(resolve => setTimeout(resolve, 120));
  const early = f.commands.filter(c => c.id === 0x18).length;
  f.state.countdown = true;
  assert.equal((await compose).ok, true);
  assert.equal(early, 0);
  assert.equal(f.commands.filter(c => c.id === 0x18).length, 1);
});

test('auto composition exits early when the aircraft reports the post-shot state', async () => {
  const f = fixture();
  f.state.countdown = false;
  const original = f.session.requestNative;
  f.session.requestNative = async (...args) => {
    const reply = await original(...args);
    if (args[2] === 0x13) f.state.raw = 6;
    return reply;
  };
  const abort = setTimeout(() => f.token.cancel(), 1000);
  try {
    const result = await f.service.compose(f.token);
    assert.equal(result.ok, false);
    assert.match(result.error.message, /已出现拍摄完成状态/);
    assert.deepEqual(f.commands.map(c => c.id), [0xf9, 0xf9, 0xf9, 0x13, 0x15]);
  } finally { clearTimeout(abort); }
});

test('auto composition sends one stop across user cancellation and cleanup without a live preview', async () => {
  const f = fixture();
  let blocked;
  const paused = new Promise(resolve => { blocked = resolve; });
  let resume;
  const pauseReply = new Promise(resolve => { resume = resolve; });
  const original = f.session.requestNative;
  f.session.requestNative = async (...args) => {
    const reply = await original(...args);
    if (args[2] === 0x18) { blocked(); await pauseReply; }
    return reply;
  };
  const compose = f.service.compose(f.token);
  await paused;
  f.token.cancel(); f.state.videoReady = false;
  const stop = f.service.stopIfNeeded();
  const alsoStop = f.service.stopIfNeeded();
  resume();
  assert.equal((await compose).ok, false);
  await Promise.all([stop, alsoStop]);
  const stops = f.commands.filter(c => c.id === 0x15);
  assert.equal(stops.length, 1);
  assert.equal(stops[0].cancelled, false);
});

test('auto composition quick stop lets landing proceed before hover is confirmed', async () => {
  const f = fixture();
  f.state.countdown = false;
  let started;
  const startRequest = new Promise(resolve => { started = resolve; });
  const original = f.session.requestNative;
  f.session.requestNative = async (...args) => {
    const reply = await original(...args);
    if (args[2] === 0x13) started();
    if (args[2] === 0x15) { f.state.task = '050b000100'; f.state.modeRaw = 6; f.state.tracking = false; }
    return reply;
  };
  const compose = f.service.compose(f.token);
  await startRequest;
  f.token.cancel();
  const request = await f.service.stopIfNeeded(false);
  assert.equal(request.ok, true);
  assert.match(request.data, /等待飞机回报/);
  assert.deepEqual(f.releases, []);
  assert.equal(f.service.snapshot().taskMayBeActive, true);
  f.state.sessionGeneration++;
  assert.equal((await compose).ok, false);
  assert.equal(f.commands.filter(c => c.id === 0x15).length, 1);
});

test('auto composition never sends a pause or cleanup through a replaced session', async () => {
  const f = fixture();
  const original = f.session.requestNative;
  f.session.requestNative = async (...args) => {
    const reply = await original(...args);
    if (args[2] === 0x13) f.state.sessionGeneration++;
    return reply;
  };
  assert.equal((await f.service.compose(f.token)).ok, false);
  assert.deepEqual(f.commands.map(c => c.id), [0xf9, 0xf9, 0xf9, 0x13]);
  assert.deepEqual(f.releases, []);
});
