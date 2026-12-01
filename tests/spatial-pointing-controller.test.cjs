const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AppController } = require('../entry/src/main/ets/core/domain/AppController.ets');
const { SubjectTaskWorkflow } = require('../entry/src/main/ets/core/domain/SubjectTaskWorkflow.ets');
const { spatialPointingMode, preferredPointingFrame } = require('../entry/src/main/ets/core/domain/SpatialPointing.ets');

const utterance = '给他拍一个特写镜头';
const boxes = [7, 11].map((id, index) => ({ id, left: .1 + .45 * index, top: .15, width: .23, height: .6 }));
const newPeople = [21, 22].map((id, index) => ({ id, left: .12 + .4 * index, top: .2, width: .22, height: .6 }));

function fixture(command, pointingSource = 'gesture') {
  const controller = Object.create(AppController.prototype);
  const calls = [];
  const state = { airborne: true, decoderEpoch: 2, candidates: boxes, tracked: undefined, scanning: true };
  const telemetry = () => ({ flightAgeMs: 0, flight: { airborne: state.airborne, motorsOn: state.airborne, modeRaw: 6 },
    taskAgeMs: 0, task: { phaseRaw: 0, modeRaw: state.scanning ? 0 : 9 }, cameraAgeMs: 0, camera: { recordingCandidate: false },
    subject: { detectionAt: Date.now(), tracking: state.tracked !== undefined, trackingAt: Date.now(),
      scanStateRaw: state.scanning ? 1 : 0, candidates: state.candidates,
      overlay: state.candidates.filter(box => box.id === state.tracked) } });
  const preview = () => ({ state: 'live', stats: { decoderEpoch: state.decoderEpoch, running: true, waitingForKey: false,
    lastRenderedAgeMs: 40 } });
  const frame = () => ({ jpeg: new ArrayBuffer(5), width: 800, height: 480, sessionId: 12,
    capturedAtMs: Date.now() - 900, candidatesObservedAtMs: Date.now() - 900, candidates: boxes });
  Object.assign(controller, { groundDolly: new SubjectTaskWorkflow(() => {}), agentGeneration: 5, agentRequestSequence: 0,
    latestAgentRequestId: '', acceptedAgentRequestId: '', busyValue: false,
    session: { sessionId: () => 12, isReliableLinkFresh: () => true, snapshot: () => ({ phase: 'ready',
      generation: 4, deviceVerified: true, downlinkAgeMs: 0, videoAgeMs: 0, telemetry: telemetry() }) },
    flight: { snapshot: () => ({ generation: 3, takeoffSent: state.airborne, takeoffAcknowledged: state.airborne }) },
    nativeTasks: { snapshot: () => ({ busy: false }), activeOrUnknown: () => false },
    camera: { snapshot: () => ({ operationActive: false, recordingRequested: false }) },
    nativeConfig: { framing: '半身', zoom: 2, retreat: true }, captureMedia: { hasPending: () => false },
    video: { snapshot: preview }, log() {}, emit() {} });
  controller.compositionSelection = { sessionGeneration: controller.session.snapshot().generation,
    flightGeneration: controller.flight.snapshot().generation, afterMs: 0, ready: true,
    decoderEpoch: state.decoderEpoch, renderedFrames: 0 };
  controller.captureVlmFrame = async () => { calls.push('ordinary-readback'); return { ...frame(), currentSubjectId: state.tracked }; };
  controller.waitForAutomaticSubjectScan = async () => { calls.push('scan'); };
  controller.findSubjectForTask = async () => { calls.push('auto-search'); throw new Error('unexpected auto-search'); };
  controller.requestCloudAgentAction = async (observation, text) => {
    calls.push({ observation, text });
    return { version: 2, requestId: observation.requestId, command, pointingSource };
  };
  controller.requestSubjectSelection = async (_token, id) => {
    calls.push('lock:' + id); state.tracked = id; return { ok: true };
  };
  controller.run = async (_name, work) => work({ isCancelled: () => false });
  controller.runCloseupSequence = async (_observation, action) => {
    calls.push('execute:' + action.subjectId); return { message: '已执行' };
  };
  return { controller, calls, state, sample: () => ({ frame: frame(), controlGeneration: 5,
    flightGeneration: 3, sessionGeneration: 4, decoderEpoch: 2 }) };
}

