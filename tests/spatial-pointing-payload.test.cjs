const { test } = require('node:test');
const assert = require('node:assert/strict');
const { makeDeepSeekBody, parseDeepSeekResponse } = require('../entry/src/main/ets/core/domain/DeepSeekPayload.ets');

const jpeg = 'data:image/jpeg;base64,/9j/AA==';
const frame = { candidates: [{ id: 3 }, { id: 7 }], currentSubjectId: 3 };
const observation = { purpose: 'shoot_intent', spatialPointing: true, requestId: 'pointing', sessionId: 10,
  flightGeneration: 2, requestedAtMs: 1000, context: { airborne: true, currentSubjectId: 3, referenceLabels: ['小袁'] }, frame };
const raw = command => JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(command) } }] });
const parse = (action, input = observation) => parseDeepSeekResponse(raw(action), input, 1100).command;
const resolve = (action, input = observation, onNormalized) => parseDeepSeekResponse(raw(action), input, 1100, onNormalized);
const payload = (input, description, image) => JSON.parse(makeDeepSeekBody(input, description, image)).messages;
const explicit = { ...observation, pointingMode: 'explicit' };
const deictic = { ...observation, pointingMode: 'deictic' };

test('pointing intent sends the contemporaneous candidate image with deictic-only targeting rules', () => {
  const [system, user] = payload(observation, '给他拍一个特写镜头', jpeg);
  assert.match(system.content, /Spatial pointing intent/i);
  assert.match(system.content, /only one.*pointing person/i);
  assert.match(system.content, /omit subjectId/i);
  assert.match(system.content, /never.*current.*sole.*first/i);
  assert.match(system.content, /dolly_circle/);
  assert.match(system.content, /negat.*hypothetical.*quoted.*question/i);
  assert.doesNotMatch(system.content, /Reference roster:/);
  const input = JSON.parse(user.content[0].text);
  assert.equal(input.spatialPointing, true);
  assert.equal(input.description, '给他拍一个特写镜头');
  assert.deepEqual(input.context.referenceLabels, []);
  assert.equal(input.currentSubjectId, undefined);
  assert.equal(input.context.currentSubjectId, undefined);
  assert.deepEqual(input.candidates, frame.candidates);
  assert.deepEqual(user.content.slice(1), [{ type: 'image_url', image_url: { url: jpeg } }]);
});

test('pointing result is limited to the attached candidate IDs and cannot add a roster label', () => {
  const valid = { action: 'dolly_zoom', subjectId: 7, recipe: 'dolly_circle', framing: '半身', zoom: 3, retreat: true };
  assert.deepEqual(parse({ ...valid, pointingActor: 3 }), valid);
  assert.throws(() => parse({ ...valid, subjectId: 99 }), /候选/);
  assert.throws(() => parse(valid, { ...observation, frame: undefined }), /候选/);
  assert.throws(() => parse({ action: 'dolly_zoom', referenceLabel: '小袁' }), /指向.*称呼/);
  assert.throws(() => parse({ ...valid, spatialPointing: true }), /无效参数/);
});

test('ambiguous pointing keeps the requested action and cannot become a bare photo or recording', () => {
  const recipe = { action: 'dolly_zoom', recipe: 'dolly_circle', framing: '全身', zoom: 2, retreat: false };
  assert.deepEqual(parse(recipe), recipe);
  for (const action of ['photo', 'record_start', 'select_subject']) {
    assert.deepEqual(parse({ action }), { action, subjectRequired: true });
    assert.throws(() => parse({ action, subjectRequired: false }), /指向.*主体/);
  }
  for (const action of ['stop', 'land', 'record_stop']) assert.deepEqual(parse({ action }), { action });
  assert.deepEqual(parse({ action: 'none', message: '请重新指向' }), { action: 'none', message: '请重新指向' });
});

test('ordinary appearance descriptions retain the original intent rules and payload', () => {
  const ordinary = { ...observation, spatialPointing: undefined };
  const [system, user] = payload(ordinary, '给白衣服的人拍照片', jpeg);
  assert.doesNotMatch(system.content, /Spatial pointing intent/i);
  assert.match(system.content, /Reference roster:/);
  assert.equal(JSON.parse(user.content[0].text).spatialPointing, undefined);
  assert.deepEqual(parse({ action: 'photo' }, ordinary), { action: 'photo' });
});

