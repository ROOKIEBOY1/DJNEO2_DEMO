const { test } = require('node:test');
const assert = require('node:assert/strict');

const modulePath = require.resolve('../entry/src/main/ets/core/platform/VlxFlowBridge.ets');

class MockSocket {
  handlers = new Map();
  sent = [];
  closed = false;
  sendBinary;

  on(type, handler) { this.handlers.set(type, handler); }
  async connect(url, options) {
    this.url = url;
    this.options = options;
    this.handlers.get('open')();
    return true;
  }
  async send(message) {
    this.sent.push(message);
    return typeof message !== 'string' && this.sendBinary ? this.sendBinary() : true;
  }
  async close() { this.closed = true; }
  receive(message) { this.handlers.get('message')(undefined, JSON.stringify(message)); }
  binary() { return this.sent.filter(message => typeof message !== 'string'); }
}

function setup(requestKeyframe) {
  const sockets = [];
  const previousKits = global.__neoKits;
  const previousModule = require.cache[modulePath];
  delete require.cache[modulePath];
  const webSocket = { createWebSocket: () => {
    const socket = new MockSocket();
    sockets.push(socket);
    return socket;
  } };
  global.__neoKits = { '@kit.NetworkKit': { webSocket } };
  try {
    const { VlxFlowBridge } = require(modulePath);
    return { bridge: new VlxFlowBridge(requestKeyframe), sockets };
  } finally {
    global.__neoKits = previousKits;
    delete require.cache[modulePath];
    if (previousModule) require.cache[modulePath] = previousModule;
  }
}

const tick = () => new Promise(resolve => setImmediate(resolve));
const nal = type => new Uint8Array([0, 0, 0, 1, type << 1, 1, 128]);
const parameters = new Uint8Array([...nal(32), ...nal(33), ...nal(34)]);
const start = bridge => bridge.start('wss://bridge.example/flow', 'mock-token', '观察画面');

function mockTimeouts(t) {
  const pending = new Map();
  let nextId = 1;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  t.mock.method(global, 'setTimeout', (callback, delay) => {
    const id = nextId++;
    pending.set(id, { callback: () => { now += delay; callback(); }, delay });
    return id;
  });
  t.mock.method(global, 'clearTimeout', id => pending.delete(id));
  pending.advance = ms => { now += ms; };
  return pending;
}

test('Flow with a direct source never sends frames and timestamps only model output on the phone', async () => {
  const { bridge, sockets } = setup();
  await start(bridge);
  const [socket] = sockets;
  assert.equal(socket.options.header.Authorization, 'Bearer mock-token');
  assert.deepEqual(JSON.parse(socket.sent[0]), { type: 'start', instruction: '观察画面' });
  assert.equal(bridge.snapshot().phase, 'connecting');
  bridge.submit(parameters);
  bridge.submit(nal(19));
  socket.receive({ type: 'status', text: '就绪', acceptFrames: false });
  assert.equal(bridge.snapshot().phase, 'running');
  bridge.submit(nal(19));
  assert.equal(socket.binary().length, 0);
  socket.receive({ type: 'alert', text: '检测到事件', receivedAtMs: 1 });
  const { events } = bridge.snapshot();
  assert.equal(events.length, 1);
  assert.equal(events[0].text, '检测到事件');
  assert.ok(events[0].receivedAtMs > 1);
  bridge.stop();
  await tick();
  assert.deepEqual(JSON.parse(socket.sent.at(-1)), { type: 'stop' });
  assert.equal(socket.closed, true);
  assert.equal(bridge.snapshot().phase, 'stopped');
});

test('Flow has bounded live sends and resumes on a keyframe with cached parameters after loss', async () => {
  const { bridge, sockets } = setup();
  bridge.submit(parameters);
  await start(bridge);
  const [socket] = sockets;
  socket.receive({ type: 'status', text: '等图传', acceptFrames: true });
  bridge.submit(nal(1));
  assert.equal(socket.binary().length, 0);
  let releaseSend;
  socket.sendBinary = () => new Promise(resolve => { releaseSend = resolve; });
  bridge.submit(nal(19));
  for (let index = 0; index < 13; index++) bridge.submit(nal(1));
  bridge.submit(nal(20));
  assert.equal(socket.binary().length, 1);
  assert.deepEqual([...new Uint8Array(socket.binary()[0])], [...parameters, ...nal(19)]);
  socket.sendBinary = undefined;
  releaseSend(true);
  await tick();
  assert.equal(bridge.snapshot().sentFrames, 2);
  assert.equal(bridge.snapshot().droppedFrames, 14);
  assert.deepEqual([...new Uint8Array(socket.binary()[1])], [...parameters, ...nal(20)]);
  bridge.resetVideo();
  bridge.submit(nal(19));
  assert.equal(socket.binary().length, 2);
  bridge.submit(parameters);
  bridge.submit(nal(19));
  await tick();
  assert.equal(socket.binary().length, 3);
  bridge.stop();
});

