const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require(process.env.NEO_TYPESCRIPT ||
  'C:/Program Files/Huawei/DevEco Studio/tools/hvigor/hvigor/node_modules/typescript');
const { AssistantConversation } = require('../entry/src/main/ets/core/domain/AssistantConversation.ets');
const { selectedSubjectFrames, subjectFramePresentation, showSubjectFrame } =
  require('../entry/src/main/ets/core/domain/SubjectFramePresentation.ets');
const { subjectTaskSnapshot } = require('../entry/src/main/ets/core/domain/AssistantFlightPresentation.ets');
const manualPath = require('node:path').join(__dirname, '../entry/src/main/ets/core/domain/ManualSubjectSelection.ets');
const manual = fs.existsSync(manualPath) ? require(manualPath) : {};

// ArkUI builders need a device runtime. Execute the sheet's real non-rendering methods
// in Node so the confirmation boundary and immediate frame refresh remain testable.
const source = fs.readFileSync(require.resolve('../entry/src/main/ets/components/AssistantSheet.ets'), 'utf8');
const start = source.indexOf('export struct AssistantSheet {') + 'export struct AssistantSheet {'.length;
const methods = source.slice(start, source.indexOf('\n  @Builder', start)).replace(/@(State|Link)\s+/g, '');
const compiled = ts.transpileModule(`class AssistantSheet {${methods}\n}\nmodule.exports = AssistantSheet;`, {
  compilerOptions: { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.CommonJS }
}).outputText;
const loaded = { exports: {} };
new Function('module', 'selectedSubjectFrames', 'subjectFramePresentation', 'showSubjectFrame',
  'subjectTaskSnapshot', 'manualSubjectCandidates', 'hitTestManualSubjectCandidates', compiled)(loaded,
  selectedSubjectFrames, subjectFramePresentation, showSubjectFrame, subjectTaskSnapshot,
  manual.manualSubjectCandidates, manual.hitTestManualSubjectCandidates);
const AssistantSheet = loaded.exports;

function sheetFixture(action = 'follow') {
  let current = { subjectTask: { stage: 'confirm', active: true, subjectId: 7, plan: { action, subjectId: 7 } },
    groundDolly: { stage: 'idle', active: false },
    selectedSubjectOverlay: [{ id: 7, left: 0.3, top: 0.25, width: 0.2, height: 0.4 }] };
  const calls = [];
  let complete;
  const controller = {
    snapshot: () => current,
    confirmSubjectTask: async () => {
      calls.push('confirm');
      current = { ...current, subjectTask: { ...current.subjectTask, stage: action === 'dolly_zoom' ? 'plan' : 'starting' } };
      await new Promise(resolve => { complete = resolve; });
      return { message: '主体已确认' };
    },
    executeSubjectPlan: async () => { calls.push('execute'); return { message: '方案已执行' }; },
    confirmGroundDolly: async () => { throw Error('obsolete confirmation entry'); },
    executeGroundDolly: async () => { throw Error('obsolete execution entry'); }
  };
  const sheet = Object.create(AssistantSheet.prototype);
  Object.assign(sheet, { controller, state: current, processing: false, listening: false, accepting: false,
    epoch: 0, subjectConfirmed: true, conversation: new AssistantConversation(), messages: [] });
  return { sheet, calls, finish: () => complete() };
}

test('sheet confirms every subject action once through the generic entry and hides its frame immediately', async () => {
  for (const action of ['follow', 'circle', 'photo', 'record_start', 'select_subject', 'dolly_zoom']) {
    const { sheet, calls, finish } = sheetFixture(action);
    assert.equal(sheet.subjectFrames().length, 1, `${action}: a new workflow must override old local confirmation`);
    const pending = sheet.confirmSubject();
    assert.deepEqual(calls, ['confirm'], action);
    assert.equal(sheet.state.subjectTask.stage, action === 'dolly_zoom' ? 'plan' : 'starting');
    assert.deepEqual(sheet.subjectFrames(), [], `${action}: never wait for the next timer tick to hide the box`);
    await sheet.confirmSubject();
    assert.deepEqual(calls, ['confirm'], `${action}: duplicate taps are ignored`);
    finish(); await pending;
    assert.equal(sheet.processing, false);
  }
});

