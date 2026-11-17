const {test}=require('node:test');
const assert=require('node:assert/strict');
const {SubjectTaskWorkflow}=require('../entry/src/main/ets/core/domain/SubjectTaskWorkflow.ets');

function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
function fixture(){
  let now=1000,current=true;const calls=[];
  const host={isCurrent:()=>current,takeoff:async()=>{calls.push('takeoff');},waitForCandidates:async()=>{},
    select:async()=>({action:'select_subject',subjectId:13}),
    shoot:async command=>{calls.push(command);return {message:'executed'};}};
  const flow=new SubjectTaskWorkflow(()=>{},()=>now);
  return {flow,host,calls,advance:ms=>{now+=ms;},invalidate:()=>{current=false;}};
}

for(const [intent,want] of [
  [{action:'dolly_zoom',framing:'全身',zoom:2,retreat:false,recipe:'dolly_circle'},
    {action:'dolly_zoom',framing:'全身',zoom:2,retreat:false,recipe:'dolly_circle',subjectId:21}],
  [{action:'circle',radiusMeters:7},{action:'circle',radiusMeters:7,subjectId:21}],
  [{action:'follow'},{action:'follow',subjectId:21}],
  [{action:'photo'},{action:'photo',subjectId:21}],
  [{action:'record_start'},{action:'record_start',subjectId:21}],
  [{action:'select_subject'},{action:'select_subject',subjectId:21}]
])test('manual '+intent.action+' replacement preserves parameters and executes the new ID only after confirmation',async()=>{
  const {flow,host,calls}=fixture();await flow.start('原目标',intent,host,'hover');
  const outcome=await flow.reselectSubject(21,async current=>{assert.equal(current(),true);});
  assert.equal(outcome.confirmationRequired,true);assert.equal(flow.snapshot().stage,'confirm');
  assert.equal(flow.snapshot().subjectId,21);assert.deepEqual(flow.snapshot().plan,want);assert.deepEqual(calls,[]);
  await flow.confirm();
  if(intent.action==='dolly_zoom'){
    assert.equal(flow.snapshot().stage,'plan');assert.deepEqual(calls,[]);await flow.execute();
  }
  assert.deepEqual(calls,[want]);
});

test('pending manual replacement blocks concurrent replacement, confirmation and execution',async()=>{
  const {flow,host}=fixture();await flow.start('目标',{action:'follow'},host,'hover');
  const wait=deferred();let guard;
  const pending=flow.reselectSubject(21,async current=>{guard=current;await wait.promise;});
  assert.equal(flow.snapshot().stage,'reselecting');assert.equal(flow.snapshot().active,true);
  assert.equal(guard(),true);
  await assert.rejects(flow.reselectSubject(22,async()=>{assert.fail('duplicate selection');}));
  await assert.rejects(flow.confirm());await assert.rejects(flow.execute());
  wait.resolve();await pending;assert.equal(guard(),false);
  assert.equal(flow.snapshot().stage,'confirm');assert.equal(flow.snapshot().subjectId,21);
});

test('manual replacement rejects invalid IDs before invoking transport and only allows confirm',async()=>{
  const {flow,host}=fixture();
  await assert.rejects(flow.reselectSubject(21,async()=>assert.fail('idle transport')));
  await flow.start('目标',{action:'dolly_zoom'},host,'hover');
  for(const id of [-1,256,1.5,NaN,undefined,'21']){
    await assert.rejects(flow.reselectSubject(id,async()=>assert.fail('invalid ID transport')));
    assert.equal(flow.snapshot().stage,'confirm');assert.equal(flow.snapshot().subjectId,13);
  }
  await flow.confirm();await assert.rejects(flow.reselectSubject(21,async()=>assert.fail('plan transport')));
  assert.equal(flow.snapshot().stage,'plan');
});

