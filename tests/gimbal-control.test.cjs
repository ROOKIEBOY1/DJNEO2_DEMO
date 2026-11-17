const { test } = require('node:test');
const assert = require('node:assert/strict');
const { GimbalControl } = require('../entry/src/main/ets/core/domain/GimbalControl.ets');

const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
function rig(send) {
  let now = 10000, nextId = 0;
  const tasks = new Map(), sent = [], logs = [];
  const context = { identity: '1:7', ready: true,
    pose: { observedAtMs: now, pitchRaw: 10 }, poseAgeMs: 0, pendingPackets: 0 };
  const port = {
    context: () => context, nowMs: () => now,
    schedule(callback, delayMs) { const id = ++nextId; tasks.set(id, { at: now + delayMs, callback }); return id; },
    cancel(id) { tasks.delete(id); },
    sendSpeed(speed) { sent.push({ speed, at: now, identity: context.identity }); return send ? send(speed) : Promise.resolve(); },
    log(message) { logs.push(message); }
  };
  const control = new GimbalControl(port);
  async function advance(ms, freshPose = true) {
    const until = now + ms;
    while (true) {
      const entry = [...tasks].sort((a, b) => a[1].at - b[1].at).find(([, item]) => item.at <= until);
      if (!entry) break;
      now = entry[1].at; tasks.delete(entry[0]);
      if (freshPose) { context.pose = { ...context.pose, observedAtMs: now }; context.poseAgeMs = 0; }
      entry[1].callback(); await flush();
    }
    now = until;
    if (freshPose) { context.pose = { ...context.pose, observedAtMs: now }; context.poseAgeMs = 0; }
    await flush();
  }
  return { control, context, sent, logs, tasks, advance, now: () => now,
    setNow: value => { now = value; }, setLogger: callback => { port.log = callback; },
    sample(pitchRaw, observedAtMs = now, age = 0) {
      context.pose = { pitchRaw, observedAtMs }; context.poseAgeMs = age; control.observe();
    } };
}

test('a 200ms pulse sends four bounded positive speeds then one independent zero candidate', async () => {
  const f = rig(); f.control.pulse('up', .2); await flush();
  await f.advance(199);
  assert.equal(f.control.snapshot().active, true);
  assert.deepEqual(f.sent, [0, 50, 100, 150].map(ms => ({ speed: 100, at: 10000 + ms, identity: '1:7' })));
  await f.advance(1);
  assert.equal(f.control.snapshot().active, false);
  assert.equal(f.control.snapshot().state, 'checking');
  assert.equal(f.sent.at(-1).speed, 0);
  await f.advance(500);
  assert.equal(f.sent.filter(item => item.speed !== 0).length, 4);
  assert.equal(f.control.snapshot().state, 'settled');
  assert.match(f.control.snapshot().message, /姿态稳定/);
  assert.equal(f.control.snapshot().available, true);
  assert.equal(f.tasks.size, 0);
  assert.ok(f.logs.some(message => /开始/.test(message)));
  assert.ok(f.logs.some(message => /结束|停止/.test(message)));
});

test('down pulse uses negative raw speed and early release stops all nonzero continuation', async () => {
  const f = rig(); f.control.pulse('down', .2); await flush(); await f.advance(60);
  f.control.stop('松手'); f.control.stop('重复松手'); await f.advance(300);
  assert.deepEqual(f.sent.map(item => item.speed), [-100, -100, 0]);
  assert.equal(f.sent.at(-1).at, 10060);
});

test('a repeated or opposite direction cannot extend the owner deadline or queue a second action', async () => {
  const f = rig(); f.control.pulse('up', .2); await flush(); await f.advance(100);
  assert.throws(() => f.control.pulse('up', .2));
  assert.throws(() => f.control.pulse('down', .2));
  await f.advance(100);
  assert.equal(f.sent.at(-1).at, 10200);
  assert.equal(f.sent.at(-1).speed, 0);
  await f.advance(500);
  assert.deepEqual(f.sent.map(item => item.speed), [100, 100, 100, 100, 0]);
});

test('a delayed nonzero send callback neither queues nonzero writes nor delays the hard-stop zero', async () => {
  let resolveSend;
  const f = rig(speed => speed ? new Promise(resolve => { resolveSend = resolve; }) : Promise.resolve());
  f.control.pulse('up', .2); await f.advance(200);
  assert.deepEqual(f.sent.map(item => [item.speed, item.at]), [[100, 10000], [0, 10200]]);
  resolveSend(); await flush(); await f.advance(100);
  assert.deepEqual(f.sent.map(item => item.speed), [100, 0]);
});