test('sheet retains one-click plan execution through the generic controller entry', async () => {
  const { sheet, calls } = sheetFixture('dolly_zoom');
  sheet.state.subjectTask.stage = 'plan';
  await sheet.executePlan();
  assert.deepEqual(calls, ['execute']);
  assert.equal(sheet.status, '方案已执行');
});

function recoverySheetFixture() {
  const { sheet } = sheetFixture();
  let generation = 1, fail;
  Object.assign(sheet, { appeared: true, status: '原状态', resultPlaybackEpoch: 0,
    autoScroll: { stop() {} } });
  sheet.controller.snapshot = () => ({ session: { generation, sessionHex: '0x0007' } });
  sheet.controller.recoverVideoPreview = () => new Promise((_resolve, reject) => { fail = reject; });
  sheet.controller.stopSubjectDescription = async () => {};
  sheet.controller.land = async () => {};
  return { sheet, fail: () => fail(new Error('旧恢复请求失败')),
    reconnect: () => { generation++; } };
}

test('sheet shows a current manual recovery failure', async () => {
  const { sheet, fail } = recoverySheetFixture();
  const pending = sheet.recoverVideoPreview(); fail(); await pending;
  assert.equal(sheet.status, '旧恢复请求失败');
});

test('a late recovery failure cannot overwrite the real landing status', async () => {
  const { sheet, fail } = recoverySheetFixture();
  const pending = sheet.recoverVideoPreview(); sheet.land();
  fail(); await pending;
  assert.equal(sheet.status, '正在请求降落…');
});

test('a late recovery failure cannot overwrite the real listening status', async () => {
  const { sheet, fail } = recoverySheetFixture();
  let finishListening;
  sheet.controller.listenForSubjectDescription = ready => {
    ready(); return new Promise(resolve => { finishListening = resolve; });
  };
  sheet.controller.executeLocalFlightVoice = async () => ({ message: '语音已处理' });
  const pending = sheet.recoverVideoPreview(), listening = sheet.speak();
  fail(); await pending;
  assert.equal(sheet.status, '请说话，我在听…');
  finishListening('降落'); await listening;
});

test('a late recovery failure cannot update a replacement session with the same session number', async () => {
  const { sheet, fail, reconnect } = recoverySheetFixture();
  const pending = sheet.recoverVideoPreview(); reconnect(); sheet.status = '新会话已连接';
  fail(); await pending;
  assert.equal(sheet.status, '新会话已连接');
});

test('a recovery failure after the sheet disappears is ignored', async () => {
  const { sheet, fail } = recoverySheetFixture();
  const pending = sheet.recoverVideoPreview(); sheet.aboutToDisappear(); sheet.status = '已关闭';
  fail(); await pending;
  assert.equal(sheet.status, '已关闭');
});

