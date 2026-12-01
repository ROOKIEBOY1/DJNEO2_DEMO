const {test}=require('node:test');
const assert=require('node:assert/strict');
const {SubjectTaskWorkflow}=require('../entry/src/main/ets/core/domain/SubjectTaskWorkflow.ets');

function deferred(){let resolve,reject;const promise=new Promise((done,fail)=>{resolve=done;reject=fail;});return {promise,resolve,reject};}
function fixture(overrides={}){
  let now=1000;const calls=[];
  const port={isCurrent:()=>true,takeoff:async()=>{calls.push('takeoff');},
    waitForCandidates:async()=>{calls.push('scan');},
    select:async()=>{calls.push('select');return {action:'select_subject',subjectId:13};},
    shoot:async command=>{calls.push(command);return {message:'已执行'};},...overrides};
  const flow=new SubjectTaskWorkflow(()=>{},()=>now);
  return {flow,port,calls,advance:ms=>{now+=ms;}};
}

test('task-owned composition runs after any takeoff and before scanning or choosing a subject',async()=>{
  for(const entry of ['ground','hover']){
    const wait=deferred();let checkCurrent;
    const {flow,port,calls}=fixture({prepareComposition:async check=>{
      checkCurrent=check;check();calls.push('compose');await wait.promise;check();
    }});
    const pending=flow.start('特写',{action:'dolly_zoom',recipe:'dolly_circle',zoom:3},port,entry);
    await Promise.resolve();
    assert.equal(flow.snapshot().stage,'composing');assert.equal(flow.snapshot().active,true);
    assert.deepEqual(calls,entry==='ground'?['takeoff','compose']:['compose']);
    assert.doesNotThrow(checkCurrent);
    await assert.rejects(flow.start('另一任务',{action:'photo'},port,'hover'));
    await assert.rejects(flow.confirm());await assert.rejects(flow.execute());
    wait.resolve();await pending;
    assert.deepEqual(calls,entry==='ground'?['takeoff','compose','scan','select']:['compose','scan','select']);
    assert.equal(flow.snapshot().stage,'confirm');
    assert.deepEqual(flow.snapshot().plan,{action:'dolly_zoom',recipe:'dolly_circle',zoom:3,subjectId:13});
    assert.throws(checkCurrent,/取消|变化|构图/);
  }
});

test('failed composition never scans, selects, arms a trigger or shoots',async()=>{
  const {flow,port,calls}=fixture({prepareComposition:async()=>{calls.push('compose');throw Error('scan restoration failed');},
    awaitTrigger:async()=>assert.fail('composition did not complete')});
  await assert.rejects(flow.start('条件特写',{action:'dolly_zoom',recipe:'dolly_circle'},port,'hover'),/scan restoration failed/);
  assert.deepEqual(calls,['compose']);assert.equal(flow.snapshot().stage,'failed');
  assert.equal(flow.snapshot().active,false);assert.equal(flow.snapshot().plan,undefined);
  await assert.rejects(flow.confirm());await assert.rejects(flow.execute());
});

test('cancelled or stale composition cannot select late or overwrite a replacement task',async()=>{
  for(const reason of ['cancel','session']){
    const wait=deferred();let current=true,checkCurrent;
    const {flow,port,calls}=fixture({isCurrent:()=>current,prepareComposition:async check=>{
      checkCurrent=check;calls.push('compose');await wait.promise;
    }});
    const pending=flow.start('旧特写',{action:'dolly_zoom'},port,'hover');
    assert.equal(flow.snapshot().stage,'composing');assert.deepEqual(calls,['compose']);
    if(reason==='cancel'){
      flow.cancel();
      await flow.start('新目标',{action:'circle',radiusMeters:4},{...port,prepareComposition:undefined},'hover');
    }else current=false;
    assert.throws(checkCurrent,/取消|变化|构图/);
    wait.resolve();await assert.rejects(pending,/取消|变化|构图/);
    assert.deepEqual(calls,reason==='cancel'?['compose','scan','select']:['compose']);
    assert.equal(calls.some(call=>typeof call==='object'),false);
    if(reason==='cancel')assert.deepEqual(flow.snapshot().plan,{action:'circle',radiusMeters:4,subjectId:13});
    else {assert.equal(flow.snapshot().stage,'failed');assert.equal(flow.snapshot().active,false);}
  }
});

