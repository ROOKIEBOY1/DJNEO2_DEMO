const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AppController } = require('../entry/src/main/ets/core/domain/AppController.ets');
const { closestFrameSubjects } = require('../entry/src/main/ets/core/media/VlmFrame.ets');
const { SubjectTaskWorkflow } = require('../entry/src/main/ets/core/domain/SubjectTaskWorkflow.ets');
const { CloseupSequence } = require('../entry/src/main/ets/core/domain/CloseupSequence.ets');
const { CloseupMediaGroup } = require('../entry/src/main/ets/core/media/CloseupMediaGroup.ets');
const { CancellationToken, success } = require('../entry/src/main/ets/core/domain/OperationResult.ets');

const hit = '事件已发生，开始运镜';
const intent = { condition: '我来回挥手', captureDescription: '给我拍一组特写镜头',
  observationInstruction: '当画面中的人来回挥手时，只回复“事件已发生，开始运镜”。', actor: 'subject' };
const plan = { action: 'dolly_zoom', recipe: 'dolly_circle', subjectId: 12 };
const report = (text = hit) =>
  ({ type: 'text', text, receivedAtMs: Date.now() });
const center = id => ({ id, left: 0.4, top: 0.2, width: 0.2, height: 0.6 });
const live = f => { f.listener.onVideoInput(true); f.listener.onVideoState('live'); };

function controller() {
  const app = Object.create(AppController.prototype);
  const f = { stops: 0, sentFrames: 2 };
  app.emit = () => {};
  app.log = () => {};
  app.groundDolly = { cancel() {} };
  app.ensureDollyHoverReady = () => {};
  app.video = { snapshot: () => ({ state: 'live', stats: { decoderEpoch: 2 } }) };
  app.session = { snapshot: () => ({ telemetry: { subject: f.subject } }) };
  f.subject = { tracking: true, overlay: [center(12)], trackingAt: Date.now(), candidates: [] };
  app.vlxFlow = {
    snapshot: () => ({ phase: 'idle', sentFrames: f.sentFrames }),
    start: async (_url, _token, instruction, listener) => { f.listener = listener; f.instruction = instruction; },
    stop: () => { f.stops++; },
  };
  app.captureVlmFrame = async () => assert.fail('事件核验不得等待或读取新画面');
  app.captureAgentObservation = async (_scan, _deadline, _at, _check, publish, includeImage) => {
    assert.equal(publish, false);
    assert.equal(includeImage, false);
    return {};
  };
  app.visualCaptureSession = { intent, relay: { url: 'ws://127.0.0.1:8765', token: '' } };
  return { app, f, owner: app.visualCaptureSession };
}

test('Visual capture classifies a deferred shot from text and consumes the intent before composition', async () => {
  const { app } = controller();
  app.visualCaptureSession = undefined;
  app.visualCaptureRelay = { url: 'ws://127.0.0.1:8765', token: '' };
  app.videoSessionEnabled = true;
  app.session.isReliableLinkFresh = () => true;
  app.session.snapshot = () => ({ telemetry: { flight: { airborne: false, motorsOn: false }, flightAgeMs: 0,
    camera: { recordingCandidate: false }, cameraAgeMs: 0 } });
  app.groundDolly = { snapshot: () => ({ active: false }) };
  app.nativeTasks = { activeOrUnknown: () => false };
  app.closeupSequence = { snapshot: () => ({ active: false }) };
  app.latestAgentRequestId = '';
  app.initializeCloudVlm = async () => { app.cloudVlmConfigured = true; };
  app.captureAgentObservation = async (_scan, _deadline, _at, _check, publish, includeImage) => {
    assert.equal(publish, true);
    assert.equal(includeImage, false);
    app.latestAgentRequestId = 'visual-request';
    return { requestId: 'visual-request', context: { flightStateFresh: true, airborne: false, cameraIdle: true } };
  };
  let requests = 0;
  app.requestCloudAgentAction = async (observation, description) => {
    requests++;
    assert.equal(observation.purpose, 'visual_capture_intent');
    assert.equal(observation.frame, undefined);
    assert.match(description, /挥手/);
    return { command: { action: 'circle', radiusMeters: 3 }, visualCapture: intent };
  };
  app.ensureAgentObservation = () => {};
  app.beginSubjectTask = async (description, command, observation, event) => {
    assert.equal(app.acceptedAgentRequestId, app.latestAgentRequestId);
    assert.equal(description, intent.captureDescription);
    assert.equal(command.action, 'circle');
    assert.equal(command.radiusMeters, 3);
    assert.equal(observation.frame, undefined);
    assert.equal(event.intent, intent);
    assert.equal(app.visualCaptureStatus.observationInstruction, intent.observationInstruction);
    return { confirmationRequired: true };
  };
  assert.equal((await app.runCloudVoiceRequest('等我来回挥手，给我拍一组特写镜头')).confirmationRequired, true);
  assert.equal(requests, 1);
});

