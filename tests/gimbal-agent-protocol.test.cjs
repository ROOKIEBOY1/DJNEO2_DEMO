const {test}=require('node:test');
const assert=require('node:assert/strict');
const {validateAgentAction,agentNeedsConfirmation,actionNeedsSubjectSelection,agentActionLabel}=
  require('../entry/src/main/ets/core/domain/AgentAction.ets');
const {makeDeepSeekBody,parseDeepSeekResponse,SubjectSelectionProtocolError}=
  require('../entry/src/main/ets/core/domain/DeepSeekPayload.ets');
const {validatePlannedAction,planWithDeepSeek}=require('../tools/deepseek-selection.cjs');

const obs={requestId:'gimbal-1',sessionId:7,flightGeneration:3,controlGeneration:1,
  requestedAtMs:1000,context:{airborne:false,movementSeconds:.5}};
const metadata={selectionPrompt:'云台向上两秒',candidates:[],context:obs.context};
const raw=command=>JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(command)}}]});
const gimbal=(direction='up',seconds=2)=>({action:'gimbal',direction,seconds});
function acceptsBoth(command,observation=obs){
  validateAgentAction(command,observation);
  assert.equal(validatePlannedAction(command,{...metadata,purpose:observation.purpose,context:observation.context},false),command);
  assert.deepEqual(parseDeepSeekResponse(raw(command),observation,1100).command,command);
}
function rejectsBoth(command){
  assert.throws(()=>validateAgentAction(command,obs));
  assert.throws(()=>validatePlannedAction(command,metadata,false));
}

test('gimbal up and down are direct timed actions without subject or confirmation',()=>{
  for(const direction of ['up','down'])for(const seconds of [.1,.3,.5,1,2,10]){
    const command=gimbal(direction,seconds);acceptsBoth(command);
    assert.equal(agentNeedsConfirmation(command),false);
    assert.equal(actionNeedsSubjectSelection(command),false);
    assert.equal(agentActionLabel(command),`云台向${direction==='up'?'上':'下'} ${seconds} 秒`);
  }
});

test('gimbal classification is available grounded, airborne and while native tasks or recording are active',()=>{
  for(const purpose of [undefined,'shoot_intent','ground_dolly_intent']){
    for(const context of [{airborne:false},{airborne:true,flightMode:6},
      {airborne:true,flightMode:26,taskActive:true,taskKind:'dolly',cameraIdle:false,recording:true}]){
      acceptsBoth(gimbal('down',1),{...obs,purpose,context});
    }
  }
});

test('gimbal stop is a parameterless direct action independent of aircraft task stop',()=>{
  const command={action:'gimbal_stop'};
  for(const context of [{airborne:false},{airborne:true,taskActive:true,taskKind:'circle',recording:true}]){
    acceptsBoth(command,{...obs,context});
  }
  assert.equal(agentNeedsConfirmation(command),false);
  assert.equal(actionNeedsSubjectSelection(command),false);
  assert.equal(agentActionLabel(command),'停止云台');
  for(const extra of [{direction:'up'},{seconds:1},{subjectId:13},{message:'停止任务'}]){
    rejectsBoth({...command,...extra});
  }
});

test('gimbal requires only up or down and an explicit finite numeric bounded duration',()=>{
  for(const direction of [undefined,null,'forward','left','turn_left','UP',1,{},[]]){
    rejectsBoth({...gimbal(),direction});
  }
  for(const seconds of [undefined,null,'1',false,NaN,Infinity,-Infinity,-1,0,.09,10.01,{},[]]){
    rejectsBoth({...gimbal(),seconds});
  }
});

test('gimbal rejects uncalibrated angle, speed, protocol or unrelated task fields',()=>{
  for(const extra of [{angle:30},{degrees:30},{speed:100},{speedRaw:100},{subjectId:13},
    {subjectRequired:true},{framing:'半身'},{zoom:3},{recipe:'dolly_circle'},{radiusMeters:2},
    {payload:'0000000064008000'},{receiver:4},{message:'直接执行'},{steps:[{direction:'up',seconds:1}]},
    {repeat:2},{parallel:true}])rejectsBoth({...gimbal(),...extra});
});

test('gimbal remains forbidden in frozen visual selection stages and selection diagnostics name it',()=>{
  for(const purpose of ['subject_selection','dolly_subject']){
    const observation={...obs,purpose};
    assert.throws(()=>parseDeepSeekResponse(raw(gimbal()),observation,1100),
      error=>purpose==='subject_selection'?error instanceof SubjectSelectionProtocolError&&error.action==='gimbal':true);
    assert.throws(()=>validatePlannedAction(gimbal(),{...metadata,purpose},false));
    assert.throws(()=>parseDeepSeekResponse(raw({action:'gimbal_stop'}),observation,1100),
      error=>purpose==='subject_selection'?error instanceof SubjectSelectionProtocolError&&error.action==='gimbal_stop':true);
    assert.throws(()=>validatePlannedAction({action:'gimbal_stop'},{...metadata,purpose},false));
  }
});

test('new gimbal action preserves all eight aircraft directions and does not extend movement sequences',()=>{
  for(const direction of ['forward','backward','left','right','up','down','turn_left','turn_right']){
    acceptsBoth({action:'move',direction,seconds:1});
  }
  rejectsBoth({action:'move_sequence',steps:[{direction:'forward',seconds:1},
    {action:'gimbal',direction:'up',seconds:1}]});
  rejectsBoth({action:'move_sequence',steps:[{direction:'forward',seconds:1},{direction:'gimbal_up',seconds:1}]});
});

test('phone and desktop prompts expose the same independent gimbal schema and control semantics',async()=>{
  for(const purpose of [undefined,'shoot_intent','ground_dolly_intent']){
    const observation={...obs,purpose};
    const phone=JSON.parse(makeDeepSeekBody(observation,'云台向上两秒')).messages[0].content;
    let desktop;
    await planWithDeepSeek('fake',{...metadata,purpose},Buffer.alloc(0),undefined,async(url,options)=>{
      desktop=JSON.parse(options.body).messages[0].content;
      return {ok:true,json:async()=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify(gimbal())}}]})};
    });
    assert.equal(desktop,phone);
    assert.match(phone,/"gimbal":\["direction","seconds"\]/);
    const gimbalRules=phone.split('Gimbal pitch control:')[1]?.split('move direction is')[0];
    assert.ok(gimbalRules,'prompt must explain the independent pitch action');
    assert.match(gimbalRules,/云台向上.*镜头抬高.*gimbal/);
    assert.match(gimbalRules,/云台向下.*镜头压低.*gimbal/);
    assert.match(gimbalRules,/ordinary.*(?:上升|下降).*move/i);
    assert.match(gimbalRules,/grounded, airborne.*active native task/);
    assert.match(gimbalRules,/no.*(?:hover|idle)/i);
    assert.match(gimbalRules,/never.*(?:stop|cancel).*native task/i);
    assert.match(gimbalRules,/degrees.*none.*uncalibrated/i);
    assert.match(gimbalRules,/0\.1.*10/);
    assert.match(phone,/"gimbal_stop":\[\]/);
    assert.match(gimbalRules,/停止云台.*gimbal_stop/);
    assert.match(gimbalRules,/gimbal_stop[^.]*never[^.]*global stop/i);
  }
});
