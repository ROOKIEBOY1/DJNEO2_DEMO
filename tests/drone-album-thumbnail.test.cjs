const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

let nextSocket;
const previousKits = global.__neoKits;
global.__neoKits = {
  ...previousKits,
  '@kit.CoreFileKit': { fileIo: { accessSync: () => false } },
  '@kit.NetworkKit': { socket: { constructTCPSocketInstance: () => nextSocket } }
};
const downloaderPath = '../entry/src/main/ets/core/media/MediaDownloader.ets';
const downloaderModule = require.resolve(downloaderPath);
const previousDownloader = require.cache[downloaderModule];
delete require.cache[downloaderModule];
const { MediaDownloader } = require(downloaderPath);
const repositoryModule = require.resolve('../entry/src/main/ets/core/media/MediaRepository.ets');
const previousRepository = require.cache[repositoryModule];
delete require.cache[repositoryModule];
const { MediaRepository } = require(repositoryModule);
if (previousRepository) require.cache[repositoryModule] = previousRepository;
else delete require.cache[repositoryModule];
global.__neoKits = previousKits;
if (previousDownloader) {
  require.cache[downloaderModule] = previousDownloader;
} else {
  delete require.cache[downloaderModule];
}
const { CancellationToken } = require('../entry/src/main/ets/core/domain/OperationResult.ets');

const name = 'DJI_20261105214416_0146_D.JPG';
const photo = { name, path: `DCIM/DJI_001/${name}`, kind: 'photo' };
const videoName = name.replace('JPG', 'MP4');
const video = { name: videoName, path: `DCIM/DJI_001/${videoName}`, kind: 'video', size: 40 };
const previewJpeg = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0' +
    'Hyc5PTgyPC4zNDL/wAALCAACAAIBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP//Z',
  'base64'
);

function exifPhoto(littleEndian, embeddedOffset = 44) {
  const tiff = Buffer.alloc(44 + previewJpeg.length);
  const write16 = littleEndian ? tiff.writeUInt16LE.bind(tiff) : tiff.writeUInt16BE.bind(tiff);
  const write32 = littleEndian ? tiff.writeUInt32LE.bind(tiff) : tiff.writeUInt32BE.bind(tiff);
  tiff.write(littleEndian ? 'II' : 'MM');
  write16(42, 2);
  write32(8, 4);
  write16(0, 8);
  write32(14, 10);
  write16(2, 14);
  write16(0x0201, 16);
  write16(4, 18);
  write32(1, 20);
  write32(embeddedOffset, 24);
  write16(0x0202, 28);
  write16(4, 30);
  write32(1, 32);
  write32(previewJpeg.length, 36);
  previewJpeg.copy(tiff, 44);
  const segmentLength = Buffer.alloc(2);
  segmentLength.writeUInt16BE(8 + tiff.length);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe1]), segmentLength, Buffer.from('Exif\0\0'), tiff,
    Buffer.from([0xff, 0xd9])
  ]);
}

function partial(body, total = body.length, range = `bytes 0-${body.length - 1}/${total}`) {
  return {
    status: 206,
    headers: new Map([['content-length', `${body.length}`], ['content-range', range]]),
    body: new Uint8Array(body)
  };
}

test('photo preview uses a 64 KiB range over the selected Wi-Fi and extracts the embedded JPEG', async () => {
  const photoHeader = exifPhoto(true);
  const prefix = Buffer.concat([photoHeader, Buffer.alloc(65536 - photoHeader.length)]);
  const selection = {};
  const calls = [];
  const downloader = new MediaDownloader(async (...args) => {
    calls.push(args);
    return partial(prefix, 123456);
  });
  assert.deepEqual(await downloader.thumbnail({ ...photo, size: 123456 }, selection), new Uint8Array(previewJpeg));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], selection);
  assert.equal(calls[0][1], `/v2?storage=1&path=${photo.path.replace(/JPG$/, 'jpg')}`);
  assert.equal(calls[0][2], 'bytes=0-65535');
});

test('short photos can return their actual size and use either EXIF byte order', async () => {
  for (const littleEndian of [true, false]) {
    const body = exifPhoto(littleEndian);
    const requests = [];
    const downloader = new MediaDownloader(async (_selection, _target, range) => {
      requests.push(range);
      return partial(body);
    });
    assert.deepEqual(await downloader.thumbnail(photo, {}), new Uint8Array(previewJpeg));
    assert.deepEqual(await downloader.thumbnail({ ...photo, size: body.length }, {}), new Uint8Array(previewJpeg));
    assert.deepEqual(requests, ['bytes=0-65535', `bytes=0-${body.length - 1}`]);
  }
});