test('pointing uses the spoken-time frame and checks the user before sending a lock', async () => {
  const f = fixture({ action: 'dolly_zoom', recipe: 'dolly_circle', subjectId: 7 });
  const sample = f.sample();
  assert.equal((await f.controller.runCloudVoiceRequest(utterance, sample)).confirmationRequired, true);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].observation.frame, sample.frame);
  assert.equal(f.calls[0].observation.spatialPointing, true);
  assert.equal(f.controller.groundDolly.snapshot().subjectId, 7);
  await f.controller.confirmSubjectTask();
  assert.equal(f.calls[1], 'lock:7');
  await f.controller.executeSubjectPlan();
  assert.equal(f.calls.at(-1), 'execute:7');
});

test('cold pointing waits for composition and requires a repeated gesture on the fresh picture', async () => {
  const f = fixture({ action: 'dolly_zoom', recipe: 'dolly_circle', subjectId: 7 });
  f.controller.compositionSelection = undefined;
  const oldSample = f.sample();
  let finishComposition;
  const composed = new Promise(resolve => { finishComposition = resolve; });
  f.controller.prepareSubjectTaskComposition = async () => {
    f.calls.push('compose');
    await composed;
    f.state.decoderEpoch++;
    f.controller.compositionSelection = { sessionGeneration: f.controller.session.snapshot().generation,
      flightGeneration: f.controller.flight.snapshot().generation, afterMs: Date.now(), ready: true,
      decoderEpoch: f.state.decoderEpoch, renderedFrames: 0 };
    return true;
  };
  let settled = false;
  const pending = f.controller.runCloudVoiceRequest(utterance, oldSample);
  pending.then(() => { settled = true; }, () => { settled = true; });
  await Promise.resolve(); await Promise.resolve();
  assert.deepEqual(f.calls, ['compose']);
  assert.equal(settled, false, 'the request must await composition instead of accepting the old gesture');
  assert.equal(f.controller.groundDolly.snapshot().stage, 'idle');
  finishComposition();
  await assert.rejects(pending, /新画面.*重新指向|重新指向/);
  assert.deepEqual(f.calls, ['compose'], 'no gesture cloud request or hardware lock can use the pre-composition picture');
  const fresh = f.sample();
  fresh.decoderEpoch = f.state.decoderEpoch;
  fresh.frame.capturedAtMs = Date.now(); fresh.frame.candidatesObservedAtMs = fresh.frame.capturedAtMs;
  const result = await f.controller.runCloudVoiceRequest(utterance, fresh);
  assert.equal(result.confirmationRequired, true);
  const visual = f.calls.filter(call => typeof call === 'object');
  assert.equal(visual.length, 1); assert.equal(visual[0].observation.frame, fresh.frame);
  assert.equal(f.calls.some(call => typeof call === 'string' && call.startsWith('lock:')), false);
});

test('the ready composition fixture still rejects markers from another session or flight cycle', () => {
  const f = fixture({ action: 'dolly_zoom' });
  const ready = f.controller.compositionSelection;
  assert.equal(f.controller.currentCompositionSelection(), ready);
  f.controller.compositionSelection = { ...ready, sessionGeneration: ready.sessionGeneration + 1 };
  assert.equal(f.controller.currentCompositionSelection(), undefined);
  f.controller.compositionSelection = { ...ready, flightGeneration: ready.flightGeneration + 1 };
  assert.equal(f.controller.currentCompositionSelection(), undefined);
  f.controller.compositionSelection = { ...ready, ready: false };
  assert.equal(f.controller.currentCompositionSelection().ready, false, 'a fixture must not override intentional pending markers');
});