test('send rejection ends nonzero output and attempts a zero candidate without unhandled rejection', async () => {
  const f = rig(speed => speed ? Promise.reject(new Error('radio error')) : Promise.resolve());
  f.control.pulse('up', .2); await flush(); await f.advance(300);
  assert.deepEqual(f.sent.map(item => item.speed), [100, 0]);
  assert.equal(f.control.snapshot().active, false);
  assert.ok(f.logs.some(message => /radio error/.test(message)));
});

test('a synchronously thrown send error also ends nonzero output', async () => {
  const f = rig(speed => { if (speed) throw new Error('sync error'); return Promise.resolve(); });
  f.control.pulse('up', .2); await flush(); await f.advance(300);
  assert.deepEqual(f.sent.map(item => item.speed), [100, 0]);
  assert.ok(f.logs.some(message => /sync error/.test(message)));
});

test('zero send failure is reported without restarting motion', async () => {
  const f = rig(speed => speed ? Promise.resolve() : Promise.reject(new Error('zero failed')));
  f.control.pulse('up', .2); await flush(); await f.advance(200);
  assert.equal(f.control.snapshot().active, false);
  assert.ok(f.logs.some(message => /zero failed/.test(message)));
  await f.advance(100);
  assert.equal(f.sent.filter(item => item.speed === 0).length, 1);
});

for (const [name, modify] of [
  ['unready link', c => { c.ready = false; }],
  ['stale pose', c => { c.poseAgeMs = 501; }],
  ['future pose', c => { c.poseAgeMs = -1; }],
  ['unknown pose age', c => { delete c.poseAgeMs; }],
  ['missing pose', c => { delete c.pose; }],
  ['invalid pitch', c => { c.pose.pitchRaw = NaN; }],
  ['invalid timestamp', c => { c.pose.observedAtMs = Infinity; }],
  ['pending previous packets', c => { c.pendingPackets = 1; }],
  ['invalid pending count', c => { c.pendingPackets = NaN; }],
  ['missing identity', c => { c.identity = ''; }]
]) test(`pulse rejects ${name} without sending`, () => {
  const f = rig(); modify(f.context);
  assert.equal(f.control.snapshot().available, false);
  assert.throws(() => f.control.pulse('up', .2));
  assert.equal(f.sent.length, 0);
});

test('invalid direction and invalid monotonic start time are rejected before send', () => {
  const f = rig(); assert.throws(() => f.control.pulse('left'));
  f.setNow(NaN); assert.throws(() => f.control.pulse('up', .2));
  assert.equal(f.sent.length, 0);
});

for (const [name, mutate] of [
  ['link loss', c => { c.ready = false; }],
  ['stale telemetry', c => { c.poseAgeMs = 501; }]
]) test(`${name} during motion ends nonzero output in the same identity`, async () => {
  const f = rig(); f.control.pulse('up', .2); await flush();
  mutate(f.context); f.control.observe(); await f.advance(200, false);
  assert.deepEqual(f.sent.map(item => item.speed), [100, 0]);
  assert.equal(f.control.snapshot().active, false);
});

test('session replacement retires the old owner without sending zero to the new aircraft session', async () => {
  let rejectOld;
  const f = rig(speed => speed ? new Promise((resolve, reject) => { rejectOld = reject; }) : Promise.resolve());
  f.control.pulse('up', .2);
  f.context.identity = '2:8'; f.control.observe();
  assert.equal(f.control.snapshot().state, 'idle');
  assert.equal(f.tasks.size, 0);
  assert.equal(f.sent.length, 1);
  rejectOld(new Error('late old failure')); await flush();
  assert.equal(f.control.snapshot().state, 'idle');
  assert.equal(f.sent.length, 1);
});

test('retire invalidates late callbacks and timers before a replacement pulse', async () => {
  let resolveOld;
  let first = true;
  const f = rig(speed => speed && first ? (first = false, new Promise(resolve => { resolveOld = resolve; })) : Promise.resolve());
  f.control.pulse('up', .2); f.control.retire();
  f.context.identity = '2:9'; f.control.pulse('down', .2); await flush();
  resolveOld(); await flush(); await f.advance(200);
  assert.deepEqual(f.sent.map(item => [item.speed, item.identity]),
    [[100, '1:7'], [-100, '2:9'], [-100, '2:9'], [-100, '2:9'], [-100, '2:9'], [0, '2:9']]);
});

test('transport acknowledgement is required before beginning the fresh stable-pose window', async () => {
  const f = rig(); f.control.pulse('up', .2); await flush(); await f.advance(200);
  f.context.pendingPackets = 1; await f.advance(500);
  assert.equal(f.control.snapshot().state, 'checking');
  assert.equal(f.control.snapshot().available, false);
  assert.throws(() => f.control.pulse('down', .2));
  f.context.pendingPackets = 0; await f.advance(300);
  assert.equal(f.control.snapshot().state, 'checking', '300ms includes the first sample, which starts the window');
  await f.advance(50);
  assert.equal(f.control.snapshot().state, 'settled');
});