test('absent, truncated or out-of-segment EXIF data produces no thumbnail', async () => {
  const missing = Buffer.from('ffd8ffe000044a46ffd9', 'hex');
  const truncated = exifPhoto(true).subarray(0, 40);
  const misplaced = exifPhoto(true, 4096);
  const invalidJpeg = exifPhoto(true);
  invalidJpeg[12 + 44] = 0;
  for (const body of [missing, truncated, misplaced, invalidJpeg]) {
    const downloader = new MediaDownloader(async () => partial(body));
    assert.equal(await downloader.thumbnail(photo, {}), undefined);
  }
});

test('invalid HTTP ranges and full-file responses do not yield previews', async () => {
  const body = exifPhoto(true);
  for (const result of [
    { ...partial(body), status: 200 },
    partial(body, 2 * body.length),
    partial(body, body.length, `bytes 1-${body.length}/${body.length + 1}`),
    partial(Buffer.concat([body, Buffer.alloc(65536)]))
  ]) {
    let requests = 0;
    const downloader = new MediaDownloader(async () => { requests++; return result; });
    assert.equal(await downloader.thumbnail(photo, {}), undefined);
    assert.equal(requests, 1);
  }
});

test('a video without a live file size skips the cover request', async () => {
  let requests = 0;
  const downloader = new MediaDownloader(async () => { requests++; return partial(exifPhoto(true)); });
  assert.equal(await downloader.thumbnail({ ...video, size: undefined }, {}), undefined);
  assert.equal(requests, 0);
});

test('video covers read a bounded tail range of the live MP4 and reject a full-file response', async () => {
  const requests = [];
  const selection = {};
  const largeVideo = { ...video, size: 40 * 1024 * 1024 };
  const downloader = new MediaDownloader(async (wifi, target, range, _token, limit) => {
    requests.push({ wifi, target, range, limit });
    return { ...partial(Buffer.alloc(16)), status: 200 };
  });
  assert.equal(await downloader.thumbnail(largeVideo, selection), undefined);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].wifi, selection);
  assert.equal(requests[0].target, `/v2?storage=1&path=${video.path.replace(/MP4$/, 'mp4')}`);
  const padding = largeVideo.size - 1350044;
  assert.equal(requests[0].range, `bytes=${padding - 16384}-${padding + 7}`);
  assert.deepEqual(requests[0].limit, { firstByte: padding - 16384, lastByte: padding + 7,
    originalSize: largeVideo.size });
});

test('video preview returns the aircraft JPEG without requesting a video sample', async () => {
  const box = (type, ...parts) => {
    const bytes = Buffer.concat([Buffer.alloc(4), Buffer.from(type), ...parts]);
    bytes.writeUInt32BE(bytes.length, 0);
    return bytes;
  };
  const jpegTypeAndLocale = Buffer.alloc(8);
  jpegTypeAndLocale.writeUInt32BE(13, 0);
  const thumbnail = box('tnal', box('data', jpegTypeAndLocale, previewJpeg));
  const metadata = box('moov', box('udta', box('meta', Buffer.alloc(4), box('ilst', thumbnail))));
  const prefix = box('ftyp', Buffer.from('isom'), Buffer.alloc(4));
  const mdat = box('mdat', Buffer.alloc(2048));
  const mp4 = Buffer.concat([prefix, mdat, metadata]);
  const index = prefix.length + mdat.length;
  const reads = [];
  const downloader = new MediaDownloader(async (_wifi, _target, range) => {
    const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(range).map(Number);
    reads.push([start, end]);
    const response = partial(mp4.subarray(start, end + 1), mp4.length, `bytes ${start}-${end}/${mp4.length}`);
    response.headers.set('etag', '"original"');
    return response;
  });
  assert.deepEqual(await downloader.thumbnail({ ...video, size: mp4.length }, {}), new Uint8Array(previewJpeg));
  assert.deepEqual(reads, [[0, 511], [index, index + 15], [index, mp4.length - 1]]);
});

test('video cover stops before reading the full index when a later range is from a different original', async () => {
  const mp4 = Buffer.alloc(4096);
  mp4.writeUInt32BE(16, 0);
  mp4.write('ftyp', 4);
  mp4.write('isom', 8);
  mp4.writeUInt32BE(2032, 16);
  mp4.write('mdat', 20);
  mp4.writeUInt32BE(2048, 2048);
  mp4.write('moov', 2052);
  const reads = [];
  const downloader = new MediaDownloader(async (_wifi, _target, range) => {
    const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(range).map(Number);
    reads.push([start, end]);
    const response = partial(mp4.subarray(start, end + 1), mp4.length, `bytes ${start}-${end}/${mp4.length}`);
    response.headers.set('etag', start === 0 ? '"original"' : '"replaced"');
    return response;
  });
  assert.equal(await downloader.thumbnail({ ...video, size: mp4.length }, {}), undefined);
  assert.equal(reads.length, 2);
  assert.equal(reads[1][0], 2048);
});

