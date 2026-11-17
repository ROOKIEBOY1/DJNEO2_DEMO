const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildTunneledRequest, OBSERVED_TRAILER_PREFIX, TRAILER_SUFFIX } = require('../entry/src/main/ets/core/protocol/CommandCodec.ets');
const { decodeDumlFrame, encodeDumlFrame, validDumlFrames } = require('../entry/src/main/ets/core/protocol/DumlCodec.ets');
const { TelemetryStore } = require('../entry/src/main/ets/core/domain/TelemetryStore.ets');

const hex = bytes => Buffer.from(bytes).toString('hex');
const fromHex = text => new Uint8Array(Buffer.from(text, 'hex'));
const upPose = 'eb0100004702820000000002784e0600c5160000e401f4ffca544b3f2a694fbe79f4b93e52cbe23e00000000000000000000';
const downPose = '0dfe00004602820000000002816e0600bf16000002fef0ff62be4a3fd657523ee9d6bcbe6bd6e13e00000000000000000000';
const lastPose = 'e2ff0000450282000000000299830600ae160000dbfff2ff19c15f3fcf5e533c5e7bbebc6262f83e00000000000000000000';
const poseFrame = (payload = fromHex(upPose), sender = 4, receiver = 2, flags = 0, set = 4, id = 5) =>
  encodeDumlFrame(sender, receiver, 123, flags, set, id, payload);

test('tunneled speed frames can omit DUML ACK without changing ordinary request defaults', () => {
  const payload = fromHex('00000000a1008000');
  const decodeInner = bytes => decodeDumlFrame(validDumlFrames(decodeDumlFrame(bytes).payload)[0]);
  const normal = buildTunneledRequest(4, 4, 12, payload, 11, 22);
  assert.equal(decodeInner(normal).flags, 0x40);
  const streaming = buildTunneledRequest(4, 4, 12, payload, 11, 22, OBSERVED_TRAILER_PREFIX, 0);
  assert.equal(decodeInner(streaming).flags, 0);
  assert.notEqual(hex(normal), hex(streaming));
  for (const invalid of [-1, 1, 0x80, 0x100, NaN]) {
    assert.throws(() => buildTunneledRequest(4, 4, 12, payload, 11, 22, OBSERVED_TRAILER_PREFIX, invalid));
  }
});

test('gimbal pose preserves signed raw samples and their original payload without inventing angle units', () => {
  const store = new TelemetryStore();
  for (const [sample, raw, at] of [[upPose, 491, 1000], [downPose, -499, 1200], [lastPose, -30, 1400]]) {
    const event = store.observeEvent(poseFrame(fromHex(sample)), at);
    assert.deepEqual(event.gimbal, { observedAtMs: at, pitchRaw: raw, payloadHex: sample });
    const state = store.snapshot(at + 250);
    assert.deepEqual(state.gimbal, event.gimbal);
    assert.equal(state.gimbalAgeMs, 250);
    assert.equal(Object.hasOwn(state.gimbal, 'pitchDegrees'), false);
  }
});

test('gimbal pose rejects unobserved routes, flags, layouts and damaged frames without refreshing age', () => {
  const store = new TelemetryStore();
  assert.equal(store.snapshot(1000).gimbal, undefined);
  store.observeEvent(poseFrame(), 1000);
  const payload = fromHex(downPose);
  const corrupt = poseFrame(payload); corrupt[15] ^= 1;
  const badFrames = [poseFrame(payload, 3), poseFrame(payload, 4, 1), poseFrame(payload, 4, 2, 0x80),
    poseFrame(payload, 4, 2, 0x40), poseFrame(payload, 4, 2, 0, 3), poseFrame(payload, 4, 2, 0, 4, 6),
    poseFrame(payload.slice(0, 49)), poseFrame(new Uint8Array(51)), corrupt];
  for (const bad of badFrames) {
    assert.equal(store.observeEvent(bad, 2000).gimbal, undefined);
    assert.equal(store.snapshot(3000).gimbal.pitchRaw, 491);
    assert.equal(store.snapshot(3000).gimbalAgeMs, 2000);
  }
});

test('gimbal speed payload reproduces capture vectors and the signed little endian range', () => {
  const { buildGimbalSpeedPayload } = require('../entry/src/main/ets/core/protocol/GimbalCodec.ets');
  for (const [raw, expected] of [[161, '00000000a1008000'], [-217, '0000000027ff8000'],
    [169, '00000000a9008000'], [0, '0000000000008000'], [-32768, '0000000000808000'],
    [32767, '00000000ff7f8000']]) {
    assert.equal(hex(buildGimbalSpeedPayload(raw)), expected);
  }
  for (const invalid of [-32769, 32768, 0.5, NaN, Infinity, -Infinity, undefined, null, '161']) {
    assert.throws(() => buildGimbalSpeedPayload(invalid));
  }
});

test('gimbal speed tunnel preserves captured direction, no-ACK flags and both valid DUML CRCs', () => {
  const { buildGimbalSpeedTunnel } = require('../entry/src/main/ets/core/protocol/GimbalCodec.ets');
  const packet = buildGimbalSpeedTunnel(-217, 0x1234, 0x5678);
  const outer = decodeDumlFrame(packet);
  assert.deepEqual([outer.sender, outer.receiver, outer.sequence, outer.flags, outer.commandSet, outer.commandId],
    [0x3b, 0xe9, 0x5678, 0, 0x51, 1]);
  const innerFrames = validDumlFrames(outer.payload);
  assert.equal(innerFrames.length, 1);
  const inner = decodeDumlFrame(innerFrames[0]);
  assert.deepEqual([inner.sender, inner.receiver, inner.sequence, inner.flags, inner.commandSet, inner.commandId],
    [2, 4, 0x1234, 0, 4, 12]);
  assert.equal(hex(inner.payload), '0000000027ff8000');
  assert.equal(hex(outer.payload.slice(inner.raw.length)), hex(OBSERVED_TRAILER_PREFIX) + '7856' + hex(TRAILER_SUFFIX));
  for (const invalid of [-1, 65536, 1.5, NaN]) {
    assert.throws(() => buildGimbalSpeedTunnel(1, invalid, 1));
    assert.throws(() => buildGimbalSpeedTunnel(1, 1, invalid));
  }
});
