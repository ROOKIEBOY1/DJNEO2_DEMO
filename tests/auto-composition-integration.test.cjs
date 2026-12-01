const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AppController } = require('../entry/src/main/ets/core/domain/AppController.ets');
const { FlightCommandService } = require('../entry/src/main/ets/core/domain/FlightCommandService.ets');
const { assistantProgress } = require('../entry/src/main/ets/core/domain/AssistantProgress.ets');

function takeoffController(takeoffResult) {
  const events = [];
  const c = Object.create(AppController.prototype);
  Object.assign(c, { connectionEpoch: 1, activeOperations: 0, busyValue: false,
    session: { sessionId: () => 5, isReliableLinkFresh: () => true, snapshot: () => ({ generation: 1 }) },
    flight: { snapshot: () => ({ generation: 2 }), takeoff: async () => { events.push('takeoff'); return takeoffResult; } },
    nativeTasks: { snapshot: () => ({ prepared: false, activeOrUnknown: false }) },
    waitForCompositionPeople: async () => {},
    autoComposition: { compose: async () => { events.push('compose'); return { ok: true }; } },
    run: async (_label, callback) => callback({ isCancelled: () => false }), log() {}, emit() {} });
  return { c, events };
}

function hoveringController() {
  const f = takeoffController({ ok: true });
  const telemetry = { flightAgeMs: 0, flight: { airborne: true, motorsOn: true, modeRaw: 6 }, taskAgeMs: 0,
    task: { phaseRaw: 0, modeRaw: 0 }, subject: { tracking: false } };
  const flight = { generation: 2, takeoffSent: true, takeoffAcknowledged: true };
  f.c.session.snapshot = () => ({ generation: 1, phase: 'ready', deviceVerified: true, downlinkAgeMs: 0,
    videoAgeMs: 0, telemetry });
  f.c.session.isReliableLinkFresh = () => true;
  f.c.flight.snapshot = () => flight;
  f.c.nativeTasks.activeOrUnknown = () => f.c.nativeTasks.snapshot().activeOrUnknown;
  f.c.autoComposition.compose = async () => { f.events.push('compose'); return { ok: true, data: '半身自动构图已完成' }; };
  f.c.executeGimbalVoice = async () => undefined;
  return { ...f, telemetry, flight };
}

test('ordinary takeoff starts auto composition once after takeoff and old shot-owned takeoff skips it', async () => {
  const direct = takeoffController({ ok: true });
  await direct.c.takeoffConfirmed();
  assert.deepEqual(direct.events, ['takeoff', 'compose']);
  const existingShot = takeoffController({ ok: true });
  await existingShot.c.takeoffConfirmed(false);
  assert.deepEqual(existingShot.events, ['takeoff']);
  const failed = takeoffController({ ok: false });
  await failed.c.takeoffConfirmed();
  assert.deepEqual(failed.events, ['takeoff']);
});

test('reusable half-body composition shares the native workflow without another takeoff or subject choice', async () => {
  const standalone = hoveringController();
  assert.deepEqual(await standalone.c.composeHalfBody(), { ok: true, data: '半身自动构图已完成' });
  assert.deepEqual(standalone.events, ['compose']);
  const voice = hoveringController();
  assert.equal((await voice.c.executeLocalFlightVoice('帮我们重新构图')).message, '半身自动构图已完成');
  assert.deepEqual(voice.events, ['compose']);
  const agent = hoveringController();
  agent.c.ensureAgentObservation = () => {};
  assert.equal((await agent.c.performAgentAction({}, { action: 'compose_half_body' })).message, '半身自动构图已完成');
  assert.deepEqual(agent.events, ['compose']);
});