function taskController(grounded) {
  const {app,f,owner} = controller(), events = [];
  const flags = {airborne:!grounded,selected:undefined};
  f.preparations = [];
  f.starts = [];
  const boxes = [center(12),{...center(13),left:.1}];
  const state = () => ({phase:'ready',generation:1,deviceVerified:true,downlinkAgeMs:0,videoAgeMs:0,telemetry:{
    flightAgeMs:0,flight:{observedAtMs:Date.now(),airborne:flags.airborne,motorsOn:flags.airborne,
      modeRaw:flags.selected===undefined?6:26},taskAgeMs:0,task:{observedAtMs:Date.now(),phaseRaw:0,modeRaw:0},
    cameraAgeMs:0,camera:{observedAtMs:Date.now(),recordingCandidate:false},subject:{candidates:boxes,
      detectionAt:Date.now()-1,trackingAt:Date.now()-1,tracking:flags.selected!==undefined,selectedIdCandidate:flags.selected,
      overlay:flags.selected===undefined?[]:boxes.filter(b=>b.id===flags.selected),scanStateRaw:1,scanObservedAt:Date.now()}}});
  Object.assign(app,{session:{sessionId:()=>3,snapshot:state,isReliableLinkFresh:()=>true},
    flight:{snapshot:()=>({generation:1,takeoffSent:flags.airborne,takeoffAcknowledged:flags.airborne,nativeTaskMayFly:false,
      landRequested:false,landSent:false,movementActive:false}),newCancellationToken:()=>new CancellationToken(1)},
    agentGeneration:1,activeOperations:0,busyValue:false,latestAgentRequestId:'task',acceptedAgentRequestId:'task',
    groundDolly:new SubjectTaskWorkflow(()=>{}),captureMedia:{hasPending:()=>false},
    closeupSequence:{snapshot:()=>({active:false}),reset(){}},
    nativeConfig:{framing:'半身',zoom:3,retreat:true,radiusMeters:2},
    nativeTasks:{
      activeOrUnknown:()=>false,
      snapshot:()=>({activeOrUnknown:false,busy:false,kind:f.prepared?.kind,prepared:!!f.prepared,startedAtMs:f.startedAt}),
      prepareHover:async(kind,config,_token,reservation)=>{
        assert.equal(flags.selected,undefined,'native parameters require ordinary hover');
        const state={kind,config:{...config},reservation};
        f.preparations.push(state);f.prepared=state;events.push('prepare:'+kind);
        return success(true);
      },
      start:async(_confirmed,_token,target,reservation)=>{
        if(!f.prepared || reservation!==f.prepared.reservation) return {ok:false,error:{message:'本轮准备已被替换'}};
        f.starts.push({kind:f.prepared.kind,target,reservation});f.startedAt=Date.now();
        events.push('start:'+f.prepared.kind);return success('started');
      },
      cancel(){f.prepared=undefined;},
      discardPreparation(reservation){if(f.prepared?.reservation===reservation)f.prepared=undefined;},
    },
    camera:{snapshot:()=>({operationActive:false,recordingRequested:false})},
    video:{snapshot:()=>({state:'live',stats:{decoderEpoch:2,running:true,waitingForKey:false,recoveryPaused:false,
      lastRenderedAgeMs:0,renderedFrames:10}})}});
  app.ensureDollyHoverReady=AppController.prototype.ensureDollyHoverReady.bind(app);
  app.ensureAgentObservation=()=>{};
  app.captureAgentObservation=async(_scan,_deadline,_at,_check,_publish,includeImage)=>{
    assert.equal(includeImage,false,'event shoot must not capture another model image');
    return {...ground(),context:{currentSubjectId:flags.selected}};
  };
  app.performVoiceFlightAction=async()=>{events.push('takeoff');flags.airborne=true;};
  app.prepareSubjectTaskComposition=async check=>{check();events.push('compose');return false;};
  app.waitForAutomaticSubjectScan=async()=>{};app.pollAutoSubjectScan=async()=>{};
  app.findSubjectForTask=async()=>assert.fail('event mode must not enter cloud subject search');
  app.requestCloudAgentAction=async()=>assert.fail('intent was already parsed; event mode must not request cloud selection');
  app.requestSubjectSelection=async(_token,id)=>{
    flags.selected=id;app.selectedSubjectId=id;
    events.push(id===undefined?'release':'select:'+id);
    return success('selected');
  };
  app.runCloseupSequence=async(_observation,command)=>{events.push({shot:{...command}});return {message:'已执行已确认运镜'};};
  const ground=()=>({requestId:'task',sessionId:3,flightGeneration:1,controlGeneration:1,requestedAtMs:Date.now(),
    context:{airborne:flags.airborne,currentSubjectId:flags.selected,framing:'全身',zoom:2,retreat:false}});
  return {app,f,owner,events,ground,boxes,flags};
}

