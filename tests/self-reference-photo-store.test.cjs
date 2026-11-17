const { test } = require('node:test');
const assert = require('node:assert/strict');

// Synthetic JPEG markers only. ImageKit/resource boundaries are simulated; no portrait is read.
const jpeg = new Uint8Array([255, 216, 255, 217]);

async function withStore(options, run) {
  const previous = global.__neoKits;
  const state = { reads: 0, sources: 0, decodes: [], transforms: [], packs: [], releases: [], paths: [] };
  let size;
  const pixels = {
    getImageInfo: async () => ({ size: options.decodedSize || size }),
    flip: async (horizontal, vertical) => {
      state.transforms.push(['flip', horizontal, vertical]);
      if (options.fail === 'flip') throw new Error('synthetic transform failure');
    },
    rotate: async angle => {
      state.transforms.push(['rotate', angle]);
      if (angle === 90 || angle === 270) size = { width: size.height, height: size.width };
      if (options.fail === 'rotate') throw new Error('synthetic transform failure');
    },
    release: async () => { state.releases.push('pixels'); if (options.releaseFails) throw new Error('release'); }
  };
  global.__neoKits = { ...previous,
    '@kit.ArkTS': { util: { Base64Helper: class {
      encodeToStringSync(bytes) { return Buffer.from(bytes).toString('base64'); }
    } } },
    '@kit.ImageKit': { image: {
      PropertyKey: { ORIENTATION: 'Orientation' },
      createImageSource: buffer => {
        state.sources++;
        assert.deepEqual(new Uint8Array(buffer), options.raw || jpeg);
        return {
          getImageInfo: async () => {
            if (options.fail === 'info') throw new Error('synthetic decode failure');
            return { size: options.sourceSize || { width: 3120, height: 4160 } };
          },
          getImageProperty: async (key, properties) => {
            assert.equal(key, 'Orientation');
            assert.equal(properties.defaultValue, 'Top-left');
            return options.orientation || 'Top-left';
          },
          createPixelMap: async config => {
            state.decodes.push(config); size = { ...config.desiredSize };
            if (options.fail === 'decode') throw new Error('synthetic decode failure');
            return pixels;
          },
          release: async () => { state.releases.push('source'); }
        };
      },
      createImagePacker: () => ({
        packToData: async (input, config) => {
          assert.equal(input, pixels); state.packs.push(config);
          if (options.fail === 'pack') throw new Error('synthetic encoding failure');
          return (options.output || jpeg).buffer;
        },
        release: async () => { state.releases.push('packer'); if (options.releaseFails) throw new Error('release'); }
      })
    } }
  };
  const modulePath = require.resolve('../entry/src/main/ets/core/platform/SelfReferencePhotoStore.ets');
  delete require.cache[modulePath];
  try {
    const { SelfReferencePhotoStore } = require(modulePath);
    const context = { resourceManager: { getRawFileContent: async path => {
      state.reads++; state.paths.push(path);
      if (options.fail === 'raw') throw new Error('synthetic missing resource');
      if (options.wait) await options.wait;
      return options.raw || jpeg;
    } } };
    await run(new SelfReferencePhotoStore(context), state, options);
  } finally { global.__neoKits = previous; delete require.cache[modulePath]; }
}

test('reference photo loads lazily, bounds JPEG dimensions and caches a shared successful normalization', async () => {
  let release; const wait = new Promise(resolve => { release = resolve; });
  await withStore({ wait }, async (store, state) => {
    assert.equal(state.reads, 0);
    const first = store.read(), second = store.read();
    assert.equal(first, second);
    release();
    assert.equal(await first, 'data:image/jpeg;base64,/9j/2Q==');
    assert.equal(await second, 'data:image/jpeg;base64,/9j/2Q==');
    assert.equal(await store.read(), 'data:image/jpeg;base64,/9j/2Q==');
    assert.equal(state.reads, 1); assert.equal(state.sources, 1);
    assert.deepEqual(state.decodes[0].desiredSize, { width: 768, height: 1024 });
    assert.equal(state.decodes[0].editable, true);
    assert.deepEqual(state.packs, [{ format: 'image/jpeg', quality: 82, needsPackProperties: false }]);
    assert.deepEqual(state.releases, ['packer', 'pixels', 'source']);
  });
});

