const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AppController } = require('../entry/src/main/ets/core/domain/AppController.ets');
const { SubjectTaskWorkflow } = require('../entry/src/main/ets/core/domain/SubjectTaskWorkflow.ets');
const { CloseupSequence } = require('../entry/src/main/ets/core/domain/CloseupSequence.ets');
const { CloseupMediaGroup } = require('../entry/src/main/ets/core/media/CloseupMediaGroup.ets');
const { FlightCommandService } = require('../entry/src/main/ets/core/domain/FlightCommandService.ets');

async function fixture(intent) {
  const c = Object.create(AppController.prototype);
  const seen = [];
  const logs = [];
  const flags = { selected: undefined };
  const boxes = [11, 13].map((id, index) => ({ id, left: .1 + index * .4, top: .1, width: .2, height: .7 }));
  const state = () => ({ phase: 'ready', generation: 1, deviceVerified: true, downlinkAgeMs: 0, videoAgeMs: 0, telemetry: {
    flightAgeMs: 0, flight: { observedAtMs: Date.now(), airborne: true, motorsOn: true,
      modeRaw: flags.selected === undefined ? 6 : 26 },
    taskAgeMs: 0, task: { observedAtMs: Date.now(), phaseRaw: 0, modeRaw: 0, payloadHex: '0000000100' },
    cameraAgeMs: 0, camera: { observedAtMs: Date.now(), recordingCandidate: false },
    subject: { candidates: boxes, candidateCount: 2, detectionAt: Date.now(), tracking: flags.selected !== undefined,
      trackingAt: Date.now(), overlay: boxes.filter(box => box.id === flags.selected), selectedIdCandidate: flags.selected,
      scanStateRaw: 1, scanObservedAt: Date.now() } } });
  const session = { sessionId: () => 10, isReliableLinkFresh: () => true, isActionLinkFresh: () => true, snapshot: state,
    requestFlight: async () => Uint8Array.of(0), clearSubjectObservation() {}, centerSticks: async () => {} };
  Object.assign(c, { session, flight: new FlightCommandService(session), agentGeneration: 0, agentRequestSequence: 0,
    latestAgentRequestId: '', acceptedAgentRequestId: '', activeOperations: 0, busyValue: false,
    lastErrorValue: '', lastErrorLayerValue: '', agentFeedback: '',
    nativeConfig: { radiusMeters: 2, framing: '半身', zoom: 2, retreat: true },
    defaultMovementSeconds: .5, groundDolly: new SubjectTaskWorkflow(() => {}),
    closeupSequence: new CloseupSequence(() => {}), closeupMedia: new CloseupMediaGroup(),
    captureMedia: { hasPending: () => false },
    camera: { snapshot: () => ({ operationActive: false, recordingRequested: false }) },
    nativeTasks: { snapshot: () => ({ busy: false, activeOrUnknown: false }), activeOrUnknown: () => false, cancel() {} },
    video: { snapshot: () => ({ state: 'live' }) }, emit() {}, log(line) { logs.push(line); } });
  c.waitForAutomaticSubjectScan = async () => {};
  c.pollAutoSubjectScan = async () => {};
  c.captureVlmFrame = async () => ({ sessionId: 10, capturedAtMs: Date.now(), candidatesObservedAtMs: Date.now(),
    jpeg: new ArrayBuffer(1), width: 2, height: 2, candidates: boxes, currentSubjectId: flags.selected,
    rgba: new ArrayBuffer(16) });
  c.requestCloudAgentAction = async (observation, text) => {
    seen.push({ purpose: observation.purpose, label: observation.referenceLabel, text });
    return { version: 2, requestId: observation.requestId,
      command: observation.purpose === 'subject_selection' ? { action: 'select_subject', subjectId: 13 } : { ...intent } };
  };
  c.requestAgentExecution = async (observation, action) => {
    c.ensureAgentObservation(observation, action);
    if (action.action === 'select_subject') { flags.selected = action.subjectId; c.selectedSubjectId = action.subjectId; }
    return { message: `已执行 ${action.action}` };
  };
  await c.flight.takeoff(true);
  // Selection protocol tests begin after the current aircraft/flight completed composition.
  c.compositionSelection = { sessionGeneration: session.snapshot().generation,
    flightGeneration: c.flight.snapshot().generation, afterMs: 0, ready: true };
  return { c, seen, logs };
}

