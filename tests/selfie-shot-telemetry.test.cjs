const { test } = require('node:test');
const assert = require('node:assert/strict');
const { TelemetryStore } = require('../entry/src/main/ets/core/domain/TelemetryStore.ets');
const { encodeDumlFrame } = require('../entry/src/main/ets/core/protocol/DumlCodec.ets');

const bytes = hex => new Uint8Array(Buffer.from(hex, 'hex'));
const hex = value => Buffer.from(value).toString('hex');
const countdown = '0004000100280001000101010100';
const paused = '0007000100280001000101010100';

function statusFrame(payload = bytes(countdown), options = {}) {
  return encodeDumlFrame(options.sender ?? 0x92, options.receiver ?? 2, options.sequence ?? 125,
    options.flags ?? 0, options.set ?? 0x23, options.id ?? 0x17, payload);
}

test('SelfieShot allows only captured commands and exact half-body writes', () => {
  const codec = require('../entry/src/main/ets/core/protocol/SelfieShotCodec.ets');
  const config = codec.selfieShotHalfBodyConfig();
  assert.deepEqual(config.map(hex), ['44ca413902000000', '257f093601']);
  const requests = [
    [0x17, 3, 0xf9, codec.selfieShotSelection(), '878867a30b000000'],
    [0x92, 0x23, 0x13, codec.selfieShotStart(), '010b00'],
    [0x92, 0x23, 0x18, codec.selfieShotPause(), '000300'],
    [0x92, 0x23, 0x15, codec.selfieShotStop(), ''],
    [0x92, 3, 0xf9, config[0], '44ca413902000000'],
    [0x92, 3, 0xf9, config[1], '257f093601']
  ];
  for (const [receiver, set, id, payload, expected] of requests) {
    assert.equal(hex(payload), expected);
    codec.validateSelfieShotRequest(receiver, set, id, payload);
    assert.throws(() => codec.validateSelfieShotRequest(2, set, id, payload));
    assert.throws(() => codec.validateSelfieShotRequest(receiver, 2, id, payload));
    assert.throws(() => codec.validateSelfieShotRequest(receiver, set, 0x17, payload));
    assert.throws(() => codec.validateSelfieShotRequest(receiver, set, id, bytes(expected + '00')));
  }
  for (const payload of ['44ca413901000000', '44ca413904000000', '257f093600', '878867a30b000000']) {
    assert.throws(() => codec.validateSelfieShotRequest(0x92, 3, 0xf9, bytes(payload)));
  }
  config[0][4] = 4;
  assert.throws(() => codec.validateSelfieShotRequest(0x92, 3, 0xf9, config[0]));
  assert.equal(hex(codec.selfieShotHalfBodyConfig()[0]), '44ca413902000000');
});

test('SelfieShot status preserves countdown and paused state as distinct observations', () => {
  const store = new TelemetryStore();
  assert.equal(store.snapshot(1000).selfieShotAgeMs, undefined);
  assert.deepEqual(store.observeEvent(statusFrame(), 1000).selfieShot,
    { observedAtMs: 1000, stateRaw: 4, countdown: true, payloadHex: countdown, sequence: 125 });
  const event = store.observeEvent(statusFrame(bytes(paused), { sequence: 126 }), 1200).selfieShot;
  assert.deepEqual(event, { observedAtMs: 1200, stateRaw: 7, countdown: true, payloadHex: paused, sequence: 126 });
  assert.deepEqual(store.snapshot(1350).selfieShot, event);
  assert.equal(store.snapshot(1350).selfieShotAgeMs, 150);
  for (const state of [0, 1, 3, 6]) {
    const payload = bytes(countdown);
    payload[1] = state;
    payload[3] = 0;
    const accepted = store.observeEvent(statusFrame(payload), 1400).selfieShot;
    assert.equal(accepted.stateRaw, state);
    assert.equal(accepted.countdown, false);
  }
  assert.equal(new TelemetryStore().snapshot(1500).selfieShot, undefined);
});

test('SelfieShot rejects unobserved routes, version, states, countdown flag, length and damaged data', () => {
  const store = new TelemetryStore();
  store.observeEvent(statusFrame(), 1000);
  const expected = store.snapshot(1500).selfieShot;
  const invalid = [];
  for (const options of [{ sender: 0x90 }, { receiver: 3 }, { flags: 0x40 }, { flags: 0x80 },
    { set: 3 }, { id: 0x14 }]) invalid.push(statusFrame(bytes(countdown), options));
  for (const [offset, value] of [[0, 1], [1, 2], [1, 5], [1, 255], [3, 2]]) {
    const payload = bytes(countdown);
    payload[offset] = value;
    invalid.push(statusFrame(payload));
  }
  const corrupt = statusFrame();
  corrupt[14] ^= 1;
  invalid.push(corrupt, statusFrame(bytes(countdown.slice(0, -2))), statusFrame(bytes(countdown + '00')));
  for (const input of invalid) {
    assert.equal(store.observeEvent(input, 1200).selfieShot, undefined);
    assert.deepEqual(store.snapshot(1500).selfieShot, expected);
    assert.equal(store.snapshot(1500).selfieShotAgeMs, 500);
  }
});
