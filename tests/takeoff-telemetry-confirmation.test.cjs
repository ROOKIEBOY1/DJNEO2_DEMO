const {test}=require('node:test');
const assert=require('node:assert/strict');
const {FlightCommandService}=require('../entry/src/main/ets/core/domain/FlightCommandService.ets');
const {DroneSession}=require('../entry/src/main/ets/core/domain/DroneSession.ets');

async function withClock(body){
  let now=10000,next=0,scheduled,active=true;const timers=new Map();
  const realNow=Date.now,realTimeout=global.setTimeout,realClear=global.clearTimeout;
  function flush(){scheduled=undefined;if(!active||!timers.size)return;
    const [id,timer]=[...timers].sort((a,b)=>a[1].at-b[1].at||a[0]-b[0])[0];
    timers.delete(id);now=Math.max(now,timer.at);timer.fn();if(timers.size)schedule();}
  function schedule(){if(scheduled===undefined)scheduled=setImmediate(flush);}
  Date.now=()=>now;global.setTimeout=(fn,ms)=>{const id=++next;timers.set(id,{at:now+ms,fn});schedule();return id;};
  global.clearTimeout=id=>timers.delete(id);
  try{await body({elapsed:()=>now-10000,sleep:ms=>new Promise(r=>setTimeout(r,ms))});}
  finally{active=false;if(scheduled!==undefined)clearImmediate(scheduled);Date.now=realNow;
    global.setTimeout=realTimeout;global.clearTimeout=realClear;}
}

function fixture(clock,options={}){
  const calls=[];let id=10,generation=4;
  const session={sessionId:()=>id,isActionLinkFresh:()=>true,isReliableLinkFresh:()=>true,
    snapshot:()=>({generation,phase:'ready',telemetry:{flightAgeMs:0,flight:{
      observedAtMs:options.old?9999:Date.now(),modeRaw:clock.elapsed()>=3000?6:11,
      airborne:clock.elapsed()>=2500,motorsOn:true,...options.flight?.()}}}),
    async requestFlight(parameter){calls.push(parameter);await clock.sleep(2000);return options.reply;}};
  return {session,flight:new FlightCommandService(session),calls,replace:()=>{id=11;generation++;}};
}

test('missing takeoff reply is confirmed only by fresh post-request stable hover without sending takeoff again',async()=>{
  await withClock(async clock=>{const f=fixture(clock);const result=await f.flight.takeoff(true);
    assert.equal(result.ok,true);assert.equal(f.flight.snapshot().takeoffAcknowledged,true);
    assert.ok(clock.elapsed()>=3500&&clock.elapsed()<10000);assert.deepEqual(f.calls,[1]);
  });
});

test('old airborne telemetry cannot replace a missing takeoff reply',async()=>{
  await withClock(async clock=>{const f=fixture(clock,{old:true});const result=await f.flight.takeoff(true);
    assert.equal(result.ok,false);assert.equal(f.flight.snapshot().takeoffAcknowledged,false);
    assert.deepEqual(f.calls,[1]);assert.ok(clock.elapsed()<=10000);
  });
});

test('explicit takeoff rejection is never overridden by later airborne telemetry',async()=>{
  await withClock(async clock=>{const f=fixture(clock,{reply:Uint8Array.of(2)});
    assert.equal((await f.flight.takeoff(true)).ok,false);assert.equal(clock.elapsed(),2000);
    assert.equal(f.flight.snapshot().takeoffAcknowledged,false);
  });
});

test('a session change while confirming takeoff cannot authorize the replacement aircraft',async()=>{
  await withClock(async clock=>{const f=fixture(clock);const pending=f.flight.takeoff(true);
    await clock.sleep(3100);f.replace();const result=await pending;
    assert.equal(result.ok,false);assert.equal(f.flight.snapshot().takeoffAcknowledged,false);
    assert.deepEqual(f.calls,[1]);
  });
});

test('a late takeoff ACK cannot acknowledge a new flight generation',async()=>{
  let resolve;const flight=new FlightCommandService({isActionLinkFresh:()=>true,
    requestFlight:()=>new Promise(r=>resolve=r)});
  const pending=flight.takeoff(true);flight.resetForAircraftSession();resolve(Uint8Array.of(0));
  assert.equal((await pending).ok,false);assert.equal(flight.snapshot().takeoffAcknowledged,false);
  assert.equal(flight.snapshot().takeoffSent,false);
});

test('landing during telemetry confirmation cannot revive the takeoff flow',async()=>{
  await withClock(async clock=>{const f=fixture(clock);f.session.centerSticks=async()=>{};
    const pending=f.flight.takeoff(true);await clock.sleep(3100);await f.flight.land();
    assert.equal((await pending).ok,false);assert.equal(f.flight.snapshot().takeoffAcknowledged,false);
    assert.deepEqual(f.calls,[1,2]);
  });
});

for(const reply of [undefined,Uint8Array.of(0)])test(`old aircraft-session flight reply cannot escape into the replacement session (${reply?'ACK':'timeout'})`,async()=>{
  const session=Object.create(DroneSession.prototype);let resolve;
  Object.assign(session,{session:10,generation:4,nextInner:()=>1,nextOuter:()=>8,
    requestReliable:()=>new Promise(r=>resolve=r)});
  const pending=session.requestFlight(1);session.session=11;session.generation=5;resolve(reply);
  await assert.rejects(pending,/会话.*变化/);
});

for(const kind of ['unchanging','future','unstable','motors-only'])test(`missing takeoff reply does not accept ${kind} flight evidence`,async()=>{
  await withClock(async clock=>{
    const f=fixture(clock,{flight:()=>kind==='unchanging'?{observedAtMs:11000}:
      kind==='future'?{observedAtMs:Date.now()+50}:
      kind==='unstable'?{modeRaw:Math.floor(clock.elapsed()/250)%2?6:11}:{airborne:false}});
    assert.equal((await f.flight.takeoff(true)).ok,false);assert.equal(f.flight.snapshot().takeoffAcknowledged,false);
    assert.deepEqual(f.calls,[1]);assert.ok(clock.elapsed()<=10000);
  });
});