test('Flow requests a startup keyframe only after the relay accepts live frames', async (t) => {
  const timers = mockTimeouts(t);
  let requests = 0;
  const { bridge, sockets } = setup(() => { requests++; });
  bridge.submit(parameters);
  await start(bridge);
  const [socket] = sockets;
  assert.equal(requests, 0);
  socket.receive({ type: 'status', acceptFrames: true });
  socket.receive({ type: 'status', acceptFrames: true });
  assert.equal(requests, 1);
  bridge.submit(nal(1));
  bridge.submit(nal(19));
  await tick();
  assert.equal(bridge.snapshot().sentFrames, 1);
  assert.equal(timers.size, 0);
  assert.equal(requests, 1);
  bridge.stop();
});

test('Flow keeps retrying while waiting and preserves aircraft cooldown across restarts', async (t) => {
  const timers = mockTimeouts(t);
  let requests = 0;
  const { bridge, sockets } = setup(() => { requests++; });
  await start(bridge);
  sockets[0].receive({ type: 'status', acceptFrames: false });
  assert.equal(requests, 0);
  sockets[0].receive({ type: 'status', acceptFrames: true });
  assert.equal(requests, 1);
  assert.equal(timers.size, 1);
  const [retryId, retry] = [...timers][0];
  assert.ok(retry.delay > 5000);
  timers.delete(retryId);
  retry.callback();
  assert.equal(requests, 2);
  assert.equal(timers.size, 1);
  bridge.stop();
  await tick();
  await start(bridge);
  sockets[1].receive({ type: 'status', acceptFrames: true });
  assert.equal(requests, 2);
  const [nextRetryId, nextRetry] = [...timers][0];
  timers.delete(nextRetryId); nextRetry.callback();
  assert.equal(requests, 3);
  bridge.stop();
  await tick();
  assert.equal(timers.size, 0);
  assert.equal(requests, 3);
});

test('Flow ignores a retired connection and reports a new session failure without treating it as detection', async () => {
  const { bridge, sockets } = setup();
  await start(bridge);
  bridge.stop();
  await start(bridge);
  sockets[0].receive({ type: 'error', text: '过期错误' });
  assert.equal(bridge.snapshot().phase, 'connecting');
  sockets[1].receive({ type: 'error', text: '分析服务不可用' });
  assert.deepEqual(bridge.snapshot(), { phase: 'error', label: '分析服务不可用',
    events: [], sentFrames: 0, droppedFrames: 0 });
  assert.equal(sockets[1].closed, true);
});

test('Flow preserves the timeline when a recorded source ends normally', async () => {
  const { bridge, sockets } = setup();
  await start(bridge);
  const [socket] = sockets;
  socket.receive({ type: 'status', text: '就绪', acceptFrames: false });
  socket.receive({ type: 'text', text: '录制画面分析' });
  socket.receive({ type: 'status', text: '观察已停止', stopped: true });
  socket.handlers.get('close')();
  assert.equal(bridge.snapshot().phase, 'stopped');
  assert.equal(bridge.snapshot().events[0].text, '录制画面分析');
});

