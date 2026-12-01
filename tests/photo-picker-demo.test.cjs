const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require(process.env.NEO_TYPESCRIPT ||
  'C:/Program Files/Huawei/DevEco Studio/tools/hvigor/hvigor/node_modules/typescript');

function pickerFor(select, kind = 'photo', readImage = async () => {
  if (kind !== 'photo') throw new Error('Not an image');
}) {
  // Run the component's lifecycle and event handlers without the ArkUI renderer.
  const source = fs.readFileSync(path.join(__dirname, '../entry/src/main/ets/components/PhotoPickerDemo.ets'), 'utf8');
  const methods = source.slice(source.indexOf('type PickerSource'), source.indexOf('\n  @Builder'))
    .replace(/@Component\s+export struct PhotoPickerDemo/, 'class PhotoPickerDemo')
    .replace(/@(Prop|Link|State|Watch\('[^']+'\))\s+/g, '');
  const compiled = ts.transpileModule(`${methods}\n}\nreturn PhotoPickerDemo;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.CommonJS }
  }).outputText;
  const mediaCalls = [];
  const photoAccessHelper = {
    PhotoViewPicker: class { select() { return select(); } },
    PhotoViewMIMETypes: { IMAGE_VIDEO_TYPE: 'image/video' }
  };
  const closedDescriptors = [];
  const fileIo = {
    OpenMode: { READ_ONLY: 0 },
    open: async uri => { mediaCalls.push(`open ${uri}`); return { fd: 12 }; },
    closeSync: file => closedDescriptors.push(file.fd)
  };
  const image = { createImageSource: () => ({
    getImageInfo: readImage,
    release: async () => { mediaCalls.push('release image source'); }
  }) };
  const media = { createAVMetadataExtractor: async () => ({
    fetchMetadata: async () => ({ hasVideo: 'yes' }),
    release: async () => { mediaCalls.push('release video extractor'); }
  }) };
  const makePicker = new Function('photoAccessHelper', 'PickerController', 'SelectMode', 'fileIo', 'image', 'media',
    compiled);
  const Demo = makePicker(photoAccessHelper, class {}, { SINGLE_SELECT: 0 }, fileIo, image, media);
  const picker = new Demo();
  picker.droneDetailOpen = false;
  picker.aboutToAppear();
  return { picker, closedDescriptors, mediaCalls };
}

test('cancelling the system picker leaves the phone source ready for another selection', async () => {
  let photoUris = [];
  const { picker } = pickerFor(async () => ({ photoUris }));

  await picker.openSystemPicker();
  assert.equal(picker.selection, undefined);
  assert.equal(picker.pendingPhoneUri, '');
  assert.equal(picker.phoneBusy, false);
  assert.equal(picker.phoneError, '');

  photoUris = ['file://media/Photo/3'];
  await picker.openSystemPicker();
  assert.equal(picker.pendingPhoneUri, 'file://media/Photo/3');
  assert.equal(picker.selection, undefined);
  await picker.pickFromPhone();
  assert.deepEqual(picker.selection, { uri: 'file://media/Photo/3', kind: 'photo' });
});

test('a pick that resolves after closing does not create a preview', async () => {
  let finish;
  const { picker } = pickerFor(() => new Promise(resolve => { finish = resolve; }));
  const pending = picker.openSystemPicker();
  picker.aboutToDisappear();
  finish({ photoUris: ['file://media/Photo/3'] });
  await pending;
  assert.equal(picker.selection, undefined);
  assert.equal(picker.pendingPhoneUri, '');
});

test('reselecting after a phone video releases its preview file', async () => {
  const { picker, closedDescriptors, mediaCalls } = pickerFor(async () => ({ photoUris: [] }), 'video');
  picker.selectPhoneUri('file://media/Photo/4');
  assert.deepEqual(mediaCalls, []);
  await picker.pickFromPhone();
  assert.deepEqual(picker.selection, { uri: 'fd://12', kind: 'video' });
  assert.deepEqual(mediaCalls, ['open file://media/Photo/4', 'release image source', 'release video extractor']);
  picker.resetSelection();
  assert.equal(picker.selection, undefined);
  assert.deepEqual(closedDescriptors, [12]);
});

test('deselecting an embedded item while it is being read discards its result', async () => {
  let finish;
  const { picker, closedDescriptors } = pickerFor(async () => ({ photoUris: [] }), 'photo',
    () => new Promise(resolve => { finish = resolve; }));
  const uri = 'file://media/Photo/4';
  picker.selectPhoneUri(uri);
  const pending = picker.pickFromPhone();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof finish, 'function');
  picker.deselectPhoneUri(uri);
  finish();
  await pending;
  assert.equal(picker.selection, undefined);
  assert.equal(picker.pendingPhoneUri, '');
  assert.equal(picker.phoneBusy, false);
  assert.deepEqual(closedDescriptors, [12]);
});

test('a changed aircraft session closes stale drone detail and returns to the phone source', () => {
  const { picker } = pickerFor(async () => ({ photoUris: [] }));
  picker.switchSource('drone');
  picker.droneDetailOpen = true;
  picker.aircraftSessionChanged();
  assert.equal(picker.source, 'phone');
  assert.equal(picker.droneDetailOpen, false);
  picker.acceptDroneSelection('file://demo/cache/drone.mp4', 'video');
  assert.equal(picker.selection, undefined);
});