test('manual replacement failures retain the old confirmation and allow retry',async()=>{
  const {flow,host,calls}=fixture();await flow.start('目标',{action:'circle',radiusMeters:7},host,'hover');
  let staleGuard;
  await assert.rejects(flow.reselectSubject(21,async current=>{staleGuard=current;throw Error('transport failed');}),/transport failed/);
  assert.equal(staleGuard(),false);assert.equal(flow.snapshot().stage,'confirm');assert.equal(flow.snapshot().subjectId,13);
  await flow.reselectSubject(22,async current=>{
    assert.equal(current(),true);
    assert.equal(staleGuard(),false,'a failed attempt guard must never revive during a retry');
  });await flow.confirm();
  assert.deepEqual(calls,[{action:'circle',radiusMeters:7,subjectId:22}]);
});

test('cancel, expired confirmation and changed session invalidate the pending guard and cannot revive confirmation',async()=>{
  for(const reason of ['cancel','expiry','session']){
    const {flow,host,calls,advance,invalidate}=fixture();await flow.start('目标',{action:'follow'},host,'hover');
    const wait=deferred();let guard;
    const pending=flow.reselectSubject(21,async current=>{guard=current;await wait.promise;});
    if(reason==='cancel')flow.cancel();else if(reason==='expiry')advance(30000);else invalidate();
    assert.equal(guard(),false,reason);wait.resolve();await assert.rejects(pending);
    assert.equal(flow.snapshot().active,false,reason);assert.equal(flow.snapshot().plan,undefined,reason);
    await assert.rejects(flow.confirm());assert.deepEqual(calls,[]);
  }
});

test('late success and failure callbacks cannot replace a newer task',async()=>{
  for(const fail of [false,true]){
    const {flow,host}=fixture();await flow.start('旧目标',{action:'follow'},host,'hover');
    const wait=deferred();let guard;
    const pending=flow.reselectSubject(21,async current=>{guard=current;await wait.promise;});
    flow.cancel();
    const newer={...host,select:async()=>({action:'select_subject',subjectId:22})};
    await flow.start('新目标',{action:'photo'},newer,'hover');
    assert.equal(guard(),false);
    if(fail)wait.reject(Error('late failure'));else wait.resolve();
    await assert.rejects(pending);
    assert.equal(flow.snapshot().stage,'confirm');assert.deepEqual(flow.snapshot().plan,{action:'photo',subjectId:22});
  }
});

test('manual clicks do not extend the original thirty second confirmation deadline',async()=>{
  const {flow,host,advance,calls}=fixture();await flow.start('目标',{action:'follow'},host,'hover');
  advance(29000);await flow.reselectSubject(21,async()=>{});
  advance(999);await flow.reselectSubject(22,async()=>{});
  advance(1);await assert.rejects(flow.confirm());
  assert.equal(flow.snapshot().active,false);assert.deepEqual(calls,[]);
});

test('an expired confirmation is rejected before manual transport and snapshot polling never restores it',async()=>{
  const {flow,host,advance}=fixture();await flow.start('目标',{action:'follow'},host,'hover');
  const wait=deferred();
  const pending=flow.reselectSubject(21,async()=>wait.promise);
  advance(30000);assert.equal(flow.snapshot().stage,'failed');
  wait.reject(Error('late transport error'));await assert.rejects(pending);
  assert.equal(flow.snapshot().stage,'failed');assert.equal(flow.snapshot().plan,undefined);
  await assert.rejects(flow.reselectSubject(22,async()=>assert.fail('expired transport')));
});

