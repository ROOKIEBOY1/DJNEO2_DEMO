const { test } = require('node:test');
const assert = require('node:assert/strict');

class MockSocket {
  handlers = new Map();
  sent = [];
  closed = false;

  on(type, callback) { this.handlers.set(type, callback); }
  async connect(url, options) {
    this.url = url;
    this.options = options;
    this.handlers.get('open')();
    return true;
  }
  async send(message) { this.sent.push(message); return true; }
  async close() { this.closed = true; }
  receive(type, fields = {}) { this.handlers.get('message')(undefined, JSON.stringify({ type, ...fields })); }
  metadata() { return this.sent.filter(message => typeof message === 'string').map(message => JSON.parse(message)); }
}

function setup() {
  const modulePath = require.resolve('../entry/src/main/ets/core/platform/MossRealtime.ets');
  const kits = global.__neoKits;
  const previousModule = require.cache[modulePath];
  const socket = new MockSocket();
  const states = [];
  const listener = {
    onVideoInput: input => states.push(input),
    onVideoState: state => states.push(state),
    onCloudReadState: state => states.push(state),
    onEvent: event => states.push(event.text),
    onClosed: reason => states.push(reason)
  };
  global.__neoKits = { ...kits, '@kit.NetworkKit': { webSocket: { createWebSocket: () => socket } } };
  delete require.cache[modulePath];
  try {
    const { MossRealtime } = require(modulePath);
    const client = new MossRealtime();
    return { client, socket, states, listener };
  } finally {
    global.__neoKits = kits;
    delete require.cache[modulePath];
    if (previousModule) require.cache[modulePath] = previousModule;
  }
}

const tick = () => new Promise(resolve => setImmediate(resolve));
const firstFrame = () => ({ bytes: Uint8Array.from([0xff, 0xd8, 0xff, 0xd9]).buffer, capturedAtMs: Date.now() });
const monotonicTestClock = t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now++);
};
const begin = async (client, socket, listener, capture) => {
  await client.start('mock-key', '观察画面', capture, listener);
  socket.receive('session.created');
  socket.receive('session.configured', { max_frame_bytes: 1024 });
  socket.receive('session.ready');
  await tick();
};
const processFrame = (socket, seq_no) => {
  socket.receive('input.frame.ready', { seq_no });
  socket.receive('input.frame.accepted', { seq_no });
  socket.receive('input.frame.processed', { seq_no });
};

test('MOSS sends fresh JPEGs using acknowledgment order and shows readiness only after a prompted frame', async t => {
  monotonicTestClock(t);
  const { client, socket, states, listener } = setup();
  t.after(() => client.stop());
  let captured = 0;
  await begin(client, socket, listener, () => { captured++; return firstFrame(); });
  assert.equal(socket.url, 'wss://api.mosi.cn/v1/realtime?model=moss-vl-realtime-1.0');
  assert.equal(socket.options.header.Authorization, 'Bearer mock-key');
  assert.deepEqual(socket.metadata().map(message => message.type), ['session.configure', 'input.frame']);
  assert.equal(socket.metadata()[1].seq_no, 0);
  socket.receive('input.frame.ready', { seq_no: 8 });
  await tick();
  assert.equal(captured, 1);
  assert.equal(socket.sent.length, 2);
  processFrame(socket, 0);
  assert.equal(socket.sent[2] instanceof ArrayBuffer, true);
  assert.deepEqual(socket.metadata().at(-1), { type: 'input.prompt', seq_no: 1, prompt: '观察画面', final: false });
  assert.equal(states.includes('reading'), false);
  await tick();
  assert.equal(socket.metadata().length, 3);
  socket.receive('input.prompt.accepted', { seq_no: 1 });
  await tick();
  assert.equal(socket.metadata().at(-1).seq_no, 2);
  processFrame(socket, 2);
  assert.ok(states.indexOf('reading') > states.indexOf(true));
  assert.equal(client.snapshot().sentFrames, 2);
});

test('MOSS forwards only completed current responses and ignores messages after stop', async t => {
  monotonicTestClock(t);
  const { client, socket, states, listener } = setup();
  t.after(() => client.stop());
  await begin(client, socket, listener, firstFrame);
  processFrame(socket, 0);
  socket.receive('input.prompt.accepted', { seq_no: 1 });
  await tick();
  socket.receive('response.text.delta', { response_id: 'early', turn_id: 0, delta: '不能确认，' });
  processFrame(socket, 2);
  socket.receive('response.text.delta', { response_id: 'early', turn_id: 0, delta: '事件已发生，开始运镜' });
  socket.receive('response.done', { response_id: 'early', turn_id: 0, finish_reason: 'stop' });
  socket.receive('response.text.delta', { response_id: 'a', turn_id: 1, delta: '事件已发生，' });
  socket.receive('response.turn.interrupted', { turn_id: 1, next_turn_id: 2 });
  socket.receive('response.done', { response_id: 'a', turn_id: 1, finish_reason: 'stop' });
  socket.receive('response.text.delta', { response_id: 'b', turn_id: 2, delta: '事件已发生，' });
  socket.receive('response.text.delta', { response_id: 'b', turn_id: 2, delta: '开始运镜' });
  assert.deepEqual(client.snapshot().events, []);
  socket.receive('response.done', { response_id: 'b', turn_id: 2, finish_reason: 'stop' });
  socket.receive('response.done', { response_id: 'b', turn_id: 2, finish_reason: 'stop' });
  assert.deepEqual(client.snapshot().events.map(event => event.text), ['事件已发生，开始运镜']);
  client.stop();
  socket.receive('response.text.delta', { response_id: 'c', turn_id: 3, delta: 'stale' });
  socket.receive('response.done', { response_id: 'c', turn_id: 3, finish_reason: 'stop' });
  await tick();
  assert.equal(socket.metadata().at(-1).type, 'session.abort');
  assert.equal(socket.closed, true);
  assert.equal(client.snapshot().events.length, 1);
  assert.equal(states.filter(state => state === '事件已发生，开始运镜').length, 1);
});

test('MOSS discards frames larger than the negotiated limit before sending metadata', async t => {
  monotonicTestClock(t);
  const { client, socket, listener } = setup();
  t.after(() => client.stop());
  await client.start('mock-key', '观察画面', () => firstFrame(), listener);
  socket.receive('session.created');
  socket.receive('session.configured', { max_frame_bytes: 3 });
  socket.receive('session.ready');
  await tick();
  assert.deepEqual(socket.metadata().map(message => message.type), ['session.configure']);
  assert.equal(client.snapshot().droppedFrames, 1);
  assert.equal(client.snapshot().sentFrames, 0);
});

test('MOSS discards a JPEG capture finishing after the observation has stopped', async () => {
  const { client, socket, listener } = setup();
  let finishCapture;
  await begin(client, socket, listener, () => new Promise(resolve => { finishCapture = resolve; }));
  client.stop();
  finishCapture(firstFrame());
  await tick();
  assert.deepEqual(socket.metadata().map(message => message.type), ['session.configure', 'session.abort']);
  assert.equal(socket.closed, true);
});