test('an unclear or displaced pointing target falls back to a tap with the original task', async () => {
  const f = fixture({ action: 'dolly_zoom', recipe: 'dolly_circle', subjectId: 7 });
  f.state.candidates = [boxes[1]];
  await f.controller.runCloudVoiceRequest(utterance, f.sample());
  assert.equal(f.controller.groundDolly.snapshot().manualSelectionRequired, true);
  await assert.rejects(f.controller.confirmSubjectTask(), /点击|改选/);
  await f.controller.reselectSubjectTaskTarget({ subjectId: 11, detectionAtMs: Date.now(),
    sessionGeneration: 4, flightGeneration: 3, decoderEpoch: 2 });
  assert.equal(f.calls.length, 1);
  await f.controller.confirmSubjectTask();
  assert.equal(f.calls.at(-1), 'lock:11');
});

test('a pointing request on the ground and a changed decoder never send a lock', async () => {
  const f = fixture({ action: 'dolly_zoom', recipe: 'dolly_circle', subjectId: 7 });
  f.state.airborne = false;
  await assert.rejects(f.controller.runCloudVoiceRequest(utterance, f.sample()), /悬停/);
  assert.deepEqual(f.calls, []);
  f.state.airborne = true;
  await f.controller.runCloudVoiceRequest(utterance, f.sample());
  f.state.decoderEpoch++;
  await assert.rejects(f.controller.confirmSubjectTask(), /确认|画面/);
  assert.equal(f.calls.length, 1);
});

test('speech sampling saves a candidate frame captured before transcription finishes', async () => {
  const f = fixture({ action: 'dolly_zoom' });
  let completeSpeech;
  let captured;
  const firstFrame = new Promise(resolve => { captured = resolve; });
  f.controller.speech = { listenOnce: ready => {
    ready();
    return new Promise(resolve => { completeSpeech = resolve; });
  } };
  f.controller.captureVlmFrame = async (_deadline, startedAtMs) => {
    const frame = f.sample().frame;
    frame.capturedAtMs = startedAtMs;
    captured(frame);
    return frame;
  };
  let gesture;
  const speech = f.controller.listenForSubjectDescription(() => {}, false, sample => { gesture = sample; });
  const frame = await firstFrame;
  assert.equal(gesture, undefined);
  completeSpeech(utterance);
  assert.equal(await speech, utterance);
  assert.equal(gesture.frame, frame);
  assert.equal(gesture.decoderEpoch, 2);
});

test('confirmed pointing with no initial candidates restarts scanning and sends a newly paired frame', async () => {
  const f = fixture({ action: 'dolly_zoom', recipe: 'dolly_circle' });
  f.state.candidates = []; f.state.scanning = false;
  const unmarked = f.sample(); unmarked.frame.candidates = [];
  f.controller.requestHoverSubjectScan = async (_token, restart, _deadline, current) => {
    assert.equal(restart, true); assert.equal(current(), true);
    f.calls.push('recover-scan'); f.state.candidates = boxes; f.state.scanning = true;
    return { ok: true };
  };
  f.controller.captureVlmFrame = async (_deadline, minCapturedAtMs) => {
    const sample = f.sample(); sample.frame.capturedAtMs = minCapturedAtMs;
    sample.frame.candidatesObservedAtMs = minCapturedAtMs;
    return sample.frame;
  };
  const sent = [];
  f.controller.requestCloudAgentAction = async observation => {
    sent.push(observation.frame);
    return { version: 2, requestId: observation.requestId, pointingSource: 'gesture', command: sent.length === 1 ?
      { action: 'dolly_zoom', recipe: 'dolly_circle', zoom: 3 } : { action: 'dolly_zoom', subjectId: 11, zoom: 2 } };
  };
  await f.controller.runCloudVoiceRequest(utterance, unmarked);
  assert.deepEqual(f.calls, ['recover-scan']);
  assert.equal(sent[0], unmarked.frame);
  assert.equal(sent[1].candidates.length, 2);
  assert.equal(f.controller.groundDolly.snapshot().plan.zoom, 3);
  assert.equal(f.controller.groundDolly.snapshot().subjectId, 11);
});