test('the intent stage freezes a roster label and every selection frame reuses it verbatim', async () => {
  const { c, seen } = await fixture({ action: 'photo', referenceLabel: '小羽' });
  const result = await c.runCloudVoiceRequest('给小羽拍一张特写');
  assert.equal(result.confirmationRequired, true);
  assert.equal(seen[0].purpose, 'shoot_intent');
  assert.equal(seen[0].label, undefined, '意图阶段尚不知道标签，标签由响应冻结');
  const selection = seen.filter(entry => entry.purpose === 'subject_selection');
  assert.ok(selection.length >= 1, '有标签的拍照必须进入选人循环');
  for (const entry of selection) assert.equal(entry.label, '小羽');
  assert.equal(c.groundDolly.snapshot().subjectId, 13);
});

test('a label-bearing task keeps the original wording for every selection frame', async () => {
  const { c, seen } = await fixture({ action: 'dolly_zoom', recipe: 'dolly_circle', referenceLabel: '小鹏' });
  const result = await c.runCloudVoiceRequest('给小鹏拍一个特写镜头');
  assert.equal(result.confirmationRequired, true);
  const selection = seen.filter(entry => entry.purpose === 'subject_selection');
  assert.ok(selection.length >= 1);
  for (const entry of selection) {
    assert.equal(entry.label, '小鹏');
    assert.equal(entry.text, '给小鹏拍一个特写镜头');
  }
});

test('a request without a roster label never gains one on the observation', async () => {
  const { c, seen } = await fixture({ action: 'photo', subjectRequired: true });
  const result = await c.runCloudVoiceRequest('给黑衣服男生拍一张');
  assert.equal(result.confirmationRequired, true);
  assert.ok(seen.every(entry => entry.label === undefined));
  assert.ok(seen.some(entry => entry.purpose === 'subject_selection'));
});

test('the log distinguishes a cloud label from the local first-person fallback', async () => {
  const cloud = await fixture({ action: 'dolly_zoom', recipe: 'dolly_circle', referenceLabel: '小羽' });
  await cloud.c.runCloudVoiceRequest('给小羽拍一个特写镜头');
  const fromCloud = cloud.logs.filter(line => line.includes('标签冻结'));
  assert.equal(fromCloud.length, 1);
  assert.match(fromCloud[0], /label=小羽 来源=云端/);

  // The model classified the action but dropped the label, so the safety net fills it in.
  const fallback = await fixture({ action: 'dolly_zoom', recipe: 'dolly_circle' });
  await fallback.c.runCloudVoiceRequest('给我拍一个特写镜头');
  const fromFallback = fallback.logs.filter(line => line.includes('标签冻结'));
  assert.equal(fromFallback.length, 1);
  assert.match(fromFallback[0], /label=小袁 来源=本地兜底/);
});

test('a descriptive request logs that it runs ordinary cloud selection', async () => {
  const { c, logs } = await fixture({ action: 'photo', subjectRequired: true });
  await c.runCloudVoiceRequest('给画面中的男生拍一张');
  assert.equal(logs.filter(line => line.includes('标签冻结')).length, 0);
  assert.equal(logs.filter(line => line.includes('未冻结标签')).length, 1);
});

test('a named roster member without a cloud label is refused instead of retargeted', async () => {
  // The model classified the action but dropped the label. Falling back to ordinary
  // selection here would hunt a different person for minutes, so the request is refused.
  const { c, seen, logs } = await fixture({ action: 'dolly_zoom', recipe: 'dolly_circle' });
  await assert.rejects(c.runCloudVoiceRequest('给小羽拍一个特写镜头'), /没有听清你要拍谁/);
  assert.ok(seen.every(entry => entry.purpose !== 'subject_selection'));
  assert.equal(logs.filter(line => line.includes('标签冻结')).length, 0);
  assert.equal(logs.filter(line => line.includes('语音提到『小羽』')).length, 1);
});

test('the recognised wording is logged for every cloud intent request', async () => {
  const { c, logs } = await fixture({ action: 'dolly_zoom', recipe: 'dolly_circle', referenceLabel: '小羽' });
  await c.runCloudVoiceRequest('给小羽拍一个特写镜头');
  assert.ok(logs.some(line => line === '语音识别=给小羽拍一个特写镜头'));
  assert.equal(logs.filter(line => line.startsWith('语音已规整=')).length, 0);
});

