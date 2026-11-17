const {test}=require('node:test');
const assert=require('node:assert/strict');
const {AppController}=require('../entry/src/main/ets/core/domain/AppController.ets');
const {SubjectTaskWorkflow}=require('../entry/src/main/ets/core/domain/SubjectTaskWorkflow.ets');
const {CancellationToken}=require('../entry/src/main/ets/core/domain/OperationResult.ets');

function deferred(){let resolve;const promise=new Promise(done=>{resolve=done;});return {promise,resolve};}
async function fixture(intent={action:'dolly_zoom',recipe:'dolly_circle',zoom:3,framing:'半身',retreat:true}){
  const c=Object.create(AppController.prototype),sent=[],shots=[],logs=[];
  let now=Date.now();
  const boxes=[{id:7,left:.1,top:.1,width:.2,height:.5},{id:9,left:.6,top:.1,width:.2,height:.5}];
  const subject={detectionAt:now,trackingAt:now,tracking:true,selectedIdCandidate:7,candidates:boxes,overlay:[boxes[0]],scanStateRaw:1};
  const state={generation:1,phase:'ready',sessionHex:'0x0007',deviceVerified:true,downlinkAgeMs:0,videoAgeMs:0,
    telemetry:{subject,flightAgeMs:0,flight:{observedAtMs:now,modeRaw:26,airborne:true,motorsOn:true},
      taskAgeMs:0,task:{observedAtMs:now,phaseRaw:0,modeRaw:0},cameraAgeMs:0,
      camera:{observedAtMs:now,recordingCandidate:false,recordStateRaw:0}}};
  const flight={generation:1,takeoffSent:true,takeoffAcknowledged:true,movementActive:false,landRequested:false,landSent:false,nativeTaskMayFly:false};
  const preview={state:'live',stats:{width:1280,height:720,running:true,waitingForKey:false,recoveryPaused:false,lastRenderedAgeMs:0,decoderEpoch:3}};
  Object.assign(c,{agentGeneration:5,selectedSubjectId:7,busyValue:false,activeOperations:0,hoverScanAttempted:true,
    session:{snapshot:()=>state,sessionId:()=>7,isReliableLinkFresh:()=>true,
      requestNative:async(receiver,set,id,payload)=>{
        sent.push({receiver,set,id,payload:[...payload]});
        assert.equal(id,0xba);assert.deepEqual([...payload],[1,5,9]);
        subject.selectedIdCandidate=9;subject.trackingAt=Date.now();subject.detectionAt=Date.now();
        subject.overlay=[boxes[1]];return new Uint8Array([0]);
      }},
    flight:{snapshot:()=>flight,newCancellationToken:()=>new CancellationToken(1)},
    camera:{snapshot:()=>({operationActive:false,recordingRequested:false})},
    nativeTasks:{snapshot:()=>({busy:false,activeOrUnknown:false}),activeOrUnknown:()=>false},
    closeupSequence:{snapshot:()=>({active:false})},video:{snapshot:()=>preview},
    interruptSubjectSearchForControl:async()=>{},emit(){},log:line=>logs.push(line),
    cloudVlm:{request(){throw Error('manual choice must not invoke a model');}},
    captureAgentObservation(){throw Error('manual choice must not read reference photos or encode a VLM frame');}
  });
  const flow=new SubjectTaskWorkflow(()=>{},()=>now);c.groundDolly=flow;
  const port={isCurrent:()=>state.generation===1&&state.phase==='ready'&&flight.generation===1&&c.agentGeneration===5&&!flight.landRequested&&!flight.landSent,
    takeoff:async()=>{throw Error('manual replacement must not take off');},waitForCandidates:async()=>{},
    select:async()=>({action:'select_subject',subjectId:7}),shoot:async cmd=>{shots.push(cmd);return {message:'已启动'};}};
  await flow.start('白衣服的人',intent,port,'hover');
  const pick={subjectId:9,detectionAtMs:subject.detectionAt,sessionGeneration:1,flightGeneration:1,decoderEpoch:3};
  return {c,flow,state,flight,preview,subject,boxes,pick,sent,shots,logs,advance:ms=>{now+=ms;}};
}

