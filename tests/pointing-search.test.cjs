const { test } = require('node:test');
const assert = require('node:assert/strict');
const { newPointingCandidates, stableNewPointingCandidates } =
  require('../entry/src/main/ets/core/domain/PointingSearch.ets');

const candidate = (id, left) => ({ id, left, top: .1, width: .15, height: .45 });

test('pointing search keeps the initial candidates excluded when their IDs reappear elsewhere', () => {
  const existing = new Set([3, 7]);
  const current = [candidate(7, .05), candidate(18, .25), candidate(3, .45), candidate(11, .65)];
  assert.deepEqual(newPointingCandidates(existing, current), [current[1], current[3]]);
  assert.deepEqual(newPointingCandidates(existing, [current[0], current[2]]), []);
  assert.deepEqual([...existing], [3, 7]);
});

test('pointing search checks that newly visible candidates remain near their positions in the previous observation', () => {
  const existing = new Set([3]);
  const previous = [candidate(3, .01), candidate(11, .30), candidate(17, .60), candidate(22, .76)];
  const current = [candidate(3, .03), candidate(11, .32), candidate(17, .05), candidate(26, .55)];
  assert.deepEqual(stableNewPointingCandidates(existing, previous, current), [current[1]]);
  assert.deepEqual(stableNewPointingCandidates(existing, [], current), []);
});

test('pointing search preserves multiple concurrent matches so the caller can handle ambiguity', () => {
  const previous = [candidate(11, .30), candidate(17, .60)];
  const current = [candidate(11, .31), candidate(17, .61)];
  assert.deepEqual(stableNewPointingCandidates(new Set([3]), previous, current), current);
});