test('Flow reports starting once and forwards PC video state synchronously before the next event', async () => {
  const calls=[];const {bridge,sockets}=setup();
  bridge.submit(parameters);
  await bridge.start('wss://bridge.example/flow','','watch',{
    onVideoInput:accept=>calls.push('input:'+accept),onVideoState:state=>calls.push(state),
    onEvent:event=>calls.push(event.text),onClosed:()=>calls.push('closed')});
  const socket=sockets[0];
  socket.receive({type:'status',acceptFrames:true});
  socket.receive({type:'status',acceptFrames:true});
  bridge.submit(nal(19));await tick();
  socket.receive({type:'status',videoState:'live'});
  socket.receive({type:'status',videoState:'live'});
  socket.receive({type:'text',text:'first event'});
  socket.receive({type:'status',videoState:'recovering'});
  socket.receive({type:'text',text:'second event'});
  assert.deepEqual(calls.filter(x=>!x.startsWith('input:')),['starting','live','first event','recovering','second event']);
  bridge.stop();
  socket.receive({type:'status',videoState:'live'});
  assert.equal(calls.at(-1),'closed');
});

test('only the current accepting connection can announce actual cloud video reads', async () => {
  const { bridge, sockets } = setup();
  const states = [];
  const listener = { onVideoInput() {}, onEvent() {}, onClosed() {}, onCloudReadState(state) { states.push(state); } };
  await bridge.start('wss://bridge.example/flow', '', 'watch', listener);
  const first = sockets[0];
  first.receive({ type: 'status', cloudReadState: 'reading' });
  first.receive({ type: 'status', acceptFrames: true, cloudReadState: 'waiting' });
  first.receive({ type: 'status', videoState: 'live' });
  first.receive({ type: 'status', cloudReadState: 'unknown' });
  first.receive({ type: 'status', cloudReadState: 'reading' });
  first.receive({ type: 'status', cloudReadState: 'reading' });
  first.receive({ type: 'status', cloudReadState: 'waiting' });
  bridge.stop();
  await bridge.start('wss://bridge.example/flow', '', 'watch', listener);
  first.receive({ type: 'status', cloudReadState: 'reading' });
  sockets[1].receive({ type: 'status', acceptFrames: true, cloudReadState: 'waiting' });
  assert.deepEqual(states, ['waiting', 'reading', 'waiting', 'waiting']);
  bridge.stop();
});

test('Flow actively recovers overflow, reset and malformed live payloads with one cooldown retry', async t=>{
  const timers=mockTimeouts(t);let requests=0;
  const {bridge,sockets}=setup(()=>requests++);bridge.submit(parameters);await start(bridge);
  const socket=sockets[0];socket.receive({type:'status',acceptFrames:true});bridge.submit(nal(19));await tick();
  let release;socket.sendBinary=()=>new Promise(resolve=>{release=resolve;});
  bridge.submit(nal(1));for(let i=0;i<13;i++)bridge.submit(nal(1));
  assert.equal(requests,1);assert.equal(timers.size,2,'one keyframe retry and one in-flight send deadline');
  assert.equal(bridge.uploadSnapshot().lastRecoveryReason,'queue_overflow');
  for(let i=0;i<50;i++)bridge.submit(nal(1));
  assert.equal(timers.size,2,'dropping delta frames must not create per-frame requests');
  let [id,timer]=[...timers].find(([,timer])=>timer.delay>2000);timers.delete(id);timer.callback();
  assert.equal(requests,2);assert.equal(timers.size,2);
  socket.sendBinary=undefined;release(true);await tick();bridge.submit(nal(19));await tick();
  assert.equal(timers.size,0);
  bridge.resetVideo();assert.equal(bridge.uploadSnapshot().lastRecoveryReason,'reset');assert.equal(timers.size,1);
  bridge.submit(parameters);bridge.submit(nal(19));await tick();assert.equal(timers.size,0);
  bridge.submit(Uint8Array.of(5,6,7));
  assert.equal(bridge.uploadSnapshot().lastRecoveryReason,'invalid_payload');assert.equal(timers.size,1);
  assert.equal(bridge.uploadSnapshot().keyframeRequests,2);
  assert.ok(bridge.uploadSnapshot().lastSentAtMs>0);
  assert.ok(bridge.uploadSnapshot().lastSendDurationMs>=0);
  bridge.stop();await tick();assert.equal(timers.size,0);
});

