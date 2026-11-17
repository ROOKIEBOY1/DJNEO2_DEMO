const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DroneSession}=require('../entry/src/main/ets/core/domain/DroneSession.ets');
const {ReliableTransport}=require('../entry/src/main/ets/core/transport/ReliableTransport.ets');
const {allDumlMessages}=require('../entry/src/main/ets/core/protocol/CommandCodec.ets');
const {decodeDumlFrame}=require('../entry/src/main/ets/core/protocol/DumlCodec.ets');
const {buildOuterHeader,parseOuterPacket}=require('../entry/src/main/ets/core/protocol/OuterCodec.ets');

function rig(){
  const sent=[],now=Date.now(),session=new DroneSession();let route=100;
  const telemetry={flight:{observedAtMs:now,motorsOn:false,airborne:false},flightAgeMs:0,
    task:{observedAtMs:now,phaseRaw:0,modeRaw:0},taskAgeMs:0,
    gimbal:{observedAtMs:now,pitchRaw:10},gimbalAgeMs:0};
  Object.assign(session,{session:7,generation:3,phaseValue:'ready',deviceVerified:true,lastControlReceivedAt:now,
    transport:new ReliableTransport(7,0x1000),routing:{next:()=>route++,snapshot:()=>({}),close(){}},
    telemetry:{snapshot:()=>telemetry,clearSubject(){}},
    channel:{async send(packet){sent.push(new Uint8Array(packet));},async close(){},receivedCount:()=>1,
      sentCount:()=>sent.length,lastPeer:()=>''}});
  session.requestNative=()=>{throw Error('gimbal must not wait for DUML ACK');};
  return {session,sent,telemetry,ack(sequence){const packet=new Uint8Array(34);
    packet.set(buildOuterHeader(7,1,34,0));new DataView(packet.buffer).setUint16(24,sequence,true);
    session.transport.observe(packet);}};
}

test('ground gimbal sends flags0 tunnel with shared routing but no DUML ACK waiter',async()=>{
  const f=rig();assert.equal(typeof f.session.sendGimbalSpeed,'function');
  await f.session.sendGimbalSpeed(100);await f.session.sendGimbalSpeed(0);
  const commands=f.sent.flatMap(allDumlMessages).map(decodeDumlFrame);
  assert.deepEqual(commands.map(x=>[x.sender,x.receiver,x.flags,x.commandSet,x.commandId]),
    [[2,4,0,4,12],[2,4,0,4,12]]);
  assert.deepEqual(commands.map(x=>Buffer.from(x.payload).toString('hex')),
    ['0000000064008000','0000000000008000']);
  assert.equal(f.session.pending.size,0);assert.equal(f.session.gimbalPendingPackets(),2);
  const last=parseOuterPacket(f.sent[1]).sequence;f.ack(last);
  assert.equal(f.session.gimbalPendingPackets(),0);
});

test('gimbal transport confirmation does not confuse an ACK for a prior packet with the zero candidate',async()=>{
  const f=rig();await f.session.sendGimbalSpeed(-100);await f.session.sendGimbalSpeed(0);
  f.ack(parseOuterPacket(f.sent[0]).sequence);assert.equal(f.session.gimbalPendingPackets(),1);
  f.ack(parseOuterPacket(f.sent[1]).sequence);assert.equal(f.session.gimbalPendingPackets(),0);
});

test('gimbal rejects stale, future or unverified control and pose without sending',async()=>{
  const mutations=[f=>f.telemetry.gimbalAgeMs=501,f=>f.telemetry.gimbal=undefined,
    f=>f.telemetry.gimbalAgeMs=-1,f=>f.telemetry.gimbalAgeMs=NaN,
    f=>f.telemetry.gimbal.observedAtMs=NaN,f=>f.telemetry.gimbal.observedAtMs=-1,
    f=>f.telemetry.gimbal.pitchRaw=NaN,f=>f.session.lastControlReceivedAt=NaN,
    f=>f.telemetry.gimbal.observedAtMs=Date.now()+10000,
    f=>f.session.lastControlReceivedAt=Date.now()+10000,
    f=>f.session.lastControlReceivedAt=Date.now()-1001,
    f=>f.session.deviceVerified=false,f=>f.session.phaseValue='registering',
    f=>f.session.lastError='link failed'];
  for(const change of mutations){const f=rig();change(f);
    await assert.rejects(f.session.sendGimbalSpeed(100));assert.equal(f.sent.length,0);}
  for(const speed of [1,101,-101,NaN,Infinity,'100']){const f=rig();
    await assert.rejects(f.session.sendGimbalSpeed(speed));assert.equal(f.sent.length,0);}
});

test('zero candidate can follow a sent pulse when control or grounded telemetry becomes invalid',async()=>{
  const f=rig();await f.session.sendGimbalSpeed(100);f.telemetry.flight.motorsOn=true;
  f.session.lastControlReceivedAt=Date.now()-10000;await f.session.sendGimbalSpeed(0);
  assert.equal(f.sent.length,2);assert.equal(f.session.pending.size,0);
});

test('gimbal can send while airborne or motors-on and during active or unknown native tasks',async()=>{
  for(const mutate of [f=>f.telemetry.flight.airborne=true,f=>f.telemetry.flight.motorsOn=true,
    f=>f.telemetry.flightAgeMs=10000,f=>f.telemetry.taskAgeMs=10000,
    f=>f.telemetry.task.modeRaw=13,f=>f.telemetry.task.phaseRaw=5,
    f=>{delete f.telemetry.flight;delete f.telemetry.task;}]){
    const f=rig();mutate(f);await f.session.sendGimbalSpeed(100);
    const command=decodeDumlFrame(allDumlMessages(f.sent[0])[0]);
    assert.deepEqual([command.sender,command.receiver,command.commandSet,command.commandId],[2,4,4,12]);
  }
});

test('session cleanup retires gimbal confirmation tracking and refuses sends into a closed session',async()=>{
  const f=rig();await f.session.sendGimbalSpeed(100);assert.equal(f.session.gimbalPendingPackets(),1);
  await f.session.disconnect();assert.equal(f.session.gimbalPendingPackets(),0);
  await assert.rejects(f.session.sendGimbalSpeed(0));assert.equal(f.sent.length,1);
});
