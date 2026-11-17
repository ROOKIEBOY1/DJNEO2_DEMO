const {test}=require('node:test');
const assert=require('node:assert/strict');

async function withClock(body){
  let now=10000,nextId=1,scheduled,active=true;
  const timers=new Map();
  const realNow=Date.now,realTimeout=global.setTimeout,realClear=global.clearTimeout;
  const schedule=()=>{if(scheduled===undefined)scheduled=setImmediate(flush);};
  const flush=()=>{
    scheduled=undefined;if(!active||timers.size===0)return;
    const [id,timer]=[...timers].sort((a,b)=>a[1].at-b[1].at||a[0]-b[0])[0];
    timers.delete(id);now=Math.max(now,timer.at);timer.callback();
    if(timers.size>0)schedule();
  };
  Date.now=()=>now;
  global.setTimeout=(callback,delay)=>{
    const id=nextId++;timers.set(id,{at:now+delay,callback});schedule();return id;
  };
  global.clearTimeout=id=>timers.delete(id);
  try{return await body({now:()=>now,elapsed:()=>now-10000,
    sleep:delay=>new Promise(resolve=>setTimeout(resolve,delay))});}
  finally{
    active=false;if(scheduled!==undefined)clearImmediate(scheduled);
    Date.now=realNow;global.setTimeout=realTimeout;global.clearTimeout=realClear;
  }
}

function controllerWithReadback(backend,image){
  const Module=require('node:module');
  const modulePath=require.resolve('../entry/src/main/ets/core/domain/AppController.ets');
  const originalLoad=Module._load,originalCached=require.cache[modulePath];
  delete require.cache[modulePath];
  Module._load=function(name,parent,main){
    if(name==='libneovideo.so')return backend;
    if(name==='@kit.ImageKit')return {image};
    return originalLoad.call(this,name,parent,main);
  };
  try{return require(modulePath).AppController;}
  finally{
    Module._load=originalLoad;delete require.cache[modulePath];
    if(originalCached)require.cache[modulePath]=originalCached;
  }
}

function fixture(clock,options={}){
  const requests=[],reads=[],encoded=[],changes={};
  const backend={requestFrame(){const ticket=requests.length+1;requests.push({ticket,at:clock.elapsed()});return ticket;},
    takeFrame(ticket){reads.push({ticket,at:clock.elapsed()});
      return options.read?options.read({ticket,clock,changes,reads}):{
        width:2,height:2,rgba:new ArrayBuffer(16),capturedAtMs:ticket===1?9930:clock.now()};}};
  const image={PixelMapFormat:{RGBA_8888:1},
    async createPixelMap(rgba){encoded.push(rgba);return {release:async()=>{}};},
    createImagePacker(){return {packToData:async()=>Uint8Array.of(1).buffer,release:async()=>{}};}};
  if(options.image)Object.assign(image,options.image);
  const Controller=controllerWithReadback(backend,image),c=Object.create(Controller.prototype);
  const subject=()=>options.subject?options.subject({clock,changes}):
    ({tracking:false,overlay:[],candidates:[],detectionAt:clock.now()});
  Object.assign(c,{session:{sessionId:()=>changes.sessionId??10,isReliableLinkFresh:()=>true,
      snapshot:()=>({phase:'ready',generation:4,telemetry:{subject:subject()}})},
    video:{snapshot:()=>({state:'live',stats:{decoderEpoch:changes.epoch??1}})},
    flight:{snapshot:()=>({generation:2})},nativeTasks:{snapshot:()=>({})},
    camera:{snapshot:()=>({recordingRequested:false})},nativeConfig:{},agentGeneration:0,
    agentRequestSequence:0,log(message){options.log?.(message);}});
  return {c,requests,reads,encoded,changes,read:(...args)=>c.captureVlmFrame(...args)};
}