test('a bare pronoun with no confirmed gesture does not restart scanning', async () => {
  const f = fixture({ action: 'dolly_zoom', recipe: 'dolly_circle' }, 'ambiguous');
  f.state.candidates = []; f.state.scanning = false;
  f.controller.requestHoverSubjectScan = async () => { f.calls.push('recover-scan'); throw new Error('unexpected scan'); };
  const result = await f.controller.runCloudVoiceRequest(utterance);
  assert.equal(result.confirmationRequired, true);
  assert.equal(f.calls.length, 1);
  assert.equal(f.controller.groundDolly.snapshot().manualSelectionRequired, true);
});

function offscreenFixture(side, views, described = false) {
  const f = fixture({ action: 'dolly_zoom', recipe: 'dolly_circle' });
  f.state.candidates = [boxes[0]];
  f.controller.requestCloudAgentAction = async observation => ({ version: 2, requestId: observation.requestId,
    pointingSource: 'gesture', pointingOutside: side, pointingHasAppearance: described,
    command: { action: 'dolly_zoom', recipe: 'dolly_circle', zoom: 3 } });
  f.controller.turnForSubjectSearch = async (_seconds, check, _deadline, direction) => {
    check(); f.calls.push(direction); f.state.candidates = views.shift();
  };
  f.controller.settleSubjectSearch = async check => { check(); return Date.now() - 100; };
  f.controller.captureVlmFrame = async () => ({ ...f.sample().frame, capturedAtMs: Date.now() - 5,
    candidatesObservedAtMs: Date.now() - 5, candidates: f.state.candidates });
  const initial = f.sample(); initial.frame.candidates = [boxes[0]];
  return { ...f, initial };
}

test('offscreen pointing repeats only the indicated side and pauses for manual choice among multiple new people', async () => {
  const f = offscreenFixture('left', [[boxes[0]], [boxes[0], ...newPeople]]);
  const result = await f.controller.runCloudVoiceRequest(utterance, f.initial);
  assert.deepEqual(f.calls, ['turn_left', 'turn_left']);
  assert.match(result.message, /点选/);
  assert.equal(f.controller.groundDolly.snapshot().manualSelectionRequired, true);
  assert.equal(f.controller.groundDolly.snapshot().plan.recipe, 'dolly_circle');
  await f.controller.reselectSubjectTaskTarget({ subjectId: 22, detectionAtMs: Date.now(),
    sessionGeneration: 4, flightGeneration: 3, decoderEpoch: 2 });
  assert.deepEqual(f.calls, ['turn_left', 'turn_left']);
  await f.controller.confirmSubjectTask();
  assert.equal(f.calls.at(-1), 'lock:22');
});

test('one stable new offscreen candidate is suggested but never locked before confirmation', async () => {
  const f = offscreenFixture('right', [[boxes[0], newPeople[0]]]);
  await f.controller.runCloudVoiceRequest(utterance, f.initial);
  assert.deepEqual(f.calls, ['turn_right']);
  assert.equal(f.controller.groundDolly.snapshot().subjectId, 21);
  await f.controller.confirmSubjectTask();
  assert.equal(f.calls.at(-1), 'lock:21');
});

