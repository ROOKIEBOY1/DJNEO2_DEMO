const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readDroneVideoCover, readDroneVideoThumbnail } = require('../entry/src/main/ets/core/media/DroneVideoCover.ets');

// A 160 by 90 JPEG for the dimensions recorded by Neo 2.
const thumbnailJpeg = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcp' +
    'LDAxNDQ0Hyc5PTgyPC4zNDL/wAALCABaAKABAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAP/EABQQAQAAAAAAAAAAAAAAAAAA' +
    'AAD/2gAIAQEAAD8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
    '/9k=',
  'base64'
);

function words(...values) {
  const data = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => data.writeUInt32BE(value, index * 4));
  return data;
}

function box(type, ...content) {
  const payload = Buffer.concat(content);
  return Buffer.concat([words(payload.length + 8), Buffer.from(type), payload]);
}

function thumbnailMetadata(jpeg, dataType = 13, suffix = [], precedingItems = []) {
  const picture = box('tnal', box('data', words(dataType, 0), jpeg));
  const items = box('ilst', ...precedingItems, picture);
  return box('udta', box('meta', words(0), box('hdlr', words(0, 0), Buffer.from('mdir')), items), ...suffix);
}

function tailFileLayout({ jpeg = thumbnailJpeg, dataType = 13, xtraLength = 203, overlappingHeader = false } = {}) {
  const xtra = box('Xtra', words(xtraLength), Buffer.alloc(199));
  const meta = box('meta', box('hdlr', Buffer.alloc(24)), box('keys', Buffer.alloc(8)), box('ilst'));
  const precedingItems = [];
  if (overlappingHeader) {
    // This header also points to Xtra, but belongs to the preceding item's payload.
    const spanningThumbnail = box('tnal', box('data', words(13, 0), Buffer.alloc(24 + jpeg.length)));
    precedingItems.push(box('free', spanningThumbnail.subarray(0, 24)));
  }
  return fileLayout({
    metadataPadding: 128 * 1024,
    userData: [thumbnailMetadata(jpeg, dataType, [xtra], precedingItems), meta]
  });
}

function thumbnailTailRange(fileSize) {
  return [fileSize - 1350044 - 16384, 16392];
}

