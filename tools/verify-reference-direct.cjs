const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require(process.env.NEO_TYPESCRIPT ||
  'C:/Program Files/Huawei/DevEco Studio/tools/hvigor/hvigor/node_modules/typescript');

let imageCalls = 0;
const logs = [];
const originalLoad = Module._load;
Module._load = function (name, parent, main) {
  if (name === '@kit.ImageKit') return { image: {
    PropertyKey: { ORIENTATION: 'Orientation' },
    createImageSource() { imageCalls++; throw new Error('DECODER_MUST_NOT_RUN'); },
    createImagePacker() { imageCalls++; throw new Error('DECODER_MUST_NOT_RUN'); }
  } };
  if (name === '@kit.ArkTS') return { util: { Base64Helper: class {
    encodeToStringSync(bytes) { return Buffer.from(bytes).toString('base64'); }
  } } };
  if (name === '@kit.PerformanceAnalysisKit') return { hilog: {
    info(domain, tag, format, ...rest) { logs.push(String(format).replace(/%\{public\}[a-z]/g, '%s') + ' | ' + rest.join(' ')); },
    error(domain, tag, format, ...rest) { logs.push('ERROR ' + format + ' | ' + rest.join(' ')); }
  } };
  return originalLoad.call(this, name, parent, main);
};
require.extensions['.ets'] = (module, filename) => {
  const result = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 }, fileName: filename + '.ts'
  });
  module._compile(result.outputText, filename);
};

const ROOT = 'D:/无人机demo/Neo2/entry/src/main/resources/rawfile';
const { SelfReferencePhotoStore } = require(
  'D:/无人机demo/Neo2/entry/src/main/ets/core/platform/SelfReferencePhotoStore.ets');
const { makeDeepSeekBody } = require(
  'D:/无人机demo/Neo2/entry/src/main/ets/core/domain/DeepSeekPayload.ets');

// The cloud path has its own end-marker check; prove the forwarded copy satisfies it.
function cloudAccepts(label, referenceUrl) {
  const now = Date.now();
  try {
    makeDeepSeekBody({ requestId: 'probe', sessionId: 1, flightGeneration: 1, controlGeneration: 0,
      requestedAtMs: now, purpose: 'subject_selection', referenceLabel: label,
      context: { airborne: true, referenceLabels: ['小羽', '小鹏', '小琳', '小袁'] },
      frame: { candidates: [{ id: 10, left: 0.1, top: 0.1, width: 0.2, height: 0.5 }],
        jpeg: new Uint8Array([255, 216, 255, 217]).buffer, capturedAtMs: now,
        candidatesObservedAtMs: now, sessionId: 1, width: 2, height: 2 } },
      '拍一张', 'data:image/jpeg;base64,/9j/2Q==', referenceUrl);
    return 'accepted';
  } catch (error) { return 'REJECTED: ' + error.message; }
}

const store = new SelfReferencePhotoStore({ resourceManager: {
  getRawFileContent: async (name) => new Uint8Array(fs.readFileSync(path.join(ROOT, name)))
} });

const cases = [['小鹏', 'circle/xiaopeng.jpg'], ['小羽', 'circle/xiaoyu.jpg'],
  ['小琳', 'circle/xiaolin.jpg'], ['小袁', 'circle/xiaoyuan.jpg']];

(async () => {
  for (const [label, file] of cases) {
    const source = fs.readFileSync(path.join(ROOT, file));
    const value = await store.read(label);
    const decoded = Buffer.from(value.split(',')[1], 'base64');
    const same = decoded.equals(source);
    console.log(`${label}  ${file.padEnd(20)} src=${String(source.length).padStart(6)}B  ` +
      `b64=${String(value.length).padStart(6)}  decoded=${String(decoded.length).padStart(6)}B  ` +
      `byte-identical=${same}  tail=${decoded.subarray(-2).toString('hex')}  cloud=${cloudAccepts(label, value)}`);
  }
  console.log('\nimageCalls=' + imageCalls + (imageCalls === 0 ? '  (已完全绕开 ImageKit)' : '  (仍在调用解码器)'));
  for (const line of logs) console.log('  log: ' + line);
})().catch((error) => { console.error('FAILED: ' + error.message); process.exit(1); });
