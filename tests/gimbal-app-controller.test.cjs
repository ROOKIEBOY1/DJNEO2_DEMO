const {test}=require('node:test');
const assert=require('node:assert/strict');
const {AppController}=require('../entry/src/main/ets/core/domain/AppController.ets');

function rig(){
  const c=Object.create(AppController.prototype),sent=[],logs=[],now=Date.now();
  const state={generation:1,phase:'ready',sessionHex:'0x0007',deviceVerified:true,controlDownlinkAgeMs:0,lastError:'',
    telemetry:{flightAgeMs:0,flight:{observedAtMs:now,motorsOn:false,airborne:false},
      taskAgeMs:0,task:{observedAtMs:now,phaseRaw:0,modeRaw:0},
      gimbalAgeMs:0,gimbal:{observedAtMs:now,pitchRaw:0}}};
  const task={busy:false,prepared:false,activeOrUnknown:false};
  const flightState={generation:1,movementActive:false,takeoffSent:false};
  Object.assign(c,{session:{snapshot:()=>state,gimbalPendingPackets:()=>0,sendGimbalSpeed:async raw=>sent.push(raw)},
    flight:{snapshot:()=>flightState,centerSticks(){throw Error('must not center aircraft');},
      land(){throw Error('must not land aircraft');}},
    nativeTasks:{snapshot:()=>task,stop(){throw Error('must not stop aircraft task');}},
    camera:{snapshot:()=>({operationActive:false})},busyValue:false,defaultMovementSeconds:.5,keyframeClock:()=>Date.now(),
    log:message=>logs.push(message),emit(){}});
  return {c,sent,state,task,logs,flightState};
}

test('App gimbal entry sends only gimbal speed, release sends zero without flight or task control',()=>{
  const f=rig();assert.equal(typeof f.c.pulseGimbal,'function');
  f.c.pulseGimbal('up');assert.deepEqual(f.sent,[100]);
  f.c.stopGimbal('松手');assert.deepEqual(f.sent,[100,0]);
  f.c.gimbalControl.retire();
});

test('App gimbal is independent of task activity, airborne state and stale flight/task telemetry',()=>{
  for(const mutate of [f=>f.c.busyValue=true,f=>f.c.pendingAgentAction={},
    f=>f.task.prepared=true,f=>f.task.activeOrUnknown=true,f=>f.task.busy=true,
    f=>f.state.telemetry.flight.airborne=true,f=>f.state.telemetry.flight.motorsOn=true,
    f=>f.state.telemetry.flightAgeMs=1001,f=>f.state.telemetry.taskAgeMs=1001,
    f=>f.state.telemetry.task.observedAtMs=Date.now()+10000,
    f=>f.state.telemetry.flight.observedAtMs=Date.now()+10000]){
    const f=rig();mutate(f);f.c.pulseGimbal('down');assert.deepEqual(f.sent,[-100]);
    f.c.stopGimbal('松手');f.c.gimbalControl.retire();
  }
});

test('App gimbal still blocks stale/future control and pose or a changing connection',()=>{
  for(const mutate of [f=>f.c.connectionAttempt=Promise.resolve(),
    f=>f.state.telemetry.gimbal.observedAtMs=Date.now()+10000,
    f=>f.state.telemetry.gimbal.observedAtMs=Date.now()-501,
    f=>f.state.controlDownlinkAgeMs=-1,f=>f.state.lastError='error']){
    const f=rig();mutate(f);f.c.pulseGimbal('down');assert.deepEqual(f.sent,[]);
    f.c.gimbalControl?.retire();
  }
});

test('App session replacement retires an old pulse without sending into the new aircraft',()=>{
  const f=rig();f.c.pulseGimbal('down');assert.deepEqual(f.sent,[-100]);
  f.state.generation++;f.state.sessionHex='0x0008';
  f.c.gimbalControl.observe();f.c.stopGimbal('离页');assert.deepEqual(f.sent,[-100]);
  assert.equal(f.c.gimbalControl.snapshot().active,false);f.c.gimbalControl.retire();
});