function fileLayout({ wide = false, sampleOffset, sampleSize = 19, firstSync = 1, fixedSize = false,
  oversizeMoov = false, editStart = 0, paddingSize = 16000996, mediaSize = 21859470,
  metadataPadding = 0, spacerSize = 0, trailingSize = 1350044, finalBoxType, userData = [] } = {}) {
  const header = Buffer.concat([
    box('ftyp', Buffer.from('isom'), words(0), Buffer.from('isom')),
    words(paddingSize), Buffer.from('free')
  ]);
  const mediaOffset = 20 + paddingSize;
  const dataHeader = Buffer.concat([words(mediaSize), Buffer.from('mdat')]);
  const sampleStart = mediaOffset + (mediaSize > 17392 ? 17392 : 8);
  const sample = Buffer.from('0000000f2601afb038809997f690485e938821', 'hex');
  const firstChunk = sampleOffset ?? sampleStart;
  const chunkOffsets = wide ? box('co64', words(0, 1, 0, firstChunk)) : box('stco', words(0, 1, firstChunk));
  const entryHeader = Buffer.alloc(78);
  entryHeader.writeUInt16BE(1, 6);
  const sampleDescription = box('hvc1', entryHeader, box('hvcC', Buffer.alloc(23)));
  const videoTable = box('stbl', box('stsd', words(0, 1), sampleDescription), box('stts', words(0, 1, 2, 1001)),
    box('stsc', words(0, 1, 1, 2, 1)),
    box('stsz', fixedSize ? words(0, sampleSize, 2) : words(0, 0, 2, sampleSize, 12)),
    chunkOffsets, box('stss', words(0, 1, firstSync)));
  const movieHeader = box('mvhd', words(0, 0, 0, 1000, 6500), Buffer.alloc(80));
  const mediaHeader = box('mdhd', words(0, 0, 0, 30000, 2002, 0));
  const trackMatrix = words(0, 65536, 0, 0xffff0000, 0, 0, 0, 0, 0x40000000);
  const trackHeader = box('tkhd', words(3, 0, 0, 1, 0, 6500), Buffer.alloc(16), trackMatrix, Buffer.alloc(8));
  const dataReference = box('dinf', box('dref', words(0, 1), box('url ', words(1))));
  const track = (handler, ...parts) => box('trak', box('mdia',
    box('hdlr', words(0, 0), Buffer.from(handler)), ...parts));
  const metadata = oversizeMoov ? Buffer.concat([words(1048577), Buffer.from('moov')]) :
    box('moov', movieHeader, ...(metadataPadding ? [box('free', Buffer.alloc(metadataPadding))] : []),
      track('soun'), box('trak', trackHeader,
      box('edts', box('elst', words(0, 1, 6500, editStart, 0x00010000))),
      box('mdia', mediaHeader, box('hdlr', words(0, 0), Buffer.from('vide')),
        box('minf', box('vmhd', words(1, 0, 0)), dataReference, videoTable))), ...userData);
  const trailing = Buffer.concat([words(trailingSize), Buffer.from('free')]);
  const indexOffset = mediaOffset + mediaSize;
  const metadataOffset = indexOffset + spacerSize;
  const trailingOffset = metadataOffset + (oversizeMoov ? 1048577 : metadata.length);
  const knownParts = [
    [0, header], [mediaOffset, dataHeader], [sampleStart, sample],
    [metadataOffset, metadata], [trailingOffset, trailing]
  ];
  if (spacerSize > 0) knownParts.push([indexOffset, Buffer.concat([words(spacerSize), Buffer.from('free')])]);
  const finalBoxOffset = trailingOffset + trailingSize;
  if (finalBoxType !== undefined) knownParts.push([finalBoxOffset, box(finalBoxType)]);
  const fileSize = finalBoxOffset + (finalBoxType === undefined ? 0 : 8);
  const requests = [];
  const read = async (offset, length) => {
    assert.ok(offset >= 0 && length > 0 && offset + length <= fileSize);
    assert.ok(length <= 1024 * 1024, 'each range is bounded independently');
    requests.push([offset, length]);
    const data = Buffer.alloc(length);
    for (const [start, bytes] of knownParts) {
      const first = Math.max(start, offset);
      const last = Math.min(start + bytes.length, offset + length);
      if (first < last) bytes.copy(data, first - offset, first - start, last - start);
    }
    return new Uint8Array(data);
  };
  return { fileSize, read, requests, sample, sampleStart, mediaOffset, indexOffset, metadataOffset,
    metadataSize: metadata.length, trailingOffset, finalBoxOffset, trackMatrix, sampleDescription };
}

function boxes(data, offset = 0) {
  const result = new Map();
  for (let start = offset; start < data.length;) {
    const length = data.readUInt32BE(start);
    assert.ok(length >= 8 && start + length <= data.length);
    const name = data.toString('ascii', start + 4, start + 8);
    assert.equal(result.has(name), false, `duplicate ${name}`);
    result.set(name, data.subarray(start + 8, start + length));
    start += length;
  }
  return result;
}