test('synchronous cancellation when publishing composition never enters its host hook',async()=>{
  const {flow,port,calls}=fixture({prepareComposition:async()=>assert.fail('cancelled before composition')});
  flow.changed=()=>{if(flow.snapshot().stage==='composing')flow.cancel();};
  await assert.rejects(flow.start('特写',{action:'dolly_zoom'},port,'hover'),/取消|变化|构图/);
  assert.equal(flow.snapshot().stage,'cancelled');assert.deepEqual(calls,[]);
});

test('an already prepared subject proposal does not rerun the optional composition hook',()=>{
  const {flow,port,calls}=fixture({prepareComposition:async()=>assert.fail('proposal already has its current view'),
    confirmSelection:async()=>{}});
  const result=flow.startProposal({action:'dolly_zoom',recipe:'dolly_circle'},port,13);
  assert.equal(result.confirmationRequired,true);assert.equal(flow.snapshot().stage,'confirm');
  assert.deepEqual(calls,[]);
});

for(const [intent,want,stage] of [
  [{action:'follow'},{action:'follow',subjectId:13},'shooting'],
  [{action:'circle',radiusMeters:5},{action:'circle',subjectId:13,radiusMeters:5},'shooting'],
  [{action:'record_start',subjectRequired:true},{action:'record_start',subjectId:13},'shooting'],
  [{action:'photo',subjectRequired:true},{action:'photo',subjectId:13},'completed'],
  [{action:'select_subject',subjectRequired:true},{action:'select_subject',subjectId:13},'completed']
])test(`${intent.action} waits for subject confirmation and then executes once without a second confirmation`,async()=>{
  const {flow,port,calls}=fixture();
  const result=await flow.start('白衣男生',intent,port,'hover');
  assert.equal(result.confirmationRequired,true);assert.equal(flow.snapshot().stage,'confirm');
  assert.equal(flow.snapshot().subjectId,13);assert.deepEqual(calls,['scan','select']);
  await assert.rejects(flow.execute(),/方案/);
  await flow.confirm();assert.deepEqual(calls.at(-1),want);
  assert.equal(flow.snapshot().stage,stage);assert.equal(flow.snapshot().active,false);
  await assert.rejects(flow.confirm(),/确认/);await assert.rejects(flow.execute(),/方案/);
  assert.equal(calls.length,3);
});

test('generic dolly confirmation produces the original plan and only execute starts it',async()=>{
  const {flow,port,calls}=fixture();
  await flow.start('特写组合',{action:'dolly_zoom',zoom:3,framing:'半身',retreat:false,recipe:'dolly_circle'},port);
  assert.deepEqual(calls,['takeoff','scan','select']);
  await flow.confirm();assert.equal(flow.snapshot().stage,'plan');
  assert.deepEqual(flow.snapshot().plan,{action:'dolly_zoom',subjectId:13,zoom:3,framing:'半身',retreat:false,recipe:'dolly_circle'});
  assert.equal(calls.length,3);await flow.execute();assert.equal(calls.length,4);
  assert.equal(flow.snapshot().stage,'shooting');await assert.rejects(flow.execute());
});

test('ground follow and circle may take off while photo, recording and selection never add a takeoff',async()=>{
  for(const action of ['follow','circle','photo','select_subject','record_start']){
    const {flow,port,calls}=fixture();await flow.start('主体',{action},port,'ground');
    assert.deepEqual(calls,action==='follow'||action==='circle'?['takeoff','scan','select']:['scan','select']);
    assert.equal(flow.snapshot().entry,'ground');assert.equal(flow.snapshot().stage,'confirm');
  }
});

