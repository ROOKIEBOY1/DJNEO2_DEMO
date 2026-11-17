const { test } = require('node:test');
const assert = require('node:assert/strict');

const { REFERENCE_MEMBERS, SELF_LABEL, isKnownLabel, referenceResource,
  knownLabelsText, knownLabelList } = require('../entry/src/main/ets/core/domain/ReferenceCircle.ets');

test('roster exposes the four fixed labels with a stable rawfile mapping', () => {
  assert.deepEqual(knownLabelList(), ['小羽', '小鹏', '小琳', '小袁']);
  assert.equal(SELF_LABEL, '小袁');
  assert.equal(referenceResource('小羽'), 'circle/xiaoyu.jpg');
  assert.equal(referenceResource('小鹏'), 'circle/xiaopeng.jpg');
  assert.equal(referenceResource('小琳'), 'circle/xiaolin.jpg');
  assert.equal(referenceResource('小袁'), 'circle/xiaoyuan.jpg');
  assert.equal(REFERENCE_MEMBERS.length, 4);
});

test('only exact labels are known; aliases, spacing and case variants are rejected', () => {
  for (const value of ['我妈', '妈妈', '我母亲', '小羽 ', ' 小羽', 'XIAOYU', 'xiaoyu', '小羽羽', '小袁袁', '']) {
    assert.equal(isKnownLabel(value), false, value);
    assert.equal(referenceResource(value), undefined, value);
  }
  assert.equal(isKnownLabel(undefined), false);
  for (const member of REFERENCE_MEMBERS) assert.equal(isKnownLabel(member.label), true, member.label);
});

test('known labels text is a stable, readable list for user-facing prompts', () => {
  assert.equal(knownLabelsText(), '小羽、小鹏、小琳、小袁');
});