test('drone video cover builds a standalone MP4 with the original first frame and source orientation', async () => {
  for (const wide of [false, true]) {
    const file = fileLayout({ wide, fixedSize: wide });
    const result = await readDroneVideoCover(file.fileSize, file.read);
    assert.ok(result instanceof Uint8Array);
    const top = boxes(Buffer.from(result));
    assert.deepEqual([...top.keys()], ['ftyp', 'mdat', 'moov']);
    assert.deepEqual(top.get('mdat'), file.sample);
    const movie = boxes(top.get('moov'));
    assert.equal(movie.get('mvhd').readUInt32BE(16), 34);
    const track = boxes(movie.get('trak'));
    assert.deepEqual(track.get('tkhd').subarray(40, 76), file.trackMatrix);
    assert.equal(track.get('tkhd').readUInt32BE(20), 34);
    assert.equal(track.has('edts'), false);
    const media = boxes(track.get('mdia'));
    assert.equal(media.get('mdhd').readUInt32BE(16), 1001);
    const table = boxes(boxes(media.get('minf')).get('stbl'));
    assert.deepEqual(table.get('stsd').subarray(8), file.sampleDescription);
    assert.deepEqual(table.get('stts'), words(0, 1, 1, 1001));
    assert.deepEqual(table.get('stsc'), words(0, 1, 1, 1, 1));
    assert.deepEqual(table.get('stsz'), words(0, 0, 1, file.sample.length));
    assert.deepEqual(table.get('stco'), words(0, 1, 28));
    assert.ok(file.requests.some(([offset, length]) => offset === 16018408 && length === file.sample.length));
  }
});

test('drone video cover fetches the Neo 2 index in one bounded request and preserves the standalone MP4', async () => {
  const ordinary = fileLayout({ paddingSize: 8, mediaSize: 4096, trailingSize: 8 });
  const expected = await readDroneVideoCover(ordinary.fileSize, ordinary.read);
  assert.ok(expected instanceof Uint8Array);
  assert.ok(ordinary.requests.reduce((total, request) => total + request[1], 0) < 4096);

  const camera = fileLayout();
  assert.deepEqual(await readDroneVideoCover(camera.fileSize, camera.read), expected);
  assert.deepEqual(camera.requests, [[0, 512], [16001016, 16], [37860486, 768 * 1024], [16018408, 19]]);
});

test('drone video thumbnail takes one bounded tail range for the exact embedded DJI JPEG', async () => {
  const file = tailFileLayout();
  assert.deepEqual(await readDroneVideoThumbnail(file.fileSize, file.read),
    { kind: 'jpeg', bytes: new Uint8Array(thumbnailJpeg) });
  assert.deepEqual(file.requests, [thumbnailTailRange(file.fileSize)]);
});

test('drone video thumbnail uses the sparse index when the tail signature is absent', async () => {
  const file = fileLayout({ firstSync: 2, userData: [thumbnailMetadata(thumbnailJpeg)] });
  assert.deepEqual(await readDroneVideoThumbnail(file.fileSize, file.read),
    { kind: 'jpeg', bytes: new Uint8Array(thumbnailJpeg) });
  assert.deepEqual(file.requests, [thumbnailTailRange(file.fileSize),
    [0, 512], [file.mediaOffset, 16], [file.indexOffset, 768 * 1024]]);
});

test('drone video thumbnail uses structural lookup when two tail headers point to the same trailer', async () => {
  const file = tailFileLayout({ overlappingHeader: true });
  assert.deepEqual(await readDroneVideoThumbnail(file.fileSize, file.read),
    { kind: 'jpeg', bytes: new Uint8Array(thumbnailJpeg) });
  assert.deepEqual(file.requests, [thumbnailTailRange(file.fileSize),
    [0, 512], [file.mediaOffset, 16], [file.indexOffset, 768 * 1024]]);
});