test('standalone composition cannot replace a shot or start on the ground or in tracked hover', async () => {
  const ground = hoveringController(); ground.telemetry.flight.airborne = false;
  assert.match((await ground.c.composeHalfBody()).error.message, /普通.*悬停/);
  assert.deepEqual(ground.events, []);
  const track = hoveringController(); track.telemetry.flight.modeRaw = 26; track.telemetry.subject.tracking = true;
  assert.match((await track.c.composeHalfBody()).error.message, /跟踪/);
  assert.deepEqual(track.events, []);
  const prepared = hoveringController(); prepared.c.nativeTasks.snapshot = () => ({ prepared: true, activeOrUnknown: false });
  assert.match((await prepared.c.composeHalfBody()).error.message, /任务/);
  assert.deepEqual(prepared.events, []);
  await prepared.c.executeLocalFlightVoice('给穿红衣服的人拍半身镜头');
  assert.deepEqual(prepared.events, []);
});

test('subject task uses the shared composition only for its current preparation stage', async () => {
  const f = hoveringController();
  let stage = 'composing';
  f.c.groundDolly = { snapshot: () => ({ active: true, stage }) };
  f.c.autoComposition.compose = async (_token, _restore, check) => {
    check();
    f.events.push('compose');
    f.c.compositionSelection = { sessionGeneration: 1, flightGeneration: 2, ready: true };
    return { ok: true, data: '半身自动构图已完成' };
  };
  const owner = () => { if (stage !== 'composing') throw new Error('主体任务已取消'); };
  assert.equal(await f.c.prepareSubjectTaskComposition(owner), true);
  assert.equal(await f.c.prepareSubjectTaskComposition(owner), false);
  assert.deepEqual(f.events, ['compose']);
  stage = 'cancelled';
  await assert.rejects(f.c.prepareSubjectTaskComposition(owner), /已取消/);
});

test('subject task stays out of selection if composition fails or has not restored fresh candidates', async () => {
  const f = hoveringController();
  f.c.groundDolly = { snapshot: () => ({ active: true, stage: 'composing' }) };
  f.c.autoComposition.compose = async () => ({ ok: false, error: { message: '构图失败' } });
  await assert.rejects(f.c.prepareSubjectTaskComposition(() => {}), /构图失败/);
  f.c.autoComposition.compose = async () => ({ ok: true, data: '构图完成' });
  await assert.rejects(f.c.prepareSubjectTaskComposition(() => {}), /扫描尚未恢复/);
});

test('composition starts after presence search has finished and never starts after an empty-scene failure', async () => {
  const f = hoveringController();
  let count = 0;
  f.c.waitForCompositionView = async () => count++ < 2 ? [] : [{ id: 9 }];
  f.c.settleSubjectSearch = async () => Date.now();
  f.c.turnForSubjectSearch = async seconds => { f.events.push(`turn:${seconds}`); };
  f.c.waitForCompositionPeople = AppController.prototype.waitForCompositionPeople.bind(f.c);
  assert.equal((await f.c.composeHalfBody()).ok, true);
  assert.deepEqual(f.events, ['turn:2', 'compose']);
  f.c.waitForCompositionView = async () => { throw new Error('没有新鲜候选回报'); };
  assert.equal((await f.c.composeHalfBody()).ok, false);
  assert.deepEqual(f.events, ['turn:2', 'compose']);
});