for(const grounded of [false,true]) test(`event ${grounded?'ground':'hover'} task uses visible manual candidates and executes the confirmed recipe once without cloud selection or verification`,async(t)=>{
  const {app,f,owner,events,ground,boxes}=taskController(grounded);
  t.after(()=>app.cancelVisualCapture());
  const command={action:'dolly_zoom',recipe:'dolly_circle',framing:'半身',zoom:3,retreat:true};
  const result=await app.startGroundDolly(intent.captureDescription,command,ground(),grounded?'ground':'hover',undefined,undefined,'turn_left',owner);
  assert.equal(result.confirmationRequired,true);assert.equal(app.groundDolly.snapshot().manualSelectionRequired,true);
  assert.equal(app.groundDolly.snapshot().subjectId,undefined);assert.equal(f.listener,undefined);
  assert.deepEqual(events,grounded?['takeoff','compose','prepare:dolly']:['compose','prepare:dolly']);
  await assert.rejects(app.confirmSubjectTask(),/点击|点选/);
  await app.reselectSubjectTaskTarget({subjectId:12,detectionAtMs:Date.now()-1,sessionGeneration:1,flightGeneration:1,decoderEpoch:2});
  assert.equal(app.groundDolly.snapshot().stage,'confirm');assert.equal(f.listener,undefined);
  await app.confirmSubjectTask();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(app.groundDolly.snapshot().stage,'waiting_event');assert.ok(f.listener);
  assert.equal(events.some(e=>e.shot),false);live(f);
  const wait=owner.wait;
  if(wait.client)wait.client.request=async()=>assert.fail('VLX report must execute without a second cloud model');
  await f.listener.onEvent(report());
  assert.equal(app.groundDolly.snapshot().stage,'waiting_event');
  assert.equal(events.some(e=>e.shot),false);
  boxes.pop(); // The other candidate has left the frame.
  await f.listener.onEvent(report());await new Promise(resolve=>setImmediate(resolve));
  await f.listener.onEvent(report());
  assert.deepEqual(events.filter(e=>e.shot).map(e=>e.shot),[{...command,subjectId:12}]);
  assert.equal(app.groundDolly.snapshot().stage,'shooting');
});