test('a flight cycle reset and takeoff preserve the independent gimbal owner in the same session',async()=>{
  const f=rig();f.flightState.takeoffSent=true;
  f.c.flight.prepareGroundedCycle=()=>{f.flightState.generation++;return {ok:true,data:true};};
  f.c.flight.newCancellationToken=()=>({});
  f.c.flight.takeoff=async()=>({ok:true,data:'takeoff'});
  f.c.nativeTasks.resetAfterGroundedCycle=()=>{};
  f.c.camera.resetAfterGroundedCycle=()=>{};
  f.c.session.clearSubjectObservation=()=>{};
  f.c.interruptSubjectSearchForControl=async()=>{};
  f.c.activeOperations=0;f.c.recordResult=()=>{};
  f.c.pulseGimbal('up');await f.c.takeoffConfirmed();
  assert.deepEqual(f.sent,[100]);assert.equal(f.c.gimbalControl.snapshot().state,'moving');
  f.c.gimbalControl.retire();
});

test('a flight cycle generation reset cannot unlock an unconfirmed gimbal pulse in the same session',()=>{
  const f=rig();f.c.pulseGimbal('up');f.c.stopGimbal('松手');
  f.c.session.gimbalPendingPackets=()=>1;
  f.flightState.generation++;f.c.pulseGimbal('down');
  assert.deepEqual(f.sent,[100,0]);f.c.gimbalControl.retire();
});

function agentRig(){
  const f=rig(),events=[];
  Object.assign(f.c,{agentGeneration:0,latestAgentRequestId:'gimbal-1',acceptedAgentRequestId:'',
    agentFeedback:'',busyValue:true,activeOperations:1,video:{snapshot:()=>({state:'stopped'})},
    groundDolly:{snapshot:()=>({active:true,stage:'shooting'}),cancel(){events.push('task-cancel');}},
    closeupSequence:{snapshot:()=>({active:true}),cancel(){events.push('closeup-cancel');}},
    cloudVlm:{cancelPending(){events.push('cloud-cancel');}}});
  f.c.nativeTasks.cancel=()=>events.push('native-cancel');
  f.c.session.sessionId=()=>7;f.c.session.isReliableLinkFresh=()=>true;
  f.c.gimbalService=()=>({run:async(direction,seconds)=>events.push(['gimbal',direction,seconds]),
    snapshot:()=>({active:false,available:true}),stop:reason=>events.push(['gimbal-stop',reason])});
  const observation={requestId:'gimbal-1',sessionId:7,flightGeneration:1,controlGeneration:0,
    requestedAtMs:Date.now(),context:{airborne:true,flightStateFresh:true}};
  return {...f,events,observation};
}

test('VLM gimbal action executes while flight task is busy without changing its busy owner or canceling native work',async()=>{
  const f=agentRig();f.task.activeOrUnknown=true;
  const outcome=await f.c.acceptAgentResponse(f.observation,{version:2,requestId:'gimbal-1',
    command:{action:'gimbal',direction:'up',seconds:2}});
  assert.deepEqual(f.events,[['gimbal','up',2]]);assert.match(outcome.message,/云台.*2/);
  assert.equal(f.c.busyValue,true);assert.equal(f.c.activeOperations,1);
  assert.equal(outcome.confirmationRequired,undefined);
});

test('cloud gimbal classification preserves an existing automatic search and native workflow',async()=>{
  const f=agentRig();f.c.subjectSearch={snapshot:()=>({active:true})};
  f.c.interruptSubjectSearchForControl=async()=>f.events.push('search-stop');
  f.c.captureAgentObservation=async()=>f.observation;
  f.c.initializeCloudVlm=async()=>{};
  f.c.controlIntentVlm={request:async()=>({version:2,requestId:'gimbal-1',command:{action:'gimbal',direction:'down',seconds:.5}})};
  f.c.requestCloudAgentAction=AppController.prototype.requestCloudAgentAction;
  await f.c.runCloudVoiceRequest('把视角压低一点');
  assert.deepEqual(f.events,[['gimbal','down',.5]]);
});

