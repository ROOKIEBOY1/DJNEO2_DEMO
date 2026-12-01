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
const makeAlbum = new Function('AppRuntime', 'CancellationToken', 'setTimeout', 'clearTimeout', 'Date', 'fileUri', compiled);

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
  }, id => timers.delete(id), { now: () => now }, { getUriFromPath: path => `file://test.app${path}` });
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
  f.album.thumbnailVisibilityChanged(photo, true);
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
  f.album.thumbnailVisibilityChanged(newPhoto, true);
  await flush();
  assert.deepEqual(f.thumbnails.map(request => request.entry), [photo, newPhoto]);
  assert.deepEqual([...f.album.thumbnails.values()], [photo.path, newPhoto.path]);
  f.album.aboutToDisappear();
  assert.equal(f.timers.size, 0);
});

test('a changed file size cancels a stale cover and requests the replacement only once its tile is visible', async () => {
  const f = fixture([video]);
  const stale = deferred();
  const updated = { ...video, size: 9000 };
  f.state.thumbnail = entry => entry.size === video.size ? stale.promise : Promise.resolve(success('new-cover'));
  f.album.aboutToAppear();
  await flush();
  f.album.thumbnailVisibilityChanged(video, true);
  assert.equal(f.thumbnails.length, 1);

  f.state.list = async () => success([updated]);
  f.poll();
  await flush();
  assert.equal(f.thumbnails[0].token.isCancelled(), true);
  stale.resolve(success('stale-cover'));
  await flush();
  assert.equal(f.album.thumbnails.size, 0);
  assert.equal(f.thumbnails.length, 1);

  f.album.thumbnailVisibilityChanged(video, true);
  f.album.thumbnailVisibilityChanged(updated, true);
  await flush();
  assert.deepEqual(f.thumbnails.map(request => request.entry.size), [4000, 9000]);
  assert.deepEqual([...f.album.thumbnails.values()], ['new-cover']);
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

test('an unavailable cover for a visible item retries once and can be retried explicitly again', async () => {
  const f = fixture([video]);
  f.state.thumbnail = async () => ({ ok: false, error: { code: 'ALBUM_THUMBNAIL_UNAVAILABLE' } });
  f.album.aboutToAppear();
  await flush();
  f.album.thumbnailVisibilityChanged(video, true);
  await flush();
  assert.equal(f.thumbnails.length, 1);

  f.advance(4000);
  f.poll();
  await flush();
  assert.equal(f.thumbnails.length, 1);
  f.advance(4000);
  f.poll();
  await flush();
  assert.equal(f.thumbnails.length, 2);
  f.advance(60000);
  f.poll();
  await flush();
  assert.equal(f.thumbnails.length, 2);

  f.state.thumbnail = async () => success('first-frame');
  f.album.refresh();
  await flush();
  assert.equal(f.thumbnails.length, 3);
  assert.deepEqual([...f.album.thumbnails.values()], ['first-frame']);
});

test('an in-flight directory result cannot carry rows or covers into a new aircraft session', async () => {
  const f = fixture([photo]);
  f.album.aboutToAppear();
  await flush();
  f.album.thumbnailVisibilityChanged(photo, true);
  await flush();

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
  assert.equal(f.album.thumbnails.size, 0);
  assert.equal(f.timers.size, 1);
});

test('the selected video retries its own cover after a transient failure while directory refresh stays paused', async () => {
  const f = fixture([video]);
  f.state.thumbnail = async () => ({ ok: false, error: { code: 'ALBUM_CAMERA_BUSY' } });
  f.album.aboutToAppear();
  await flush();
  f.album.openEntry(video);
  await flush();
  assert.equal(f.thumbnails.length, 1);
  assert.equal(f.timers.values().next().value?.delay, 8000);

  f.advance(8000);
  f.state.thumbnail = async () => success('first-frame');
  f.poll();
  await flush();
  assert.equal(f.lists.length, 1);
  assert.equal(f.thumbnails.length, 2);
  assert.deepEqual([...f.album.thumbnails.values()], ['first-frame']);
  assert.equal(f.timers.size, 0);
});

test('detail honors a grid cover cooldown and stops after the single retry if the error persists', async () => {
  const f = fixture([video]);
  f.state.thumbnail = async () => ({ ok: false, error: { code: 'LINK_NOT_FRESH' } });
  f.album.aboutToAppear();
  await flush();
  f.album.thumbnailVisibilityChanged(video, true);
  await flush();
  f.advance(2000);
  f.album.openEntry(video);
  await flush();
  assert.equal(f.thumbnails.length, 1);
  assert.equal(f.timers.values().next().value?.delay, 6000);

  f.advance(6000);
  f.poll();
  await flush();
  assert.equal(f.thumbnails.length, 2);
  assert.equal(f.timers.size, 0);
});

test('closing detail, downloading the original and closing the album cancel a pending detail retry', async () => {
  for (const action of ['backToAlbum', 'download', 'aboutToDisappear']) {
    const f = fixture([video]);
    f.state.thumbnail = async () => ({ ok: false, error: { code: 'ALBUM_CAMERA_BUSY' } });
    f.album.aboutToAppear();
    await flush();
    f.album.openEntry(video);
    await flush();
    const [id] = f.timers.keys();
    assert.notEqual(id, undefined, action);

    f.advance(8000);
    f.album[action]();
    await flush();
    assert.equal(f.timers.has(id), false, action);
    assert.equal(f.thumbnails.length, 1, action);
  }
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
