const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require(process.env.NEO_TYPESCRIPT ||
  'C:/Program Files/Huawei/DevEco Studio/tools/hvigor/hvigor/node_modules/typescript');
const { CancellationToken } = require('../entry/src/main/ets/core/domain/OperationResult.ets');

// Execute the component lifecycle and event handlers without the ArkUI rendering runtime.
const source = fs.readFileSync(require.resolve('../entry/src/main/ets/components/DroneAlbum.ets'), 'utf8');
const methods = source.slice(source.indexOf('const RECENT_ALBUM_LIMIT'), source.indexOf('\n  @Builder'))
  .replace(/@Component\s+export struct DroneAlbum/, 'class DroneAlbum')
  .replace(/@(Prop|Link|State|Watch\('[^']+'\))\s+/g, '');
const compiled = ts.transpileModule(`${methods}\n}\nreturn DroneAlbum;`, {
  compilerOptions: { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.CommonJS }
}).outputText;
const makeAlbum = new Function('AppRuntime', 'CancellationToken', 'setTimeout', 'clearTimeout', 'Date', 'fileUri',
  'hilog', compiled);

const photo = { name: 'photo.JPG', path: 'DCIM/DJI_001/photo.JPG', timestamp: '20261130112100', fileId: 1, kind: 'photo' };
const newPhoto = { name: 'new.JPG', path: 'DCIM/DJI_001/new.JPG', timestamp: '20261130112300', fileId: 3, kind: 'photo' };
const video = { name: 'video.MP4', path: 'DCIM/DJI_001/video.MP4', timestamp: '20261130112200',
  fileId: 2, kind: 'video', size: 4000 };
const success = data => ({ ok: true, data });
const flush = () => new Promise(resolve => setImmediate(resolve));

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function videoEntries(count) {
  return Array.from({ length: count }, (_, index) => {
    const name = 'video' + (index + 1) + '.MP4';
    return { ...video, name, path: 'DCIM/DJI_001/' + name, fileId: index + 1 };
  });
}

function fixture(entries) {
  const timers = new Map();
  const lists = [];
  const thumbnails = [];
  const saves = [];
  let timerId = 0;
  let now = 1000;
  const state = {
    session: { generation: 1, sessionHex: '0x000c', phase: 'ready' },
    list: async () => success(entries),
    thumbnail: async entry => success(entry.path),
    download: async () => ({ ok: false })
  };
  const controller = {
    snapshot: () => ({ session: state.session }),
    listDroneAlbum: token => { lists.push(token); return state.list(token); },
    droneAlbumThumbnail: (entry, token) => { thumbnails.push({ entry, token }); return state.thumbnail(entry); },
    downloadDroneAlbumEntry: (entry, token) => state.download(entry, token),
    saveDroneAlbumEntry: async (_context, media) => { saves.push(media); }
  };
  const DroneAlbum = makeAlbum({ controller: () => controller }, CancellationToken, (callback, delay) => {
    timers.set(++timerId, { callback, delay });
    return timerId;
  }, id => timers.delete(id), { now: () => now }, { getUriFromPath: path => `file://test.app${path}` }, { info() {} });
  return {
    album: new DroneAlbum(), state, lists, thumbnails, saves, timers,
    advance(milliseconds) { now += milliseconds; },
    poll() {
      assert.equal(timers.size, 1);
      const [id, timer] = timers.entries().next().value;
      timers.delete(id);
      timer.callback();
    }
  };
}

test('the open list picks up newly published captures and keeps loaded covers through a transient failure', async () => {
  const f = fixture([photo]);
  assert.equal(f.lists.length, 0);
  f.album.aboutToAppear();
  await flush();
  assert.deepEqual([...f.album.thumbnails.values()], [photo.path]);

  f.state.list = async () => ({ ok: false, error: { code: 'ALBUM_LIST_FAILED', message: 'temporary failure' } });
  f.poll();
  await flush();
  assert.deepEqual(f.album.entries, [photo]);
  assert.deepEqual([...f.album.thumbnails.values()], [photo.path]);
  assert.equal(f.album.listError, '');
  assert.equal(f.album.loading, false);

  f.state.list = async () => success([newPhoto, photo]);
  f.poll();
  await flush();
  assert.deepEqual(f.album.entries, [newPhoto, photo]);
  assert.deepEqual(f.thumbnails.map(request => request.entry), [photo, newPhoto]);
  assert.deepEqual([...f.album.thumbnails.values()], [photo.path, newPhoto.path]);
  f.album.aboutToDisappear();
  assert.equal(f.timers.size, 0);
});

test('a changed file size cancels a stale cover and automatically requests its replacement', async () => {
  const f = fixture([video]);
  const stale = deferred();
  const updated = { ...video, size: 9000 };
  f.state.thumbnail = entry => entry.size === video.size ? stale.promise : Promise.resolve(success('new-cover'));
  f.album.aboutToAppear();
  await flush();
  assert.equal(f.thumbnails.length, 1);

  f.state.list = async () => success([updated]);
  f.poll();
  await flush();
  assert.equal(f.thumbnails[0].token.isCancelled(), true);
  assert.deepEqual(f.thumbnails.map(request => request.entry.size), [4000, 9000]);
  assert.deepEqual([...f.album.thumbnails.values()], ['new-cover']);

  stale.resolve(success('stale-cover'));
  await flush();
  assert.equal(f.thumbnails.length, 2);
  assert.deepEqual([...f.album.thumbnails.values()], ['new-cover']);
});

test('the full 45-video catalog starts together and publishes each cover as it completes', async () => {
  const entries = videoEntries(45);
  const transfers = new Map(entries.map(entry => [entry, deferred()]));
  const f = fixture(entries);
  f.state.thumbnail = entry => transfers.get(entry).promise;
  f.album.aboutToAppear();
  await flush();

  assert.deepEqual(f.thumbnails.map(request => request.entry), entries);
  const completed = [];
  for (const entry of entries.slice().reverse()) {
    transfers.get(entry).resolve(success(entry.path));
    completed.push(entry.path);
    await flush();
    assert.deepEqual([...f.album.thumbnails.values()], completed);
    assert.equal(f.thumbnails.length, 45);
  }
});

test('a removed catalog entry keeps its cancelled slot until cleanup and cannot publish', async () => {
  const entries = videoEntries(46);
  const initial = entries.slice(0, 45);
  const transfers = new Map(entries.map(entry => [entry, deferred()]));
  const f = fixture(entries);
  f.state.thumbnail = entry => transfers.get(entry).promise;
  f.album.aboutToAppear();
  await flush();
  assert.deepEqual(f.album.entries, initial);
  assert.deepEqual(f.thumbnails.map(request => request.entry), initial);

  const removed = entries[0];
  f.state.list = async () => success(entries.slice(1));
  f.poll();
  await flush();
  assert.deepEqual(f.album.entries, entries.slice(1));
  assert.deepEqual(f.thumbnails.map(request => request.entry), initial);
  assert.equal(f.thumbnails[0].token.isCancelled(), true);
  assert.equal(f.thumbnails.slice(1).some(request => request.token.isCancelled()), false);

  transfers.get(removed).resolve(success('removed-cover'));
  await flush();
  assert.deepEqual(f.thumbnails.map(request => request.entry), entries);
  assert.equal(f.album.thumbnails.size, 0);

  f.album.aboutToDisappear();
  assert.equal(f.thumbnails.every(request => request.token.isCancelled()), true);
  for (const transfer of transfers.values()) transfer.resolve(success('closed-cover'));
  await flush();
  assert.equal(f.thumbnails.length, 46);
  assert.equal(f.album.thumbnails.size, 0);
});

test('two videos retry repeated failures immediately while the other 43 first requests are still in flight', async () => {
  const entries = videoEntries(45);
  const [partial, unavailable] = entries;
  const f = fixture(entries);
  const active = new Map();
  f.state.thumbnail = entry => {
    assert.equal(active.has(entry), false, 'overlapping attempts for ' + entry.name);
    assert.ok(active.size < 45);
    const transfer = deferred();
    active.set(entry, transfer);
    return transfer.promise.finally(() => active.delete(entry));
  };
  f.album.aboutToAppear();
  await flush();
  assert.deepEqual(f.thumbnails.map(request => request.entry), entries);

  for (let round = 1; round <= 3; round++) {
    active.get(partial).resolve({ ok: false, error: { code: 'ALBUM_THUMBNAIL_PARTIAL' } });
    active.get(unavailable).resolve({ ok: false, error: { code: 'ALBUM_THUMBNAIL_UNAVAILABLE' } });
    await flush();
    assert.equal(f.thumbnails.length, 45 + 2 * round);
    assert.deepEqual(new Set(f.thumbnails.slice(-2).map(request => request.entry)), new Set([partial, unavailable]));
    assert.equal(active.size, 45);
    assert.equal(f.lists.length, 1);
  }

  active.get(partial).resolve(success(partial.path));
  active.get(unavailable).resolve(success(unavailable.path));
  await flush();
  assert.deepEqual(new Set(f.album.thumbnails.values()), new Set([partial.path, unavailable.path]));
  for (const [entry, transfer] of active) transfer.resolve(success(entry.path));
  await flush();
  assert.equal(f.album.thumbnails.size, 45);
  assert.equal(f.thumbnails.length, 51);
});

test('closing the album cancels an immediate retry and ignores its late failure', async () => {
  const f = fixture([video]);
  const retry = deferred();
  f.state.thumbnail = () => f.thumbnails.length === 1
    ? Promise.resolve({ ok: false, error: { code: 'ALBUM_THUMBNAIL_PARTIAL' } }) : retry.promise;
  f.album.aboutToAppear();
  await flush();
  assert.equal(f.thumbnails.length, 2);
  f.album.aboutToDisappear();
  assert.equal(f.thumbnails[1].token.isCancelled(), true);
  retry.resolve({ ok: false, error: { code: 'ALBUM_THUMBNAIL_PARTIAL' } });
  await flush();
  assert.equal(f.thumbnails.length, 2);
  assert.equal(f.album.thumbnails.size, 0);
  assert.equal(f.timers.size, 0);
});

test('detail keeps the selected cover until confirmation cancels it and starts the original immediately', async () => {
  const entries = [video, photo, newPhoto];
  const covers = new Map(entries.map(entry => [entry, deferred()]));
  const original = deferred();
  const originals = [];
  const f = fixture(entries);
  f.state.thumbnail = entry => covers.get(entry).promise;
  f.state.download = entry => { originals.push(entry); return original.promise; };
  f.album.aboutToAppear();
  await flush();

  f.album.openEntry(photo);
  assert.deepEqual(f.thumbnails.map(request => request.token.isCancelled()), [true, false, true]);
  const downloading = f.album.download();
  assert.deepEqual(originals, [photo]);
  assert.equal(f.thumbnails.every(request => request.token.isCancelled()), true);

  for (const cover of covers.values()) cover.resolve(success('cancelled-cover'));
  await flush();
  assert.equal(f.album.thumbnails.size, 0);
  assert.equal(f.thumbnails.length, 3);
  original.resolve({ ok: false });
  await downloading;
});

test('a late cover from a switched aircraft cancels the other old covers and reloads the catalog', async () => {
  const f = fixture([photo, video]);
  const oldPhoto = deferred();
  const oldVideo = deferred();
  f.state.thumbnail = entry => {
    if (entry === photo) return oldPhoto.promise;
    if (entry === video) return oldVideo.promise;
    return Promise.resolve(success('current-aircraft-cover'));
  };
  f.album.aboutToAppear();
  await flush();

  f.state.session = { generation: 2, sessionHex: '0x000d', phase: 'ready' };
  f.state.list = async () => success([newPhoto]);
  oldPhoto.resolve(success('prior-aircraft-cover'));
  await flush();
  assert.equal(f.thumbnails[1].token.isCancelled(), true);
  assert.equal(f.lists[1].generation(), 2);
  assert.deepEqual(f.album.entries, [newPhoto]);
  assert.deepEqual(f.thumbnails.map(request => request.entry), [photo, video, newPhoto]);
  assert.deepEqual([...f.album.thumbnails.values()], ['current-aircraft-cover']);

  oldVideo.resolve(success('prior-aircraft-video-cover'));
  await flush();
  assert.deepEqual([...f.album.thumbnails.values()], ['current-aircraft-cover']);
});

test('refreshes are sequential and resume only after the detail and its original transfer have closed', async () => {
  const f = fixture([photo]);
  f.album.aboutToAppear();
  await flush();
  const slowList = deferred();
  f.state.list = () => slowList.promise;
  f.poll();
  f.album.refresh();
  assert.equal(f.lists.length, 2);
  assert.equal(f.timers.size, 0);
  f.album.openEntry(photo);
  assert.equal(f.lists[1].isCancelled(), true);

  const slowOriginal = deferred();
  let originalToken;
  f.state.download = (_entry, token) => { originalToken = token; return slowOriginal.promise; };
  f.album.download();
  f.album.backToAlbum();
  assert.equal(originalToken.isCancelled(), true);
  f.state.list = async () => success([newPhoto, photo]);
  slowList.resolve(success([photo]));
  await flush();
  assert.equal(f.lists.length, 2);
  assert.equal(f.timers.size, 0);

  slowOriginal.resolve({ ok: false });
  await flush();
  assert.equal(f.lists.length, 3);
  assert.deepEqual(f.album.entries, [newPhoto, photo]);
  assert.equal(f.timers.size, 1);
});

test('persistent cover failures stop after four attempts and only restart on explicit refresh', async () => {
  for (const code of ['ALBUM_THUMBNAIL_PARTIAL', 'ALBUM_THUMBNAIL_UNAVAILABLE', 'ALBUM_THUMBNAIL_FAILED', 'EXCEPTION']) {
    const f = fixture([video]);
    f.state.thumbnail = async () => {
      if (f.thumbnails.length > 4) return success('unexpected-retry');
      if (code === 'EXCEPTION') throw new Error('transfer rejected');
      return { ok: false, error: { code } };
    };
    f.album.aboutToAppear();
    await flush();
    assert.equal(f.thumbnails.length, 4, code);
    assert.equal(f.album.thumbnails.size, 0, code);

    f.advance(60000);
    f.poll();
    await flush();
    assert.equal(f.thumbnails.length, 4, code);

    f.state.thumbnail = async () => success('first-frame');
    await f.album.refresh();
    await flush();
    assert.equal(f.thumbnails.length, 5, code);
    assert.deepEqual([...f.album.thumbnails.values()], ['first-frame']);
    f.album.aboutToDisappear();
  }
});

test('an in-flight directory result cannot carry rows or covers into a new aircraft session', async () => {
  const f = fixture([photo]);
  f.album.aboutToAppear();
  await flush();

  assert.deepEqual([...f.album.thumbnails.values()], [photo.path]);
  const priorSession = deferred();
  f.state.list = () => priorSession.promise;
  f.poll();
  f.album.refresh();
  assert.equal(f.lists.length, 2);
  f.state.session = { generation: 2, sessionHex: '0x000d', phase: 'ready' };
  f.state.list = async () => success([newPhoto]);
  priorSession.resolve(success([photo]));
  await flush();

  assert.equal(f.lists.length, 3);
  assert.equal(f.lists[2].generation(), 2);
  assert.deepEqual(f.album.entries, [newPhoto]);
  assert.deepEqual([...f.album.thumbnails.values()], [newPhoto.path]);
  assert.equal(f.timers.size, 1);
});

test('the selected video retries its cover immediately while directory refresh is paused', async () => {
  const f = fixture([video]);
  const first = deferred();
  f.state.thumbnail = () => first.promise;
  f.album.aboutToAppear();
  await flush();
  f.album.openEntry(video);
  const failures = { ok: false, error: { code: 'ALBUM_THUMBNAIL_FAILED' } };
  f.state.thumbnail = async () => f.thumbnails.length < 4 ? failures : success(video.path);
  first.resolve(failures);
  await flush();
  assert.equal(f.thumbnails.length, 4);
  assert.deepEqual([...f.album.thumbnails.values()], [video.path]);
  assert.equal(f.lists.length, 1);
  assert.equal(f.timers.size, 0);
});

test('camera and link preconditions can recover when the live directory refresh succeeds', async () => {
  for (const code of ['ALBUM_CAMERA_BUSY', 'LINK_NOT_FRESH']) {
    const f = fixture([video]);
    f.state.thumbnail = async () => f.thumbnails.length <= 4 ?
      { ok: false, error: { code } } : success('unexpected-retry');
    f.album.aboutToAppear();
    await flush();
    assert.equal(f.album.thumbnails.size, 0, code);

    f.state.thumbnail = async () => success(video.path);
    f.advance(4000);
    f.poll();
    await flush();
    assert.deepEqual([...f.album.thumbnails.values()], [video.path], code);
    f.album.aboutToDisappear();
  }
});

test('downloading the original cancels an in-flight detail retry', async () => {
  const f = fixture([video]);
  const first = deferred();
  const retry = deferred();
  const original = deferred();
  f.state.thumbnail = () => first.promise;
  f.state.download = () => original.promise;
  f.album.aboutToAppear();
  await flush();
  f.album.openEntry(video);
  f.state.thumbnail = () => retry.promise;
  const failure = { ok: false, error: { code: 'ALBUM_THUMBNAIL_PARTIAL' } };
  first.resolve(failure);
  await flush();
  assert.equal(f.thumbnails.length, 2);
  const downloading = f.album.download();
  assert.equal(f.thumbnails[1].token.isCancelled(), true);
  retry.resolve(failure);
  await flush();
  assert.equal(f.thumbnails.length, 2);
  assert.equal(f.timers.size, 0);
  original.resolve({ ok: false });
  await downloading;
});

test('detail rechecks a busy camera and immediately retries an interrupted transfer after recovery', async () => {
  const f = fixture([video]);
  const first = deferred();
  f.state.thumbnail = () => first.promise;
  f.album.aboutToAppear();
  await flush();
  f.album.openEntry(video);
  first.resolve({ ok: false, error: { code: 'ALBUM_CAMERA_BUSY' } });
  await flush();
  assert.equal(f.thumbnails.length, 1);
  assert.equal(f.timers.values().next().value?.delay, 4000);

  f.state.thumbnail = async () => f.thumbnails.length === 2 ?
    { ok: false, error: { code: 'ALBUM_THUMBNAIL_PARTIAL' } } : success(video.path);
  f.advance(4000);
  f.poll();
  await flush();
  assert.equal(f.thumbnails.length, 3);
  assert.equal(f.lists.length, 1);
  assert.equal(f.timers.size, 0);
  assert.deepEqual([...f.album.thumbnails.values()], [video.path]);
});

test('the album picker returns the selected photo or video original after confirmation', async () => {
  for (const entry of [photo, video]) {
    const f = fixture([entry]);
    const transfer = deferred();
    const originals = [];
    const picks = [];
    f.album.pickMode = true;
    f.album.onPick = (uri, kind) => picks.push({ uri, kind });
    f.state.download = selected => { originals.push(selected); return transfer.promise; };
    f.album.aboutToAppear();
    await flush();
    f.album.openEntry(entry);
    assert.equal(f.album.detailOpen, true);
    assert.deepEqual(originals, []);

    const confirmed = f.album.download();
    await f.album.download();
    assert.deepEqual(originals, [entry]);
    assert.deepEqual(picks, []);

    transfer.resolve(success({ path: `/test-files/drone-album/${entry.name}`, size: 4000, sha256: 'hash',
      etag: 'original', format: entry.kind === 'video' ? 'mp4' : 'jpeg' }));
    await confirmed;
    assert.deepEqual(picks, [{ uri: `file://test.app/test-files/drone-album/${entry.name}`, kind: entry.kind }]);
    assert.deepEqual(f.saves, []);
  }
});

test('the album picker suppresses successful late results after cancellation or closing', async () => {
  for (const action of ['cancelDownload', 'backToAlbum', 'aboutToDisappear']) {
    const f = fixture([video]);
    const transfer = deferred();
    const picks = [];
    let originalToken;
    f.album.pickMode = true;
    f.album.onPick = (uri, kind) => picks.push({ uri, kind });
    f.state.download = (_entry, token) => { originalToken = token; return transfer.promise; };
    f.album.aboutToAppear();
    await flush();
    f.album.openEntry(video);
    const confirmed = f.album.download();

    f.album[action]();
    assert.equal(originalToken.isCancelled(), true, action);
    transfer.resolve(success({ path: '/test-files/drone-album/video.MP4', size: 4000, sha256: 'hash',
      etag: 'original', format: 'mp4' }));
    await confirmed;
    assert.deepEqual(picks, [], action);
  }
});

test('the album picker displays failed transfers and allows confirmation again', async () => {
  const f = fixture([photo]);
  const picks = [];
  f.album.pickMode = true;
  f.album.onPick = (uri, kind) => picks.push({ uri, kind });
  f.state.download = async () => ({ ok: false, error: { code: 'ALBUM_SESSION_CHANGED', message: '连接已变化' } });
  f.album.aboutToAppear();
  await flush();
  f.album.openEntry(photo);
  await f.album.download();
  assert.deepEqual(picks, []);
  assert.equal(f.album.downloadNote, '连接已变化');
  assert.equal(f.album.downloading, false);

  f.state.download = async () => success({ path: '/test-files/drone-album/photo.JPG', size: 123, sha256: 'hash',
    etag: 'original', format: 'jpeg' });
  await f.album.download();
  assert.deepEqual(picks, [{ uri: 'file://test.app/test-files/drone-album/photo.JPG', kind: 'photo' }]);
});

test('the standalone album previews the original and saves it through the separate save action', async () => {
  const f = fixture([photo]);
  const picks = [];
  const original = { path: '/test-files/drone-album/photo.JPG', size: 123, sha256: 'hash',
    etag: 'original', format: 'jpeg' };
  f.album.onPick = (uri, kind) => picks.push({ uri, kind });
  f.album.getUIContext = () => ({ getHostContext: () => ({}) });
  f.state.download = async () => success(original);
  f.album.aboutToAppear();
  await flush();
  f.album.openEntry(photo);
  await f.album.download();
  assert.deepEqual(picks, []);
  assert.deepEqual(f.saves, []);
  assert.equal(f.album.previewUri, 'file://test.app/test-files/drone-album/photo.JPG');

  await f.album.save();
  assert.deepEqual(f.saves, [original]);
  assert.equal(f.album.saved, true);
});