test('PC recovery actively requests a new keyframe once under the shared cooldown', async t=>{
  const timers=mockTimeouts(t);let requests=0;
  const {bridge,sockets}=setup(()=>requests++);bridge.submit(parameters);await start(bridge);
  const socket=sockets[0];socket.receive({type:'status',acceptFrames:true});bridge.submit(nal(19));await tick();
  socket.receive({type:'status',videoState:'live'});
  socket.receive({type:'status',videoState:'recovering'});
  socket.receive({type:'status',videoState:'recovering'});
  assert.equal(requests,1);assert.equal(timers.size,1);
  const [id,timer]=[...timers][0];timers.delete(id);timer.callback();
  assert.equal(requests,2);assert.equal(timers.size,1);
  const stale=[...timers][0][1];bridge.stop();await tick();
  stale.callback();assert.equal(requests,2);assert.equal(timers.size,0);
});

test('video-state callbacks can stop a connection without any later callback or keyframe request', async t=>{
  const timers=mockTimeouts(t);let requests=0;const calls=[];
  const {bridge,sockets}=setup(()=>requests++);
  await bridge.start('wss://bridge.example/flow','','watch',{
    onVideoInput:()=>calls.push('input'),onVideoState:state=>{calls.push(state);bridge.stop();},
    onEvent:()=>calls.push('event'),onClosed:()=>calls.push('closed')});
  sockets[0].receive({type:'status',acceptFrames:true,videoState:'live'});
  await tick();assert.deepEqual(calls,['starting','closed']);assert.equal(requests,0);assert.equal(timers.size,0);
});

test('PC recovery after cooldown requests promptly and duplicate recovery statuses do not repeat it', async t=>{
  const timers=mockTimeouts(t);let requests=0;
  const {bridge,sockets}=setup(()=>requests++);bridge.submit(parameters);await start(bridge);
  const socket=sockets[0];socket.receive({type:'status',acceptFrames:true});bridge.submit(nal(19));await tick();
  socket.receive({type:'status',videoState:'live'});timers.advance(6000);
  socket.receive({type:'status',videoState:'recovering'});
  assert.equal(requests,2);assert.equal(timers.size,1);
  socket.receive({type:'status',videoState:'recovering'});
  assert.equal(requests,2);assert.equal(bridge.uploadSnapshot().recoveries,1);
  bridge.submit(nal(19));await tick();assert.equal(timers.size,0);
  bridge.stop();await tick();
});

test('old send completions and retry callbacks cannot alter a replacement connection', async t=>{
  const timers=mockTimeouts(t);let requests=0;
  const {bridge,sockets}=setup(()=>requests++);bridge.submit(parameters);await start(bridge);
  const old=sockets[0];old.receive({type:'status',acceptFrames:true});
  const stale=[...timers][0][1];let finish;
  old.sendBinary=()=>new Promise(resolve=>{finish=resolve;});bridge.submit(nal(19));
  bridge.stop();await tick();await start(bridge);
  sockets[1].receive({type:'status',acceptFrames:true});
  const pendingBefore=timers.size;stale.callback();finish(true);await tick();
  assert.equal(requests,1);assert.equal(timers.size,pendingBefore);
  assert.equal(bridge.snapshot().sentFrames,0);assert.equal(bridge.uploadSnapshot().lastSentAtMs,undefined);
  bridge.stop();await tick();
});

test('invalid empty, oversized and malformed Annex B packets enter recovery without uploads', async t=>{
  const timers=mockTimeouts(t);let requests=0;
  const {bridge,sockets}=setup(()=>requests++);bridge.submit(parameters);await start(bridge);
  sockets[0].receive({type:'status',acceptFrames:true});bridge.submit(nal(19));await tick();
  for(const invalid of [new Uint8Array(0),new Uint8Array(2*1024*1024+1),Uint8Array.of(0,0,0,1,38),
    Uint8Array.of(0,0,0,1,128,1,128),Uint8Array.of(0,0,0,1,38,0,128)])bridge.submit(invalid);
  assert.equal(sockets[0].binary().length,1);assert.equal(requests,1);assert.equal(timers.size,1);
  assert.equal(bridge.uploadSnapshot().lastRecoveryReason,'invalid_payload');
  bridge.stop();await tick();
});

