const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require(process.env.NEO_TYPESCRIPT ||
  'C:/Program Files/Huawei/DevEco Studio/tools/hvigor/hvigor/node_modules/typescript');

// Run against an actual CompileArkTS cache, not a TypeScript-only substitute for ArkUI.
require(path.resolve(__dirname, '../diagnostics/manual-subject-pick-20261116/register.cjs'));
const { manualSubjectCandidates } = require('../entry/src/main/ets/core/domain/ManualSubjectSelection.ets');
const { selectedSubjectFrames } = require('../entry/src/main/ets/core/domain/SubjectFramePresentation.ets');
const { subjectTaskSnapshot } = require('../entry/src/main/ets/core/domain/AssistantFlightPresentation.ets');

function previewCompilation(filename) {
  const source = fs.readFileSync(filename, 'utf8');
  const parsed = ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  let sheet;
  function findSheet(node) {
    if (ts.isClassDeclaration(node) && node.name?.text === 'AssistantSheet') sheet = node;
    ts.forEachChild(node, findSheet);
  }
  findSheet(parsed);
  assert.ok(sheet, 'compiled AssistantSheet class is missing');
  function method(name) {
    return sheet.members.find(node => ts.isMethodDeclaration(node) && node.name.getText(parsed) === name);
  }
  const preview = method('subjectPreview'), live = method('liveCard'), click = method('previewClickHandler');
  assert.ok(preview && live, 'real compiled subjectPreview/liveCard methods are required');
  const calls = [];
  function callsPreview(expression) {
    if (!ts.isCallExpression(expression)) return false;
    const target = expression.expression;
    if (ts.isPropertyAccessExpression(target)) {
      return target.expression.kind === ts.SyntaxKind.ThisKeyword && target.name.text === 'subjectPreview';
    }
    if (!ts.isCallExpression(target) || !ts.isPropertyAccessExpression(target.expression) ||
      target.expression.name.text !== 'bind') return false;
    const bound = target.expression.expression;
    return ts.isPropertyAccessExpression(bound) && bound.expression.kind === ts.SyntaxKind.ThisKeyword &&
      bound.name.text === 'subjectPreview';
  }
  function findInvocation(node) {
    if (ts.isExpressionStatement(node) && callsPreview(node.expression)) calls.push(node.getText(parsed));
    ts.forEachChild(node, findInvocation);
  }
  findInvocation(live);
  assert.equal(calls.length, 1, 'liveCard must contain exactly one real preview invocation');
  const members = [preview, click].filter(Boolean).map(node => node.getText(parsed)).join('\n');
  const miniClass = `class CompiledSubjectPreview {\n${members}\nmount() { ${calls[0]} }\n}\nmodule.exports = CompiledSubjectPreview;`;
  const compiled = ts.transpileModule(miniClass, {
    compilerOptions: { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.CommonJS }
  }).outputText;
  return { compiled, invocation: calls[0] };
}

class PreviewHarness {
  constructor(state) {
    this.current = state;
    this.nodes = new Map();
    this.dependencies = new Set();
    this.active = undefined;
    this.sequence = 0;
    this.xcomponentCreates = 0;
    this.sameBranchSkips = 0;
    this.components = {};
    for (const name of ['Stack', 'XComponent', 'ForEach', 'If', 'Image', 'Text', 'Row', 'Circle']) {
      this.components[name] = new Proxy({ name }, { get: (target, property) => {
        if (property === 'name') return target.name;
        return (...args) => {
          if (property === 'pop') return;
          const node = this.active;
          assert.ok(node, `${name}.${String(property)} must run within a real compiled observer`);
          if (property === 'create') {
            if (name === 'XComponent') this.xcomponentCreates++;
            node.created = true;
          } else node.props[property] = args[0];
        };
      } });
    }
  }

  readState() {
    if (this.active) this.dependencies.add(this.active.id);
    return this.current;
  }

  observe(callback, component) {
    const id = ++this.sequence, parent = this.active;
    const body = callback.toString();
    const role = component.name === 'ForEach' ?
      /manualCandidates/.test(body) ? 'candidates' : /selectedSubjectFrames|subjectFrames/.test(body) ? 'selected' : '' : '';
    const node = { id, parent: parent?.id, children: new Set(), callback, component: component.name,
      role, props: {}, items: new Map(), data: [], branch: undefined };
    this.nodes.set(id, node);
    parent?.children.add(id);
    this.run(node, true);
  }

  run(node, initial) {
    this.dependencies.delete(node.id);
    const previous = this.active;
    this.active = node;
    try { node.callback(node.id, initial); }
    finally { this.active = previous; }
  }

  remove(id) {
    const node = this.nodes.get(id);
    if (!node) return;
    for (const child of [...node.children]) this.remove(child);
    if (node.parent !== undefined) this.nodes.get(node.parent)?.children.delete(id);
    this.nodes.delete(id); this.dependencies.delete(id);
  }

  branch(index, build) {
    const node = this.active;
    assert.equal(node.component, 'If');
    if (node.branch === index) { this.sameBranchSkips++; return; }
    for (const child of [...node.children]) this.remove(child);
    node.branch = index;
    build();
  }

  forEach(id, values, build, key) {
    const node = this.nodes.get(id);
    assert.equal(node.component, 'ForEach');
    const keys = values.map(value => String(key(value)));
    for (const [oldKey, children] of node.items) {
      if (keys.includes(oldKey)) continue;
      for (const child of children) this.remove(child);
      node.items.delete(oldKey);
    }
    values.forEach((value, index) => {
      if (node.items.has(keys[index])) return;
      const before = new Set(node.children);
      build(value, index);
      node.items.set(keys[index], [...node.children].filter(child => !before.has(child)));
    });
    node.data = values.map(value => ({ ...value }));
  }