test('candidate refresh preserves the frozen task but blocks the old target until a new lock succeeds',async()=>{
  const {flow,host,calls}=fixture();
  assert.equal(flow.snapshot().manualSelectionRequired,false);
  await flow.start('原目标',{action:'dolly_zoom',framing:'全身',zoom:2,retreat:false,recipe:'dolly_circle'},host,'hover');
  const original=flow.snapshot().plan;
  const outcome=await flow.refreshSubjectCandidates(async current=>{assert.equal(current(),true);});
  assert.equal(outcome.confirmationRequired,true);
  assert.equal(outcome.message,'候选已刷新，请再点击想拍的人');
  assert.equal(flow.snapshot().message,outcome.message);
  assert.equal(flow.snapshot().stage,'confirm');
  assert.equal(flow.snapshot().manualSelectionRequired,true);
  assert.deepEqual(flow.snapshot().plan,original);
  assert.equal(flow.snapshot().subjectId,13);
  await assert.rejects(flow.confirm(),/点击|改选|选择/);
  assert.deepEqual(calls,[]);
  await flow.reselectSubject(21,async current=>{assert.equal(current(),true);});
  assert.equal(flow.snapshot().manualSelectionRequired,false);
  assert.deepEqual(flow.snapshot().plan,{...original,subjectId:21});
  assert.deepEqual(calls,[],'a fresh lock alone never executes the frozen task');
  await flow.confirm();assert.equal(flow.snapshot().stage,'plan');assert.deepEqual(calls,[]);
  await flow.execute();assert.deepEqual(calls,[{...original,subjectId:21}]);
});

test('pending candidate refresh remains active and excludes confirmation, execution and other manual transactions',async()=>{
  const {flow,host,calls}=fixture();await flow.start('目标',{action:'follow'},host,'hover');
  const original=flow.snapshot().plan,wait=deferred();let guard;
  const pending=flow.refreshSubjectCandidates(async current=>{guard=current;await wait.promise;});
  assert.equal(flow.snapshot().stage,'refreshing');
  assert.equal(flow.snapshot().active,true);
  assert.equal(flow.snapshot().manualSelectionRequired,true);
  assert.equal(guard(),true);assert.deepEqual(flow.snapshot().plan,original);
  await assert.rejects(flow.confirm());await assert.rejects(flow.execute());
  await assert.rejects(flow.refreshSubjectCandidates(async()=>assert.fail('duplicate refresh')));
  await assert.rejects(flow.reselectSubject(21,async()=>assert.fail('selection during refresh')));
  await assert.rejects(flow.start('另一个',{action:'photo'},host,'hover'));
  assert.equal(flow.retireInactive(),false);
  wait.resolve();await pending;
  assert.equal(guard(),false);
  assert.equal(flow.snapshot().stage,'confirm');assert.equal(flow.snapshot().manualSelectionRequired,true);
  assert.deepEqual(calls,[]);
});

test('failed refresh keeps manual selection required and its old guard cannot revive on retry',async()=>{
  const {flow,host,calls}=fixture();await flow.start('目标',{action:'circle',radiusMeters:7},host,'hover');
  const original=flow.snapshot().plan;let oldGuard;
  await assert.rejects(flow.refreshSubjectCandidates(async current=>{
    oldGuard=current;throw Error('scan transport failed');
  }),/scan transport failed/);
  assert.equal(oldGuard(),false);
  assert.equal(flow.snapshot().stage,'confirm');assert.equal(flow.snapshot().manualSelectionRequired,true);
  assert.deepEqual(flow.snapshot().plan,original);
  await assert.rejects(flow.confirm());assert.deepEqual(calls,[]);
  await flow.refreshSubjectCandidates(async current=>{
    assert.equal(current(),true);assert.equal(oldGuard(),false);
  });
  assert.equal(oldGuard(),false);assert.equal(flow.snapshot().manualSelectionRequired,true);
  await assert.rejects(flow.reselectSubject(21,async()=>{throw Error('lock not observed');}),/lock not observed/);
  assert.equal(flow.snapshot().manualSelectionRequired,true);
  assert.deepEqual(flow.snapshot().plan,original);await assert.rejects(flow.confirm());
  await flow.reselectSubject(22,async()=>{});assert.equal(flow.snapshot().manualSelectionRequired,false);
  await flow.confirm();assert.deepEqual(calls,[{...original,subjectId:22}]);
});