test('stale PC live heartbeats cannot resume decisions before a recovery keyframe is sent successfully', async()=>{
  const states=[];const {bridge,sockets}=setup();bridge.submit(parameters);
  await bridge.start('wss://bridge.example/flow','','watch',{
    onVideoInput:()=>{},onVideoState:state=>states.push(state),onEvent:()=>{},onClosed:()=>{}});
  const socket=sockets[0];socket.receive({type:'status',acceptFrames:true});
  socket.receive({type:'status',videoState:'live'});assert.deepEqual(states,['starting']);
  bridge.submit(nal(19));await tick();socket.receive({type:'status',videoState:'live'});
  assert.deepEqual(states,['starting','live']);
  bridge.submit(Uint8Array.of(5,6,7));socket.receive({type:'status',videoState:'live'});
  assert.equal(states.at(-1),'recovering');
  let finish;socket.sendBinary=()=>new Promise(resolve=>{finish=resolve;});
  bridge.submit(nal(19));socket.receive({type:'status',videoState:'live'});
  assert.equal(states.at(-1),'recovering');
  finish(true);await tick();socket.receive({type:'status',videoState:'live'});
  assert.equal(states.at(-1),'live');bridge.stop();
});

test('the first PC stall after local recovery re-arms keyframes without repeated duplicate discards', async t=>{
  const timers=mockTimeouts(t);let requests=0;const {bridge,sockets}=setup(()=>requests++);
  bridge.submit(parameters);await start(bridge);const socket=sockets[0];
  socket.receive({type:'status',acceptFrames:true});bridge.submit(nal(19));await tick();
  socket.receive({type:'status',videoState:'live'});
  bridge.submit(Uint8Array.of(5,6,7));bridge.submit(nal(19));await tick();
  assert.equal(timers.size,0);assert.equal(bridge.uploadSnapshot().recoveries,1);
  socket.receive({type:'status',videoState:'recovering'});
  assert.equal(timers.size,1);assert.equal(bridge.uploadSnapshot().recoveries,2);
  socket.receive({type:'status',videoState:'recovering'});
  assert.equal(bridge.uploadSnapshot().recoveries,2);
  bridge.submit(nal(19));await tick();assert.equal(timers.size,0);
  socket.receive({type:'status',videoState:'recovering'});
  assert.equal(timers.size,0);assert.equal(bridge.uploadSnapshot().recoveries,2);
  bridge.stop();await tick();
});

test('idle uploads start immediately and backlog coalesces three ordered blocks without changing sentFrames', async t=>{
  const timers=mockTimeouts(t);const {bridge,sockets}=setup();bridge.submit(parameters);await start(bridge);
  const socket=sockets[0];socket.receive({type:'status',acceptFrames:true});
  let finish;socket.sendBinary=()=>new Promise(resolve=>{finish=resolve;});
  bridge.submit(nal(19));assert.equal(socket.binary().length,1,'never wait to fill the first batch');
  const blocks=[nal(1),nal(2),nal(3),nal(4),nal(5)];
  for(const block of blocks)bridge.submit(block);
  timers.advance(20);socket.sendBinary=undefined;finish(true);await tick();
  assert.deepEqual(socket.binary().slice(1).map(bytes=>[...new Uint8Array(bytes)]),
    [[...blocks[0],...blocks[1],...blocks[2]],[...blocks[3],...blocks[4]]]);
  assert.equal(bridge.snapshot().sentFrames,6);
  const upload=bridge.uploadSnapshot();
  assert.equal(upload.sendBatches,3);assert.equal(upload.maxBatchFrames,3);
  assert.equal(upload.maxQueueDepth,5);assert.equal(upload.maxQueueWaitMs,20);
  assert.equal(upload.maxSendDurationMs,20);bridge.stop();await tick();assert.equal(timers.size,0);
});

test('large blocks stay standalone and backlog preserves the two MiB websocket message limit',async()=>{
  const {bridge,sockets}=setup();bridge.submit(parameters);await start(bridge);
  const socket=sockets[0];socket.receive({type:'status',acceptFrames:true});
  let finish;socket.sendBinary=()=>new Promise(resolve=>{finish=resolve;});bridge.submit(nal(19));
  const big=new Uint8Array(1024*1024+1);big.fill(128);big.set(nal(1));
  const other=nal(2),last=nal(3);bridge.submit(big);bridge.submit(other);bridge.submit(last);
  socket.sendBinary=undefined;finish(true);await tick();
  assert.equal(socket.binary().length,3);assert.deepEqual(new Uint8Array(socket.binary()[1]),big);
  assert.deepEqual([...new Uint8Array(socket.binary()[2])],[...other,...last]);
  assert.ok(socket.binary().every(bytes=>bytes.byteLength<=2*1024*1024));
  assert.equal(bridge.snapshot().sentFrames,4);bridge.stop();
});