test('selection cannot rewrite an action, action parameters or the frozen input and exported plan',async()=>{
  const wait=deferred();const intent={action:'circle',radiusMeters:5,zoom:3,recipe:'dolly_circle'};
  const {flow,port,calls}=fixture({select:()=>wait.promise});
  const running=flow.start('环绕',intent,port,'hover');await Promise.resolve();
  intent.radiusMeters=9;
  wait.resolve({action:'select_subject',subjectId:13,radiusMeters:10,zoom:2,recipe:'dolly_circle'});
  await running;const snapshot=flow.snapshot();snapshot.plan.radiusMeters=8;snapshot.plan.subjectId=99;
  await flow.confirm();assert.deepEqual(calls.at(-1),{action:'circle',subjectId:13,radiusMeters:5});
});

test('non-selection model replies fail without replacing the requested action',async()=>{
  for(const selected of [{action:'circle',subjectId:13,radiusMeters:4},{action:'none',message:'没有找到'},
    {action:'select_subject'},{action:'select_subject',subjectId:-1}]){
    const {flow,port,calls}=fixture({select:async()=>selected});
    await assert.rejects(flow.start('跟随',{action:'follow'},port,'hover'));
    assert.equal(flow.snapshot().stage,'failed');assert.equal(flow.snapshot().subjectId,undefined);
    await assert.rejects(flow.confirm());assert.deepEqual(calls,['scan']);
  }
});

test('each action copies only its own parameters when sent to the execution port',async()=>{
  for(const [intent,want] of [
    [{action:'dolly_zoom',zoom:2,framing:'全身',retreat:true,recipe:'dolly_circle',radiusMeters:5,seconds:2},
      {action:'dolly_zoom',subjectId:13,zoom:2,framing:'全身',retreat:true,recipe:'dolly_circle'}],
    [{action:'follow',radiusMeters:4,zoom:3},{action:'follow',subjectId:13}],
    [{action:'photo',recipe:'dolly_circle'},{action:'photo',subjectId:13}],
    [{action:'record_start',subjectRequired:true,radiusMeters:4,zoom:3,recipe:'dolly_circle'},
      {action:'record_start',subjectId:13}],
    [{action:'select_subject',zoom:3},{action:'select_subject',subjectId:13}]
  ]){
    const {flow,port,calls}=fixture();await flow.start('主体',intent,port,'hover');await flow.confirm();
    if(intent.action==='dolly_zoom')await flow.execute();assert.deepEqual(calls.at(-1),want);
  }
});

test('duplicate confirmation during an awaited action cannot dispatch a second action and hides the selected frame immediately',async()=>{
  for(const action of ['follow','record_start']){
    const wait=deferred();const {flow,port,calls}=fixture({shoot:async command=>{calls.push(command);return wait.promise;}});
    await flow.start('指定主体',{action},port,'hover');const first=flow.confirm();
    assert.equal(flow.snapshot().stage,'starting');assert.equal(flow.snapshot().active,true);
    await assert.rejects(flow.confirm());await assert.rejects(flow.execute());
    assert.equal(calls.length,3);wait.resolve({message:'已启动'});await first;
    assert.equal(flow.snapshot().stage,'shooting');
  }
});

test('expiry, session changes and cancel prevent confirmed actions from starting',async()=>{
  for(const action of ['follow','circle','photo','select_subject','record_start','dolly_zoom'])for(const reason of ['expire','session','cancel']){
    const {flow,port,calls,advance}=fixture();await flow.start('主体',{action},port,'hover');
    if(action==='dolly_zoom')await flow.confirm();
    if(reason==='expire')advance(30000);else if(reason==='session')port.isCurrent=()=>false;else flow.cancel();
    await assert.rejects(action==='dolly_zoom'?flow.execute():flow.confirm());
    assert.equal(flow.snapshot().active,false);assert.equal(flow.snapshot().plan,undefined);
    assert.deepEqual(calls,['scan','select']);
  }
});

test('cancellation after each awaited preparation step cannot progress or revive a replaced request',async()=>{
  for(const step of ['takeoff','waitForCandidates','select']){
    const wait=deferred();const {flow,port}=fixture({[step]:()=>wait.promise});
    const first=flow.start('旧目标',{action:'follow'},port,'ground');
    await Promise.resolve();await Promise.resolve();flow.cancel();
    const fresh={...port,takeoff:async()=>{},waitForCandidates:async()=>{},select:async()=>({action:'select_subject',subjectId:21})};
    await flow.start('新目标',{action:'circle',radiusMeters:4},fresh,'hover');
    wait.resolve({action:'select_subject',subjectId:13});await assert.rejects(first,/取消|变化/);
    assert.equal(flow.snapshot().subjectId,21);assert.equal(flow.snapshot().plan.action,'circle');
  }
});