test('a video tail miss still requires the same original for the fallback ranges', async () => {
  const size = 24 * 1024 * 1024;
  const padding = size - 1350044;
  const reads = [];
  const downloader = new MediaDownloader(async (_wifi, _target, range) => {
    const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(range).map(Number);
    reads.push([start, end]);
    const body = Buffer.alloc(end - start + 1);
    const response = partial(body, size, `bytes ${start}-${end}/${size}`);
    response.headers.set('etag', start === 0 ? '"replaced"' : '"original"');
    return response;
  });
  assert.equal(await downloader.thumbnail({ ...video, size }, {}), undefined);
  assert.deepEqual(reads, [[padding - 16384, padding + 7], [0, 511]]);
});

class PreviewSocket extends EventEmitter {
  constructor(onSend) {
    super();
    this.onSend = onSend;
    this.closed = false;
  }
  async bind(address) { this.local = address; }
  async connect(address) { this.remote = address; }
  async send({ data }) { this.onSend(this, data); }
  async close() { this.closed = true; }
  off(name) { this.removeAllListeners(name); }
  receive(text) {
    const bytes = new Uint8Array(Buffer.from(text));
    this.emit('message', { message: bytes.buffer });
  }
}

test('a close partway through a valid thumbnail range is distinguishable from an unavailable preview', async () => {
  const selection = { localAddress: '192.168.2.9', handle: { bindSocket: async () => {} } };
  const repository = new MediaRepository({ isReliableLinkFresh: () => true, networkSelection: () => selection });
  for (const entry of [{ ...video, size: 32 * 1024 * 1024 }, { ...photo, size: 65536 }]) {
    for (const [status, delivered, expectedCode] of [
      [206, 14182, 'ALBUM_THUMBNAIL_PARTIAL'],
      [206, 0, 'ALBUM_THUMBNAIL_UNAVAILABLE'],
      [200, 14182, 'ALBUM_THUMBNAIL_UNAVAILABLE']
    ]) {
      nextSocket = new PreviewSocket((tcp, request) => {
        const [, start, end] = /Range: bytes=(\d+)-(\d+)/.exec(request).map(Number);
        const header = `HTTP/1.1 ${status} Response\r\nContent-Length: ${end - start + 1}\r\n` +
          `Content-Range: bytes ${start}-${end}/${entry.size}\r\nETag: "same"\r\n\r\n`;
        tcp.receive(header + 'x'.repeat(delivered));
        tcp.emit('close');
      });
      const result = await repository.thumbnailEntry(entry, new CancellationToken(1));
      assert.equal(result.error.code, expectedCode, `${entry.kind} HTTP ${status}, ${delivered} body bytes`);
      assert.equal(nextSocket.closed, true);
    }
  }
});

test('a server ignoring Range is disconnected as soon as the response header arrives', { timeout: 1000 }, async () => {
  const connection = new PreviewSocket((tcp, request) => {
    assert.match(request, /Range: bytes=0-65535\r\n/);
    tcp.receive('HTTP/1.1 200 OK\r\nContent-Length: 123456\r\n\r\n');
  });
  nextSocket = connection;
  let bound;
  const selection = { localAddress: '192.168.2.9', handle: { bindSocket: async tcp => { bound = tcp; } } };
  assert.equal(await new MediaDownloader().thumbnail(photo, selection), undefined);
  assert.equal(connection.closed, true);
  assert.equal(connection.local.address, selection.localAddress);
  assert.equal(bound, connection);
});

test('cancelling a pending preview closes its socket with no retry', { timeout: 1000 }, async () => {
  const token = new CancellationToken(1);
  let sends = 0;
  const connection = new PreviewSocket(() => { sends++; token.cancel(); });
  nextSocket = connection;
  const selection = { localAddress: '192.168.2.9', handle: { bindSocket: async () => {} } };
  await assert.rejects(new MediaDownloader().thumbnail(photo, selection, token), /cancelled/);
  assert.equal(connection.closed, true);
  assert.equal(sends, 1);
});

test('cancelling a pending original media range closes its socket with no retry', { timeout: 1000 }, async () => {
  const token = new CancellationToken(1);
  let sends = 0;
  const connection = new PreviewSocket(() => { sends++; token.cancel(); });
  nextSocket = connection;
  const selection = { localAddress: '192.168.2.9', handle: { bindSocket: async () => {} } };
  await assert.rejects(new MediaDownloader().download(video, '/out', selection, token), /cancelled/);
  assert.equal(connection.closed, true);
  assert.equal(sends, 1);
});