test('reference photo does not enlarge small images and applies every EXIF orientation before JPEG packing', async () => {
  const cases = [
    ['Top-left', []], ['Top-right', [['flip', true, false]]],
    ['Bottom-right', [['rotate', 180]]], ['Bottom-left', [['flip', false, true]]],
    ['Left-top', [['flip', true, false], ['rotate', 270]]],
    ['Right-top', [['rotate', 90]]],
    ['Right-bottom', [['flip', true, false], ['rotate', 90]]],
    ['Left-bottom', [['rotate', 270]]]
  ];
  for (const [orientation, expected] of cases) {
    await withStore({ orientation, sourceSize: { width: 320, height: 240 } }, async (store, state) => {
      assert.equal(await store.read(), 'data:image/jpeg;base64,/9j/2Q==');
      assert.deepEqual(state.decodes[0].desiredSize, { width: 320, height: 240 });
      assert.deepEqual(state.transforms, expected, orientation);
    });
  }
});

test('reference photo rejects empty, oversized or malformed source bytes before ImageKit decode', async () => {
  for (const raw of [new Uint8Array(), new Uint8Array(8 * 1024 * 1024 + 1), new Uint8Array([1, 2, 3, 4])]) {
    await withStore({ raw }, async (store, state) => {
      await assert.rejects(store.read(), /参考照片/); assert.equal(state.sources, 0);
    });
  }
  const exactLimit = new Uint8Array(8 * 1024 * 1024);
  exactLimit.set([255, 216, 255]); exactLimit.set([255, 217], exactLimit.length - 2);
  await withStore({ raw: exactLimit }, async (store, state) => {
    assert.equal(await store.read(), 'data:image/jpeg;base64,/9j/2Q=='); assert.equal(state.sources, 1);
  });
});

test('reference photo rejects invalid dimensions, orientation and unbounded encoded output, releasing resources', async () => {
  const oversized = new Uint8Array(750001); oversized.set([255, 216]); oversized.set([255, 217], oversized.length - 2);
  const cases = [
    [{ sourceSize: { width: 0, height: 240 } }, ['source']],
    [{ sourceSize: { width: Infinity, height: 240 } }, ['source']],
    [{ orientation: 'Unknown Value 9' }, ['source']],
    [{ decodedSize: { width: 1025, height: 768 } }, ['pixels', 'source']],
    [{ output: oversized }, ['packer', 'pixels', 'source']],
    [{ output: new Uint8Array() }, ['packer', 'pixels', 'source']],
    [{ output: new Uint8Array([1, 2, 3, 4]) }, ['packer', 'pixels', 'source']]
  ];
  for (const [options, released] of cases) {
    await withStore(options, async (store, state) => {
      await assert.rejects(store.read(), /参考照片/); assert.deepEqual(state.releases, released);
    });
  }
  const exactLimit = new Uint8Array(750000);
  exactLimit.set([255, 216]); exactLimit.set([255, 217], exactLimit.length - 2);
  await withStore({ output: exactLimit }, async store => {
    assert.equal(Buffer.from((await store.read()).split(',')[1], 'base64').length, 750000);
  });
});

test('reference photo releases every created image resource on failure and retries failed loads', async () => {
  for (const [fail, released] of [
    ['raw', []], ['info', ['source']], ['decode', ['source']],
    ['flip', ['pixels', 'source']], ['rotate', ['pixels', 'source']],
    ['pack', ['packer', 'pixels', 'source']]
  ]) {
    await withStore({ fail, orientation: fail === 'flip' ? 'Top-right' : 'Right-top' }, async (store, state, options) => {
      await assert.rejects(store.read()); assert.deepEqual(state.releases, released);
      options.fail = undefined;
      assert.equal(await store.read(), 'data:image/jpeg;base64,/9j/2Q=='); assert.equal(state.reads, 2);
    });
  }
  await withStore({ releaseFails: true }, async (store, state) => {
    assert.equal(await store.read(), 'data:image/jpeg;base64,/9j/2Q==');
    assert.deepEqual(state.releases, ['packer', 'pixels', 'source']);
  });
});