test('refresh and the later manual lock share the original thirty second confirmation deadline',async()=>{
  const {flow,host,advance,calls}=fixture();await flow.start('目标',{action:'follow'},host,'hover');
  advance(29000);await flow.refreshSubjectCandidates(async()=>{});
  advance(999);await flow.reselectSubject(21,async()=>{});
  assert.equal(flow.snapshot().manualSelectionRequired,false);
  advance(1);await assert.rejects(flow.confirm());
  assert.equal(flow.snapshot().stage,'failed');assert.equal(flow.snapshot().active,false);
  assert.deepEqual(calls,[]);
});

test('cancel, expiry or changed context while refreshing cannot revive the old confirmation',async()=>{
  for(const reason of ['cancel','expiry','session'])for(const fail of [false,true]){
    const {flow,host,calls,advance,invalidate}=fixture();await flow.start('目标',{action:'follow'},host,'hover');
    const wait=deferred();let guard;
    const pending=flow.refreshSubjectCandidates(async current=>{guard=current;await wait.promise;});
    if(reason==='cancel')flow.cancel();else if(reason==='expiry')advance(30000);else invalidate();
    assert.equal(guard(),false,reason);
    assert.equal(flow.snapshot().active,false,reason);
    assert.equal(flow.snapshot().plan,undefined,reason);
    if(fail)wait.reject(Error('late scan failure'));else wait.resolve();
    await assert.rejects(pending);
    assert.equal(flow.snapshot().active,false,reason);assert.equal(flow.snapshot().plan,undefined,reason);
    await assert.rejects(flow.confirm());assert.deepEqual(calls,[]);
  }
});

test('late refresh results cannot overwrite a newer task or its manual-selection flag',async()=>{
  for(const fail of [false,true]){
    const {flow,host}=fixture();await flow.start('旧目标',{action:'follow'},host,'hover');
    const wait=deferred();let guard;
    const pending=flow.refreshSubjectCandidates(async current=>{guard=current;await wait.promise;});
    flow.cancel();
    const newer={...host,select:async()=>({action:'select_subject',subjectId:22})};
    await flow.start('新目标',{action:'photo'},newer,'hover');
    assert.equal(guard(),false);
    if(fail)wait.reject(Error('late scan failure'));else wait.resolve();
    await assert.rejects(pending);
    assert.equal(flow.snapshot().stage,'confirm');assert.equal(flow.snapshot().manualSelectionRequired,false);
    assert.deepEqual(flow.snapshot().plan,{action:'photo',subjectId:22});
  }
});

test('refresh is rejected before transport outside valid confirmation and manual flags reset with lifecycle owners',async()=>{
  const {flow,host,advance}=fixture();
  await assert.rejects(flow.refreshSubjectCandidates(async()=>assert.fail('idle refresh')));
  await flow.start('目标',{action:'dolly_zoom'},host,'hover');
  await flow.confirm();
  await assert.rejects(flow.refreshSubjectCandidates(async()=>assert.fail('plan refresh')));
  assert.equal(flow.snapshot().manualSelectionRequired,false);
  flow.cancel();assert.equal(flow.snapshot().manualSelectionRequired,false);
  await flow.start('目标',{action:'follow'},host,'hover');
  await flow.refreshSubjectCandidates(async()=>{});
  flow.cancel();assert.equal(flow.snapshot().manualSelectionRequired,false);
  await flow.start('目标',{action:'follow'},host,'hover');
  await flow.refreshSubjectCandidates(async()=>{});advance(30000);
  await assert.rejects(flow.refreshSubjectCandidates(async()=>assert.fail('expired refresh')));
  assert.equal(flow.snapshot().stage,'failed');
  assert.equal(flow.retireInactive(),true);assert.equal(flow.snapshot().manualSelectionRequired,false);
  await flow.start('目标',{action:'follow'},host,'hover');assert.equal(flow.snapshot().manualSelectionRequired,false);
});