function nativeEventFixture() {
  const fixture = taskController(false);
  const { app, f, ground, flags, owner, boxes } = fixture;
  boxes.pop();
  // Exercise the real action dispatcher, capture start, release and readiness checks.
  // Only the aircraft, video/media I/O and the asynchronous completion of each leg are simulated.
  delete app.runCloseupSequence;
  app.closeupSequence = new CloseupSequence(() => {});
  app.closeupMedia = new CloseupMediaGroup();
  Object.assign(app.captureMedia, {
    async begin() {}, discard() {},
    async beginVideoSequence() { return 42; },
    isVideoSequenceCurrent: id => id === 42, canContinueVideoSequence: () => false,
    finishVideoSequence() {}, releaseVideoSequence() {},
  });
  app.waitForCloseupStep = async gate => assert.equal(gate(), true);
  app.waitForCloseupTarget = async gate => {
    assert.equal(gate(), true);
    return { ...ground(), frame: { currentSubjectId: flags.selected, candidates: boxes } };
  };
  app.waitForCloseupMedia = async () => ['dolly', 'circle'];
  app.presentCloseupVideos = () => {};
  const execute = app.executeSubjectPlan.bind(app);
  app.executeSubjectPlan = () => (f.execution = execute());
  fixture.begin = command => app.startGroundDolly(intent.captureDescription, command, ground(),
    'hover', undefined, undefined, 'turn_left', owner);
  fixture.selectAndObserve = async () => {
    await app.reselectSubjectTaskTarget({subjectId:12,detectionAtMs:Date.now()-1,
      sessionGeneration:1,flightGeneration:1,decoderEpoch:2});
    await app.confirmSubjectTask();
    assert.equal(app.groundDolly.snapshot().stage, 'waiting_event');
    live(f);
  };
  return fixture;
}

for (const [kind, command] of [
  ['dolly',{action:'dolly_zoom',framing:'半身',zoom:3,retreat:true}],
  ['circle',{action:'circle',radiusMeters:4}],
  ['follow',{action:'follow'}],
]) test('event native start preserves the original manual lock for '+kind, async t => {
  const { app, f, events, begin, selectAndObserve } = nativeEventFixture();
  t.after(() => app.cancelVisualCapture());
  await begin(command);
  assert.equal(app.groundDolly.snapshot().manualSelectionRequired, true);
  const beforeSelection = [...events];
  await selectAndObserve();
  assert.equal(f.starts.length, 0);
  await f.listener.onEvent(report());
  await f.execution;
  await f.listener.onEvent(report());
  assert.deepEqual(events, ['compose','prepare:'+kind,'select:12','start:'+kind]);
  assert.deepEqual(beforeSelection, ['compose','prepare:'+kind]);
  const reservation = f.preparations[0].reservation;
  assert.ok(reservation instanceof CancellationToken);
  if(kind==='circle') assert.equal(f.preparations[0].config.radiusMeters, 4);
  assert.deepEqual(f.starts, [{kind,target:12,reservation}]);
});

test('an ordinary subject shot still releases and reacquires without an event reservation', async () => {
  const { app, f, flags, ground, boxes, events } = nativeEventFixture();
  app.visualCaptureSession=undefined;
  flags.selected=12;
  const observation={...ground(),frame:{currentSubjectId:12,candidates:boxes}};
  await app.performAgentAction(observation,{action:'dolly_zoom',subjectId:12,framing:'半身',zoom:3,retreat:true});
  assert.deepEqual(events,['release','prepare:dolly','select:12','start:dolly']);
  assert.equal(f.preparations[0].reservation,undefined);
  assert.deepEqual(f.starts,[{kind:'dolly',target:12,reservation:undefined}]);
});

test('a previous hover lock is released before event selection and the confirmed lock is preserved', async t => {
  const { app, f, events, flags, boxes, begin, selectAndObserve } = nativeEventFixture();
  t.after(() => app.cancelVisualCapture());
  boxes.push(center(13));
  flags.selected=13;
  await begin({action:'circle',radiusMeters:4});
  assert.deepEqual(events,['compose','release','prepare:circle']);
  assert.equal(flags.selected,undefined);
  await selectAndObserve();
  boxes.pop();
  await f.listener.onEvent(report());
  await f.execution;
  assert.deepEqual(events,['compose','release','prepare:circle','select:12','start:circle']);
});

