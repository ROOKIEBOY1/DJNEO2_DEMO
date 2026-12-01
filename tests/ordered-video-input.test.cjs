const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

const mediaPath = path.resolve(__dirname, '../entry/src/main/ets/core/media/OrderedVideoInput.ets');
const controllerPath = require.resolve('../entry/src/main/ets/core/domain/AppController.ets');
const buffer = value => Uint8Array.of(value).buffer;
const batch = (values, delayMs = -1) => ({ frames: values.map(buffer), delayMs });

function withReplacements(name, run) {
  test(name, () => {
    const restore = [];
    function replace(object, key, value) {
      const original = object[key];
      object[key] = value;
      restore.push(() => { object[key] = original; });
    }
    try { run(replace); } finally { for (const undo of restore.reverse()) undo(); }
  });
}

function timers(replace) {
  const active = new Map();
  let serial = 0;
  replace(global, 'setTimeout', (run, delay) => {
    active.set(++serial, { run, delay });
    return serial;
  });
  replace(global, 'clearTimeout', id => active.delete(id));
  function next() {
    assert.equal(active.size, 1);
    const [id, timer] = [...active.entries()][0];
    active.delete(id);
    timer.run();
  }
  return { active, next };
}

withReplacements('video input drains an isolated gap without another datagram and honors the remaining native deadline', replace => {
  const { OrderedVideoInput } = require(mediaPath);
  const clock = timers(replace);
  const delivered = [];
  let creates = 0;
  let drains = 0;
  const input = new OrderedVideoInput(() => {
    creates++;
    return {
      push: frame => frame[0] === 1 ? batch([1]) : batch([], 70),
      drain: () => ++drains === 1 ? batch([], 2) : batch([3, 4])
    };
  }, frame => delivered.push(frame[0]));
  assert.equal(creates, 0);
  input.push(Uint8Array.of(1));
  assert.deepEqual(delivered, [1]);
  assert.equal(clock.active.size, 0);
  input.push(Uint8Array.of(3));
  assert.equal([...clock.active.values()][0].delay, 70);
  clock.next();
  assert.equal([...clock.active.values()][0].delay, 2);
  clock.next();
  assert.deepEqual(delivered, [1, 3, 4]);
  assert.equal(clock.active.size, 0);
  assert.equal(creates, 1);
});

withReplacements('video input clears resolved timers and rejects late callbacks across session resets', replace => {
  const { OrderedVideoInput } = require(mediaPath);
  const clock = timers(replace);
  const delivered = [];
  let creates = 0;
  let drains = 0;
  const input = new OrderedVideoInput(() => {
    creates++;
    return {
      push: frame => frame[0] === 3 ? batch([], 120) : batch([2, 3]),
      drain: () => { drains++; return batch([99]); }
    };
  }, frame => delivered.push(frame[0]));
  input.push(Uint8Array.of(3));
  const oldTimer = [...clock.active.values()][0];
  input.push(Uint8Array.of(2));
  assert.equal(clock.active.size, 0);
  input.push(Uint8Array.of(3));
  oldTimer.run();
  assert.equal(drains, 0);
  const sessionTimer = [...clock.active.values()][0];
  input.reset();
  assert.equal(clock.active.size, 0);
  input.push(Uint8Array.of(3));
  sessionTimer.run();
  assert.equal(clock.active.size, 1);
  assert.equal(creates, 2);
  assert.equal(drains, 0);
  assert.deepEqual(delivered, [2, 3]);
});

withReplacements('controller fans out ordered pictures to preview and observation and retires pending session pictures', replace => {
  const clock = timers(replace);
  const profiles = require('../entry/src/main/ets/core/profile/AircraftProfileStore.ets');
  replace(require.cache, controllerPath, undefined);
  const original = Module._load;
  replace(profiles, 'AircraftProfileStore', class {
    list() { return []; }
    selectedId() { return ''; }
    selected() { return undefined; }
  });
  let creates = 0;
  const native = { createVideoFrameOrder() {
    creates++;
    return {
      push: frame => frame[0] === 3 ? batch([], 100) : batch([2, 3]),
      drain: () => batch([99])
    };
  } };
  replace(Module, '_load', function (name, ...args) {
    return name === 'libneovideo.so' ? native : original.call(this, name, ...args);
  });
  const { AppController } = require(controllerPath);
  const app = new AppController('/test/files', {});
  const preview = [], observation = [];
  app.video.submit = frame => preview.push(frame[0]);
  app.vlxFlow.submit = frame => observation.push(frame[0]);
  app.setVideoSession('a');
  app.session.videoListener(Uint8Array.of(3));
  assert.deepEqual(preview, []);
  app.setVideoSession('a');
  app.session.videoListener(Uint8Array.of(2));
  assert.deepEqual(preview, [2, 3]);
  assert.deepEqual(observation, [2, 3]);
  assert.equal(creates, 1);
  app.session.videoListener(Uint8Array.of(3));
  const old = [...clock.active.values()][0];
  app.setVideoSession('b');
  old.run();
  assert.equal(clock.active.size, 0);
  app.session.videoListener(Uint8Array.of(3));
  const last = [...clock.active.values()][0];
  app.setVideoSession('', true);
  app.session.videoListener(Uint8Array.of(2));
  last.run();
  assert.deepEqual(observation, [2, 3]);
  assert.equal(creates, 2);
});