test('drone video thumbnail checks the tail trailer and JPEG dimensions before a fast hit', async () => {
  const wrongDimensions = Buffer.from(thumbnailJpeg);
  const frameHeader = wrongDimensions.indexOf(Buffer.from([0xff, 0xc0]));
  assert.notEqual(frameHeader, -1);
  wrongDimensions.writeUInt16BE(0, frameHeader + 5);
  for (const layout of [{ xtraLength: 202 }, { jpeg: wrongDimensions }, { dataType: 14 }]) {
    const file = tailFileLayout(layout);
    const result = await readDroneVideoThumbnail(file.fileSize, file.read);
    assert.deepEqual(file.requests.slice(0, 4), [thumbnailTailRange(file.fileSize),
      [0, 512], [file.mediaOffset, 16], [file.indexOffset, 768 * 1024]]);
    if (layout.xtraLength !== undefined) {
      assert.deepEqual(result, { kind: 'jpeg', bytes: new Uint8Array(thumbnailJpeg) });
    }
    if (layout.dataType !== undefined) {
      assert.equal(result?.kind, 'clip');
      assert.deepEqual(boxes(Buffer.from(result.bytes)).get('mdat'), file.sample);
    }
  }
});

test('drone video thumbnail declines an unavailable or incomplete tail read without trying another range', async () => {
  for (const fail of [() => undefined, bytes => bytes.subarray(0, -1), () => { throw new Error('Failed read'); }]) {
    const file = tailFileLayout();
    assert.equal(await readDroneVideoThumbnail(file.fileSize, async (offset, length) =>
      fail(await file.read(offset, length))), undefined);
    assert.deepEqual(file.requests, [thumbnailTailRange(file.fileSize)]);
  }
});

test('drone video thumbnail uses the sparse path directly for a small MP4', async () => {
  const file = fileLayout({ paddingSize: 8, mediaSize: 4096, trailingSize: 8,
    userData: [thumbnailMetadata(thumbnailJpeg)] });
  assert.deepEqual(await readDroneVideoThumbnail(file.fileSize, file.read),
    { kind: 'jpeg', bytes: new Uint8Array(thumbnailJpeg) });
  assert.deepEqual(file.requests, [[0, 512], [file.metadataOffset, 16], [file.trailingOffset, 8],
    [file.metadataOffset, file.metadataSize]]);
});

test('drone video cover still returns the original first-frame clip when DJI JPEG metadata is present', async () => {
  const file = tailFileLayout();
  const cover = await readDroneVideoCover(file.fileSize, file.read);
  assert.ok(cover instanceof Uint8Array);
  assert.deepEqual(boxes(Buffer.from(cover)).get('mdat'), file.sample);
  assert.deepEqual(file.requests, [[0, 512], [file.mediaOffset, 16], [file.indexOffset, 768 * 1024],
    [file.sampleStart, file.sample.length]]);
});

test('drone video thumbnail falls back to the exact first-frame clip without a usable DJI JPEG', async () => {
  const original = fileLayout();
  const clip = await readDroneVideoCover(original.fileSize, original.read);
  assert.ok(clip instanceof Uint8Array);
  const oversizedJpeg = Buffer.concat([thumbnailJpeg.subarray(0, -2), Buffer.alloc(64 * 1024), thumbnailJpeg.subarray(-2)]);
  for (const userData of [[], [thumbnailMetadata(thumbnailJpeg, 14)],
    [thumbnailMetadata(thumbnailJpeg.subarray(0, -2))], [thumbnailMetadata(oversizedJpeg)]]) {
    const file = fileLayout({ userData });
    assert.deepEqual(await readDroneVideoThumbnail(file.fileSize, file.read), { kind: 'clip', bytes: clip });
    assert.deepEqual(file.requests, [thumbnailTailRange(file.fileSize),
      [0, 512], [file.mediaOffset, 16], [file.indexOffset, 768 * 1024],
      [file.sampleStart, file.sample.length]]);
  }
});

test('drone video cover fetches the missing suffix of metadata that extends beyond the index window', async () => {
  const file = fileLayout({ metadataPadding: 768 * 1024 });
  const cover = await readDroneVideoCover(file.fileSize, file.read);
  assert.ok(cover instanceof Uint8Array);
  assert.deepEqual(boxes(Buffer.from(cover)).get('mdat'), file.sample);
  assert.deepEqual(file.requests, [[0, 512], [file.mediaOffset, 16], [file.indexOffset, 768 * 1024],
    [file.trailingOffset, 16], [file.metadataOffset + 768 * 1024, file.metadataSize - 768 * 1024],
    [file.sampleStart, file.sample.length]]);
});