test('event closeup uses its preparation for dolly only; circle prepares and reacquires normally', async t => {
  const { app, f, events, begin, selectAndObserve } = nativeEventFixture();
  t.after(() => app.cancelVisualCapture());
  await begin({action:'dolly_zoom',recipe:'dolly_circle',framing:'半身',zoom:3,retreat:true});
  await selectAndObserve();
  assert.deepEqual(events, ['compose','prepare:dolly','select:12']);
  await f.listener.onEvent(report());
  await f.execution;
  assert.deepEqual(events, ['compose','prepare:dolly','select:12','start:dolly',
    'release','prepare:circle','select:12','start:circle']);
  assert.equal(f.preparations.length, 2);
  assert.ok(f.starts[0].reservation instanceof CancellationToken);
  assert.equal(f.starts[0].reservation, f.preparations[0].reservation);
  assert.equal(f.preparations[1].reservation, undefined);
  assert.equal(f.starts[1].reservation, undefined);
  assert.deepEqual(f.starts.map(s=>s.target), [12,12]);
});

test('event cannot enter the selector or observation when native preparation fails', async () => {
  const { app, f, begin } = nativeEventFixture();
  app.nativeTasks.prepareHover = async () => ({ok:false,error:{message:'相机参数未确认'}});
  await assert.rejects(begin({action:'circle',radiusMeters:4}), /相机参数未确认/);
  assert.equal(f.listener, undefined);
  assert.deepEqual(f.starts, []);
  assert.equal(app.groundDolly.snapshot().stage, 'failed');
});

test('event cancellation or a changed lock or reservation cannot initiate a native movement', async t => {
  for(const changed of ['cancelled','different lock after hit','superseded preparation']) await t.test(changed, async t => {
    const { app, f, flags, events, begin, selectAndObserve } = nativeEventFixture();
    t.after(() => app.cancelVisualCapture());
    await begin({action:'circle',radiusMeters:3});
    await selectAndObserve();
    const failed = assert.rejects(f.execution);
    if(changed==='cancelled') {
      app.cancelVisualCapture();
      assert.equal(f.prepared, undefined);
    } else if(changed==='different lock after hit') {
      const capture = app.captureAgentObservation;
      app.captureAgentObservation = async (...args) => {
        const observation = await capture(...args);
        flags.selected=13;
        return observation;
      };
    } else {
      f.prepared = {...f.prepared,reservation:new CancellationToken(1)};
    }
    await f.listener.onEvent(report());
    await failed;
    assert.deepEqual(f.starts, []);
    assert.deepEqual(events, ['compose','prepare:circle','select:12']);
    if(changed==='superseded preparation') assert.ok(f.prepared,'cancellation must preserve the replacement');
  });
});

test('Visual capture starts observing only from the confirmed plan, and rejects prerecorded input', async () => {
  const { app, f, owner } = controller();
  let started = 0;
  app.groundDolly = { confirm: async () => ({ message: '已确认' }), snapshot: () => ({ stage: 'plan' }) };
  app.executeSubjectPlan = async () => { started++; return { message: '等待' }; };
  await app.confirmSubjectTask();
  assert.equal(started, 1);

  const waiting = app.waitForVisualCapture(owner, plan, () => true);
  const displayedInstruction = app.visualCaptureStatus.observationInstruction;
  const rejected = assert.rejects(waiting, /本次无人机实时图传/);
  f.listener.onVideoInput(false);
  await rejected;
  assert.equal(displayedInstruction, intent.observationInstruction);
  assert.equal(f.instruction, displayedInstruction);
  assert.equal(app.visualCaptureStatus.phase, 'stopped');
  assert.equal(app.visualCaptureStatus.observationInstruction, undefined);
  assert.equal(f.stops, 1);
});

