const {test}=require('node:test');
const assert=require('node:assert/strict');
const {AppController}=require('../entry/src/main/ets/core/domain/AppController.ets');
const {SubjectTaskWorkflow}=require('../entry/src/main/ets/core/domain/SubjectTaskWorkflow.ets');
const {CancellationToken}=require('../entry/src/main/ets/core/domain/OperationResult.ets');

async function replay(options,body){
  let now=100000,next=1,scheduled,active=true;
  const timers=new Map(),original={now:Date.now,timeout:global.setTimeout,clear:global.clearTimeout};
  const c=Object.create(AppController.prototype),sent=[],logs=[],boxes=[
    {id:7,left:.1,top:.1,width:.2,height:.5},{id:9,left:.6,top:.1,width:.2,height:.5}];
  let releasedAt,scanAt,invalidated=false,confirmationOffset=0;
  const subject={detectionAt:now,candidateCount:1,trackingAt:now,tracking:true,selectedIdCandidate:7,
    candidates:[boxes[0]],overlay:[boxes[0]],scanStateRaw:2,scanObservedAt:now};
  const state={generation:1,phase:'ready',sessionHex:'0x0007',deviceVerified:true,downlinkAgeMs:0,videoAgeMs:0,
    telemetry:{subject,flightAgeMs:0,flight:{observedAtMs:now,modeRaw:26,airborne:true,motorsOn:true},
      taskAgeMs:0,task:{observedAtMs:now,phaseRaw:0,modeRaw:0},cameraAgeMs:0,
      camera:{observedAtMs:now,recordingCandidate:false}}};
  const flight={generation:1,takeoffSent:true,takeoffAcknowledged:true,movementActive:false,
    landRequested:false,landSent:false,nativeTaskMayFly:false};
  const stats={width:1280,height:720,running:true,waitingForKey:false,recoveryPaused:false,
    lastRenderedAgeMs:0,decoderEpoch:3,renderedFrames:1};
  const advance=()=>{
    state.telemetry.flight.observedAtMs=now;state.telemetry.task.observedAtMs=now;
    state.telemetry.camera.observedAtMs=now;stats.renderedFrames++;
    if(releasedAt!==undefined&&now>=releasedAt&&!options.neverRelease){
      state.telemetry.flight.modeRaw=6;subject.tracking=false;subject.overlay=[];
      if(!options.needsScan)scanAt??=releasedAt;
    }
    if(scanAt!==undefined&&now>=scanAt){
      subject.scanStateRaw=1;subject.scanObservedAt=now;
      if(!options.neverFresh){subject.detectionAt=now;subject.candidates=boxes;subject.candidateCount=boxes.length;}
    }
    if(!invalidated&&options.invalidate&&releasedAt!==undefined&&now>=releasedAt-100){
      invalidated=true;options.invalidate({c,state,flight,stats});
    }
  };
  const schedule=()=>{if(scheduled===undefined)scheduled=setImmediate(()=>{
    scheduled=undefined;if(!active||!timers.size)return;
    const [id,timer]=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];timers.delete(id);
    now=timer.at;advance();timer.callback();if(timers.size)schedule();
  });};
  Date.now=()=>now;
  global.setTimeout=(callback,delay)=>{const id=next++;timers.set(id,{at:now+delay,callback});schedule();return id;};
  global.clearTimeout=id=>timers.delete(id);
  Object.assign(c,{agentGeneration:5,selectedSubjectId:7,busyValue:false,activeOperations:0,hoverScanAttempted:true,
    session:{snapshot:()=>state,sessionId:()=>7,isReliableLinkFresh:()=>true,
      requestNative:async(receiver,set,id,payload)=>{
        sent.push({at:now,receiver,set,id,payload:[...payload]});
        if(set===0x0a&&id===0xba&&payload[1]===3){releasedAt=now+250;return Uint8Array.of(0);}
        if(set===0x23&&id===0x15){scanAt=now+100;return Uint8Array.of(0);}
        if(options.allowReselect&&set===0x0a&&id===0xba&&payload[1]===5&&payload[2]===9){
          subject.tracking=true;subject.selectedIdCandidate=9;subject.trackingAt=now;subject.detectionAt=now;
          subject.overlay=[boxes[1]];state.telemetry.flight.modeRaw=26;return Uint8Array.of(0);
        }
        throw Error('refresh may only cancel selection or restore idle scanning');
      }},flight:{snapshot:()=>flight,newCancellationToken:()=>new CancellationToken(1)},
    camera:{snapshot:()=>({operationActive:false,recordingRequested:false})},
    nativeTasks:{snapshot:()=>({busy:false}),activeOrUnknown:()=>false},
    video:{snapshot:()=>({state:'live',stats})},interruptSubjectSearchForControl:async()=>{},
    emit(){},log:message=>logs.push(message),
    captureAgentObservation(){throw Error('manual refresh must not capture or invoke a model');}});
  const flow=new SubjectTaskWorkflow(()=>{},()=>now+confirmationOffset);c.groundDolly=flow;
  try{
    await flow.start('白衣服的人',{action:'dolly_zoom',recipe:'dolly_circle',zoom:3},
      {isCurrent:()=>state.generation===1&&flight.generation===1&&c.agentGeneration===5&&!flight.landRequested,
        takeoff:async()=>assert.fail('takeoff'),waitForCandidates:async()=>{},
        select:async()=>({action:'select_subject',subjectId:7}),shoot:async()=>assert.fail('shoot')},'hover');
    confirmationOffset=options.confirmationAgeMs??0;
    const context={detectionAtMs:now,sessionGeneration:1,flightGeneration:1,decoderEpoch:3};
    await body({c,flow,state,flight,stats,subject,sent,logs,context,now:()=>now});
  }finally{active=false;if(scheduled!==undefined)clearImmediate(scheduled);
    Date.now=original.now;global.setTimeout=original.timeout;global.clearTimeout=original.clear;}
}