function manualSheetFixture() {
  const now = Date.now();
  const candidates = [{ id: 7, left: .1, top: .1, width: .2, height: .7 },
    { id: 9, left: .6, top: .2, width: .25, height: .6 }];
  let current = { busy: false,
    subjectTask: { stage: 'confirm', active: true, subjectId: 7,
      plan: { action: 'dolly_zoom', subjectId: 7, framing: '半身', zoom: 3, recipe: 'dolly_circle' } },
    groundDolly: { stage: 'idle', active: false },
    session: { generation: 2, telemetry: { subject: { detectionAt: now, candidates, overlay: [], tracking: true } } },
    flight: { generation: 3 }, nativeTask: { activeOrUnknown: false }, closeup: { active: false },
    videoPreview: { state: 'live', stats: { running: true, waitingForKey: false, recoveryPaused: false,
      decoderEpoch: 4, lastRenderedAgeMs: 0 } }, selectedSubjectOverlay: [candidates[0]] };
  const displayed = current, calls = [], tapLogs = [];
  let resolve, reject, refreshResolve, refreshReject, finishListening;
  const controller = { snapshot: () => current,
    logManualSubjectTap: message => { tapLogs.push(message); },
    refreshSubjectTaskCandidates: context => {
      calls.push({ refresh: context });
      current = { ...current, subjectTask: { ...current.subjectTask, stage: 'refreshing' } };
      return new Promise((yes, no) => { refreshResolve = yes; refreshReject = no; });
    },
    reselectSubjectTaskTarget: pick => {
      calls.push(pick);
      current = { ...current, subjectTask: { ...current.subjectTask, stage: 'reselecting' } };
      return new Promise((yes, no) => { resolve = yes; reject = no; });
    },
    confirmSubjectTask: async () => { calls.push('confirm'); return { message: 'confirmed' }; },
    stopSubjectDescription: async () => {}, land: async () => {},
    isGimbalActionActive: () => false, cancelAgentAction() {}, center: async () => {},
    listenForSubjectDescription: ready => { ready(); return new Promise(yes => { finishListening = yes; }); },
    executeLocalFlightVoice: async () => ({ message: '新口令已处理' })
  };
  const sheet = Object.create(AssistantSheet.prototype);
  Object.assign(sheet, { controller, state: current, appeared: true, expanded: true,
    processing: false, pendingResponses: 0, listening: false, accepting: false, voiceStopping: false,
    epoch: 0, status: '', manualSelectionNote: '', previewWidth: 400, previewHeight: 225,
    conversation: new AssistantConversation(), messages: [], onClose() {}, stopAutoScroll() {}, stopResultPlayback() {} });
  return { sheet, displayed, calls, tapLogs, controller,
    finish() {
      current = { ...current, subjectTask: { ...current.subjectTask, stage: 'confirm', subjectId: 9, manualSelectionRequired: false,
        plan: { ...current.subjectTask.plan, subjectId: 9 } }, selectedSubjectOverlay: [candidates[1]] };
      resolve({ message: '已更换框选主体，请确认' });
    },
    finishRefresh() {
      current = { ...current, subjectTask: { ...current.subjectTask, stage: 'confirm', manualSelectionRequired: true },
        session: { ...current.session, telemetry: { subject: { ...current.session.telemetry.subject,
          detectionAt: Date.now(), candidates, tracking: false } } }, selectedSubjectOverlay: [] };
      refreshResolve({ message: '候选已刷新，请再点击想拍的人' });
    },
    failRefresh() {
      current = { ...current, subjectTask: { ...current.subjectTask, stage: 'confirm' } };
      refreshReject(Error('候选扫描未恢复'));
    },
    fail() { current = { ...current, subjectTask: { ...current.subjectTask, stage: 'confirm' } }; reject(Error('新主体已离开画面')); },
    changeSession() { current = { ...current, session: { ...current.session, generation: 12 } }; },
    finishListening() { finishListening('停止云台'); } };
}

function tapAlternative(f) {
  assert.equal(typeof f.sheet.selectPreviewSubject, 'function', 'preview manual selection is not implemented');
  return f.sheet.selectPreviewSubject(f.displayed, 280, 112.5);
}

test('a preview tap changes only the proposed target and requires the existing confirmation afterward', async () => {
  const f = manualSheetFixture();
  f.sheet.manualSelectionNote = '旧改选提示';
  const pending = tapAlternative(f);
  assert.deepEqual(f.calls, [{ subjectId: 9, detectionAtMs: f.displayed.session.telemetry.subject.detectionAt,
    sessionGeneration: 2, flightGeneration: 3, decoderEpoch: 4 }]);
  assert.equal(f.sheet.processing, true);
  assert.equal(f.sheet.manualSelectionNote, '', 'clear the prior hint while a new selection is pending');
  assert.equal(f.sheet.state.subjectTask.stage, 'reselecting', 'refresh immediately to disable old confirmation');
  await tapAlternative(f); await f.sheet.confirmSubject();
  assert.equal(f.calls.length, 1, 'neither duplicate taps nor confirmation can overlap reselection');
  f.finish(); await pending;
  assert.equal(f.sheet.state.subjectTask.stage, 'confirm');
  assert.equal(f.sheet.subjectFrames()[0].id, 9);
  assert.equal(f.sheet.status, '已更换框选主体，请确认');
  assert.equal(f.sheet.manualSelectionNote, '已更换框选主体，请确认');
  assert.equal(f.sheet.processing, false);
  assert.equal(f.calls.includes('confirm'), false, 'tapping a person never confirms or starts shooting');
});