test('composition completion waits for ordinary hover, a new candidate report and a new rendered frame', async () => {
  const f = hoveringController();
  const start = Date.now();
  const candidate = { id: 7 };
  const telemetry = f.telemetry;
  let renderAt = start - 10;
  const stats = { decoderEpoch: 3, renderedFrames: 8, running: true, waitingForKey: false,
    get lastRenderedAgeMs() { return Date.now() - renderAt; } };
  const timeline = [];
  f.c.video = { snapshot: () => ({ state: 'live', stats }) };
  const pendingUpdates = [];
  f.c.session.requestNative = async (receiver, set, id, payload) => {
    assert.deepEqual([receiver, set, id, ...payload], [0x92, 0x0a, 0xba, 1, 3, 0]);
    timeline.push('release');
    const releasedAt = Date.now();
    // Keep the simulated packet timestamps ordered when timers share a tick under load.
    pendingUpdates.push(setTimeout(() => {
      telemetry.subject.detectionAt = releasedAt + 1;
      renderAt = releasedAt + 1;
      stats.renderedFrames++;
      timeline.push('tracking-frame');
    }, 5));
    pendingUpdates.push(setTimeout(() => {
      const at = releasedAt + 2;
      telemetry.flight = { ...telemetry.flight, modeRaw: 6, observedAtMs: at };
      telemetry.task.observedAtMs = at;
      telemetry.camera.observedAtMs = at;
      telemetry.subject = { ...telemetry.subject, tracking: false, scanStateRaw: 1, scanObservedAt: at };
      timeline.push('hover');
    }, 20));
    pendingUpdates.push(setTimeout(() => {
      telemetry.subject = { ...telemetry.subject, detectionAt: releasedAt + 3, candidates: [candidate, { id: 9 }] };
      timeline.push('candidates');
    }, 70));
    pendingUpdates.push(setTimeout(() => { renderAt = releasedAt + 4; stats.renderedFrames++; timeline.push('frame'); }, 130));
    return Uint8Array.of(0);
  };
  f.c.autoComposition.compose = async (_token, restore) => {
    telemetry.flight = { ...telemetry.flight, modeRaw: 26, observedAtMs: start };
    telemetry.task.observedAtMs = start;
    telemetry.cameraAgeMs = 0;
    telemetry.camera = { observedAtMs: start, recordingCandidate: false };
    telemetry.subject = { tracking: true, overlay: [candidate], candidates: [candidate], scanStateRaw: 2,
      detectionAt: start - 10, scanObservedAt: start - 10 };
    if (restore) await restore(() => {});
    timeline.push('completed');
    return { ok: true, data: '半身自动构图已完成' };
  };
  try {
    assert.equal((await f.c.composeHalfBody()).ok, true);
    assert.deepEqual(timeline, ['release', 'tracking-frame', 'hover', 'candidates', 'frame', 'completed']);
    assert.equal(f.c.autoScanRequestedGeneration, f.flight.generation);
  } finally { pendingUpdates.forEach(clearTimeout); }
});

test('ordinary hover with a stopped scan can restart before any detection report and accepts a fresh empty table', async () => {
  const f = hoveringController();
  let scanning = false;
  const snapshot = f.c.session.snapshot;
  f.c.session.snapshot = () => {
    const now = Date.now();
    const state = snapshot();
    return { ...state, telemetry: { ...state.telemetry,
      flight: { ...f.telemetry.flight, observedAtMs: now }, task: { ...f.telemetry.task, observedAtMs: now },
      cameraAgeMs: 0, camera: { recordingCandidate: false, observedAtMs: now },
      subject: { tracking: false, scanStateRaw: scanning ? 1 : 0, scanObservedAt: now, candidates: [],
        detectionAt: scanning ? now : undefined, candidateCount: scanning ? 0 : undefined } } };
  };
  f.c.video = { snapshot: () => ({ state: 'live', stats: { decoderEpoch: 3, renderedFrames: scanning ? 9 : 8,
    running: true, waitingForKey: false, lastRenderedAgeMs: 0 } }) };
  f.c.session.requestNative = async (receiver, set, id, payload) => {
    assert.deepEqual([receiver, set, id, ...payload], [0x92, 0x23, 0x15]);
    f.events.push('restart-scan');
    scanning = true;
    return Uint8Array.of(0);
  };
  f.c.autoComposition.compose = async (_token, restore) => {
    await restore(() => {});
    return { ok: true, data: '半身自动构图已完成' };
  };
  assert.equal((await f.c.composeHalfBody()).ok, true);
  assert.deepEqual(f.events, ['restart-scan']);
  assert.equal(f.c.compositionSelection.ready, true);
});