  replace(state) {
    this.current = state;
    // Parents run before existing children; a changed If/ForEach may retire a child.
    for (const id of [...this.dependencies].sort((a, b) => a - b)) {
      const node = this.nodes.get(id);
      if (node) this.run(node, false);
    }
  }

  rows(role) {
    return [...this.nodes.values()].filter(node => node.role === role).flatMap(node => node.data);
  }

  clickHandler() {
    const node = [...this.nodes.values()].find(item => item.component === 'Stack' &&
      typeof item.props.onClick === 'function' && item.props.aspectRatio !== undefined);
    assert.ok(node, 'preview Stack must own a click handler');
    return node.props.onClick;
  }
}

function stateFor(stage, target = 7, moved = false) {
  const candidates = [
    { id: 7, left: .1, top: .1, width: .2, height: .7 },
    { id: 9, left: moved ? .55 : .6, top: moved ? .25 : .2, width: moved ? .3 : .25, height: .6 }
  ];
  return { subjectTask: { stage, active: true, subjectId: target, plan: { action: 'photo', subjectId: target } },
    groundDolly: { stage: 'idle', active: false },
    selectedSubjectOverlay: [candidates.find(box => box.id === target)],
    session: { generation: 2, telemetry: { subject: { detectionAt: Date.now(), candidates, overlay: [], tracking: true } } },
    flight: { generation: 3 },
    videoPreview: { state: 'live', label: 'live', stats: { running: true, waitingForKey: false,
      recoveryPaused: false, decoderEpoch: 4, width: 1280, height: 720, lastRenderedAgeMs: 0 } } };
}

function run(filename) {
  const compilation = previewCompilation(filename), harness = new PreviewHarness(stateFor('selecting'));
  const names = Object.keys(harness.components);
  const constants = { Alignment: { TopStart: 1 }, XComponentType: { SURFACE: 1 }, HitTestMode: { None: 1 },
    ImageFit: { Fill: 1 }, Color: { White: 1 }, Visibility: { None: 0, Visible: 1 },
    ObservedObject: { GetRawObject: value => value }, selectedSubjectFrames, subjectTaskSnapshot };
  const loaded = { exports: {} };
  new Function('module', ...names, ...Object.keys(constants), compilation.compiled)(loaded,
    ...names.map(name => harness.components[name]), ...Object.values(constants));
  const sheet = new loaded.exports();
  Object.assign(sheet, { surface: {}, recordingRunning: false, recordingTime: '00:00',
    resultVisible: () => false,
    manualCandidates: displayed => manualSubjectCandidates(subjectTaskSnapshot(displayed),
      displayed.session.telemetry.subject, displayed.videoPreview, Date.now()),
    subjectFrames: () => selectedSubjectFrames(subjectTaskSnapshot(sheet.state), sheet.state.selectedSubjectOverlay),
    observeComponentCreation2: (callback, component) => harness.observe(callback, component),
    ifElseBranchUpdateFunction: (index, build) => harness.branch(index, build),
    forEachUpdateFunction: (id, values, build, key) => harness.forEach(id, values, build, key) });
  const clicks = [];
  sheet.selectPreviewSubject = (displayed, x, y) => { clicks.push({ displayed, x, y }); };
  Object.defineProperty(sheet, 'state', { get: () => harness.readState() });
  sheet.mount();
  assert.deepEqual(harness.rows('candidates'), [], 'selecting must not show manual candidates');
  assert.deepEqual(harness.rows('selected'), [], 'selecting must not show the confirmation gradient');
  assert.equal(harness.xcomponentCreates, 1);
  const confirmation = stateFor('confirm');
  harness.replace(confirmation);
  assert.deepEqual(harness.rows('candidates'), [],
    'confirmation must show only the selected highlight, without extra numbered candidate boxes');
  assert.deepEqual(harness.rows('selected').map(box => box.id), [7], 'confirm must reveal the selected gradient');
  const originalClick = harness.clickHandler();
  const moved = stateFor('confirm', 9, true);
  harness.replace(moved);
  assert.deepEqual(harness.rows('candidates'), [],
    'reselection must not add extra candidate boxes');
  assert.deepEqual(harness.rows('selected'), selectedSubjectFrames(moved.subjectTask, moved.selectedSubjectOverlay),
    'reselection must refresh the selected ID and its presentation coordinates');
  originalClick({ x: 200, y: 100 });
  assert.equal(clicks.at(-1).displayed, confirmation, 'a saved handler must retain its own displayed snapshot');
  harness.clickHandler()({ x: 280, y: 120 });
  assert.equal(clicks.at(-1).displayed, moved, 'the current handler must capture the current rendered snapshot');
  assert.deepEqual([clicks.at(-1).x, clicks.at(-1).y], [280, 120]);
  harness.replace(stateFor('plan', 9, true));
  assert.deepEqual(harness.rows('candidates'), [], 'advancing to plan must remove all manual candidate boxes');
  assert.deepEqual(harness.rows('selected'), [], 'advancing to plan must remove the selected gradient');
  assert.ok(harness.sameBranchSkips > 0, 'stable If branches must not be rebuilt just to refresh their children');
  assert.equal(harness.xcomponentCreates, 1, 'state changes must not recreate the video surface');
  console.log(JSON.stringify({ passed: true, compiledFile: filename, invocation: compilation.invocation,
    stages: ['selecting', 'confirm', 'reselect', 'plan'], xcomponentCreates: harness.xcomponentCreates,
    sameBranchSkips: harness.sameBranchSkips }));
}

assert.ok(process.argv[2], 'usage: node tools/test-compiled-subject-preview.cjs <compiled AssistantSheet.ts>');
run(path.resolve(process.argv[2]));