test('a preview tap keeps the displayed frame generations instead of borrowing a newer snapshot', async () => {
  const f = manualSheetFixture(); f.changeSession();
  f.sheet.state = f.controller.snapshot();
  const pending = tapAlternative(f);
  assert.equal(f.calls[0].sessionGeneration, 2);
  f.sheet.status = '新会话已连接'; f.fail(); await pending;
  assert.equal(f.sheet.status, '新会话已连接');
});

test('blank and overlapping preview taps do not issue selection requests', async () => {
  const f = manualSheetFixture();
  assert.equal(typeof f.sheet.selectPreviewSubject, 'function');
  await f.sheet.selectPreviewSubject(f.displayed, 200, 112.5);
  assert.deepEqual(f.calls, []); assert.match(f.sheet.status, /候选/);
  assert.equal(f.sheet.manualSelectionNote, f.sheet.status, 'confirmation progress text must not hide tap feedback');
  f.displayed.session.telemetry.subject.candidates.push({ id: 11, left: .65, top: .3, width: .2, height: .4 });
  await f.sheet.selectPreviewSubject(f.displayed, 280, 112.5);
  assert.deepEqual(f.calls, []); assert.match(f.sheet.status, /重叠|多个/);
  assert.equal(f.sheet.manualSelectionNote, f.sheet.status);
});

test('expired candidates and unknown preview dimensions cannot create a selection', async () => {
  const f = manualSheetFixture();
  assert.equal(typeof f.sheet.selectPreviewSubject, 'function');
  f.displayed.session.telemetry.subject.detectionAt = Date.now() - 1000;
  await f.sheet.selectPreviewSubject(f.displayed, 280, 112.5);
  assert.deepEqual(f.calls, []);
  assert.match(f.sheet.manualSelectionNote, /过期/);
  f.displayed.session.telemetry.subject.detectionAt = Date.now(); f.sheet.previewWidth = 0;
  await f.sheet.selectPreviewSubject(f.displayed, 280, 112.5);
  assert.deepEqual(f.calls, []);
});

test('a current manual-selection failure remains visible without confirming the old target', async () => {
  const f = manualSheetFixture(), pending = tapAlternative(f);
  f.fail(); await pending;
  assert.equal(f.sheet.status, '新主体已离开画面');
  assert.equal(f.sheet.manualSelectionNote, '新主体已离开画面');
  assert.equal(f.sheet.processing, false); assert.equal(f.sheet.state.subjectTask.stage, 'confirm');
  assert.equal(f.calls.includes('confirm'), false);
});

test('late selection results cannot overwrite landing, closing or a newer listening turn', async () => {
  for (const replacement of ['land', 'close', 'listen', 'disappear']) {
    const f = manualSheetFixture(), pending = tapAlternative(f);
    let listening;
    if (replacement === 'land') f.sheet.land();
    if (replacement === 'close') f.sheet.closeDialogue();
    if (replacement === 'disappear') f.sheet.aboutToDisappear();
    if (replacement === 'listen') listening = f.sheet.speak();
    const status = f.sheet.status;
    f.sheet.manualSelectionNote = '新流程的提示';
    f.finish(); await pending;
    assert.equal(f.sheet.status, status, replacement);
    assert.equal(f.sheet.manualSelectionNote, '新流程的提示', replacement);
    if (listening) {
      assert.equal(f.sheet.listening, true);
      f.finishListening(); await listening;
    }
  }
});