test('appearance and roster voice intents wait for the shared composition handoff to capture an image', async () => {
  for (const text of ['给穿白衣服的人拍特写', '给小袁拍特写']) {
    const f = hoveringController();
    let complete;
    const selection = { sessionGeneration: 1, flightGeneration: 2, ready: false };
    f.c.compositionSelection = selection;
    f.c.compositionWork = new Promise(resolve => { complete = resolve; });
    f.c.autoComposition.snapshot = () => ({ stage: 'restoring_scan', active: true });
    f.c.groundDolly = { snapshot: () => ({ active: false }) };
    f.c.retireCloseup = () => {};
    f.c.classifyAlongsideWork = async (_description, includeImage) => { assert.equal(includeImage, false); };
    f.c.captureAgentObservation = async () => {
      assert.equal(selection.ready, true);
      f.events.push('new-image');
      return { requestId: 'new', context: { airborne: true, flightStateFresh: true } };
    };
    f.c.requestCloudAgentAction = async (_observation, description) => {
      assert.equal(description, text);
      return { command: { action: 'none', message: 'ready' } };
    };
    f.c.acceptAgentResponse = async (_observation, response) => ({ message: response.command.message });
    const request = f.c.runCloudVoiceRequest(text);
    assert.deepEqual(f.events, []);
    selection.ready = true;
    f.c.compositionWork = undefined;
    complete();
    assert.deepEqual(await request, { message: 'ready' });
    assert.deepEqual(f.events, ['new-image']);
  }
});

test('a gesture from before the composition handoff cannot select the old tracked subject', async () => {
  const f = hoveringController();
  let complete;
  const selection = { sessionGeneration: 1, flightGeneration: 2, afterMs: 200, ready: false };
  f.c.compositionSelection = selection;
  f.c.compositionWork = new Promise(resolve => { complete = resolve; });
  f.c.autoComposition.snapshot = () => ({ stage: 'restoring_scan', active: true });
  f.c.runPointingVoiceRequest = async () => assert.fail('the pre-handoff gesture is stale');
  const request = f.c.runCloudVoiceRequest('给他拍特写', { frame: { capturedAtMs: 199 } });
  selection.ready = true;
  f.c.compositionWork = undefined;
  complete();
  await assert.rejects(request, /重新指向/);
});

test('Xiaoyi uses the requested copy while the aircraft is composing', () => {
  const result = assistantProgress({ autoComposition: { active: true, stage: 'framing', message: '其他进度' } });
  assert.equal(result.title, '小艺提示');
  assert.equal(result.detail, '正在寻找最佳构图点');
  assert.equal(result.busy, true);
});

test('landing requests a shared composition stop without waiting for hover handoff', async () => {
  const f = takeoffController({ ok: true });
  f.c.cancelOperations = () => f.events.push('cancel');
  f.c.recordResult = () => {};
  f.c.autoComposition.snapshot = () => ({ taskMayBeActive: true });
  f.c.autoComposition.stopIfNeeded = async waitForHandoff => {
    f.events.push('stop:' + waitForHandoff);
    return { ok: false, error: { message: '未收到停止回报' } };
  };
  f.c.flight.land = async () => { f.events.push('land'); return { ok: true }; };
  await f.c.land();
  assert.deepEqual(f.events, ['cancel', 'stop:false', 'land']);
});

test('only composition exit can hand off a fresh tracked hover', () => {
  const now = Date.now();
  const exit = now - 150;
  const telemetry = { flightAgeMs: 30, taskAgeMs: 30, cameraAgeMs: 30,
    flight: { airborne: true, motorsOn: true, modeRaw: 26, observedAtMs: now - 30 },
    task: { payloadHex: '0000000101', observedAtMs: now - 30 },
    camera: { recordingCandidate: false, observedAtMs: now - 30 },
    subject: { tracking: true, trackingAt: now - 35, overlay: [{ id: 10 }] } };
  const flight = new FlightCommandService({ snapshot: () => ({ telemetry }), isActionLinkFresh: () => true });
  Object.assign(flight, { takeoffSentValue: true, takeoffAcknowledgedValue: true });
  flight.markNativeTaskMayFly(now - 1500);
  flight.markNativeStopConfirmed(exit);
  assert.equal(flight.releaseNativeTaskAfterHover(exit).ok, false);
  telemetry.subject.trackingAt = exit - 5;
  assert.equal(flight.releaseNativeTaskAfterHover(exit, true).ok, false);
  telemetry.subject.trackingAt = now - 35;
  assert.equal(flight.releaseNativeTaskAfterHover(exit, true).ok, true);
  assert.equal(flight.snapshot().nativeTaskMayFly, false);
});