test('repeated or old pose reports cannot confirm a stopped pulse', async () => {
  const f = rig(); f.control.pulse('up', .2); await flush(); await f.advance(200);
  await f.advance(1500, false);
  assert.equal(f.control.snapshot().state, 'unconfirmed');
  assert.match(f.control.snapshot().message, /姿态.*待核对/);
  assert.equal(f.control.snapshot().available, true, 'a native task can keep moving the gimbal after manual output ends');
  assert.equal(f.tasks.size, 0);
  const at = f.now(); f.sample(10, at);
  for (let n = 1; n <= 3; n++) { await f.advance(100, false); f.sample(10, at + n * 100); }
  assert.equal(f.control.snapshot().state, 'settled', 'later genuinely fresh samples can recover the pending check');
});

test('the last pose received before transport acknowledgement cannot start the stable window', async () => {
  const f = rig(); f.control.pulse('up', .2); await flush(); await f.advance(200);
  f.context.pendingPackets = 1; await f.advance(200);
  f.context.pendingPackets = 0; f.control.observe();
  await f.advance(300, false); f.sample(10);
  await f.advance(50, false); f.sample(10);
  assert.equal(f.control.snapshot().state, 'checking', 'the stability interval starts with the first post-ACK pose');
  for (let n = 0; n < 5; n++) { await f.advance(50, false); f.sample(10); }
  assert.equal(f.control.snapshot().state, 'settled');
});

test('pose changes reset stability instead of mistaking a moving gimbal for settled', async () => {
  const f = rig(); f.control.pulse('up', .2); await flush(); await f.advance(200);
  for (let n = 0; n < 10; n++) { await f.advance(100, false); f.sample(10 + n * 3); }
  assert.equal(f.control.snapshot().state, 'checking');
  await f.advance(350);
  assert.equal(f.control.snapshot().state, 'settled');
});

test('stale stable-looking pose and clock rollback cannot prove stability', async () => {
  const f = rig(); f.control.pulse('up', .2); await flush(); await f.advance(200);
  f.context.poseAgeMs = 1000; await f.advance(400, false);
  assert.equal(f.control.snapshot().state, 'checking');
  f.setNow(9999); f.sample(10, 11000);
  assert.notEqual(f.control.snapshot().state, 'settled');
});

test('backward or frozen monotonic time during motion cannot prolong nonzero continuation', async () => {
  const f = rig(); f.control.pulse('up', .2); await flush();
  f.setNow(9999); f.control.observe(); await flush();
  assert.deepEqual(f.sent.map(item => item.speed), [100, 0]);
  assert.equal(f.control.snapshot().active, false);
});

test('a slow or reentrant start logger cannot send the first nonzero speed after the deadline', async () => {
  const f = rig();
  f.setLogger(message => { f.logs.push(message); if (/点动开始/.test(message)) f.setNow(10201); });
  f.control.pulse('up', .2); await flush();
  assert.deepEqual(f.sent.map(item => item.speed), [0]);
  assert.equal(f.control.snapshot().active, false);
});

test('default pulse uses 0.5 seconds rather than the ground probe duration',async()=>{
  const f=rig();f.control.pulse('up');await flush();await f.advance(499);
  assert.equal(f.control.snapshot().active,true);await f.advance(1);
  assert.equal(f.sent.at(-1).speed,0);assert.equal(f.sent.at(-1).at,10500);
});

test('run completes a timed basic command without waiting for posture stability',async()=>{
  const f=rig();let complete=false;
  const operation=f.control.run('down',1.25).then(()=>{complete=true;});
  await flush();await f.advance(1249);assert.equal(complete,false);
  await f.advance(1);await operation;
  assert.equal(complete,true);assert.equal(f.sent.at(-1).speed,0);assert.equal(f.sent.at(-1).at,11250);
  assert.equal(f.control.snapshot().state,'checking');assert.equal(f.control.snapshot().available,true);
  f.control.pulse('up',.1);await flush();await f.advance(100);assert.equal(f.sent.at(-1).at,11350);
});

test('valid durations include the 0.1 second minimum and 10 second maximum',async()=>{
  for(const seconds of [.1,10]){const f=rig();const operation=f.control.run('up',seconds);
    await flush();await f.advance(seconds*1000);await operation;
    assert.equal(f.sent.at(-1).at,10000+seconds*1000);assert.equal(f.sent.at(-1).speed,0);
    assert.ok(f.sent.filter(x=>x.speed!==0).every(x=>x.at<10000+seconds*1000));}
});

