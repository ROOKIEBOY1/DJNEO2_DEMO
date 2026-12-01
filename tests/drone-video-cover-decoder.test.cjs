const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CancellationToken } = require('../entry/src/main/ets/core/domain/OperationResult.ets');

function mockDecoder(extractor, createImagePacker) {
  const path = require.resolve('../entry/src/main/ets/core/media/DroneVideoCoverDecoder.ets');
  const previousKits = global.__neoKits;
  const previousModule = require.cache[path];
  try {
    global.__neoKits = {
      ...previousKits,
      '@kit.MediaKit': { media: {
        AVImageQueryOptions: { AV_IMAGE_QUERY_NEXT_SYNC: 0 },
        createAVMetadataExtractor: async () => extractor
      } },
      '@kit.ImageKit': { image: { createImagePacker } }
    };
    delete require.cache[path];
    return require(path).decodeDroneVideoCover;
  } finally {
    global.__neoKits = previousKits;
    if (previousModule) require.cache[path] = previousModule;
    else delete require.cache[path];
  }
}

const clip = Uint8Array.from([11, 12, 13, 14, 21, 22, 23, 31, 32, 33]);

test('video cover serves the one-frame MP4 by byte position and packs a proportional JPEG', async () => {
  const released = [];
  const jpeg = Uint8Array.from([255, 216, 255, 217]);
  const frame = {
    getImageInfo: async () => ({ size: { width: 1920, height: 1080 } }),
    scale: async (x, y) => {
      assert.ok(x > 0 && x < 1);
      assert.equal(x, y);
    },
    release: async () => released.push('frame')
  };
  const extractor = {
    async fetchFrameByTime(timeUs, mode) {
      assert.equal(timeUs, 0);
      assert.equal(mode, 0);
      assert.equal(this.dataSrc.fileSize, 10);
      const read = this.dataSrc.callback;
      const buffer = new Uint8Array(10).fill(255);
      assert.equal(read(buffer.buffer, 6, 2), 6);
      assert.deepEqual([...buffer], [13, 14, 21, 22, 23, 31, 255, 255, 255, 255]);
      assert.equal(read(buffer.buffer, 1), 1);
      assert.equal(buffer[0], 32);
      assert.equal(read(buffer.buffer, 4, 9), 1);
      assert.equal(buffer[0], 33);
      assert.equal(read(buffer.buffer, 1, 10), -1);
      assert.equal(read(buffer.buffer, 1, -1), -2);
      return frame;
    },
    release: async () => released.push('extractor')
  };
  const decode = mockDecoder(extractor, () => ({
    async packToData(pixelMap, options) {
      assert.equal(pixelMap, frame);
      assert.equal(options.format, 'image/jpeg');
      return jpeg.buffer;
    },
    release: async () => released.push('packer')
  }));
  assert.deepEqual(await decode(clip), jpeg);
  assert.deepEqual(released, ['packer', 'frame', 'extractor']);
});

test('cancelling while fetching a video frame discards it and releases the frame and extractor', async () => {
  const token = new CancellationToken(1);
  const released = [];
  let packed = false;
  const extractor = {
    async fetchFrameByTime() {
      token.cancel();
      return { release: async () => released.push('frame') };
    },
    release: async () => released.push('extractor')
  };
  const decode = mockDecoder(extractor, () => { packed = true; });
  assert.equal(await decode(clip, token), undefined);
  assert.equal(packed, false);
  assert.deepEqual(released, ['frame', 'extractor']);
});

test('a JPEG packing error still releases every video cover resource', async () => {
  const released = [];
  const extractor = {
    async fetchFrameByTime() {
      return { getImageInfo: async () => ({ size: { width: 160, height: 90 } }),
        release: async () => released.push('frame') };
    },
    release: async () => released.push('extractor')
  };
  const decode = mockDecoder(extractor, () => ({
    async packToData() { throw new Error('JPEG encoding failed'); },
    release: async () => released.push('packer')
  }));
  assert.equal(await decode(clip), undefined);
  assert.deepEqual(released, ['packer', 'frame', 'extractor']);
});
