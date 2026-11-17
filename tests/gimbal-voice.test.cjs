const {test}=require('node:test');
const assert=require('node:assert/strict');
const {parseVoiceCommand,VoiceCommandAdapter,voiceCommandLabel}=
  require('../entry/src/main/ets/core/domain/VoiceCommandAdapter.ets');

test('explicit gimbal and camera tilt aliases produce a timed gimbal action',()=>{
  for(const [text,direction,seconds] of [
    ['云台向上两秒','up',2],['云台上转1秒','up',1],['镜头抬高半秒','up',.5],
    ['镜头向下0.3秒','down',.3],['云台下转零点一秒','down',.1],
    ['请帮我云台向上十秒','up',10],['云台向上转一秒','up',1],
    ['镜头下压2秒','down',2]
  ]){
    const command=parseVoiceCommand(text);
    assert.equal(command?.kind,'gimbal',text);assert.equal(command.direction,direction,text);
    assert.equal(command.durationSeconds,seconds,text);assert.equal(command.amount,seconds,text);
    assert.equal(command.unit,'seconds',text);assert.notEqual(command.usesDefaultDuration,true,text);
  }
});

test('bare and small gimbal adjustments use the selected default duration',()=>{
  const voice=new VoiceCommandAdapter();voice.setEnabled(true);voice.setMovementDurationProvider(()=>1.5);
  const seen=[];voice.setListener(command=>seen.push(command));
  for(const text of ['镜头压低一点','云台向上','镜头抬高一下']){
    const parsed=parseVoiceCommand(text);
    assert.equal(parsed?.kind,'gimbal',text);assert.equal(parsed.usesDefaultDuration,true,text);
    const command=voice.acceptTranscript(text);
    assert.equal(command?.kind,'gimbal',text);assert.equal(command.durationSeconds,1.5,text);
    assert.equal(command.amount,1.5,text);assert.equal(command.unit,'seconds',text);
  }
  assert.equal(seen.length,3);assert.equal(voice.snapshot().pendingConfirmation,'');
});

test('explicit gimbal seconds take priority over the manual duration setting',()=>{
  const voice=new VoiceCommandAdapter();voice.setEnabled(true);voice.setMovementDurationProvider(()=>9);
  const command=voice.acceptTranscript('镜头抬高半秒');
  assert.equal(command?.kind,'gimbal');assert.equal(command.durationSeconds,.5);
});

test('gimbal controls remain available while another operation is busy without confirmation',()=>{
  const voice=new VoiceCommandAdapter();voice.setEnabled(true);voice.setBusyProvider(()=>true);
  const seen=[];voice.setListener(command=>seen.push(command));
  assert.equal(voice.acceptTranscript('云台向上1秒')?.kind,'gimbal');
  assert.equal(voice.acceptTranscript('停止云台')?.kind,'gimbal_stop');
  assert.deepEqual(seen.map(command=>command.kind),['gimbal','gimbal_stop']);
  assert.equal(voice.snapshot().pendingConfirmation,'');
  assert.equal(voice.acceptTranscript('前进1秒'),undefined);
});

test('gimbal stop aliases are independent of flight centering',()=>{
  for(const text of ['停止云台','停止转动云台','停止镜头转动']){
    assert.deepEqual(parseVoiceCommand(text),{kind:'gimbal_stop'});
  }
  assert.equal(parseVoiceCommand('停止')?.kind,'center');
  assert.equal(voiceCommandLabel({kind:'gimbal_stop'}),'停止云台');
});

test('gimbal rejects uncalibrated units, unsupported durations, negation, questions and mixed actions',()=>{
  for(const text of [
    '云台向上30度','镜头抬高90°','镜头向下1米','云台向上0秒','云台向上0.05秒','云台向下11秒',
    '云台向上直到我说停','云台向上不限时间','云台一直向上','不要云台向上','别让镜头压低',
    '如果云台向上两秒','云台向上？','云台向上?','停止云台？','云台向上两秒可以吗',
    '云台向上1秒再下降1秒','前进1秒再云台向下1秒','云台向上1秒同时录像',
    '云台向上NaN秒','云台向上Infinity秒','云台向左1秒'
  ])assert.equal(parseVoiceCommand(text),undefined,text);
});

test('invalid selected gimbal durations do not dispatch',()=>{
  for(const duration of [0,.05,10.01,NaN,Infinity]){
    const voice=new VoiceCommandAdapter();voice.setEnabled(true);voice.setMovementDurationProvider(()=>duration);
    const seen=[];voice.setListener(command=>seen.push(command));
    assert.equal(voice.acceptTranscript('镜头抬高一点'),undefined);
    assert.deepEqual(seen,[]);
  }
});

test('aircraft ascent descent and yaw retain their existing movement kind',()=>{
  for(const [text,direction] of [['上升1秒','up'],['下降1秒','down'],['左转1秒','turn_left'],['向上飞1秒','up']]){
    const command=parseVoiceCommand(text);assert.equal(command?.kind,'move',text);
    assert.equal(command.direction,direction,text);
  }
  assert.equal(voiceCommandLabel({kind:'gimbal',direction:'up',durationSeconds:2}),'云台向上 2 秒');
  assert.equal(voiceCommandLabel({kind:'gimbal',direction:'down',durationSeconds:.5}),'云台向下 0.5 秒');
});
