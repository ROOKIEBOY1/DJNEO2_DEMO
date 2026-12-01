const { test } = require('node:test');
const assert = require('node:assert/strict');
const { actionNeedsSubjectSelection, agentActionLabel, parseDirectCompositionVoice, validateAgentAction } =
  require('../entry/src/main/ets/core/domain/AgentAction.ets');
const { makeDeepSeekBody, parseDeepSeekResponse } = require('../entry/src/main/ets/core/domain/DeepSeekPayload.ets');

const observation = { purpose: 'shoot_intent', requestId: 'compose-1', sessionId: 10, flightGeneration: 2,
  requestedAtMs: 1000, context: { airborne: true, flightStateFresh: true, referenceLabels: [] } };
const action = { action: 'compose_half_body' };
const raw = command => JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(command) } }] });

test('standalone spoken composition aliases accept only explicit affirmative framing requests', () => {
  for (const text of ['半身自动构图', '自动半身构图', '帮我们构图', '重新构图', '帮我们重新构图。',
    '小艺小艺，帮我重新构图一下。', '请给我们自动构图', '帮我们调整构图', '构图吧']) {
    assert.equal(parseDirectCompositionVoice(text), true, text);
  }
  for (const text of ['半身自动构图？', '能不能重新构图', '不想重新构图', '请别重新构图', '我刚才说“重新构图”',
    '怎么构图', '拍个半身特写', '帮我拍半身照', '重新构图再拍', '帮我们构图并录像', '起飞然后重新构图',
    '全身自动构图', '构图成全身', '远景自动构图', '给小鹏构图', '给他重新构图']) {
    assert.equal(parseDirectCompositionVoice(text), false, text);
  }
});

test('only ordinary airborne intent can return the fixed no-parameter composition action', () => {
  assert.doesNotThrow(() => validateAgentAction(action, observation));
  assert.deepEqual(parseDeepSeekResponse(raw(action), observation, 1100).command, action);
  assert.equal(agentActionLabel(action), '半身自动构图');
  assert.equal(actionNeedsSubjectSelection(action), false);
  for (const extra of [{ subjectId: 1 }, { framing: '半身' }, { recipe: 'dolly_circle' }, { subjectRequired: false },
    { message: '' }, { referenceLabel: '小袁' }, { referenceLabel: undefined }, { subjectId: undefined }]) {
    assert.throws(() => validateAgentAction({ ...action, ...extra }, observation), /无效参数/);
  }
  for (const input of [{ ...observation, spatialPointing: true }, { ...observation, purpose: 'dolly_subject' },
    { ...observation, purpose: 'subject_selection' }, { ...observation, purpose: 'ground_dolly_intent' },
    { ...observation, context: { ...observation.context, airborne: false } },
    { ...observation, context: { ...observation.context, flightStateFresh: false } }]) {
    assert.throws(() => parseDeepSeekResponse(raw(action), input, 1100), /构图|选人|取景/);
  }
});

test('cloud prompt keeps explicit composition separate from takeoff, filming, and half-body shooting', () => {
  for (const purpose of ['shoot_intent', 'ground_dolly_intent']) {
    const input = { ...observation, purpose };
    const prompt = JSON.parse(makeDeepSeekBody(input, '帮我们重新调整构图')).messages[0].content;
    assert.match(prompt, /"compose_half_body":\[\]/);
    assert.match(prompt, /only.*explicit.*(?:framing|composition)/i);
    assert.match(prompt, /grounded.*none.*先起飞/i);
    assert.match(prompt, /never.*takeoff.*subjectId.*film/i);
    assert.match(prompt, /半身照.*特写镜头.*滑动变焦/);
    assert.match(prompt, /compound.*(?:clarify|separate)/i);
  }
});