test('invalid durations reject both pulse and run before any write',async()=>{
  for(const seconds of [0,.09,10.01,NaN,Infinity,-1,'1',undefined]){
    const f=rig();if(seconds!==undefined)assert.throws(()=>f.control.pulse('up',seconds));
    await assert.rejects(f.control.run('up',seconds));assert.equal(f.sent.length,0);}
});

test('run cancellation attempts zero then rejects without sending a flight command',async()=>{
  const f=rig();const operation=f.control.run('up',1);const rejection=assert.rejects(operation,/取消|停止/);
  await flush();await f.advance(75);f.control.stop('用户停止云台');await rejection;await f.advance(1000);
  assert.deepEqual(f.sent.map(x=>x.speed),[100,100,0]);
});

test('link loss rejects a running command and independently attempts zero',async()=>{
  const f=rig();const operation=f.control.run('up',1);const rejection=assert.rejects(operation,/状态|连接/);
  await flush();f.context.ready=false;f.control.observe();await rejection;
  assert.deepEqual(f.sent.map(x=>x.speed),[100,0]);
});

test('retired run rejects and never writes into the replacement session',async()=>{
  const f=rig();const operation=f.control.run('up',1);const rejection=assert.rejects(operation,/会话|清理/);
  await flush();f.context.identity='2:8';f.control.observe();await rejection;
  assert.deepEqual(f.sent.map(x=>x.speed),[100]);
});

test('a hanging nonzero callback cannot extend run motion or delay the zero candidate',async()=>{
  let resolveOld;const f=rig(speed=>speed?new Promise(resolve=>{resolveOld=resolve;}):Promise.resolve());
  const operation=f.control.run('up',.1);await f.advance(100);await operation;
  assert.deepEqual(f.sent.map(x=>[x.speed,x.at]),[[100,10000],[0,10100]]);
  resolveOld();await flush();assert.equal(f.sent.length,2);
});

test('zero callback failure rejects run instead of reporting completion',async()=>{
  const f=rig(speed=>speed?Promise.resolve():Promise.reject(Error('zero failed')));
  const operation=f.control.run('up',.1);const rejection=assert.rejects(operation,/zero failed/);
  await flush();await f.advance(100);await rejection;
  assert.deepEqual(f.sent.map(x=>x.speed),[100,100,0]);
});

test('a hanging zero callback has a bounded 500ms wait without extending motion',async()=>{
  const f=rig(speed=>speed?Promise.resolve():new Promise(()=>{}));let finished=false;
  const operation=f.control.run('up',.1);const rejection=assert.rejects(operation,/超时/).then(()=>{finished=true;});
  await flush();await f.advance(100);assert.equal(f.sent.at(-1).speed,0);
  await f.advance(499);assert.equal(finished,false);await f.advance(1);await rejection;
  assert.equal(finished,true);assert.equal(f.sent.filter(x=>x.speed===0).length,1);
});

test('a failed nonzero run reports its error and attempts zero',async()=>{
  const f=rig(speed=>speed?Promise.reject(Error('radio failed')):Promise.resolve());
  const operation=f.control.run('up',.1);const rejection=assert.rejects(operation,/radio failed/);
  await flush();await rejection;assert.deepEqual(f.sent.map(x=>x.speed),[100,0]);
});

test('late zero completion after retire cannot complete or alter a replacement run',async()=>{
  let resolveZero,first=true;
  const f=rig(speed=>!speed&&first?(first=false,new Promise(resolve=>{resolveZero=resolve;})):Promise.resolve());
  const previous=f.control.run('up',.1);const rejection=assert.rejects(previous,/清理|会话/);
  await flush();await f.advance(100);f.control.retire();await rejection;
  f.context.identity='2:9';let complete=false;
  const replacement=f.control.run('down',.2).then(()=>{complete=true;});await flush();
  resolveZero();await flush();assert.equal(complete,false);assert.equal(f.control.snapshot().active,true);
  await f.advance(200);await replacement;assert.equal(complete,true);
});

test('link loss immediately before the hard cutoff rejects rather than reporting a completed run',async()=>{
  const f=rig();const operation=f.control.run('up',.1);const rejection=assert.rejects(operation,/状态|连接/);
  await flush();await f.advance(99);f.context.ready=false;await f.advance(1);await rejection;
  assert.equal(f.sent.at(-1).speed,0);
});

test('stop while waiting for the zero callback cancels the run without duplicating zero',async()=>{
  let resolveZero;const f=rig(speed=>speed?Promise.resolve():new Promise(resolve=>{resolveZero=resolve;}));
  const operation=f.control.run('up',.1);const rejection=assert.rejects(operation,/取消|停止/);
  await flush();await f.advance(100);f.control.stop('取消本次云台');await rejection;
  resolveZero();await flush();assert.equal(f.sent.filter(x=>x.speed===0).length,1);
});