test('settled search discards a queued frame 70 ms old and renews the ticket until fresh output arrives',async()=>{
  await withClock(async clock=>{
    const f=fixture(clock);
    const result=await f.read(undefined,clock.now());
    assert.ok(result.capturedAtMs>=10000,'a pre-settle decoded output cannot authorize search');
    assert.equal(f.requests.length,2,'discarded output requires a new native ticket');
    assert.deepEqual(f.reads.map(read=>read.ticket),[1,2]);
    assert.equal(f.encoded.length,1,'only the accepted frame is JPEG encoded');
    assert.equal(clock.elapsed(),16);
    assert.equal(f.c.vlmFramePending,false);
  });
});

test('repeated pre-settle outputs exhaust the original 600 ms or shorter external deadline without encoding',async()=>{
  for(const budget of [600,97])await withClock(async clock=>{
    const f=fixture(clock,{read:()=>({width:2,height:2,rgba:new ArrayBuffer(16),capturedAtMs:9930})});
    await assert.rejects(f.read(budget===600?undefined:clock.now()+budget,clock.now()),/超时/);
    assert.equal(clock.elapsed(),budget,'renewing tickets cannot renew the total deadline');
    assert.equal(f.encoded.length,0);
    assert.ok(f.requests.length>1);
    assert.ok(f.reads.every(read=>read.at<budget));
    assert.equal(f.c.vlmFramePending,false);
  });
});

test('cancellation while waiting for fresh output stops further readback and releases ownership',async()=>{
  await withClock(async clock=>{
    const f=fixture(clock);
    const checkCurrent=()=>{if(f.reads.length)throw Error('search cancelled');};
    await assert.rejects(f.read(undefined,clock.now(),checkCurrent),/search cancelled/);
    assert.equal(f.reads.length,1);
    assert.equal(f.encoded.length,0);
    assert.equal(f.c.vlmFramePending,false);
  });
});

test('session or decoder epoch changes during the fresh-frame wait cannot authorize queued output',async()=>{
  for(const kind of ['sessionId','epoch'])await withClock(async clock=>{
    const f=fixture(clock,{read:({ticket,changes})=>{
      changes[kind]=kind==='sessionId'?11:2;
      return {width:2,height:2,rgba:new ArrayBuffer(16),capturedAtMs:ticket===1?9930:clock.now()};
    }});
    await assert.rejects(f.read(undefined,clock.now()),/变化|断开|超时|解码/);
    assert.equal(f.encoded.length,0,kind);
    assert.equal(f.reads.length,1,kind);
    assert.equal(f.c.vlmFramePending,false);
  });
});

test('ordinary callers without a minimum capture time still accept the first matching queued frame',async()=>{
  await withClock(async clock=>{
    const f=fixture(clock),result=await f.read();
    assert.equal(result.capturedAtMs,9930);
    assert.equal(f.requests.length,1);
    assert.equal(f.encoded.length,1);
    assert.equal(clock.elapsed(),0);
  });
});

for(const report of ['missing','outside pairing window']){
  test(`valid settled RGBA with ${report} candidate telemetry is recoverable before image encoding`,async()=>{
    await withClock(async clock=>{
      const {SubjectSearchFrameUnavailable}=require('../entry/src/main/ets/core/domain/SubjectSearchPicture.ets');
      const f=fixture(clock,{
        read:()=>({width:2,height:2,rgba:new ArrayBuffer(16),capturedAtMs:clock.now()}),
        subject:()=>({tracking:false,overlay:[],candidates:[],
          ...(report==='missing'?{}:{detectionAt:clock.now()-201})})
      });
      await assert.rejects(f.read(undefined,clock.now()),error=>{
        assert.ok(error instanceof SubjectSearchFrameUnavailable,'a timing mismatch must be handled by the search recovery path');
        assert.equal(error.reason,'candidate_unmatched');
        assert.match(error.message,/没有时间匹配的候选回报/);
        return true;
      });
      assert.equal(f.requests.length,1);
      assert.equal(f.reads.length,1,'the native frame was returned; this is not a readback timeout');
      assert.equal(f.encoded.length,0,'unpaired pixels must not reach ImageKit or cloud input');
      assert.equal(f.c.vlmFramePending,false);
    });
  });
}