test('pointing modes preserve only a confirmed, frame-visible current subject for deictic requests', () => {
  const [system, user] = payload(deictic, '给他拍一个特写镜头', jpeg);
  const input = JSON.parse(user.content[0].text);
  assert.equal(input.pointingMode, 'deictic');
  assert.equal(input.context.currentSubjectId, 3);
  assert.deepEqual(input.context.referenceLabels, []);
  assert.match(system.content, /pointingSource/);
  assert.match(system.content, /visible.*context\.currentSubjectId/i);

  const [, explicitUser] = payload(explicit, '给我指的那个人拍一个特写镜头', jpeg);
  assert.equal(JSON.parse(explicitUser.content[0].text).context.currentSubjectId, undefined);
  const absent = { ...deictic, frame: { ...frame, candidates: [{ id: 7 }] } };
  assert.equal(JSON.parse(payload(absent, '给他拍个特写', jpeg)[1].content[0].text).context.currentSubjectId, undefined);
});

test('pointing source is response metadata, with current gated by the confirmed visible ID', () => {
  const look = { action: 'dolly_zoom', zoom: 3, recipe: 'dolly_circle' };
  const selected = resolve({ ...look, subjectId: 7, pointingSource: 'gesture', pointingActor: 3 }, explicit);
  assert.equal(selected.pointingSource, 'gesture');
  assert.deepEqual(selected.command, { ...look, subjectId: 7 });
  assert.equal(resolve({ ...look, pointingSource: 'gesture' }, explicit).pointingSource, 'gesture');
  assert.equal(resolve({ ...look, pointingSource: 'gesture' }, { ...explicit, frame: undefined }).pointingSource, 'ambiguous');
  assert.equal(resolve({ ...look, subjectId: 7, pointingActor: 3 }, explicit).pointingSource, 'gesture');
  assert.equal(resolve({ ...look, subjectId: 3, pointingSource: 'current' }, deictic).pointingSource, 'current');
  for (const [candidate, input] of [
    [{ ...look, subjectId: 7 }, deictic],
    [{ ...look, subjectId: 7, pointingSource: 'current' }, deictic],
    [{ ...look, subjectId: 3, pointingSource: 'current', pointingActor: 7 }, deictic],
    [{ ...look, subjectId: 3, pointingSource: 'current', pointingProjection: 'end_on' }, deictic],
    [{ ...look, subjectId: 3, pointingSource: 'current' }, explicit],
    [{ ...look, subjectId: 3, pointingSource: 'current' }, { ...deictic, frame: undefined }],
    [{ ...look, subjectId: 7, pointingSource: 'ambiguous' }, deictic]
  ]) {
    const result = resolve(candidate, input);
    assert.equal(result.pointingSource, 'ambiguous');
    assert.deepEqual(result.command, look);
  }
  assert.throws(() => resolve({ ...look, subjectId: 99, pointingSource: 'gesture' }, explicit), /候选/);
});