test('cancel while an action awaits cannot revive old progress after a new selection',async()=>{
  const wait=deferred();const {flow,port}=fixture({shoot:()=>wait.promise});
  await flow.start('旧目标',{action:'follow'},port,'hover');const first=flow.confirm();flow.cancel();
  await flow.start('新目标',{action:'photo'},port,'hover');
  wait.resolve({message:'旧任务返回'});await assert.rejects(first,/取消|变化/);
  assert.equal(flow.snapshot().stage,'confirm');assert.equal(flow.snapshot().plan.action,'photo');
});

test('pending media outcomes preserve shooting and active work cannot be retired',async()=>{
  for(const action of ['follow','circle','dolly_zoom','record_start']){
    const result={message:'录像待回传',confirmationRequired:false};const {flow,port}=fixture({shoot:async()=>result});
    await flow.start('主体',{action},port,'hover');assert.equal(flow.retireInactive(),false);
    const confirmed=await flow.confirm();const outcome=action==='dolly_zoom'?await flow.execute():confirmed;
    assert.equal(outcome,result);assert.equal(flow.snapshot().stage,'shooting');
    assert.equal(flow.retireInactive(),true);assert.equal(flow.snapshot().stage,'idle');assert.equal(flow.snapshot().plan,undefined);
  }
});

test('unsupported intents fail before scanning or takeoff',async()=>{
  const {flow,port,calls}=fixture();await assert.rejects(flow.start('起飞',{action:'takeoff'},port),/主体/);
  assert.deepEqual(calls,[]);
});

test('pointing proposal shows a local box and locks only during explicit confirmation',async()=>{
  const lock=deferred();const selected=[];
  const {flow,port,calls}=fixture({confirmSelection:async(id,isCurrent)=>{
    selected.push(id);assert.equal(isCurrent(),true);await lock.promise;assert.equal(isCurrent(),true);
  }});
  const result=flow.startProposal({action:'dolly_zoom',recipe:'dolly_circle'},port,13);
  assert.equal(result.confirmationRequired,true);assert.equal(flow.snapshot().stage,'confirm');
  assert.equal(flow.snapshot().subjectId,13);assert.equal(flow.snapshot().previewOnly,true);
  assert.deepEqual(calls,[]);assert.deepEqual(selected,[]);
  const first=flow.confirm();
  assert.equal(flow.snapshot().stage,'confirming');assert.equal(flow.snapshot().active,true);
  await assert.rejects(flow.confirm());await assert.rejects(flow.reselectSubject(14,async()=>{}));
  await assert.rejects(flow.execute());assert.deepEqual(selected,[13]);assert.deepEqual(calls,[]);
  lock.resolve();await first;
  assert.equal(flow.snapshot().stage,'plan');assert.notEqual(flow.snapshot().previewOnly,true);
  assert.deepEqual(calls,[]);
  await flow.execute();assert.deepEqual(calls,[{action:'dolly_zoom',recipe:'dolly_circle',subjectId:13}]);
});

test('pointing proposal without a match waits for a local manual choice',async()=>{
  const selected=[];const {flow,port,calls}=fixture({confirmSelection:async id=>{selected.push(id);}});
  const result=flow.startProposal({action:'dolly_zoom'},port);
  assert.match(result.message,/没有看清你的指向/);
  assert.equal(flow.snapshot().manualSelectionRequired,true);assert.equal(flow.snapshot().previewOnly,true);
  assert.equal(flow.snapshot().subjectId,undefined);await assert.rejects(flow.confirm(),/点击/);
  await flow.reselectSubject(14,async isCurrent=>assert.equal(isCurrent(),true));
  assert.equal(flow.snapshot().subjectId,14);assert.equal(flow.snapshot().manualSelectionRequired,false);
  assert.deepEqual(selected,[]);assert.deepEqual(calls,[]);
  await flow.confirm();assert.deepEqual(selected,[14]);assert.deepEqual(calls,[]);
});

