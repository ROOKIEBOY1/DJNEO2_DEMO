const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const ts=require(process.env.NEO_TYPESCRIPT||'C:/Program Files/Huawei/DevEco Studio/tools/hvigor/hvigor/node_modules/typescript');
const {AssistantConversation}=require('../entry/src/main/ets/core/domain/AssistantConversation.ets');
const source=fs.readFileSync(require.resolve('../entry/src/main/ets/components/AssistantSheet.ets'),'utf8');
const start=source.indexOf('export struct AssistantSheet {')+'export struct AssistantSheet {'.length;
const methods=source.slice(start,source.indexOf('\n  @Builder',start)).replace(/@(State|Link)\s+/g,'');
const compiled=ts.transpileModule(`class AssistantSheet {${methods}\n}\nmodule.exports=AssistantSheet;`,{
  compilerOptions:{target:ts.ScriptTarget.ES2021,module:ts.ModuleKind.CommonJS}}).outputText;
const loaded={exports:{}};new Function('module',compiled)(loaded);const Sheet=loaded.exports;
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
const flush=async()=>{for(let i=0;i<10;i++)await Promise.resolve();};
function rig(){
  const sheet=Object.create(Sheet.prototype),calls=[],listens=[],oldTask=deferred();
  const state={busy:true,nativeTask:{activeOrUnknown:true},closeup:{active:false},session:{generation:1,sessionHex:'0x0007'}};
  const controller={snapshot:()=>state,isGimbalActionActive:()=>false,
    listenForSubjectDescription(ready){const item={...deferred(),ready};listens.push(item);ready();return item.promise;},
    async stopSubjectDescription(){calls.push('microphone-stop');listens.at(-1)?.reject(Error('listening canceled'));},
    cancelAgentAction(){calls.push('task-cancel');},async center(){calls.push('center');},
    async executeLocalFlightVoice(text){calls.push(['local',text]);
      if(text==='停止'||text==='降落'){calls.push(text);return {message:text+'已处理'};}
      if(text.startsWith('云台'))return {message:'云台调节已完成'};
      return undefined;},
    async runCloudVoiceRequest(text){calls.push(['cloud',text]);
      if(text==='原生运镜')return oldTask.promise;
      return {message:'VLM云台调节已完成'};}};
  Object.assign(sheet,{controller,state,epoch:0,pendingResponses:0,processing:false,listening:false,accepting:false,
    status:'',conversation:new AssistantConversation(),messages:[],stopResultPlayback(){}});
  return {sheet,controller,state,calls,listens,oldTask};
}
async function startTask(f){const task=f.sheet.speak();f.listens[0].resolve('原生运镜');await flush();
  assert.equal(f.sheet.processing,true);return {task};}

test('the existing voice control accepts a gimbal command during an awaited task without canceling flight',async()=>{
  const f=rig(),{task}=await startTask(f);const next=f.sheet.speak();
  assert.equal(f.listens.length,2);assert.equal(f.sheet.listening,true);
  assert.ok(!f.calls.includes('task-cancel')&&!f.calls.includes('center'));
  f.listens[1].resolve('云台向上两秒');await next;
  assert.equal(f.sheet.status,'云台调节已完成');assert.equal(f.sheet.processing,true);
  f.oldTask.resolve({message:'旧运镜结束'});await task;
  assert.equal(f.sheet.status,'云台调节已完成');assert.equal(f.sheet.processing,false);
});

test('an old completion cannot close a newer microphone or replace its listening status',async()=>{
  const f=rig(),{task}=await startTask(f);const next=f.sheet.speak();
  f.oldTask.resolve({message:'旧任务完成'});await task;
  assert.equal(f.sheet.listening,true);assert.equal(f.sheet.status,'请说话，我在听…');
  f.listens[1].resolve('镜头压低半秒');await next;
  assert.equal(f.sheet.status,'VLM云台调节已完成');
});

test('a second tap during listening cancels only the microphone and keeps the original task pending',async()=>{
  const f=rig(),{task}=await startTask(f);const input=f.sheet.speak();await f.sheet.speak();await input;
  assert.equal(f.sheet.listening,false);assert.equal(f.sheet.processing,true);
  assert.ok(f.calls.includes('microphone-stop'));assert.ok(!f.calls.includes('task-cancel')&&!f.calls.includes('center'));
  f.oldTask.resolve({message:'旧任务完成'});await task;assert.equal(f.sheet.processing,false);
});

test('late microphone text and ready callbacks after cancel never execute an action or overwrite a newer status',async()=>{
  const f=rig();f.controller.stopSubjectDescription=async()=>{f.calls.push('microphone-stop');};
  const first=f.sheet.speak();await f.sheet.speak();
  const second=f.sheet.speak();f.sheet.status='新的聆听提示';
  f.listens[0].ready();f.listens[0].resolve('降落');await first;
  assert.equal(f.sheet.status,'新的聆听提示');assert.equal(f.sheet.listening,true);
  assert.ok(!f.calls.includes('降落'));
  f.listens[1].resolve('云台向下一秒');await second;
});

test('explicit spoken stop and landing remain available through the same input while a task runs',async()=>{
  for(const text of ['停止','降落']){const f=rig(),{task}=await startTask(f);const input=f.sheet.speak();
    assert.equal(f.listens.length,2);assert.ok(!f.calls.includes(text));f.listens[1].resolve(text);await input;
    assert.ok(f.calls.includes(text));f.oldTask.resolve({message:'旧任务已停止'});await task;}
});

test('an older failure cannot replace a newer gimbal result or leave processing stuck',async()=>{
  const f=rig(),{task}=await startTask(f);const input=f.sheet.speak();f.listens[1].resolve('云台向下两秒');await input;
  f.oldTask.reject(Error('旧任务失败'));await task;
  assert.equal(f.sheet.status,'云台调节已完成');assert.equal(f.sheet.processing,false);
});

test('a new microphone cannot start until cancellation of the previous recognizer finishes',async()=>{
  const f=rig(),stopping=deferred();f.controller.stopSubjectDescription=()=>stopping.promise;
  const first=f.sheet.speak(),cancel=f.sheet.speak();await f.sheet.speak();
  assert.equal(f.listens.length,1);stopping.resolve();await cancel;
  const second=f.sheet.speak();assert.equal(f.listens.length,2);
  f.listens[0].resolve('降落');await first;assert.ok(!f.calls.includes('降落'));
  f.listens[1].resolve('云台向上半秒');await second;
});

test('a pending subject confirmation completion leaves a newer shared voice input intact',async()=>{
  const f=rig(),confirmation=deferred();f.controller.confirmSubjectTask=()=>confirmation.promise;
  const task=f.sheet.confirmSubject();const input=f.sheet.speak();
  assert.equal(f.listens.length,1);confirmation.resolve({message:'旧主体确认完成'});await task;
  assert.equal(f.sheet.listening,true);assert.equal(f.sheet.status,'请说话，我在听…');
  f.listens[0].resolve('云台向上半秒');await input;
});
