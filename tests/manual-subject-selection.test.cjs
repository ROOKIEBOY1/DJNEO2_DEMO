const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const helperPath = path.join(__dirname, '../entry/src/main/ets/core/domain/ManualSubjectSelection.ets');
const manual = fs.existsSync(helperPath) ? require(helperPath) : {};

function eligible(overrides = {}) {
  const candidates = [
    { id: 7, left: .1, top: .1, width: .2, height: .7 },
    { id: 9, left: .6, top: .2, width: .25, height: .6 }
  ];
  return { task: { stage: 'confirm', active: true, subjectId: 7 },
    subject: { detectionAt: 1000, candidates, overlay: [], tracking: true },
    preview: { state: 'live', stats: { running: true, waitingForKey: false, recoveryPaused: false,
      decoderEpoch: 4, lastRenderedAgeMs: 0 } }, now: 1000, ...overrides };
}
function available(f) {
  assert.equal(typeof manual.manualSubjectCandidates, 'function', 'manual candidate selection is not implemented');
  return manual.manualSubjectCandidates(f.task, f.subject, f.preview, f.now);
}
function hit(candidates, x, y) {
  assert.equal(typeof manual.hitTestManualSubjectCandidates, 'function', 'manual candidate hit testing is not implemented');
  return manual.hitTestManualSubjectCandidates(candidates, x, y);
}

test('manual selection offers all original fresh candidate boxes, including alternatives to the model target', () => {
  const f = eligible();
  const actual = available(f);
  assert.deepEqual(actual, f.subject.candidates);
  assert.equal(actual[0], f.subject.candidates[0], 'never use the inset display gradient for hit testing');
  assert.equal(actual[1].id, 9);
});

test('manual candidates only exist while a subject task is awaiting confirmation', () => {
  for (const stage of ['idle', 'scanning', 'selecting', 'reselecting', 'plan', 'starting', 'shooting', 'failed', 'cancelled']) {
    const f = eligible(); f.task.stage = stage;
    assert.deepEqual(available(f), [], stage);
  }
  const f = eligible(); f.task.active = false;
  assert.deepEqual(available(f), []);
});

test('a frozen, restarting or paused preview never offers clickable candidates', () => {
  for (const change of [
    { state: 'waiting' }, { state: 'stopped' }, { stats: { running: false } },
    { stats: { waitingForKey: true } }, { stats: { recoveryPaused: true } },
    { stats: { lastRenderedAgeMs: -1 } }, { stats: { lastRenderedAgeMs: 1001 } },
    { stats: { lastRenderedAgeMs: NaN } }, { stats: { lastRenderedAgeMs: Infinity } },
    { stats: { decoderEpoch: undefined } }
  ]) {
    const f = eligible();
    f.preview = { ...f.preview, ...change, stats: { ...f.preview.stats, ...change.stats } };
    assert.deepEqual(available(f), [], JSON.stringify(change));
  }
  const f = eligible(); f.preview.stats.lastRenderedAgeMs = 1000;
  assert.equal(available(f).length, 2, 'the fresh-render boundary is inclusive');
});

test('candidate timestamps must be real, nonfuture and at most 500ms old', () => {
  for (const detectionAt of [undefined, NaN, Infinity, -1, 1001, 499]) {
    const f = eligible(); f.subject.detectionAt = detectionAt;
    assert.deepEqual(available(f), [], `${detectionAt}`);
  }
  const f = eligible(); f.subject.detectionAt = 500;
  assert.equal(available(f).length, 2);
  assert.deepEqual(available(eligible({ subject: undefined })), []);
  assert.deepEqual(available(eligible({ now: NaN })), []);
});

test('invalid geometry, invalid IDs and duplicate IDs cannot create selectable targets', () => {
  const f = eligible(), box = f.subject.candidates[0];
  f.subject.candidates = [box, ...[
    { id: -1 }, { id: 256 }, { id: .5 }, { id: NaN }, { left: -.01 }, { top: 1 },
    { width: 0 }, { height: -.2 }, { left: .9, width: .2 }, { top: .8, height: .3 },
    { width: Infinity }, { top: NaN }
  ].map((change, i) => ({ ...box, id: 20 + i, ...change }))];
  assert.deepEqual(available(f), [box]);
  f.subject.candidates = [box, { ...box }, { ...box, id: 9, left: .6 }];
  assert.deepEqual(available(f).map(item => item.id), [9]);
});

test('a tap selects the uniquely containing raw candidate without changing its coordinates', () => {
  const f = eligible();
  assert.deepEqual(hit(f.subject.candidates, .15, .15), { status: 'hit', subjectId: 7 });
  assert.deepEqual(hit(f.subject.candidates, .7, .4), { status: 'hit', subjectId: 9 });
  assert.deepEqual(hit(f.subject.candidates, .101, .101), { status: 'hit', subjectId: 7 },
    'the raw edge is clickable even outside the smaller presentation gradient');
});

test('blank areas and bad normalized coordinates never invent a candidate ID', () => {
  const candidates = eligible().subject.candidates;
  for (const [x, y] of [[.5, .5], [-.1, .5], [1.1, .5], [.5, -.1], [.5, 1.1], [NaN, .5], [.5, Infinity]]) {
    assert.deepEqual(hit(candidates, x, y), { status: 'none' });
  }
  assert.deepEqual(hit([], .5, .5), { status: 'none' });
});

test('overlaps and shared borders require a more precise tap instead of choosing by array order', () => {
  const first = { id: 7, left: .1, top: .1, width: .4, height: .6 };
  const second = { id: 9, left: .3, top: .2, width: .4, height: .6 };
  for (const candidates of [[first, second], [second, first]]) {
    assert.deepEqual(hit(candidates, .4, .4), { status: 'ambiguous' });
  }
  assert.deepEqual(hit([first, { ...second, left: .5 }], .5, .4), { status: 'ambiguous' });
});

test('hit testing independently rejects malformed candidate boxes', () => {
  const invalid = { id: 7, left: 0, top: 0, width: Infinity, height: 1 };
  assert.deepEqual(hit([invalid], .5, .5), { status: 'none' });
});