test('a queued block expires at 120ms without needing another input and old send cannot clear recovery',async t=>{
  const timers=mockTimeouts(t),states=[];const {bridge,sockets}=setup();bridge.submit(parameters);
  await bridge.start('wss://bridge.example/flow','','watch',{
    onVideoInput(){},onEvent(){},onClosed(){},onVideoState:state=>states.push(state)});
  const socket=sockets[0];socket.receive({type:'status',acceptFrames:true});bridge.submit(nal(19));await tick();
  socket.receive({type:'status',videoState:'live'});
  let finish;socket.sendBinary=()=>new Promise(resolve=>{finish=resolve;});bridge.submit(nal(1));bridge.submit(nal(2));
  const entry=[...timers].find(([,timer])=>timer.delay===120);assert.ok(entry,'queue deadline must have a timer');
  timers.delete(entry[0]);entry[1].callback();
  assert.equal(bridge.uploadSnapshot().lastRecoveryReason,'queue_timeout');
  assert.equal(bridge.uploadSnapshot().maxQueueWaitMs,120);
  assert.equal(states.at(-1),'recovering');assert.equal(bridge.snapshot().droppedFrames,1);
  bridge.submit(nal(3));assert.equal(bridge.snapshot().droppedFrames,2);
  socket.receive({type:'status',videoState:'live'});assert.equal(states.at(-1),'recovering');
  socket.sendBinary=undefined;finish(true);await tick();
  socket.receive({type:'status',videoState:'live'});assert.equal(states.at(-1),'recovering');
  bridge.submit(nal(19));await tick();socket.receive({type:'status',videoState:'live'});
  assert.equal(states.at(-1),'live');bridge.stop();await tick();assert.equal(timers.size,0);
});

test('a stalled send closes after two seconds and a late completion cannot update a replacement session',async t=>{
  const timers=mockTimeouts(t);const {bridge,sockets}=setup();bridge.submit(parameters);await start(bridge);
  const socket=sockets[0];socket.receive({type:'status',acceptFrames:true});
  let finish;socket.sendBinary=()=>new Promise(resolve=>{finish=resolve;});bridge.submit(nal(19));
  const entry=[...timers].find(([,timer])=>timer.delay===2000);assert.ok(entry,'in-flight send must be bounded');
  timers.delete(entry[0]);entry[1].callback();
  assert.equal(bridge.snapshot().phase,'error');assert.equal(socket.closed,true);
  assert.equal(bridge.uploadSnapshot().maxSendDurationMs,2000);
  await start(bridge);finish(true);await tick();
  assert.equal(bridge.snapshot().sentFrames,0);assert.equal(bridge.uploadSnapshot().sendBatches,0);
  assert.equal(bridge.uploadSnapshot().maxSendDurationMs,0);bridge.stop();await tick();assert.equal(timers.size,0);
});

test('reset discards queued blocks and coalesced recovery key only clears after successful batch completion',async()=>{
  const states=[];const {bridge,sockets}=setup();bridge.submit(parameters);
  await bridge.start('wss://bridge.example/flow','','watch',{
    onVideoInput(){},onEvent(){},onClosed(){},onVideoState:state=>states.push(state)});
  const socket=sockets[0];socket.receive({type:'status',acceptFrames:true});bridge.submit(nal(19));await tick();
  let oldFinish;socket.sendBinary=()=>new Promise(resolve=>{oldFinish=resolve;});bridge.submit(nal(1));bridge.submit(nal(2));
  bridge.resetVideo();bridge.submit(parameters);bridge.submit(nal(19));bridge.submit(nal(3));
  let recoveryFinish;socket.sendBinary=()=>new Promise(resolve=>{recoveryFinish=resolve;});oldFinish(true);await tick();
  assert.equal(socket.binary().length,3);socket.receive({type:'status',videoState:'live'});
  assert.equal(states.at(-1),'recovering');
  assert.deepEqual([...new Uint8Array(socket.binary()[2])],[...parameters,...nal(19),...nal(3)]);
  socket.sendBinary=undefined;recoveryFinish(true);await tick();socket.receive({type:'status',videoState:'live'});
  assert.equal(states.at(-1),'live');assert.equal(bridge.snapshot().sentFrames,4);
  assert.equal(bridge.snapshot().droppedFrames,2,'discard the queued delta and the parameter-only recovery input');bridge.stop();
});