test('only recognized pointing auxiliaries normalize and diagnostics carry field names only', () => {
  const diagnostics = [];
  const report = (action, fields) => diagnostics.push({ action, fields });
  const response = resolve({ action: 'dolly_zoom', zoom: 3, recipe: 'dolly_circle', subjectId: 7,
    pointingSource: 'gesture', selectionStatus: 'ambiguous', message: 'private-scene', subjectRequired: true }, explicit, report);
  assert.equal(response.pointingSource, 'ambiguous');
  assert.deepEqual(response.command, { action: 'dolly_zoom', zoom: 3, recipe: 'dolly_circle' });
  assert.deepEqual(diagnostics, [{ action: 'dolly_zoom', fields: ['selectionStatus', 'message', 'subjectRequired'] }]);
  const missing = resolve({ action: 'follow', pointingSource: 'gesture', selectionStatus: 'not_found' }, explicit);
  assert.equal(missing.pointingSource, 'gesture');
  assert.equal(missing.command.subjectId, undefined);

  for (const [bad, fields] of [
    [{ confidence: 'private-scene' }, ['confidence']],
    [{ selectionStatus: 'found' }, ['selectionStatus']],
    [{ message: ['bad'] }, ['message']],
    [{ subjectRequired: 'true' }, ['subjectRequired']],
    [{ pointingSource: 'guess' }, ['pointingSource']]
  ]) {
    assert.throws(() => resolve({ action: 'dolly_zoom', ...bad }, explicit), error => {
      assert.match(error.message, /无效参数/);
      assert.deepEqual(error.fields, fields);
      return true;
    });
  }
  const ordinary = { ...deictic, spatialPointing: undefined };
  assert.throws(() => resolve({ action: 'follow', selectionStatus: 'ambiguous' }, ordinary), /无效参数/);
  assert.throws(() => resolve({ action: 'photo', subjectId: 7, pointingSource: 'gesture' }, ordinary), /无效参数/);
  assert.deepEqual(resolve({ action: 'none', message: '不需要拍摄' }, explicit).command,
    { action: 'none', message: '不需要拍摄' });
});

test('pointing intent distinguishes outside-frame evidence from an onscreen subject without a candidate box', () => {
  const system = payload(explicit, '给我指的穿红外套那个人拍个特写', jpeg)[0].content;
  assert.match(system, /pointingOutside.*left.*right/i);
  assert.match(system, /(?:forearm|pointing finger).*boundary/i);
  assert.match(system, /visible.*(?:without|no).*candidate.*omit pointingOutside/i);
  assert.match(system, /pointingHasAppearance.*description.*utterance/i);
  assert.doesNotMatch(payload({ ...explicit, spatialPointing: false }, '给穿红外套的人拍照', jpeg)[0].content,
    /pointingOutside|pointingHasAppearance/);
});

test('outside-frame hints use only fresh visual gesture evidence and remain out of executable actions', () => {
  const visual = { ...explicit, frame: { ...frame, sessionId: 10, capturedAtMs: 950, jpeg: Uint8Array.of(0xff, 0xd8).buffer } };
  const action = { action: 'dolly_zoom', zoom: 3, recipe: 'dolly_circle' };
  const reply = { ...action, pointingSource: 'gesture', pointingOutside: 'right', pointingHasAppearance: true,
    pointingActor: 3, pointingProjection: 'lateral' };
  const selected = resolve(reply, visual);
  assert.equal(selected.pointingSource, 'gesture');
  assert.equal(selected.pointingOutside, 'right');
  assert.equal(selected.pointingHasAppearance, true);
  assert.deepEqual(selected.command, action);
  const unmarked = { ...visual, frame: { ...visual.frame, candidates: [] } };
  const otherSide = resolve({ ...reply, pointingOutside: 'left', pointingHasAppearance: false, pointingActor: 'unboxed' }, unmarked);
  assert.equal(otherSide.pointingOutside, 'left');
  assert.equal(otherSide.pointingHasAppearance, false);

  for (const input of [{ ...visual, frame: undefined },
    { ...visual, frame: { ...visual.frame, jpeg: new ArrayBuffer(0) } },
    { ...visual, frame: { ...visual.frame, capturedAtMs: -100000 } },
    { ...visual, frame: { ...visual.frame, capturedAtMs: 1101 } },
    { ...visual, frame: { ...visual.frame, sessionId: 9 } }]) {
    assert.equal(resolve(reply, input).pointingOutside, undefined);
  }
  assert.equal(parseDeepSeekResponse(raw(reply), visual, 9950).pointingOutside, 'right');
  assert.equal(parseDeepSeekResponse(raw(reply), visual, 9951).pointingOutside, undefined);
  assert.throws(() => parseDeepSeekResponse(raw(reply), visual, 22001), /过期/);
  for (const conflicting of [{ pointingSource: 'ambiguous' }, { pointingSource: undefined }, { selectionStatus: 'ambiguous' },
    { subjectId: 7 }, { pointingSource: 'current', subjectId: 3 }]) {
    assert.equal(resolve({ ...reply, ...conflicting }, visual).pointingOutside, undefined);
  }
  assert.equal(resolve({ action: 'none', message: '未要求拍摄', pointingSource: 'gesture',
    pointingOutside: 'left', pointingHasAppearance: true }, visual).pointingOutside, undefined);
});