test('MOSS direct event capture uses the phone preview and waits for the MOSS reading cue', async t => {
  const { app, f, owner } = controller();
  app.mossDirect = true;
  owner.relay = undefined;
  owner.mossKey = 'test-runtime-key';
  const jpeg = new ArrayBuffer(8);
  const capturedAtMs = Date.now();
  app.captureVlmFrame = async (_deadline, minimum, _check, keepRaw, allowUnmarked, target, rawObservation) => {
    assert.ok(minimum >= capturedAtMs);
    assert.equal(keepRaw, false);
    assert.equal(allowUnmarked, true);
    assert.equal(target, undefined);
    assert.equal(rawObservation, true);
    return { jpeg, capturedAtMs };
  };
  app.vlxFlow.start = async () => assert.fail('MOSS direct must not open the PC relay');
  let stopCount = 0;
  let captureFrame;
  app.mossObservation = {
    snapshot: () => ({ phase: 'idle', sentFrames: f.sentFrames }),
    start: async (key, instruction, capture, listener) => {
      assert.equal(key, owner.mossKey);
      assert.equal(instruction, intent.observationInstruction);
      captureFrame = capture;
      f.listener = listener;
    },
    stop: () => { stopCount++; }
  };

  const waiting = app.waitForVisualCapture(owner, plan, () => true);
  waiting.catch(() => {});
  t.after(() => app.cancelVisualCapture());
  assert.deepEqual(await captureFrame(), { bytes: jpeg, capturedAtMs });
  live(f);
  assert.doesNotMatch(app.visualCaptureStatus.message, /请做动作/);
  f.listener.onCloudReadState('reading');
  assert.match(app.visualCaptureStatus.message, /^MOSS 已开始观察，请做动作/);
  f.subject.trackingAt = Date.now();
  f.listener.onEvent(report());
  await waiting;
  assert.equal(stopCount, 1);
  assert.equal(f.stops, 0);
});

test('Visual capture keeps conditional gesture descriptions on the event route for later local candidate selection', async () => {
  const { app } = controller();
  app.visualCaptureSession = undefined;
  let routed;
  app.prepareVisualCapture = async description => { routed=description;return {confirmationRequired:true}; };
  const text='当我挥手时，给我指的那个人拍特写';
  assert.equal((await app.runCloudVoiceRequest(text, {})).confirmationRequired,true);
  assert.equal(routed,text);
});

test('Visual capture accepts the exact fresh VLX hit locally and triggers only once for the locked subject', async (t) => {
  const { app, f, owner } = controller();
  const waiting = app.waitForVisualCapture(owner, plan, () => true);
  waiting.catch(() => {});
  t.after(() => app.cancelVisualCapture());
  live(f);
  const wait = owner.wait;
  let requests = 0;
  wait.client = { close: () => {}, request: async (observation) => {
    requests++;
    assert.fail('VLX事件不再请求第二个模型复核');
  } };
  f.subject.overlay = [center(13)];
  await f.listener.onEvent(report());
  assert.equal(app.visualCaptureStatus.phase, 'waiting');
  f.subject.overlay = [center(12)];
  await f.listener.onEvent({ ...report(), receivedAtMs: Date.now() - 9000 });
  assert.equal(app.visualCaptureStatus.phase, 'waiting');
  assert.equal(requests, 0);
  await f.listener.onEvent(report());
  await f.listener.onEvent(report());
  assert.equal(requests, 0);
  assert.equal(app.visualCaptureStatus.phase, 'triggered');
  assert.equal(app.visualCaptureStatus.observationInstruction, undefined);
  await waiting;
  await f.listener.onEvent(report());
  assert.equal(requests, 0);
  assert.equal(f.stops, 1);
  assert.equal(app.visualCaptureStatus.phase, 'triggered');
});

test('Visual capture ignores ellipses, negation, extra text, legacy located reports and invalid event envelopes', async (t) => {
  const { app, f, owner } = controller();
  app.groundDolly = { cancel() {} };
  const waiting = app.waitForVisualCapture(owner, plan, () => true);
  waiting.catch(() => {}); t.after(() => app.cancelVisualCapture()); live(f);
  owner.wait.client = { close() {}, request: async () => assert.fail('无效事件不可触发云端复核') };
  for (const invalid of [report('…'),report('...'),report('事件未发生，开始运镜'),report('未检测到：' + hit),
    report(hit + '，画面中有人挥手'),report('画面中央的人报告：' + hit),report(hit + '……'),
    report('事件命中：画面中央｜右手来回挥动两次'),report('画面中央的人右手来回挥动两次'),
    report('事件线索：画面中央｜挥手'),report('事件命中：位置不明｜挥手'),
    report('事件命中：画面中央｜'),report('事件命中：画面中央｜可能挥手'),
    {...report(),type:'status'},{...report(),receivedAtMs:Date.now()+1000},
    {...report(),receivedAtMs:Date.now()-9000}]) {
    await f.listener.onEvent(invalid);
    assert.equal(app.visualCaptureSession, owner, JSON.stringify(invalid));
  }
  assert.equal(f.stops, 0);
});