// Minimal signature-only headers. ImageKit decoding itself is mocked; only the
// accepted-format gate and the JPEG-only output contract are under test here.
const pngHeader = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const webpHeader = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
const heicHeader = Uint8Array.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63]);
const heifMif1Header = Uint8Array.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x69, 0x66, 0x31]);

test('reference photo accepts PNG, WebP and HEIC sources and always re-encodes them as JPEG', async () => {
  for (const raw of [pngHeader, webpHeader, heicHeader, heifMif1Header]) {
    await withStore({ raw, sourceSize: { width: 1200, height: 900 } }, async (store, state) => {
      assert.equal(await store.read(), 'data:image/jpeg;base64,/9j/2Q==');
      assert.equal(state.sources, 1);
      assert.deepEqual(state.packs, [{ format: 'image/jpeg', quality: 82, needsPackProperties: false }]);
      assert.deepEqual(state.decodes[0].desiredSize, { width: 1024, height: 768 });
    });
  }
});

test('reference photo still rejects formats outside the accepted set before decode', async () => {
  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  const bmp = Uint8Array.from([0x42, 0x4d, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const gif = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0, 0, 0]);
  const heicLikeWithoutFtyp = Uint8Array.from([0, 0, 0, 0x18, 0, 0, 0, 0, 0x68, 0x65, 0x69, 0x63]);
  for (const raw of [svg, bmp, gif, heicLikeWithoutFtyp]) {
    await withStore({ raw }, async (store, state) => {
      await assert.rejects(store.read(), /参考照片/);
      assert.equal(state.sources, 0);
    });
  }
});

test('reference photo defaults to 小袁 and caches each label independently', async () => {
  await withStore({}, async (store, state) => {
    assert.equal(await store.read(), 'data:image/jpeg;base64,/9j/2Q==');
    assert.deepEqual(state.paths, ['circle/xiaoyuan.jpg']);
    assert.equal(await store.read('小羽'), 'data:image/jpeg;base64,/9j/2Q==');
    assert.equal(await store.read('小鹏'), 'data:image/jpeg;base64,/9j/2Q==');
    assert.deepEqual(state.paths, ['circle/xiaoyuan.jpg', 'circle/xiaoyu.jpg', 'circle/xiaopeng.jpg']);
    assert.equal(state.sources, 3);
    await store.read('小羽');
    await store.read('小袁');
    assert.equal(state.sources, 3);
    assert.equal(state.paths.length, 3);
  });
});

test('reference photo rejects an unknown label before touching any resource', async () => {
  await withStore({}, async (store, state) => {
    for (const label of ['我妈', '小羽羽', '']) {
      await assert.rejects(store.read(label), /未知的参考称呼/);
    }
    assert.equal(state.reads, 0);
    assert.equal(state.sources, 0);
  });
});

test('reference photo isolates a failed label so other labels still load', async () => {
  await withStore({ fail: 'raw' }, async (store, state, options) => {
    await assert.rejects(store.read('小琳'), /参考照片/);
    options.fail = undefined;
    assert.equal(await store.read('小羽'), 'data:image/jpeg;base64,/9j/2Q==');
    assert.equal(await store.read('小琳'), 'data:image/jpeg;base64,/9j/2Q==');
    assert.equal(state.sources, 2);
  });
});

function jpegWithSof(width, height) {
  const sof = Buffer.alloc(19);
  sof[0] = 0xff; sof[1] = 0xc0;
  sof.writeUInt16BE(17, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  sof[9] = 3;
  for (let index = 0; index < 3; index++) {
    sof[10 + index * 3] = index + 1;
    sof[11 + index * 3] = 0x11;
    sof[12 + index * 3] = 0;
  }
  return new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xd8]), sof, Buffer.from([0xff, 0xd9])]));
}