test('outside-frame metadata is strictly typed and cannot expand ordinary or standalone commands', () => {
  for (const [field, invalid] of [['pointingOutside', 'up'], ['pointingOutside', true], ['pointingOutside', null],
    ['pointingHasAppearance', 'true'], ['pointingHasAppearance', null]]) {
    assert.throws(() => resolve({ action: 'follow', pointingSource: 'gesture', [field]: invalid }, explicit), error => {
      assert.match(error.message, /无效参数/);
      assert.deepEqual(error.fields, [field]);
      return true;
    });
  }
  for (const action of ['move', 'takeoff', 'stop', 'gimbal']) {
    assert.throws(() => resolve({ action, pointingOutside: 'left' }, explicit), /无效参数/);
    assert.throws(() => resolve({ action, pointingHasAppearance: true }, explicit), /无效参数/);
  }
  const ordinary = { ...explicit, spatialPointing: undefined };
  assert.throws(() => resolve({ action: 'follow', pointingOutside: 'left' }, ordinary), /无效参数/);
  assert.throws(() => resolve({ action: 'follow', pointingHasAppearance: true }, ordinary), /无效参数/);
});

test('gesture recommendations require a visible pointing actor distinct from the target', () => {
  const base = { action: 'dolly_zoom', zoom: 3, recipe: 'dolly_circle', pointingSource: 'gesture', subjectId: 7 };
  for (const pointingActor of [undefined, 7, 99]) {
    const rejected = resolve({ ...base, pointingActor }, explicit);
    assert.equal(rejected.pointingSource, 'gesture');
    assert.equal(rejected.command.subjectId, undefined);
    assert.equal(rejected.command.recipe, 'dolly_circle');
  }
  const accepted = resolve({ ...base, pointingActor: 3, pointingProjection: 'lateral' }, explicit);
  assert.equal(accepted.pointingActor, 3);
  assert.equal(accepted.pointingProjection, 'lateral');
  assert.equal(accepted.command.subjectId, 7);
  assert.equal(Object.hasOwn(accepted.command, 'pointingActor'), false);
  assert.equal(Object.hasOwn(accepted.command, 'pointingProjection'), false);
  const sole = { ...explicit, frame: { ...frame, candidates: [{ id: 7 }] } };
  assert.equal(resolve({ ...base, pointingActor: 7 }, sole).command.subjectId, undefined);
  assert.equal(resolve({ ...base, pointingActor: 'unboxed' }, sole).command.subjectId, 7);
  assert.equal(resolve({ ...base, pointingActor: 3, pointingProjection: 'end_on' }, explicit).command.subjectId, undefined);
  assert.throws(() => resolve({ ...base, subjectId: 88 }, explicit), /候选/);
});

test('outside direction needs grounded actor and lateral or oblique projection without a wire target', () => {
  const visual = { ...explicit, frame: { ...frame, sessionId: 10, capturedAtMs: 950, jpeg: Uint8Array.of(0xff, 0xd8).buffer } };
  const base = { action: 'follow', pointingSource: 'gesture', pointingOutside: 'right', pointingActor: 3 };
  assert.equal(resolve({ ...base, pointingProjection: 'lateral' }, visual).pointingOutside, 'right');
  const oblique = resolve({ ...base, pointingProjection: 'oblique' }, visual);
  assert.equal(oblique.pointingOutside, 'right');
  assert.equal(oblique.pointingActor, 3);
  assert.equal(oblique.pointingProjection, 'oblique');
  for (const pointingProjection of [undefined, 'end_on', 'unclear']) {
    assert.equal(resolve({ ...base, pointingProjection }, visual).pointingOutside, undefined);
  }
  for (const pointingActor of [undefined, 99]) {
    assert.equal(resolve({ ...base, pointingActor, pointingProjection: 'oblique' }, visual).pointingOutside, undefined);
  }
  const conflict = resolve({ ...base, pointingProjection: 'oblique', subjectId: 3 }, visual);
  assert.equal(conflict.command.subjectId, undefined);
  assert.equal(conflict.pointingOutside, undefined);
});