test('real read-only classification preserves a busy search request and pending confirmation owner',async()=>{
  const f=agentRig();const pending={label:'previous flight confirmation'};
  Object.assign(f.c,{latestAgentRequestId:'search-1',acceptedAgentRequestId:'search-0',pendingAgentAction:pending,
    agentRequestSequence:0,nativeConfig:{radiusMeters:2,framing:'半身',zoom:2,retreat:true},
    initializeCloudVlm:async()=>{},subjectSearch:{snapshot:()=>({active:true})},
    cloudVlm:{busy:true,request(){throw Error('shared client is already busy');},cancelPending(){throw Error('must preserve search');}},
    controlIntentVlm:{async request(observation,description,isCurrent){
      assert.equal(f.c.latestAgentRequestId,'search-1');assert.equal(f.c.pendingAgentAction,pending);
      assert.equal(isCurrent(),true);assert.equal(observation.frame,undefined);
      return {version:2,requestId:observation.requestId,command:{action:'gimbal',direction:'down',seconds:1}};}}});
  const outcome=await f.c.runCloudVoiceRequest('请把视角压低一秒');
  assert.match(outcome.message,/云台/);assert.equal(f.c.latestAgentRequestId,'search-1');
  assert.equal(f.c.acceptedAgentRequestId,'search-0');assert.equal(f.c.pendingAgentAction,pending);
  assert.deepEqual(f.events,[['gimbal','down',1]]);
});

test('canceling only an asynchronous gimbal action never cancels the native task or resets agent generation',()=>{
  const f=agentRig();f.c.gimbalActionOwner=1;
  f.c.gimbalControl={stop:reason=>f.events.push(['gimbal-stop',reason]),snapshot:()=>({active:false})};
  f.c.cancelAgentAction();assert.deepEqual(f.events,[['gimbal-stop','取消云台动作']]);
  assert.equal(f.c.agentGeneration,0);
});

test('local gimbal stop and motion use the dedicated action while a task is busy',async()=>{
  const f=agentRig();f.c.gimbalControl={stop:reason=>f.events.push(['gimbal-stop',reason]),snapshot:()=>({active:false})};
  const outcome=await f.c.executeLocalFlightVoice('云台向上两秒');
  assert.match(outcome.message,/云台/);assert.deepEqual(f.events,[['gimbal','up',2]]);
  await f.c.executeLocalFlightVoice('停止云台');assert.equal(f.events.length,2);
  assert.equal(f.events[1][0],'gimbal-stop');
});

test('an explicit flight-control interruption can cancel automatic search while a gimbal action is also active',async()=>{
  const f=agentRig();let active=true;
  f.c.gimbalActionOwner=1;
  f.c.gimbalControl={stop:reason=>f.events.push(['gimbal-stop',reason]),snapshot:()=>({active:true})};
  f.c.subjectSearch={snapshot:()=>({active}),cancel(){active=false;f.events.push('search-cancel');}};
  f.c.interruptSubjectSearchForControl=AppController.prototype.interruptSubjectSearchForControl;
  await f.c.interruptSubjectSearchForControl();
  assert.equal(active,false);assert.ok(f.events.includes('search-cancel'));
  assert.ok(f.events.some(event=>Array.isArray(event)&&event[0]==='gimbal-stop'));
});

test('canceling an independent cloud intent prevents its later execution and preserves the existing native task',()=>{
  const f=agentRig();f.c.controlIntentOwner='independent-1';
  f.c.controlIntentVlm={cancelPending:()=>f.events.push('intent-cancel')};
  f.c.cancelAgentAction();assert.equal(f.c.controlIntentOwner,undefined);
  assert.equal(f.c.agentGeneration,0);assert.deepEqual(f.events,['intent-cancel']);
});