test('the confirmation region renders manual-selection feedback separately from the fixed progress description', () => {
  assert.match(source, /选错了？点击画面中的候选人更换，再确认。/);
  assert.match(source, /if \(this\.manualSelectionNote\.length > 0\)\s*\{\s*Text\(this\.manualSelectionNote\)/);
});

test('new speech, confirmation, landing and closing clear a previous manual-selection note', async () => {
  for (const replacement of ['listen', 'confirm', 'land', 'close', 'disappear']) {
    const f = manualSheetFixture(); f.sheet.manualSelectionNote = '旧改选提示';
    let listening;
    if (replacement === 'listen') listening = f.sheet.speak();
    if (replacement === 'confirm') await f.sheet.confirmSubject();
    if (replacement === 'land') f.sheet.land();
    if (replacement === 'close') f.sheet.closeDialogue();
    if (replacement === 'disappear') f.sheet.aboutToDisappear();
    assert.equal(f.sheet.manualSelectionNote, '', replacement);
    if (listening) { f.finishListening(); await listening; }
  }
});

test('a preview click handler keeps its displayed snapshot until the next reactive render replaces it', () => {
  const f = manualSheetFixture(), calls = [];
  assert.equal(typeof f.sheet.previewClickHandler, 'function');
  f.sheet.selectPreviewSubject = async (displayed, x, y) => { calls.push({ displayed, x, y }); };
  const first = f.sheet.previewClickHandler(f.displayed);
  const next = { ...f.displayed, session: { ...f.displayed.session, generation: 3 } };
  f.sheet.state = next;
  first({ x: 280, y: 112.5 });
  assert.equal(calls[0].displayed, f.displayed, 'an old handler must not borrow the newest session for an old tap');
  const updated = f.sheet.previewClickHandler(next);
  updated({ x: 180, y: 75 });
  assert.equal(calls[1].displayed, next);
  assert.deepEqual(calls.map(({ x, y }) => [x, y]), [[280, 112.5], [180, 75]]);
});

test('a tap with a collapsed tracking table refreshes candidates without reusing the tap as a target', async () => {
  for (const [x, count] of [[80, 1], [200, 1], [200, 0]]) {
    const f = manualSheetFixture();
    f.displayed.session.telemetry.subject.candidates = f.displayed.session.telemetry.subject.candidates.slice(0, count);
    const pending = f.sheet.selectPreviewSubject(f.displayed, x, 112.5);
    assert.deepEqual(f.calls, [{ refresh: { detectionAtMs: f.displayed.session.telemetry.subject.detectionAt,
      sessionGeneration: 2, flightGeneration: 3, decoderEpoch: 4 } }]);
    assert.equal(f.sheet.state.subjectTask.stage, 'refreshing');
    assert.equal(f.sheet.processing, true);
    await f.sheet.selectPreviewSubject(f.displayed, 280, 112.5); await f.sheet.confirmSubject();
    assert.equal(f.calls.length, 1, 'refresh cannot overlap a second tap or confirmation');
    f.finishRefresh(); await pending;
    assert.equal(f.sheet.state.subjectTask.stage, 'confirm');
    assert.equal(f.sheet.state.subjectTask.manualSelectionRequired, true);
    assert.equal(f.sheet.manualSelectionNote, '候选已刷新，请再点击想拍的人');
    assert.equal(f.calls.length, 1, 'the first coordinates must never pick from a later frame');
    assert.deepEqual(f.sheet.subjectFrames(), []);
    assert.ok(f.tapLogs.some(message => /decision=refresh/.test(message)));
  }
});

test('after refresh only a new tap on the fresh table can select a target, and confirmation remains separate', async () => {
  const f = manualSheetFixture();
  f.displayed.session.telemetry.subject.candidates = [f.displayed.session.telemetry.subject.candidates[0]];
  const refreshing = f.sheet.selectPreviewSubject(f.displayed, 80, 112.5);
  assert.ok(f.calls[0]?.refresh, 'collapsed-table taps must enter refresh before awaiting another choice');
  f.finishRefresh(); await refreshing;
  await f.sheet.confirmSubject();
  assert.equal(f.calls.length, 1, 'the old task target is not confirmable after unlocking');
  const displayed = f.controller.snapshot();
  const selecting = f.sheet.selectPreviewSubject(displayed, 280, 112.5);
  assert.equal(f.calls.length, 2); assert.equal(f.calls[1].subjectId, 9);
  assert.equal('refresh' in f.calls[1], false);
  f.finish(); await selecting;
  assert.equal(f.sheet.state.subjectTask.manualSelectionRequired, false);
  assert.equal(f.calls.includes('confirm'), false);
  assert.ok(f.tapLogs.some(message => /hit=hit.*subjectId=9/.test(message)));
});

test('refresh failures are shown and stale refresh completions cannot overwrite a newer flow', async () => {
  const failed = manualSheetFixture();
  failed.displayed.session.telemetry.subject.candidates = [failed.displayed.session.telemetry.subject.candidates[0]];
  const failure = failed.sheet.selectPreviewSubject(failed.displayed, 200, 112.5);
  assert.ok(failed.calls[0]?.refresh, 'a missing target needs a refresh request, not an immediate hit miss');
  failed.failRefresh(); await failure;
  assert.equal(failed.sheet.manualSelectionNote, '候选扫描未恢复');
  assert.equal(failed.sheet.processing, false);
  for (const replacement of ['session', 'land', 'close', 'listen']) {
    const f = manualSheetFixture();
    f.displayed.session.telemetry.subject.candidates = [f.displayed.session.telemetry.subject.candidates[0]];
    const pending = f.sheet.selectPreviewSubject(f.displayed, 200, 112.5);
    assert.ok(f.calls[0]?.refresh);
    let listening;
    if (replacement === 'session') f.changeSession();
    if (replacement === 'land') f.sheet.land();
    if (replacement === 'close') f.sheet.closeDialogue();
    if (replacement === 'listen') listening = f.sheet.speak();
    f.sheet.manualSelectionNote = '新流程提示'; const status = f.sheet.status;
    f.finishRefresh(); await pending;
    assert.equal(f.sheet.status, status, replacement);
    assert.equal(f.sheet.manualSelectionNote, '新流程提示', replacement);
    if (listening) { f.finishListening(); await listening; }
  }
});

test('every guarded tap is logged before rejection with dimensions and snapshot evidence', async () => {
  const cases = [
    ['not_appeared', f => { f.sheet.appeared = false; }],
    ['collapsed', f => { f.sheet.expanded = false; }],
    ['processing', f => { f.sheet.processing = true; }],
    ['listening', f => { f.sheet.listening = true; }],
    ['accepting', f => { f.sheet.accepting = true; }],
    ['busy', f => { f.sheet.state.busy = true; }],
    ['stage', f => { f.displayed.subjectTask.stage = 'plan'; }],
    ['dimensions', f => { f.sheet.previewWidth = 0; }],
    ['no_fresh_candidates', f => { f.displayed.session.telemetry.subject.detectionAt = Date.now() - 501; }],
    ['no_fresh_candidates', f => { f.displayed.videoPreview.stats.lastRenderedAgeMs = 1001; }],
    ['no_fresh_candidates', f => { f.displayed.videoPreview.stats.waitingForKey = true; }],
    ['no_fresh_candidates', f => { f.displayed.videoPreview.stats.recoveryPaused = true; }],
    ['no_fresh_candidates', f => { f.displayed.videoPreview.stats.running = false; }]
  ];
  for (const [reason, prepare] of cases) {
    const f = manualSheetFixture(); prepare(f);
    await f.sheet.selectPreviewSubject(f.displayed, 280, 112.5);
    assert.equal(f.calls.length, 0, reason);
    assert.match(f.tapLogs[0] ?? '', /^tap /, reason);
    for (const field of ['x=', 'y=', 'nx=', 'ny=', 'vp=', 'stage=', 'processing=', 'busy=', 'candidates=', 'candidateAge=', 'decoderEpoch=']) {
      assert.ok(f.tapLogs[0].includes(field), `${reason}: ${field}`);
    }
    assert.ok(f.tapLogs.some(message => message.includes(`gate=${reason}`)), reason);
  }
  for (const [x, y] of [[NaN, 100], [-1, 100], [401, 100]]) {
    const f = manualSheetFixture();
    await f.sheet.selectPreviewSubject(f.displayed, x, y);
    assert.equal(f.calls.length, 0);
    assert.ok(f.tapLogs.some(message => /gate=coordinates/.test(message)));
  }
});

test('empty and overlapping hit outcomes are logged separately from controller requests', async () => {
  const f = manualSheetFixture();
  await f.sheet.selectPreviewSubject(f.displayed, 200, 112.5);
  assert.ok(f.tapLogs.some(message => /hit=none/.test(message)));
  f.displayed.session.telemetry.subject.candidates.push({ id: 11, left: .65, top: .3, width: .2, height: .4 });
  await f.sheet.selectPreviewSubject(f.displayed, 280, 112.5);
  assert.ok(f.tapLogs.some(message => /hit=ambiguous/.test(message)));
  assert.deepEqual(f.calls, []);
});

test('the confirmation button is disabled while a refreshed view still requires an explicit target choice', () => {
  assert.match(source, /\.enabled\([^\n]*(?:\n[^\n]*){0,3}manualSelectionRequired/);
});