test('oblique rightward pointing can use a second frame from the same utterance and keeps the first shot parameters', async () => {
  const f = offscreenFixture('right', [[boxes[0], newPeople[0]]]);
  const alternate = { ...f.initial.frame, capturedAtMs: f.initial.frame.capturedAtMs - 350 };
  const tried = [];
  f.controller.requestCloudAgentAction = async observation => {
    tried.push(observation.frame);
    return { version: 2, requestId: observation.requestId, pointingSource: 'gesture', pointingActor: 7,
      pointingProjection: tried.length === 1 ? 'unclear' : 'oblique',
      pointingOutside: tried.length === 1 ? undefined : 'right',
      command: { action: 'dolly_zoom', recipe: 'dolly_circle', zoom: tried.length === 1 ? 3 : 2 } };
  };
  await f.controller.runCloudVoiceRequest(utterance, { ...f.initial, alternateFrame: alternate });
  assert.deepEqual(tried, [f.initial.frame, alternate]);
  assert.deepEqual(f.calls, ['turn_right']);
  assert.equal(f.controller.groundDolly.snapshot().subjectId, 21);
  assert.equal(f.controller.groundDolly.snapshot().plan.zoom, 3);
});

test('an end-on gesture cannot be turned into yaw by a frame captured after the utterance', async () => {
  const f = offscreenFixture('right', [[boxes[0], newPeople[0]]]);
  let tries = 0;
  f.controller.recoverPointingFrame = async () => ({ ...f.initial.frame, capturedAtMs: Date.now() });
  f.controller.requestCloudAgentAction = async observation => {
    tries++;
    return { version: 2, requestId: observation.requestId, pointingSource: 'gesture', pointingActor: 7,
      pointingProjection: tries === 1 ? 'end_on' : 'oblique', pointingOutside: tries === 1 ? undefined : 'right',
      command: { action: 'dolly_zoom', recipe: 'dolly_circle' } };
  };
  const result = await f.controller.runCloudVoiceRequest(utterance, f.initial);
  assert.equal(tries, 2);
  assert.deepEqual(f.calls, []);
  assert.equal(f.controller.groundDolly.snapshot().manualSelectionRequired, true);
  assert.match(result.message, /方向不明确/);
});

test('a confirmed offscreen end-on gesture chooses one random side for the whole search', async () => {
  const original = Math.random;
  try {
    for (const [random, direction] of [[0.1, 'turn_left'], [0.9, 'turn_right']]) {
      const f = offscreenFixture('either', [[boxes[0]], [boxes[0], newPeople[0]]]);
      let picks = 0;
      Math.random = () => { picks++; return picks === 1 ? random : 1 - random; };
      f.controller.requestCloudAgentAction = async observation => ({ version: 2, requestId: observation.requestId,
        pointingSource: 'gesture', pointingActor: 7, pointingProjection: 'end_on', pointingOutside: 'either',
        command: { action: 'dolly_zoom', recipe: 'dolly_circle' } });
      await f.controller.runCloudVoiceRequest(utterance, f.initial);
      assert.deepEqual(f.calls, [direction, direction]);
      assert.equal(picks, 1);
      assert.equal(f.controller.groundDolly.snapshot().subjectId, 21);
    }
  } finally { Math.random = original; }
});

test('offscreen direction is discarded when the speaking view changes before the first turn', async () => {
  const f = offscreenFixture('left', [[newPeople[0]]]);
  f.controller.settleSubjectSearch = async check => { check(); f.state.decoderEpoch++; return Date.now() - 100; };
  await assert.rejects(f.controller.runCloudVoiceRequest(utterance, f.initial), /取景状态已变化/);
  assert.deepEqual(f.calls, []);
});