test('ordinary frame capture keeps an explicit unpaired-candidate error without search recovery classification',async()=>{
  await withClock(async clock=>{
    const {SubjectSearchFrameUnavailable}=require('../entry/src/main/ets/core/domain/SubjectSearchPicture.ets');
    const f=fixture(clock,{
      read:()=>({width:2,height:2,rgba:new ArrayBuffer(16),capturedAtMs:clock.now()}),
      subject:()=>({tracking:false,overlay:[],candidates:[],detectionAt:clock.now()-201})
    });
    await assert.rejects(f.read(),error=>{
      assert.equal(error instanceof SubjectSearchFrameUnavailable,false);
      assert.match(error.message,/没有时间匹配的候选回报/);
      return true;
    });
    assert.equal(f.encoded.length,0);
    assert.equal(f.c.vlmFramePending,false);
  });
});

test('observation capture forwards the exact frame deadline, minimum time and cancellation callback',async()=>{
  await withClock(async clock=>{
    const f=fixture(clock),calls=[];
    const deadline=clock.now()+97,minimum=clock.now(),checkCurrent=()=>{};
    const frame={jpeg:new ArrayBuffer(1),capturedAtMs:minimum};
    f.c.captureVlmFrame=async(...args)=>{calls.push(args);return frame;};
    const observation=await f.c.captureAgentObservation(false,deadline,minimum,checkCurrent);
    assert.deepEqual(calls,[[deadline,minimum,checkCurrent,false]]);
    assert.equal(observation.frame,frame);
    await f.c.captureAgentObservation(false,deadline,minimum,checkCurrent,true,true,true);
    assert.deepEqual(calls[1],[deadline,minimum,checkCurrent,true]);
  });
});

test('real observation capture waits past queued output and propagates cancellation instead of making an image-less request',async()=>{
  await withClock(async clock=>{
    const f=fixture(clock);
    const observation=await f.c.captureAgentObservation(false,undefined,clock.now(),()=>{});
    assert.ok(observation.frame.capturedAtMs>=10000);
    assert.equal(f.encoded.length,1);
  });
  await withClock(async clock=>{
    const f=fixture(clock);
    await assert.rejects(f.c.captureAgentObservation(false,undefined,clock.now(),()=>{
      if(f.reads.length)throw Error('search cancelled');
    }),/search cancelled/);
    assert.equal(f.reads.length,1);
    assert.equal(f.encoded.length,0);
    assert.equal(f.c.latestAgentRequestId,undefined);
  });
});

for(const stage of ['convert','encode','release'])test(`a hung image ${stage} cannot hold frame capture ownership indefinitely`,async()=>{
  await withClock(async clock=>{
    const never=new Promise(()=>{}),f=fixture(clock,{image:{
      createPixelMap:()=>stage==='convert'?never:Promise.resolve({release:()=>stage==='release'?never:Promise.resolve()}),
      createImagePacker:()=>({packToData:()=>stage==='encode'?never:Promise.resolve(new ArrayBuffer(1)),release:async()=>{}})
    }});
    let settled=false,error;f.read().then(()=>{settled=true;},e=>{settled=true;error=e;});
    await clock.sleep(4000);
    assert.equal(settled,true,'the total image-operation deadline must settle even a stuck native Promise');
    assert.match(error.message,/超时/);assert.equal(f.c.vlmFramePending,false);
  });
});

