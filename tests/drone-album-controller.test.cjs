const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AppController } = require('../entry/src/main/ets/core/domain/AppController.ets');
const { MediaRepository } = require('../entry/src/main/ets/core/media/MediaRepository.ets');
const { CancellationToken } = require('../entry/src/main/ets/core/domain/OperationResult.ets');

const photo = {
  name: 'DJI_20261130112000_0001_D.JPG',
  path: 'DCIM/DJI_001/DJI_20261130112000_0001_D.JPG',
  timestamp: '20261130112000', fileId: 1, kind: 'photo'
};
const video = {
  name: 'DJI_20261130112100_0002_D.MP4',
  path: 'DCIM/DJI_001/DJI_20261130112100_0002_D.MP4',
  timestamp: '20261130112100', fileId: 2, kind: 'video', size: 4000
};

function fixture() {
  const controller = Object.create(AppController.prototype);
  controller.outputDirectory = '/test-files';
  controller.droneAlbumSession = '';
  controller.droneAlbumEntries = new Map();
  let generation = 1;
  let recording = false;
  controller.session = {
    sessionId: () => 12,
    snapshot: () => ({
      generation, phase: 'ready',
      telemetry: { cameraAgeMs: 0, camera: { recordingCandidate: recording } }
    })
  };
  controller.nativeTasks = { activeOrUnknown: () => false };
  controller.media = { listMedia: async () => ({ ok: true, data: [video, photo] }) };
  const token = new CancellationToken(1);
  return {
    controller, token,
    nextSession: () => { generation++; },
    record: () => { recording = true; }
  };
}

test('drone album downloads the selected listed original without replacing capture media', async () => {
  const { controller, token } = fixture();
  controller.agentMediaUri = 'existing-capture';
  const original = { path: '/test-files/drone-album/' + photo.name, size: 123, format: 'jpeg' };
  controller.media.downloadEntry = async (entry, directory, requestToken) => {
    assert.equal(entry.path, photo.path);
    assert.equal(directory, '/test-files/drone-album');
    assert.equal(requestToken, token);
    return { ok: true, data: original };
  };
  const listed = await controller.listDroneAlbum(token);
  assert.deepEqual(listed.data, [video, photo]);
  assert.deepEqual((await controller.downloadDroneAlbumEntry({ ...listed.data[1] }, token)).data, original);
  assert.equal(controller.agentMediaUri, 'existing-capture');
});

test('drone album refuses entries from an earlier session and originals during recording', async () => {
  const f = fixture();
  let transfers = 0;
  f.controller.media.downloadEntry = async () => { transfers++; return { ok: true }; };
  await f.controller.listDroneAlbum(f.token);
  f.nextSession();
  assert.equal((await f.controller.downloadDroneAlbumEntry(video, f.token)).error.code, 'ALBUM_SESSION_CHANGED');
  await f.controller.listDroneAlbum(f.token);
  f.record();
  assert.equal((await f.controller.downloadDroneAlbumEntry(video, f.token)).error.code, 'ALBUM_CAMERA_BUSY');
  assert.equal(transfers, 0);
});

test('drone album discards a completed download when the aircraft session changes in flight', async () => {
  const f = fixture();
  f.controller.media.downloadEntry = async () => {
    f.nextSession();
    return { ok: true, data: { path: '/test-files/result' } };
  };
  await f.controller.listDroneAlbum(f.token);
  assert.equal((await f.controller.downloadDroneAlbumEntry(video, f.token)).error.code, 'ALBUM_SESSION_CHANGED');
});

test('drone album rejects an older row when its live file size has changed', async () => {
  const f = fixture();
  let transfers = 0;
  f.controller.media.downloadEntry = async () => { transfers++; return { ok: true }; };
  await f.controller.listDroneAlbum(f.token);
  f.controller.media.listMedia = async () => ({ ok: true, data: [{ ...video, size: video.size + 8 }] });
  await f.controller.listDroneAlbum(f.token);
  assert.equal((await f.controller.downloadDroneAlbumEntry(video, f.token)).error.code, 'ALBUM_ENTRY_MISSING');
  assert.equal(transfers, 0);
});

test('concurrent media directory reads cannot claim the same channel during link refresh', async () => {
  let finishRefresh;
  const refresh = new Promise(resolve => { finishRefresh = resolve; });
  let handlers = 0;
  const repository = new MediaRepository({
    isReliableLinkFresh: () => false,
    refreshReliableLink: () => refresh,
    sessionId: () => 12,
    nextChannel3Sequence: () => 0,
    setChannel3Handler: handler => { if (handler) handlers++; },
    requestNative: async () => Uint8Array.of(1)
  });
  const first = repository.listMedia();
  const second = repository.listMedia();
  finishRefresh(true);
  const results = await Promise.all([first, second]);
  assert.equal(handlers, 1);
  assert.equal(results[1].error.code, 'MEDIA_BUSY');
});

test('a catalogue read waits for the closed album to release the shared media channel', async () => {
  let releaseFirst;
  const pending = new Promise(resolve => { releaseFirst = resolve; });
  const events = [];
  let requests = 0;
  const repository = new MediaRepository({
    isReliableLinkFresh: () => true,
    sessionId: () => 12,
    nextChannel3Sequence: () => 0,
    setChannel3Handler: handler => events.push(handler ? 'listen' : 'release'),
    requestNative: async () => (++requests === 1 ? pending : Uint8Array.of(1))
  });
  const token = new CancellationToken(1);
  const closedAlbum = repository.listMedia(token);
  token.cancel();
  const nextRead = repository.listMedia();
  releaseFirst(Uint8Array.of(1));
  assert.equal((await closedAlbum).error.code, 'MEDIA_CANCELLED');
  assert.equal((await nextRead).error.code, 'MEDIA_DIRECTORY_REJECTED');
  assert.deepEqual(events, ['listen', 'release', 'listen', 'release']);
});

test('capture can take over the shared media channel from a live album refresh', async () => {
  let releaseFirst;
  const pending = new Promise(resolve => { releaseFirst = resolve; });
  let calls = 0;
  const repository = new MediaRepository({
    isReliableLinkFresh: () => true,
    sessionId: () => 12,
    nextChannel3Sequence: () => 0,
    setChannel3Handler() {},
    requestNative: async () => (++calls === 1 ? pending : Uint8Array.of(1))
  });
  const albumToken = new CancellationToken(1);
  const albumRead = repository.listMedia(albumToken, 6000, true);
  const captureRead = repository.listMedia(new CancellationToken(1));
  releaseFirst(Uint8Array.of(1));
  const [album, capture] = await Promise.all([albumRead, captureRead]);
  assert.equal(album.error.code, 'MEDIA_CANCELLED');
  assert.equal(capture.error.code, 'MEDIA_DIRECTORY_REJECTED');
  assert.equal(calls, 2);
});
