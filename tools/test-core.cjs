const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require(process.env.NEO_TYPESCRIPT || 'C:/Program Files/Huawei/DevEco Studio/tools/hvigor/hvigor/node_modules/typescript');
const assert = require('node:assert/strict');
const testApi = require('node:test');
const originalLoad = Module._load;
Module._load = function (name, parent, main) {
  if (name === 'libneovideo.so') return { start() {}, stop() {}, submit() {}, snapshot() { return {}; } };
  if (name === '@ohos/hypium') return {
    describe: testApi.describe, it: (name, level, fn) => testApi.it(name, fn),
    expect: value => ({ assertEqual: expected => assert.equal(value, expected),
      assertTrue: () => assert.equal(value, true), assertFalse: () => assert.equal(value, false),
      assertUndefined: () => assert.equal(value, undefined) })
  };
  if (name.startsWith('@kit.')) return global.__neoKits?.[name] || {
    hilog: { info() {}, warn() {}, error() {} },
    util: { Base64Helper: class {
      encodeToStringSync(bytes) { return Buffer.from(bytes).toString('base64'); }
      decodeSync(text) { return new Uint8Array(Buffer.from(text, 'base64')); }
    } }
  };
  if (name.startsWith('@hms.ai.face.')) return global.__neoKits?.[name] || { __esModule: true, default: {
    init: async () => true, release: async () => {}, detect: async () => [],
    compareFaces: async () => ({ isSamePerson: false, similarity: 0 })
  } };
  return originalLoad.call(this, name, parent, main);
};
require.extensions['.ets'] = (module, filename) => {
  const result = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 }, fileName: filename + '.ts'
  });
  module._compile(result.outputText, filename);
};
for (const file of fs.readdirSync(path.resolve(__dirname, '../tests')).filter(x => x.endsWith('.test.cjs'))) {
  require(path.resolve(__dirname, '../tests', file));
}