test('actor and projection metadata are strict and ordinary requests do not expose them', () => {
  for (const [field, invalid] of [['pointingActor', '7'], ['pointingActor', null], ['pointingActor', -1],
    ['pointingActor', 256], ['pointingProjection', 'behind'], ['pointingProjection', null]]) {
    assert.throws(() => resolve({ action: 'follow', pointingSource: 'gesture', [field]: invalid }, explicit), error => {
      assert.match(error.message, /无效参数/);
      assert.deepEqual(error.fields, [field]);
      return true;
    });
  }
  const [prompt] = payload(explicit, '给我指的人拍特写', jpeg);
  assert.match(prompt.content, /pointingActor.*unboxed/i);
  assert.match(prompt.content, /oblique.*lateral/i);
  assert.match(prompt.content, /end_on.*(?:rear|depth)/i);
  assert.doesNotMatch(payload({ ...explicit, spatialPointing: false }, '给穿红衣服的人拍照', jpeg)[0].content,
    /pointingActor|pointingProjection/);
});

test('an unknown side may request either turn only for a clear actor and an off-screen target', () => {
  const visual = { ...explicit, frame: { ...frame, sessionId: 10, capturedAtMs: 950, jpeg: Uint8Array.of(0xff, 0xd8).buffer } };
  const intent = { action: 'dolly_zoom', recipe: 'dolly_circle' };
  const report = { ...intent, pointingSource: 'gesture', pointingActor: 3, pointingProjection: 'end_on', pointingOutside: 'either' };
  for (const pointingProjection of ['end_on', 'unclear']) {
    const result = resolve({ ...report, pointingProjection }, visual);
    assert.equal(result.pointingOutside, 'either');
    assert.deepEqual(result.command, intent);
  }
  for (const variation of [{ pointingSource: 'ambiguous' }, { selectionStatus: 'ambiguous' },
    { pointingActor: undefined }, { pointingActor: 99 }, { pointingProjection: undefined },
    { pointingOutside: 'right' }, { subjectId: 7 }]) {
    const result = resolve({ ...report, ...variation }, visual);
    assert.equal(result.pointingOutside, undefined);
    assert.deepEqual(result.command, intent);
  }
  assert.equal(resolve(report, { ...visual, frame: undefined }).pointingOutside, undefined);
  assert.equal(parseDeepSeekResponse(raw(report), visual, 9951).pointingOutside, undefined);
  const [system] = payload(visual, '给我指的人拍个特写', jpeg);
  assert.match(system.content, /(?:actual|intended).*outside.*either|either.*(?:actual|intended).*outside/i);
  assert.match(system.content, /generic.*ambigu|ambiguous gesture/i);
});

test('implicit pointing needs declared visual gesture and lets app handle a genuinely omitted subject', () => {
  const observation = { ...explicit, pointingMode: 'implicit' };
  const [system, user] = payload(observation, '拍一个特写镜头', jpeg);
  const input = JSON.parse(user.content[0].text);
  assert.equal(input.pointingMode, 'implicit');
  assert.equal(input.context.currentSubjectId, undefined);
  assert.match(system.content, /implicit mode.*no.*gesture.*ambiguous/i);
  const command = { action: 'dolly_zoom', recipe: 'dolly_circle' };
  for (const alternative of [{ subjectId: 7, pointingActor: 3 },
    { subjectId: 3, pointingSource: 'current' }, { subjectId: 7, pointingSource: 'ambiguous' }]) {
    const result = resolve({ ...command, ...alternative }, observation);
    assert.equal(result.pointingSource, 'ambiguous');
    assert.deepEqual(result.command, command);
  }
  const accepted = resolve({ ...command, subjectId: 7, pointingActor: 3, pointingSource: 'gesture' }, observation);
  assert.equal(accepted.pointingSource, 'gesture');
  assert.equal(accepted.command.subjectId, 7);
});