test('pointing proposal failed lock leaves confirmation available for retry',async()=>{
  let attempt=0;const {flow,port,calls}=fixture({confirmSelection:async()=>{
    if(++attempt===1) throw new Error('锁定失败');
  }});
  flow.startProposal({action:'dolly_zoom'},port,13);
  await assert.rejects(flow.confirm(),/锁定失败/);
  assert.equal(flow.snapshot().stage,'confirm');assert.equal(flow.snapshot().previewOnly,true);
  await assert.rejects(flow.execute());assert.deepEqual(calls,[]);
  await flow.confirm();assert.equal(flow.snapshot().stage,'plan');assert.equal(attempt,2);
});

test('pointing proposal cannot revive after a lock response arrives late',async()=>{
  for(const reason of ['cancel','session','expire']){
    const lock=deferred();let isCurrent;
    const {flow,port,calls,advance}=fixture({confirmSelection:async(_id,guard)=>{
      isCurrent=guard;await lock.promise;
    }});
    flow.startProposal({action:'dolly_zoom'},port,13);
    const first=flow.confirm();assert.equal(isCurrent(),true);
    if(reason==='cancel'){
      flow.cancel();flow.startProposal({action:'dolly_zoom'},port,14);
    } else if(reason==='session') port.isCurrent=()=>false;
    else advance(30000);
    assert.equal(isCurrent(),false);
    lock.resolve();await assert.rejects(first,/取消|过期|变化/);
    if(reason==='cancel'){
      assert.equal(flow.snapshot().stage,'confirm');assert.equal(flow.snapshot().subjectId,14);
    } else {
      assert.equal(flow.snapshot().active,false);assert.equal(flow.snapshot().plan,undefined);
    }
    await assert.rejects(flow.execute());assert.deepEqual(calls,[]);
  }
});

test('conditional closeup waits only after confirmed execution and dispatches the frozen command once',async()=>{
  const wait=deferred(),triggers=[];let guard;
  const {flow,port,calls}=fixture({awaitTrigger:async(command,current)=>{
    triggers.push(command);guard=current;assert.equal(flow.snapshot().stage,'waiting_event');await wait.promise;
  }});
  const intent={action:'dolly_zoom',recipe:'dolly_circle',framing:'半身',zoom:3,retreat:true};
  const expected={...intent,subjectId:13};
  await flow.start('条件特写',intent,port,'hover');assert.deepEqual(triggers,[]);
  await flow.confirm();assert.equal(flow.snapshot().stage,'plan');assert.deepEqual(triggers,[]);
  const pending=flow.execute();
  assert.equal(flow.snapshot().stage,'waiting_event');assert.equal(flow.snapshot().active,true);
  assert.deepEqual(flow.snapshot().plan,expected);assert.deepEqual(triggers,[expected]);assert.equal(guard(),true);
  assert.deepEqual(calls,['scan','select'],'waiting for a condition must not dispatch the shoot port');
  await assert.rejects(flow.confirm());await assert.rejects(flow.execute());
  await assert.rejects(flow.start('另一任务',{action:'photo'},port,'hover'));
  await assert.rejects(flow.reselectSubject(21,async()=>assert.fail('reselection while waiting')));
  await assert.rejects(flow.refreshSubjectCandidates(async()=>assert.fail('refresh while waiting')));
  assert.equal(flow.retireInactive(),false);
  wait.resolve();await pending;
  assert.equal(guard(),false);assert.equal(flow.snapshot().stage,'shooting');
  assert.deepEqual(calls,['scan','select',expected]);assert.equal(triggers.length,1);
  await assert.rejects(flow.execute());assert.equal(calls.length,3);
});

