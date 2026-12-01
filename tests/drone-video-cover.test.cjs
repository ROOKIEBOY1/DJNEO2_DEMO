const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readDroneVideoCover } = require('../entry/src/main/ets/core/media/DroneVideoCover.ets');

function words(...values) {
  const data = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => data.writeUInt32BE(value, index * 4));
  return data;
}

function box(type, ...content) {
  const payload = Buffer.concat(content);
  return Buffer.concat([words(payload.length + 8), Buffer.from(type), payload]);
}

function fileLayout({ wide = false, sampleOffset = 16018408, sampleSize = 19,
  firstSync = 1, fixedSize = false, oversizeMoov = false, editStart = 0 } = {}) {
  const header = Buffer.concat([
    box('ftyp', Buffer.from('isom'), words(0), Buffer.from('isom')),
    words(16001016 - 20), Buffer.from('free')
  ]);
  const dataHeader = Buffer.concat([words(21859470), Buffer.from('mdat')]);
  const sample = Buffer.from('0000000f2601afb038809997f690485e938821', 'hex');
  const chunkOffsets = wide ? box('co64', words(0, 1, 0, sampleOffset)) : box('stco', words(0, 1, sampleOffset));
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
    box('moov', movieHeader, track('soun'), box('trak', trackHeader,
      box('edts', box('elst', words(0, 1, 6500, editStart, 0x00010000))),
      box('mdia', mediaHeader, box('hdlr', words(0, 0), Buffer.from('vide')),
        box('minf', box('vmhd', words(1, 0, 0)), dataReference, videoTable))));
  const trailing = Buffer.concat([words(1350044), Buffer.from('free')]);
  const metadataOffset = 37860486;
  const trailingOffset = metadataOffset + (oversizeMoov ? 1048577 : metadata.length);
  const knownParts = [
    [0, header], [16001016, dataHeader], [16018408, sample],
    [metadataOffset, metadata], [trailingOffset, trailing]
  ];
  const fileSize = trailingOffset + 1350044;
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
  return { fileSize, read, requests, sample, metadataOffset, trackMatrix, sampleDescription };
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
    assert.ok(file.requests.reduce((total, request) => total + request[1], 0) < 4096);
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