test('locked single-candidate refresh waits for new hover, scan, table and rendered output without selecting a target',async()=>{
  await replay({},async f=>{
    assert.equal(typeof f.c.refreshSubjectTaskCandidates,'function');
    const result=await f.c.refreshSubjectTaskCandidates(f.context);
    assert.match(result.message,/再点击/);
    assert.equal(f.flow.snapshot().stage,'confirm');assert.equal(f.flow.snapshot().manualSelectionRequired,true);
    assert.equal(f.flow.snapshot().plan.zoom,3);assert.equal(f.c.selectedSubjectId,undefined);
    assert.equal(f.subject.candidates.length,2);assert.ok(f.now()>=100250);
    assert.deepEqual(f.sent.map(x=>[x.set,x.id,x.payload]),[[0x0a,0xba,[1,3,0]]]);
    await assert.rejects(f.c.confirmSubjectTask(),/点击|点选/);
  });
});

test('refresh restores scanning only after the aircraft actually returns to ordinary hover',async()=>{
  await replay({needsScan:true},async f=>{
    await f.c.refreshSubjectTaskCandidates(f.context);
    const restore=f.sent.find(x=>x.set===0x23);
    assert.ok(restore);assert.ok(restore.at>=100250);
    assert.equal(f.subject.scanStateRaw,1);assert.equal(f.flow.snapshot().manualSelectionRequired,true);
  });
});

test('a new tap after full-table refresh verifies the real replacement lock and then permits the unchanged plan',async()=>{
  await replay({allowReselect:true},async f=>{
    await f.c.refreshSubjectTaskCandidates(f.context);
    const outcome=await f.c.reselectSubjectTaskTarget({...f.context,detectionAtMs:f.subject.detectionAt,subjectId:9});
    assert.equal(outcome.subjectId,9);assert.equal(f.c.selectedSubjectId,9);
    assert.equal(f.flow.snapshot().manualSelectionRequired,false);assert.equal(f.flow.snapshot().stage,'confirm');
    assert.deepEqual(f.sent.map(x=>x.payload),[[1,3,0],[1,5,9]]);
    await f.c.confirmSubjectTask();assert.equal(f.flow.snapshot().stage,'plan');
    assert.deepEqual(f.flow.snapshot().plan,{action:'dolly_zoom',recipe:'dolly_circle',zoom:3,subjectId:9});
  });
});

test('original confirmation expiry during scan preparation prevents its later restoration command',async()=>{
  await replay({needsScan:true,confirmationAgeMs:29000},async f=>{
    await assert.rejects(f.c.refreshSubjectTaskCandidates(f.context));
    assert.equal(f.sent.length,1,'only the already-authorized cancellation may have been sent');
    assert.equal(f.flow.snapshot().stage,'failed');assert.equal(f.now()<102000,true);
  });
});

for(const mode of ['neverRelease','neverFresh'])test(mode+' cannot return a stale candidate table or enable the old confirmation',async()=>{
  await replay({[mode]:true},async f=>{
    await assert.rejects(f.c.refreshSubjectTaskCandidates(f.context));
    assert.ok(f.now()-100000<=6100);assert.equal(f.flow.snapshot().manualSelectionRequired,true);
    await assert.rejects(f.c.confirmSubjectTask());
    assert.equal(f.sent.some(x=>x.payload[1]===5),false);
  });
});

for(const [name,invalidate] of [
  ['cancel',f=>f.c.groundDolly.cancel()],['landing',f=>f.flight.landRequested=true],
  ['session',f=>f.state.generation++],['decoder',f=>f.stats.decoderEpoch++],
  ['control',f=>f.c.agentGeneration++]])test(name+' during refresh fences all later commands and results',async()=>{
  await replay({needsScan:true,invalidate},async f=>{
    await assert.rejects(f.c.refreshSubjectTaskCandidates(f.context));
    assert.equal(f.sent.length,1);assert.notEqual(f.flow.snapshot().message,'候选已刷新，请再点击想拍的人');
  });
});

test('expired displayed context and unsafe hover fail before any refresh command',async()=>{
  for(const change of [f=>f.context.detectionAtMs-=501,f=>f.context.sessionGeneration++,
    f=>f.context.decoderEpoch++,f=>f.flight.movementActive=true,f=>f.c.busyValue=true]){
    await replay({},async f=>{change(f);await assert.rejects(f.c.refreshSubjectTaskCandidates(f.context));assert.equal(f.sent.length,0);});
  }
});