test('late image conversion cleans its own pixel map without encoding or unlocking a newer capture',async()=>{
  await withClock(async clock=>{
    let finishOld,finishNew;let creates=0,packs=0,releases=0;
    const f=fixture(clock,{image:{createPixelMap:()=>new Promise(r=>{if(++creates===1)finishOld=r;else finishNew=r;}),
      createImagePacker:()=>({packToData:async()=>{packs++;return new ArrayBuffer(1);},release:async()=>{}})}});
    let oldError;f.read().catch(e=>{oldError=e;});await clock.sleep(3100);
    assert.ok(oldError,'the first capture must already have timed out');
    const next=f.read();await Promise.resolve();assert.equal(f.c.vlmFramePending,true);
    finishOld({release:async()=>{releases++;}});for(let i=0;i<12;i++)await Promise.resolve();
    assert.equal(releases,1);assert.equal(packs,0);assert.equal(f.c.vlmFramePending,true);
    finishNew({release:async()=>{releases++;}});const result=await next;
    assert.equal(result.jpeg.byteLength,1);assert.equal(packs,1);assert.equal(releases,2);
    assert.equal(f.c.vlmFramePending,false);
  });
});

test('late image encoding rejection is consumed and drains its own resources after timeout',async()=>{
  await withClock(async clock=>{
    let rejectEncoding;let pixelReleases=0,packerReleases=0;
    const f=fixture(clock,{image:{createPixelMap:async()=>({release:async()=>{pixelReleases++;}}),
      createImagePacker:()=>({packToData:()=>new Promise((_resolve,reject)=>{rejectEncoding=reject;}),
        release:async()=>{packerReleases++;}})}});
    let error;f.read().catch(e=>{error=e;});await clock.sleep(3100);
    assert.match(error.message,/超时/);assert.equal(pixelReleases,0,'pixels remain alive until encoding settles');
    rejectEncoding(Error('late native encoder failure'));for(let i=0;i<16;i++)await Promise.resolve();
    assert.equal(pixelReleases,1);assert.equal(packerReleases,1);
    assert.equal(f.c.vlmFramePending,false);assert.equal(f.c.vlmFrameRetired,0);
  });
});

test('repeated native image hangs are bounded instead of allocating unlimited retired operations',async()=>{
  await withClock(async clock=>{
    let creates=0;const f=fixture(clock,{image:{createPixelMap:()=>{creates++;return new Promise(()=>{});}}});
    for(let i=0;i<2;i++){let error;f.read().catch(e=>{error=e;});await clock.sleep(3100);
      assert.match(error.message,/超时/);assert.equal(f.c.vlmFramePending,false);}
    await assert.rejects(f.read(),/连续超时/);assert.equal(creates,2);
  });
});

for(const change of ['sessionId','epoch'])test(`a ${change} change during image encoding cannot publish the finished frame`,async()=>{
  await withClock(async clock=>{
    let finishEncoding;let releases=0;
    const f=fixture(clock,{read:()=>({width:2,height:2,rgba:new ArrayBuffer(16),capturedAtMs:clock.now()}),
      image:{createPixelMap:async()=>({release:async()=>{releases++;}}),
      createImagePacker:()=>({packToData:()=>new Promise(r=>{finishEncoding=r;}),release:async()=>{}})}});
    const pending=f.read(undefined,clock.now());for(let i=0;i<16;i++)await Promise.resolve();
    f.changes[change]=change==='sessionId'?11:2;finishEncoding(new ArrayBuffer(1));
    await assert.rejects(pending,/变化|重置/);assert.equal(releases,1);assert.equal(f.c.vlmFramePending,false);
  });
});

test('encoding failure diagnostics preserve the failing stage after cleanup runs',async()=>{
  await withClock(async clock=>{
    const logs=[];const f=fixture(clock,{log:message=>logs.push(message),image:{
      createImagePacker:()=>({packToData:async()=>{throw Error('native encoding failure');},release:async()=>{}})}});
    await assert.rejects(f.read(),/native encoding failure/);
    const failure=logs.find(line=>line.startsWith('图传取帧失败'));
    assert.match(failure,/阶段=jpeg-encode/);assert.match(failure,/native encoding failure/);
    assert.equal(f.c.vlmFramePending,false);
  });
});