test('a mis-heard roster name reaches the cloud unchanged so the model can settle it', async () => {
  const { c, seen, logs } = await fixture({ action: 'dolly_zoom', recipe: 'dolly_circle', referenceLabel: '小袁' });
  await c.runCloudVoiceRequest('小艺小艺给小猿拍一个特写镜头。');
  // Only the wake word is stripped locally; 小猿 is left for the model to map onto 小袁.
  assert.equal(seen[0].text, '给小猿拍一个特写镜头。');
  assert.ok(logs.includes('语音识别=小艺小艺给小猿拍一个特写镜头。'));
  assert.ok(logs.includes('语音已规整=给小猿拍一个特写镜头。'));
});

const REFERENCE_URL = 'data:image/jpeg;base64,/9j/2Q==';
function withFaceProbe(c, candidates) {
  c.referencePhotos = { read: async () => REFERENCE_URL };
  c.faceProbe = { loadReference: async () => {}, run: async () => ({ ok: true, candidates }) };
}

test('a frozen roster label resolves on device and never asks the cloud to select', async () => {
  const { c, seen } = await fixture({ action: 'photo', referenceLabel: '小羽' });
  withFaceProbe(c, [
    { id: 11, similarity: 0.42, error: undefined, faceWidth: 60, faceHeight: 62 },
    { id: 13, similarity: 0.91, error: undefined, faceWidth: 64, faceHeight: 66 }
  ]);
  const result = await c.runCloudVoiceRequest('给小羽拍一张特写');
  assert.equal(result.confirmationRequired, true);
  assert.equal(seen.filter(entry => entry.purpose === 'subject_selection').length, 0, '选人阶段不应再问云端');
  assert.equal(c.groundDolly.snapshot().subjectId, 13);
});

test('two nearby faces are reported as ambiguous instead of guessed', async () => {
  const { c } = await fixture({ action: 'photo', referenceLabel: '小羽' });
  withFaceProbe(c, [
    { id: 11, similarity: 0.88, error: undefined },
    { id: 13, similarity: 0.86, error: undefined }
  ]);
  await assert.rejects(c.runCloudVoiceRequest('给小羽拍一张特写'), /相近|多个/);
});

test('an unavailable device path falls back to cloud selection unchanged', async () => {
  const { c, seen } = await fixture({ action: 'photo', referenceLabel: '小羽' });
  c.referencePhotos = { read: async () => REFERENCE_URL };
  c.faceProbe = { loadReference: async () => { throw new Error('设备不支持人脸比对'); }, run: async () => ({}) };
  const result = await c.runCloudVoiceRequest('给小羽拍一张特写');
  assert.equal(result.confirmationRequired, true);
  assert.ok(seen.some(entry => entry.purpose === 'subject_selection'), '端侧不可用时必须回落云端');
});

test('「给我拍」 takes the same frozen roster path as an explicit name', async () => {
  const { c, seen } = await fixture({ action: 'photo' });
  withFaceProbe(c, [{ id: 13, similarity: 0.88, error: undefined }]);
  const result = await c.runCloudVoiceRequest('给我拍一张');
  assert.equal(result.confirmationRequired, true);
  assert.equal(seen.filter(entry => entry.purpose === 'subject_selection').length, 0, '端侧命中不应再问云端');
  assert.equal(c.groundDolly.snapshot().subjectId, 13);
});

test('a descriptive request never enters the on-device path', async () => {
  const { c, seen } = await fixture({ action: 'photo', subjectRequired: true });
  let probeRuns = 0;
  c.referencePhotos = { read: async () => REFERENCE_URL };
  c.faceProbe = { loadReference: async () => {}, run: async () => { probeRuns++; return { ok: true, candidates: [] }; } };
  const result = await c.runCloudVoiceRequest('给黑色衣服拍一张');
  assert.equal(result.confirmationRequired, true);
  assert.equal(probeRuns, 0, '描述性请求不得触发端侧比对');
  assert.ok(seen.some(entry => entry.purpose === 'subject_selection'), '应走云端选人');
});

test('a low device score keeps turning and never confirms a wrong person', async () => {
  const { c, seen } = await fixture({ action: 'photo', referenceLabel: '小羽' });
  withFaceProbe(c, [{ id: 11, similarity: 0.41, error: undefined }, { id: 13, similarity: 0.38, error: undefined }]);
  await assert.rejects(c.runCloudVoiceRequest('给小羽拍一张特写'));
  assert.equal(seen.filter(entry => entry.purpose === 'subject_selection').length, 0);
  assert.notEqual(c.groundDolly.snapshot().stage, 'confirm');
});
