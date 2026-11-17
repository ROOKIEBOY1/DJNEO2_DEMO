const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeDeepSeekBody, parseDeepSeekResponse } = require('../entry/src/main/ets/core/domain/DeepSeekPayload.ets');

const ROSTER = ['小羽', '小鹏', '小琳', '小袁'];
const FRAME = { candidates: [{ id: 11, left: 0.1, top: 0.1, width: 0.2, height: 0.5 }],
  jpeg: new Uint8Array([255, 216, 255, 217]).buffer, capturedAtMs: 900, candidatesObservedAtMs: 900, sessionId: 10 };
const JPEG_URL = 'data:image/jpeg;base64,/9j/2Q==';

function observation(purpose, extra) {
  return { requestId: 'roster-1', sessionId: 10, flightGeneration: 2, controlGeneration: 0,
    requestedAtMs: 1000, purpose, context: { airborne: true, referenceLabels: ROSTER }, ...extra };
}
const raw = command => JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(command) } }] });

test('intent payload carries the roster and the roster rules without leaking them into the image part', () => {
  const body = JSON.parse(makeDeepSeekBody(observation('shoot_intent', { frame: undefined }), '给小羽拍一个特写镜头'));
  assert.deepEqual(JSON.parse(body.messages[1].content[0].text).context.referenceLabels, ROSTER);
  assert.match(body.messages[0].content, /Reference roster:/);
  assert.doesNotMatch(body.messages[0].content, /Reference roster selection:/);
  assert.equal(body.messages[1].content.filter(part => part.type === 'image_url').length, 0);
  // The authoritative roster travels through the JSON context. Names in the prompt text
  // appear only inside the homophone guidance, never as the list to match against.
  assert.match(body.messages[0].content, /homophone characters/);
  assert.match(body.messages[0].content, /小袁 is the user themself/);
  assert.match(body.messages[0].content, /first-person wording/);
});

test('the intent prompt lets the model resolve homophones, but only exact pronunciations', () => {
  const body = JSON.parse(makeDeepSeekBody(observation('shoot_intent', { frame: undefined }), '小艺小艺给小猿拍一个特写镜头。'));
  const prompt = body.messages[0].content;
  assert.match(prompt, /same pronunciation/);
  assert.match(prompt, /ignoring tone/);
  // Still refuses different-sounding names, relationships and extra characters.
  assert.match(prompt, /小玲 is not 小琳/);
  assert.match(prompt, /do not translate a different relationship/);
  assert.match(prompt, /never invent or approximate a label/);
});

test('a roster label is accepted only on shooting actions and only from the known list', () => {
  const intent = observation('shoot_intent', { frame: undefined });
  const accepted = parseDeepSeekResponse(raw({ action: 'dolly_zoom', recipe: 'dolly_circle', referenceLabel: '小羽' }), intent, 1100);
  assert.equal(accepted.command.referenceLabel, '小羽');
  assert.equal(parseDeepSeekResponse(raw({ action: 'photo', referenceLabel: '小袁' }), intent, 1100).command.referenceLabel, '小袁');

  for (const label of ['我妈', '妈妈', '小羽羽', 'XIAOYU', '小羽 ']) {
    assert.throws(() => parseDeepSeekResponse(raw({ action: 'photo', referenceLabel: label }), intent, 1100),
      /未找到该称呼/, label);
  }
  assert.throws(() => parseDeepSeekResponse(raw({ action: 'stop', referenceLabel: '小羽' }), intent, 1100),
    /不接受参考称呼/);
  assert.throws(() => parseDeepSeekResponse(raw({ action: 'land', referenceLabel: '小羽' }),
    observation('ground_dolly_intent', { frame: undefined }), 1100), /不接受参考称呼/);
});

test('the intent stage cannot pin a label and a candidate id at the same time', () => {
  const intent = observation('shoot_intent', { frame: FRAME });
  assert.throws(() => parseDeepSeekResponse(raw({ action: 'dolly_zoom', referenceLabel: '小羽', subjectId: 11 }), intent, 1100),
    /不能同时指定主体编号/);
  assert.throws(() => parseDeepSeekResponse(raw({ action: 'photo', referenceLabel: '小羽', subjectId: 11 }), intent, 1100),
    /不能同时指定主体编号/);
});

test('the selection stage reuses a frozen label and cannot restate or change it', () => {
  const selection = observation('subject_selection', { referenceLabel: '小羽', frame: FRAME });
  const body = JSON.parse(makeDeepSeekBody(selection, '给小羽拍一个特写镜头', JPEG_URL, JPEG_URL));
  assert.equal(JSON.parse(body.messages[1].content[0].text).referenceLabel, '小羽');
  assert.match(body.messages[0].content, /Reference roster selection:/);
  assert.equal(body.messages[1].content.filter(part => part.type === 'image_url').length, 2);
  assert.throws(() => makeDeepSeekBody(selection, '给小羽拍一个特写镜头', JPEG_URL), /参考照片/);

  assert.equal(parseDeepSeekResponse(raw({ action: 'select_subject', subjectId: 11 }), selection, 1100).command.subjectId, 11);
  assert.throws(() => parseDeepSeekResponse(raw({ action: 'select_subject', subjectId: 11, referenceLabel: '小羽' }), selection, 1100),
    /选人阶段不能修改已确认的参考称呼/);
  assert.throws(() => parseDeepSeekResponse(raw({ action: 'select_subject', subjectId: 11, referenceLabel: '小鹏' }), selection, 1100),
    /选人阶段不能修改已确认的参考称呼/);
});

test('without a frozen label the selection stage sends no roster selection rules', () => {
  const selection = observation('subject_selection', { frame: FRAME });
  const body = JSON.parse(makeDeepSeekBody(selection, '拍白衣男生', JPEG_URL));
  assert.doesNotMatch(body.messages[0].content, /Reference roster selection:/);
  assert.equal(JSON.parse(body.messages[1].content[0].text).referenceLabel, undefined);
});

test('the ground intent stage receives the roster rules too', () => {
  const body = JSON.parse(makeDeepSeekBody(observation('ground_dolly_intent', { frame: undefined }), '给小鹏拍特写'));
  assert.match(body.messages[0].content, /Reference roster:/);
  assert.match(body.messages[0].content, /never find|not in the roster/i);
});

test('a cloud label replaces the legacy self-reference wording instead of stacking on it', () => {
  const selection = observation('subject_selection', { frame: FRAME });
  const labelled = JSON.parse(makeDeepSeekBody({ ...selection, referenceLabel: '小袁' },
    '给我拍一张特写', JPEG_URL, JPEG_URL));
  assert.match(labelled.messages[0].content, /Reference roster selection:/);
  assert.doesNotMatch(labelled.messages[0].content, /Self reference override:/);

  // No frozen label: the local fallback still supplies 小袁, so the legacy wording stays.
  const legacy = JSON.parse(makeDeepSeekBody(selection, '给我拍一张特写', JPEG_URL, JPEG_URL));
  assert.doesNotMatch(legacy.messages[0].content, /Reference roster selection:/);
  assert.match(legacy.messages[0].content, /Self reference override:/);
});