test('manual subject controller switches the real lock and pending ID without starting the frozen task',async()=>{
  const f=await fixture();assert.equal(typeof f.c.reselectSubjectTaskTarget,'function');
  const outcome=await f.c.reselectSubjectTaskTarget(f.pick);
  assert.equal(outcome.subjectId,9);assert.equal(f.c.selectedSubjectId,9);
  assert.equal(f.flow.snapshot().stage,'confirm');assert.equal(f.flow.snapshot().subjectId,9);
  assert.deepEqual(f.flow.snapshot().plan,{action:'dolly_zoom',subjectId:9,recipe:'dolly_circle',zoom:3,framing:'半身',retreat:true});
  assert.deepEqual(f.shots,[]);assert.equal(f.sent.length,1);
  await f.c.confirmSubjectTask();assert.equal(f.flow.snapshot().stage,'plan');assert.deepEqual(f.shots,[]);
  await f.c.executeSubjectPlan();assert.equal(f.shots.length,1);assert.equal(f.shots[0].subjectId,9);
});

test('manual subject controller rejects stale displayed context, stale candidates and unsafe states before sending',async()=>{
  for(const mutate of [f=>f.pick.sessionGeneration=2,f=>f.pick.flightGeneration=2,f=>f.pick.decoderEpoch=2,
    f=>f.pick.detectionAtMs=Date.now()-501,f=>f.pick.detectionAtMs=Date.now()+1000,
    f=>f.subject.detectionAt=Date.now()-501,f=>f.subject.candidates=[f.boxes[0]],
    f=>f.preview.state='stale',f=>f.preview.stats.lastRenderedAgeMs=1001,
    f=>f.preview.stats.waitingForKey=true,f=>f.preview.stats.recoveryPaused=true,
    f=>f.flight.landRequested=true,f=>f.c.busyValue=true,f=>f.state.phase='disconnected',
    f=>f.flight.movementActive=true,f=>f.pick.subjectId=256]){
    const f=await fixture();mutate(f);
    await assert.rejects(f.c.reselectSubjectTaskTarget(f.pick));assert.deepEqual(f.sent,[]);assert.deepEqual(f.shots,[]);
  }
});

test('manual subject controller propagates a rejected aircraft selection and keeps the pending task retryable',async()=>{
  const f=await fixture();f.c.session.requestNative=async()=>new Uint8Array([1]);
  await assert.rejects(f.c.reselectSubjectTaskTarget(f.pick),/未确认|失败/);
  assert.equal(f.flow.snapshot().stage,'confirm');assert.equal(f.flow.snapshot().subjectId,7);assert.deepEqual(f.shots,[]);
});

test('manual subject controller blocks confirmation and duplicate taps while waiting for the aircraft',async()=>{
  const f=await fixture(),wait=deferred();f.c.session.requestNative=()=>wait.promise;
  const pending=f.c.reselectSubjectTaskTarget(f.pick);await Promise.resolve();await Promise.resolve();
  assert.equal(f.flow.snapshot().stage,'reselecting');
  await assert.rejects(f.c.confirmSubjectTask());await assert.rejects(f.c.reselectSubjectTaskTarget(f.pick));
  f.flow.cancel();wait.resolve(new Uint8Array([0]));await assert.rejects(pending);assert.deepEqual(f.shots,[]);
});

test('manual subject controller cannot overwrite a later selection after cancel, reconnection, landing or expiry',async()=>{
  for(const invalidate of [f=>f.flow.cancel(),f=>f.state.generation++,f=>f.flight.generation++,
    f=>f.flight.landRequested=true,f=>f.c.agentGeneration++,f=>f.preview.stats.decoderEpoch++,f=>f.advance(30000)]){
    const f=await fixture(),wait=deferred();f.c.session.requestNative=()=>wait.promise;
    const pending=f.c.reselectSubjectTaskTarget(f.pick);await Promise.resolve();await Promise.resolve();
    invalidate(f);f.c.selectedSubjectId=42;wait.resolve(new Uint8Array([0]));
    await assert.rejects(pending);assert.equal(f.c.selectedSubjectId,42);assert.deepEqual(f.shots,[]);
    assert.notEqual(f.flow.snapshot().subjectId,9);
  }
});

test('manual subject controller uses fresh current tracking evidence rather than an ACK alone',async()=>{
  const f=await fixture();
  f.c.session.requestNative=async()=>{f.subject.candidates=[f.boxes[0]];return new Uint8Array([0]);};
  await assert.rejects(f.c.reselectSubjectTaskTarget(f.pick));
  assert.equal(f.flow.snapshot().subjectId,7);assert.notEqual(f.c.selectedSubjectId,9);assert.deepEqual(f.shots,[]);
});