test('Visual capture waits for a single unambiguous locked person before honoring a location-free hit', async (t) => {
  const { app, f, owner } = controller();
  const waiting = app.waitForVisualCapture(owner, plan, () => true);
  waiting.catch(() => {}); t.after(() => app.cancelVisualCapture()); live(f);
  const single = () => ({ tracking: true, selectedIdCandidate: 12, trackingAt: Date.now(),
    overlay: [center(12)], candidates: [center(12)], detectionAt: Date.now() });
  for (const [name, changes] of [
    ['tracking lost', { tracking: false }],
    ['different selected id', { selectedIdCandidate: 13 }],
    ['missing tracking box', { overlay: [] }],
    ['two tracked boxes', { overlay: [center(12), center(13)] }],
    ['malformed tracking box', { overlay: [{ ...center(12), width: 0 }] }],
    ['separate second person', { candidates: [center(12), { ...center(13), left: 0.02 }] }],
    ['overlapping second person', { candidates: [center(12), center(13)] }],
    ['duplicate candidate id', { candidates: [center(12), center(12)] }],
    ['stale active candidate scan', { detectionAt: Date.now() - 501 }],
  ]) {
    f.subject = { ...single(), ...changes };
    await f.listener.onEvent(report());
    assert.equal(app.visualCaptureStatus.phase, 'waiting', name);
    assert.equal(f.stops, 0, name);
  }
  f.subject = single();
  await f.listener.onEvent(report());
  assert.equal(app.visualCaptureStatus.phase, 'triggered');
  await waiting;
});

test('Visual capture keeps local state, tracking freshness and uploaded-frame guards before accepting an alert', async (t) => {
  const { app, f, owner } = controller(); let current = true, safe = true;
  app.groundDolly = { cancel() {} };
  app.ensureDollyHoverReady = () => { if (!safe) throw Error('飞行状态已变化'); };
  const waiting = app.waitForVisualCapture(owner, plan, () => current);
  waiting.catch(() => {}); t.after(() => app.cancelVisualCapture()); live(f);
  owner.wait.client = { close() {}, request: async () => assert.fail('状态守门不得转云端') };
  for (const change of ['frames','tracking','flight','current']) {
    f.sentFrames = change === 'frames' ? 0 : 2;
    f.subject.trackingAt = Date.now() - (change === 'tracking' ? 501 : 0);
    safe = change !== 'flight'; current = change !== 'current';
    await f.listener.onEvent({...report(),type:'alert'});
    assert.equal(app.visualCaptureSession, owner, change);
  }
  current = safe = true; f.subject.trackingAt = Date.now();
  await f.listener.onEvent({...report(),type:'alert'});
  assert.equal(app.visualCaptureStatus.phase, 'triggered'); await waiting;
});

test('Visual capture discards a late matching event after cancellation', async () => {
  const { app, f, owner } = controller();
  app.groundDolly = { cancel() {} };
  const waiting = app.waitForVisualCapture(owner, plan, () => true);
  const rejected = assert.rejects(waiting, /已取消/);
  live(f);
  const wait = owner.wait;
  wait.client = { close() {}, request: async () => assert.fail('取消后不可复核事件') };
  app.cancelVisualCapture();
  await f.listener.onEvent(report());
  await rejected;
  assert.equal(app.visualCaptureStatus.phase, 'stopped');
});