test('the four MiB queue limit recovers even below the block count limit',async t=>{
  const timers=mockTimeouts(t);const {bridge,sockets}=setup();bridge.submit(parameters);await start(bridge);
  const socket=sockets[0];socket.receive({type:'status',acceptFrames:true});
  let finish;socket.sendBinary=()=>new Promise(resolve=>{finish=resolve;});bridge.submit(nal(19));
  const large=new Uint8Array(2*1024*1024);large.fill(128);large.set(nal(1));
  bridge.submit(large);bridge.submit(large);bridge.submit(nal(2));
  assert.equal(bridge.uploadSnapshot().lastRecoveryReason,'queue_overflow');
  assert.equal(bridge.snapshot().droppedFrames,3);assert.equal(bridge.uploadSnapshot().maxQueueDepth,2);
  socket.sendBinary=undefined;finish(true);await tick();assert.equal(socket.binary().length,1);
  bridge.stop();await tick();assert.equal(timers.size,0);
});

test('a failed merged send records its duration without counting unsent blocks or reporting live',async t=>{
  const timers=mockTimeouts(t);const {bridge,sockets}=setup();bridge.submit(parameters);await start(bridge);
  const socket=sockets[0];socket.receive({type:'status',acceptFrames:true});
  let finish;socket.sendBinary=()=>new Promise(resolve=>{finish=resolve;});bridge.submit(nal(19));
  bridge.submit(nal(1));bridge.submit(nal(2));
  socket.sendBinary=()=>{timers.advance(30);throw Error('synthetic failure');};finish(true);await tick();
  assert.equal(bridge.snapshot().phase,'error');assert.equal(bridge.snapshot().sentFrames,1);
  assert.equal(bridge.uploadSnapshot().sendBatches,1);assert.equal(bridge.uploadSnapshot().maxSendDurationMs,30);
  assert.equal(timers.size,0);
});

test('queue recovery observer can reenter with a newer keyframe without uploading the older overflowing input',async t=>{
  mockTimeouts(t);const {bridge,sockets}=setup();bridge.submit(parameters);
  const newest=nal(20);await bridge.start('wss://bridge.example/flow','','watch',{
    onVideoInput(){},onEvent(){},onClosed(){},
    onVideoState:state=>{if(state==='recovering')bridge.submit(newest);}});
  const socket=sockets[0];socket.receive({type:'status',acceptFrames:true});
  let finish;socket.sendBinary=()=>new Promise(resolve=>{finish=resolve;});bridge.submit(nal(19));
  for(let i=0;i<13;i++)bridge.submit(nal(1));
  socket.sendBinary=undefined;finish(true);await tick();
  assert.equal(socket.binary().length,2);
  assert.deepEqual([...new Uint8Array(socket.binary()[1])],[...parameters,...newest]);
  assert.equal(bridge.snapshot().sentFrames,2);bridge.stop();await tick();
});

test('queue recovery observer may stop and replace the connection without reviving old queue timers',async t=>{
  const timers=mockTimeouts(t);const {bridge,sockets}=setup();bridge.submit(parameters);
  await bridge.start('wss://bridge.example/flow','','watch',{
    onVideoInput(){},onEvent(){},onClosed(){},onVideoState:state=>{if(state==='recovering')bridge.stop();}});
  const socket=sockets[0];socket.receive({type:'status',acceptFrames:true});
  let finish;socket.sendBinary=()=>new Promise(resolve=>{finish=resolve;});bridge.submit(nal(19));bridge.submit(nal(1));
  const [id,queue]=[...timers].find(([,timer])=>timer.delay===120);timers.delete(id);queue.callback();
  await tick();await start(bridge);const dropped=bridge.snapshot().droppedFrames;
  queue.callback();finish(true);await tick();
  assert.equal(bridge.snapshot().phase,'connecting');assert.equal(bridge.snapshot().sentFrames,0);
  assert.equal(bridge.snapshot().droppedFrames,dropped);bridge.stop();await tick();assert.equal(timers.size,0);
});
