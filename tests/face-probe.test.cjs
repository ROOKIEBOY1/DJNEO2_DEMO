const { test } = require('node:test');
const assert = require('node:assert/strict');
const { probeRegion, cropRgba, dominantFace, formatProbeReport } =
  require('../entry/src/main/ets/core/platform/FaceProbe.ets');

function rgbaFrame(width, height, fill) {
  const buffer = new Uint8Array(width * height * 4);
  for (let index = 0; index < buffer.length; index++) buffer[index] = fill;
  return buffer.buffer;
}

test('probe region maps a normalised box to clamped whole pixels', () => {
  const box = { id: 3, left: 0.1, top: 0.1, width: 0.2, height: 0.5 };
  assert.deepEqual(probeRegion(box, 1344, 720), { x: 134, y: 72, width: 269, height: 360 });
  const edge = { id: 4, left: 0.95, top: 0.9, width: 0.2, height: 0.2 };
  const clamped = probeRegion(edge, 1000, 500);
  assert.equal(clamped.x + clamped.width, 1000);
  assert.equal(clamped.y + clamped.height, 500);
  assert.ok(clamped.width >= 1 && clamped.height >= 1);
});

test('crop copies only the requested rows and leaves the source untouched', () => {
  const frame = rgbaFrame(4, 3, 7);
  const region = probeRegion({ id: 1, left: 0.25, top: 0.34, width: 0.5, height: 0.33 }, 4, 3);
  const cropped = cropRgba(frame, 4, 3, region);
  assert.equal(cropped.width, region.width);
  assert.equal(cropped.height, region.height);
  assert.equal(cropped.rgba.byteLength, region.width * region.height * 4);
  assert.equal(new Uint8Array(cropped.rgba).every(value => value === 7), true);
  assert.equal(new Uint8Array(frame).every(value => value === 7), true, '源帧不得被裁剪修改');
});

test('the largest detected face is the one compared', () => {
  const face = (width, height, probability) => ({ probability, rect: { left: 0, top: 0, width, height },
    pose: { yaw: 0, pitch: 0, roll: 0 }, points: [] });
  const picked = dominantFace([face(20, 20, 0.9), face(60, 70, 0.5), face(40, 40, 0.8)]);
  assert.equal(picked.rect.width, 60);
  assert.equal(dominantFace([]), undefined);
});

test('probe report renders measured sizes, similarity and failures', () => {
  const report = { ok: true, message: '人脸比对完成', referenceLabel: '小羽',
    referenceFaceCount: 1, referenceFaceWidth: 300, referenceFaceHeight: 320,
    totalMs: 840, candidates: [
      { id: 11, boxWidth: 210, boxHeight: 420, upscaled: true, faceCount: 1, faceWidth: 48,
        faceHeight: 52, faceFillRatio: 0.23, yaw: 12, pitch: 3, roll: -2, similarity: 0.876,
        isSamePerson: true, detectMs: 120, compareMs: 260 },
      { id: 13, boxWidth: 90, boxHeight: 180, upscaled: true, faceCount: 0, faceWidth: 0, faceHeight: 0,
        faceFillRatio: 0, yaw: 0, pitch: 0, roll: 0, similarity: 0, isSamePerson: false,
        detectMs: 80, compareMs: 0, error: 'Failed to run（错误码 1008400001）' }
    ] };
  const text = formatProbeReport(report);
  assert.match(text, /参考『小羽』人脸 300x320px/);
  assert.match(text, /候选#11 人体 210x420px\(已放大\) 人脸 48x52px 相似度 0\.876 判定同一人/);
  assert.match(text, /候选#13 失败：Failed to run/);
  assert.match(text, /合计 840ms/);
  assert.equal(formatProbeReport({ ...report, ok: false, message: '取帧未返回原始像素' }),
    '人脸比对失败：取帧未返回原始像素');
});