test('Visual capture accepts the exact scene hit with multiple candidates while the shot subject is tracked', async (t) => {
  const { app, f, owner } = controller();
  owner.intent = { ...intent, actor: 'scene', condition: '灯亮起',
    observationInstruction: '当画面中的灯亮起时，只回复“事件已发生，开始运镜”。' };
  const waiting = app.waitForVisualCapture(owner, plan, () => true);
  waiting.catch(() => {}); t.after(() => app.cancelVisualCapture());
  live(f);
  owner.wait.client = { close() {}, request: async () => assert.fail('场景事件不再云端核验') };
  assert.equal(f.instruction, owner.intent.observationInstruction);
  assert.equal(f.instruction, app.visualCaptureStatus.observationInstruction);
  f.subject.candidates = [center(12), center(13)];
  f.subject.detectionAt = Date.now();
  await f.listener.onEvent(report());
  assert.equal(app.visualCaptureStatus.phase, 'triggered');
  await waiting;
  assert.equal(f.stops, 1);
});

test('Visual capture waits for live video and ignores recovery reports until a new post-recovery event', async (t) => {
  const { app, f, owner } = controller();
  app.groundDolly = { cancel() {} };
  const waiting = app.waitForVisualCapture(owner, plan, () => true);
  waiting.catch(() => {});
  t.after(() => app.cancelVisualCapture());
  let checks = 0;
  owner.wait.client = { close() {}, cancelPending() {}, request: async () => {
    checks++;
    assert.fail('恢复前后都不可请求二次模型');
  } };

  f.listener.onVideoInput(true);
  assert.match(app.visualCaptureStatus.message, /准备.*中转画面/);
  await f.listener.onEvent(report());
  assert.equal(checks, 0);
  f.listener.onVideoState('live');
  assert.match(app.visualCaptureStatus.message, /等待云端取流/);
  f.listener.onCloudReadState('reading');
  assert.match(app.visualCaptureStatus.message, /云端已开始取流.*请做动作/);
  f.listener.onCloudReadState('waiting');
  assert.match(app.visualCaptureStatus.message, /等待云端重新取流/);
  f.listener.onCloudReadState('reading');
  f.listener.onVideoState('recovering');
  assert.match(app.visualCaptureStatus.message, /正在恢复中转画面/);
  assert.equal(app.visualCaptureStatus.observationInstruction, intent.observationInstruction);
  const duringRecovery = report();
  await f.listener.onEvent(report());
  assert.equal(checks, 0);
  await new Promise(resolve => setTimeout(resolve, 2));
  f.listener.onVideoState('live');
  await f.listener.onEvent(duringRecovery);
  assert.equal(app.visualCaptureSession, owner, 'pre-loss result cannot start a flight after recovery');
  assert.match(app.visualCaptureStatus.message, /云端已开始取流.*请做动作/);
  await f.listener.onEvent(report());
  assert.equal(app.visualCaptureStatus.phase, 'triggered');
  await waiting;
  assert.equal(checks, 0);
  assert.equal(app.visualCaptureStatus.phase, 'triggered');
  assert.equal(f.stops, 1);
});

test('Visual capture reports the relay timeout as the reason for stopping instead of waiting for action', async () => {
  const { app, f, owner } = controller();
  const waiting = app.waitForVisualCapture(owner, plan, () => true);
  const stopped = assert.rejects(waiting, /中转断流，本轮已结束/);
  live(f);
  f.listener.onVideoState('recovering');
  f.listener.onClosed('中转断流，本轮已结束');
  await stopped;
  assert.equal(app.visualCaptureStatus.phase, 'stopped');
  assert.equal(app.visualCaptureStatus.message, '中转断流，本轮已结束');
});

test('Visual capture pairs the confirmed tracked rectangle even when scan candidates are retired', () => {
  const confirmed = { tracking: true, trackingAt: 1950, candidates: [], overlay: [{ id: 12 }] };
  const other = { tracking: true, trackingAt: 2000, candidates: [], overlay: [{ id: 13 }] };
  assert.equal(closestFrameSubjects(2000, confirmed, other, 12), confirmed);
  assert.equal(closestFrameSubjects(2200, confirmed, other, 12), undefined);
  assert.equal(closestFrameSubjects(2000, confirmed, other), undefined);
});