function jpegWithOrientation(width, height, orientation) {
  const tiff = Buffer.alloc(26);
  tiff.write('II', 0, 'latin1');
  tiff.writeUInt16LE(0x2a, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(0x0112, 10);
  tiff.writeUInt16LE(3, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt16LE(orientation, 18);
  const app1 = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const header = Buffer.alloc(4);
  header[0] = 0xff; header[1] = 0xe1;
  header.writeUInt16BE(app1.length + 2, 2);
  return new Uint8Array(Buffer.concat([Buffer.from([0xff, 0xd8]), header, app1, jpegWithSof(width, height).slice(2)]));
}

test('a bundled photo that already fits the upload budget is forwarded without decoding', async () => {
  const raw = jpegWithSof(1604, 1876);
  await withStore({ raw }, async (store, state) => {
    assert.equal(await store.read('小鹏'), `data:image/jpeg;base64,${Buffer.from(raw).toString('base64')}`);
    assert.equal(state.sources, 0, '直通路径不得触碰平台解码器');
    assert.equal(state.packs.length, 0);
    assert.equal(state.reads, 1);
  });
});

test('oversized, rotated or non-JPEG sources still take the re-encode path', async () => {
  for (const raw of [jpegWithSof(3000, 2000), jpegWithOrientation(1604, 1876, 6), pngHeader]) {
    await withStore({ raw }, async (store, state) => {
      assert.equal(await store.read(), 'data:image/jpeg;base64,/9j/2Q==');
      assert.equal(state.sources, 1, raw.length + ' bytes must be re-encoded');
    });
  }
});

test('an explicit default orientation keeps the original bytes untouched', async () => {
  const raw = jpegWithOrientation(1604, 1876, 1);
  await withStore({ raw }, async (store, state) => {
    assert.equal(await store.read(), `data:image/jpeg;base64,${Buffer.from(raw).toString('base64')}`);
    assert.equal(state.sources, 0);
  });
});

test('a JPEG without a readable frame header is never forwarded blindly', async () => {
  const noSof = new Uint8Array([0xff, 0xd8, 0xff, 0xfe, 0x00, 0x04, 0x41, 0x42, 0xff, 0xd9]);
  await withStore({ raw: noSof }, async (store, state) => {
    assert.equal(await store.read(), 'data:image/jpeg;base64,/9j/2Q==');
    assert.equal(state.sources, 1);
  });
});

test('bytes appended after the EOI marker are trimmed from the forwarded copy', async () => {
  const base = jpegWithSof(1604, 1876);
  const raw = new Uint8Array(base.byteLength + 30);
  raw.set(base, 0);
  raw.set([0xc2, 0x8b, 0xfc, 0x05, 0x00, 0x00, 0x00, 0x00, 0x8f, 0x69, 0x86, 0x69,
    0x2c, 0x52, 0xf6, 0xb5, 0x76, 0xa6, 0xa9, 0x7c, 0xa1, 0x00, 0xd1, 0x9d], base.byteLength);
  await withStore({ raw }, async (store, state) => {
    const value = await store.read('小袁');
    const decoded = Buffer.from(value.split(',')[1], 'base64');
    assert.equal(decoded.length, base.byteLength);
    assert.deepEqual([...decoded.subarray(-2)], [0xff, 0xd9], '转发副本必须以 EOI 结尾');
    assert.equal(state.sources, 0, '裁剪不得触发解码');
  });
});

test('trim only touches trailing bytes and leaves a clean JPEG alone', () => {
  const { trimAfterEoi } = require('../entry/src/main/ets/core/platform/SelfReferencePhotoStore.ets');
  const clean = jpegWithSof(1200, 900);
  assert.equal(trimAfterEoi(clean).byteLength, clean.byteLength);
  const padded = new Uint8Array(clean.byteLength + 4);
  padded.set(clean, 0); padded.set([1, 2, 3, 4], clean.byteLength);
  assert.equal(trimAfterEoi(padded).byteLength, clean.byteLength);
  const noEoi = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17]);
  assert.equal(trimAfterEoi(noEoi).byteLength, noEoi.byteLength);
});