test('offscreen pointing with a spoken appearance starts the existing description search after a new person appears', async () => {
  const f = offscreenFixture('right', [[boxes[0]], [newPeople[0]]], true);
  f.controller.findSubjectForTask = async (text, ground, entry, _inferred, _check, direction) => {
    f.calls.push('appearance-search');
    assert.match(text, /红衣服/);
    assert.equal(entry, 'hover'); assert.equal(direction, 'turn_right');
    assert.equal(ground.referenceLabel, undefined);
    assert.equal(ground.appearanceAfterPointing, true);
    assert.deepEqual(ground.frame.candidates.map(box => box.id), [21]);
    return { action: 'select_subject', subjectId: 21 };
  };
  await f.controller.runCloudVoiceRequest('给我指的那个穿红衣服的人拍特写', f.initial);
  assert.deepEqual(f.calls, ['turn_right', 'turn_right', 'scan', 'appearance-search']);
  assert.equal(f.controller.groundDolly.snapshot().subjectId, 21);
});

test('unspecified camera subjects can use pointing while named or described subjects retain their routes', () => {
  assert.equal(spatialPointingMode('给他拍一个特写镜头'), 'deictic');
  assert.equal(spatialPointingMode('给我指的那个人拍特写'), 'explicit');
  for (const text of ['拍个特写。', '拍一个特写镜头', '请拍照', '麻烦录一段视频。']) {
    assert.equal(spatialPointingMode(text), 'implicit', text);
  }
  for (const text of ['给穿红衣服的人拍特写', '给他拍特写，穿红衣服那位', '给他拍个特写，撑伞的那位',
    '给他拍特写，拿手机的那个人', '给他拍特写，就是右侧那个', '给小羽拍特写',
    '给小袁拍特写', '给他拍，拍的是小琳', '给妈妈拍特写', '给他妈妈拍特写', '给我拍个特写']) {
    assert.equal(spatialPointingMode(text), undefined, text);
  }
});

test('an unspecified filming command uses the gesture if present and otherwise keeps the existing route', async () => {
  for (const source of ['gesture', 'ambiguous']) {
    const f = fixture({ action: 'dolly_zoom', recipe: 'dolly_circle', subjectId: 7 }, source);
    f.controller.beginSubjectTask = async (_text, _command, observation) => {
      assert.equal(observation.spatialPointing, undefined);
      return { message: '按原流程处理' };
    };
    const result = await f.controller.runCloudVoiceRequest('拍个特写', f.sample());
    assert.equal(f.calls[0].observation.pointingMode, 'implicit');
    if (source === 'gesture') {
      assert.equal(f.controller.groundDolly.snapshot().subjectId, 7);
      assert.equal(result.confirmationRequired, true);
    } else {
      assert.equal(result.message, '按原流程处理');
      assert.equal(f.calls[1], 'ordinary-readback');
    }
  }
});

test('appearance and roster requests use their original observations even with a gesture sample', async () => {
  for (const [text, action] of [['给他拍特写，戴帽子的人', { action: 'dolly_zoom', subjectId: 7 }],
    ['给小琳拍特写', { action: 'dolly_zoom', referenceLabel: '小琳' }]]) {
    const f = fixture(action);
    const sample = f.sample();
    let routed;
    f.controller.beginSubjectTask = async (_text, command, observation) => {
      routed = { command, observation }; return { message: '原选人流程' };
    };
    assert.equal((await f.controller.runCloudVoiceRequest(text, sample)).message, '原选人流程');
    assert.equal(f.calls[0], 'ordinary-readback');
    assert.equal(routed.observation.spatialPointing, undefined);
    assert.notEqual(routed.observation.frame, sample.frame);
    assert.equal(routed.observation.referenceLabel, action.referenceLabel);
    assert.equal(routed.command, action);
  }
});

test('the gesture buffer keeps an earlier paired frame, or a plain frame when candidates were unavailable', () => {
  const f = fixture({ action: 'dolly_zoom' });
  const paired = f.sample().frame; paired.capturedAtMs = 2000;
  const plain = f.sample().frame; plain.candidates = []; plain.capturedAtMs = 4900;
  assert.equal(preferredPointingFrame([paired], 1000, 5000), paired);
  assert.equal(preferredPointingFrame([plain], 1000, 5000), plain);
});