test('drone video cover uses precise reads when the index lies beyond the window', async () => {
  for (const spacerSize of [768 * 1024 - 4, 1024 * 1024]) {
    const file = fileLayout({ spacerSize });
    const cover = await readDroneVideoCover(file.fileSize, file.read);
    assert.ok(cover instanceof Uint8Array);
    assert.deepEqual(boxes(Buffer.from(cover)).get('mdat'), file.sample);
    const availableMetadata = Math.max(768 * 1024 - spacerSize, 0);
    assert.deepEqual(file.requests, [[0, 512], [file.mediaOffset, 16], [file.indexOffset, 768 * 1024],
      [file.metadataOffset, 16], [file.trailingOffset, 16],
      [file.metadataOffset + availableMetadata, file.metadataSize - availableMetadata],
      [file.sampleStart, file.sample.length]]);
  }
});

test('drone video cover clamps the index request at EOF', async () => {
  const file = fileLayout({ trailingSize: 8 });
  const cover = await readDroneVideoCover(file.fileSize, file.read);
  assert.ok(cover instanceof Uint8Array);
  assert.deepEqual(file.requests, [[0, 512], [file.mediaOffset, 16],
    [file.indexOffset, file.metadataSize + 8], [file.sampleStart, file.sample.length]]);
});

test('drone video cover still rejects fragments or duplicate metadata beyond the index window', async () => {
  for (const finalBoxType of ['moof', 'moov']) {
    const file = fileLayout({ finalBoxType });
    assert.equal(await readDroneVideoCover(file.fileSize, file.read), undefined);
    assert.deepEqual(file.requests, [[0, 512], [file.mediaOffset, 16], [file.indexOffset, 768 * 1024],
      [file.finalBoxOffset, 8]]);
  }
});

test('drone video cover declines a later keyframe, edited start or sample outside the media payload', async () => {
  for (const layout of [{ firstSync: 2 }, { editStart: 1001 }, { sampleOffset: 0 }, { sampleOffset: 37860480 }]) {
    const file = fileLayout(layout);
    assert.equal(await readDroneVideoCover(file.fileSize, file.read), undefined);
    assert.equal(file.requests.some(([offset]) => offset === 16018408), false);
  }
});

test('drone video cover stops before oversized metadata or samples', async () => {
  for (const layout of [{ oversizeMoov: true }, { sampleSize: 1048577 }]) {
    const file = fileLayout(layout);
    assert.equal(await readDroneVideoCover(file.fileSize, file.read), undefined);
    assert.equal(file.requests.some(([offset]) => offset === 16018408), false);
  }
});

test('drone video cover declines missing bytes or an incomplete range', async () => {
  const file = fileLayout();
  for (const missing of [16001016, 16018408, file.metadataOffset]) {
    assert.equal(await readDroneVideoCover(file.fileSize, async (offset, length) => {
      return offset === missing ? (await file.read(offset, length)).subarray(0, length - 1) : file.read(offset, length);
    }), undefined);
  }
});

test('drone video cover fails closed when the index window is unavailable or incomplete', async () => {
  for (const incomplete of [false, true]) {
    const file = fileLayout();
    const cover = await readDroneVideoCover(file.fileSize, async (offset, length) => {
      const bytes = await file.read(offset, length);
      if (offset === file.indexOffset && length === 768 * 1024) {
        return incomplete ? bytes.subarray(0, length - 1) : undefined;
      }
      return bytes;
    });
    assert.equal(cover, undefined);
    assert.deepEqual(file.requests, [[0, 512], [file.mediaOffset, 16], [file.indexOffset, 768 * 1024]]);
  }
});