test('a trigger hook also precedes the single-stage confirmed action and resumes through starting',async()=>{
  const wait=deferred(),stages=[];let guard;
  const {flow,port,calls}=fixture({awaitTrigger:async(_command,current)=>{guard=current;await wait.promise;},
    shoot:async command=>{stages.push(flow.snapshot().stage);calls.push(command);return {message:'已拍摄'};}});
  await flow.start('条件照片',{action:'photo',subjectRequired:true},port,'hover');
  const pending=flow.confirm();assert.equal(flow.snapshot().stage,'waiting_event');assert.equal(guard(),true);
  assert.deepEqual(calls,['scan','select']);wait.resolve();await pending;
  assert.deepEqual(stages,['starting']);assert.equal(flow.snapshot().stage,'completed');
  assert.deepEqual(calls,['scan','select',{action:'photo',subjectId:13}]);assert.equal(guard(),false);
});

test('conditional orbit can return from confirmation before waiting for the report',async()=>{
  const wait=deferred();
  let waiting=0;
  const {flow,port,calls}=fixture({awaitTrigger:async()=>{waiting++;await wait.promise;}});
  await flow.start('挥手后环绕',{action:'circle',radiusMeters:3},port,'hover');
  await flow.confirm(true);
  assert.equal(flow.snapshot().stage,'plan');
  assert.equal(waiting,0);
  const executing=flow.execute();
  assert.equal(waiting,1);
  assert.deepEqual(calls,['scan','select']);
  wait.resolve();
  await executing;
  assert.deepEqual(calls,['scan','select',{action:'circle',subjectId:13,radiusMeters:3}]);
});

test('cancelled or stale trigger waits cannot shoot or overwrite a replacement task when an event arrives late',async()=>{
  for(const reason of ['cancel','session']){
    const wait=deferred();let current=true,guard;
    const {flow,port,calls}=fixture({isCurrent:()=>current,
      awaitTrigger:async(_command,check)=>{guard=check;await wait.promise;}});
    await flow.start('旧条件',{action:'dolly_zoom',recipe:'dolly_circle'},port,'hover');await flow.confirm();
    const pending=flow.execute();assert.equal(flow.snapshot().stage,'waiting_event');assert.equal(guard(),true);
    if(reason==='cancel'){
      flow.cancel();
      const newer={...port,awaitTrigger:undefined};
      await flow.start('新目标',{action:'circle',radiusMeters:4},newer,'hover');
    }else current=false;
    assert.equal(guard(),false,reason);
    wait.resolve();await assert.rejects(pending,/取消|变化/);
    assert.equal(calls.some(call=>typeof call==='object'),false,'late events must never reach shoot');
    if(reason==='cancel'){
      assert.equal(flow.snapshot().stage,'confirm');
      assert.deepEqual(flow.snapshot().plan,{action:'circle',radiusMeters:4,subjectId:13});
    }else{
      assert.equal(flow.snapshot().stage,'failed');assert.equal(flow.snapshot().active,false);
      assert.equal(flow.snapshot().plan,undefined);
    }
  }
});

test('trigger rejection consumes the pending execution without shooting or automatically retrying',async()=>{
  const wait=deferred();let attempts=0;
  const {flow,port,calls}=fixture({awaitTrigger:async()=>{attempts++;await wait.promise;}});
  await flow.start('条件特写',{action:'dolly_zoom',recipe:'dolly_circle'},port,'hover');await flow.confirm();
  const pending=flow.execute();assert.equal(flow.snapshot().stage,'waiting_event');
  wait.reject(Error('visual condition expired'));await assert.rejects(pending,/visual condition expired/);
  assert.equal(flow.snapshot().stage,'failed');assert.equal(flow.snapshot().active,false);
  assert.equal(flow.snapshot().plan,undefined);assert.deepEqual(calls,['scan','select']);
  await assert.rejects(flow.execute());assert.equal(attempts,1);
});

test('synchronous cancellation while publishing waiting_event does not arm a trigger or shoot',async()=>{
  let triggerCalls=0;
  const {flow,port,calls}=fixture({awaitTrigger:async()=>{triggerCalls++;}});
  await flow.start('条件特写',{action:'dolly_zoom',recipe:'dolly_circle'},port,'hover');await flow.confirm();
  flow.changed=()=>{if(flow.snapshot().stage==='waiting_event')flow.cancel();};
  await assert.rejects(flow.execute(),/取消|变化/);
  assert.equal(flow.snapshot().stage,'cancelled');assert.equal(triggerCalls,0);
  assert.deepEqual(calls,['scan','select']);
});
