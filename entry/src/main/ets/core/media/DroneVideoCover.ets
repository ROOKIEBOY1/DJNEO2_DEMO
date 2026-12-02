const INITIAL_BYTES = 512;
const INDEX_WINDOW_BYTES = 768 * 1024;
const MINIMUM_INDEX_PADDING_BYTES = 1024 * 1024;
const NEO_TAIL_WINDOW_BYTES = 16 * 1024;
const NEO_TERMINAL_FREE_BYTES = 1350044;
const NEO_MINIMUM_TAIL_FILE_BYTES = 16001016 + NEO_TAIL_WINDOW_BYTES + NEO_TERMINAL_FREE_BYTES;
const MAXIMUM_BOXES = 16;
const MAXIMUM_CHILDREN = 64;
const MAXIMUM_MOOV_BYTES = 1024 * 1024;
const MAXIMUM_SAMPLE_BYTES = 1024 * 1024;
const MAXIMUM_EMBEDDED_JPEG_BYTES = 64 * 1024;
const MP4_JPEG_DATA_TYPE = 13;
const UINT32_RANGE = 0x100000000;

export type DroneVideoCoverRead = (offset: number, length: number) => Promise<Uint8Array | undefined>;

export interface DroneVideoThumbnail {
  kind: 'jpeg' | 'clip';
  bytes: Uint8Array;
}

interface Mp4Box {
  type: string;
  start: number;
  payload: number;
  end: number;
}

interface VideoSample {
  offset: number;
  length: number;
  description: number;
}

interface CoverMetadata {
  sample: VideoSample;
  movie: Uint8Array;
}

export async function readDroneVideoCover(size: number, read: DroneVideoCoverRead): Promise<Uint8Array | undefined> {
  const result = await readVideoThumbnail(size, read, false);
  return result?.bytes;
}

export async function readDroneVideoThumbnail(size: number,
  read: DroneVideoCoverRead): Promise<DroneVideoThumbnail | undefined> {
  return readVideoThumbnail(size, read, true);
}

async function readVideoThumbnail(size: number, read: DroneVideoCoverRead,
  preferEmbedded: boolean): Promise<DroneVideoThumbnail | undefined> {
  if (!Number.isSafeInteger(size) || size < 32) return undefined;
  try {
    if (preferEmbedded && size >= NEO_MINIMUM_TAIL_FILE_BYTES) {
      const tail = await requireBytes(read, size - NEO_TERMINAL_FREE_BYTES - NEO_TAIL_WINDOW_BYTES,
        NEO_TAIL_WINDOW_BYTES + 8);
      const jpeg = readNeoTailThumbnail(viewOf(tail));
      if (jpeg !== undefined) return { kind: 'jpeg', bytes: jpeg };
    }
    const prefix = await requireBytes(read, 0, Math.min(INITIAL_BYTES, Math.floor(size / 2)));
    let indexOffset = size;
    let indexWindow = new Uint8Array(0);
    const bufferedBytes = (start: number, length: number): Uint8Array => {
      if (start < indexOffset) return prefix.subarray(start, start + length);
      const relativeStart = start - indexOffset;
      return indexWindow.subarray(relativeStart, relativeStart + length);
    };
    const media: Mp4Box[] = [];
    let fileType: Uint8Array | undefined;
    let moov: Mp4Box | undefined;
    let precedingPadding = false;
    let offset = 0;
    let count = 0;
    while (offset < size) {
      if (++count > MAXIMUM_BOXES) return undefined;
      const headerLength = Math.min(16, size - offset);
      let header = bufferedBytes(offset, headerLength);
      if (header.length < 8 || (header.length < 16 && viewOf(header).getUint32(0) === 1)) {
        header = await requireBytes(read, offset, headerLength);
      }
      const localBox = boxAt(viewOf(header), 0, size - offset);
      const box: Mp4Box = {
        type: localBox.type, start: offset, payload: offset + localBox.payload, end: offset + localBox.end
      };
      if (offset === 0) {
        if (box.type !== 'ftyp' || localBox.end > INITIAL_BYTES || localBox.end - localBox.payload < 8) {
          return undefined;
        }
        fileType = box.end <= prefix.length ? prefix.subarray(0, box.end) :
          await requireBytes(read, 0, box.end);
      }
      if (box.type === 'moov') {
        if (moov !== undefined || localBox.end > MAXIMUM_MOOV_BYTES) return undefined;
        moov = box;
      } else if (box.type === 'mdat') {
        media.push(box);
        // Neo 2 recordings reserve a large padding box before their media and place the index after it.
        if (media.length === 1 && moov === undefined && precedingPadding && box.end < size) {
          indexOffset = box.end;
          indexWindow = await requireBytes(read, indexOffset, Math.min(INDEX_WINDOW_BYTES, size - indexOffset));
        }
      } else if (box.type === 'moof') {
        return undefined;
      }
      precedingPadding = (box.type === 'free' || box.type === 'skip') &&
        box.end - box.payload >= MINIMUM_INDEX_PADDING_BYTES;
      offset = box.end;
    }
    if (fileType === undefined || moov === undefined || media.length === 0) return undefined;
    const metadataLength = moov.end - moov.start;
    let metadata = bufferedBytes(moov.start, metadataLength);
    if (metadata.length < metadataLength) {
      const cachedLength = moov.start >= indexOffset ? metadata.length : 0;
      const remainder = await requireBytes(read, moov.start + cachedLength, metadataLength - cachedLength);
      metadata = cachedLength === 0 ? remainder : joinBytes([metadata, remainder]);
    }
    const movie = viewOf(metadata);
    const movieBox = boxAt(movie, 0, movie.byteLength);
    if (movieBox.type !== 'moov' || movieBox.end !== movie.byteLength) return undefined;
    const movieContent = children(movie, movieBox);
    if (preferEmbedded) {
      const jpeg = readEmbeddedThumbnail(movie, movieContent);
      if (jpeg !== undefined) return { kind: 'jpeg', bytes: jpeg };
    }
    const cover = makeCoverMetadata(movie, movieContent, fileType.length + 8);
    const sample = cover.sample;
    if (sample.length > MAXIMUM_SAMPLE_BYTES || !media.some((box: Mp4Box) =>
      sample.offset >= box.payload && sample.length <= box.end - sample.offset)) {
      return undefined;
    }
    let frame = bufferedBytes(sample.offset, sample.length);
    if (frame.length < sample.length) frame = await requireBytes(read, sample.offset, sample.length);
    return { kind: 'clip', bytes: joinBytes([fileType, mp4Box('mdat', frame), cover.movie]) };
  } catch (_) {
    return undefined;
  }
}

async function requireBytes(read: DroneVideoCoverRead, offset: number, length: number): Promise<Uint8Array> {
  const bytes = await read(offset, length);
  if (bytes === undefined || bytes.length !== length) throw new Error('Incomplete MP4 range');
  return bytes;
}

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function fourCharacters(view: DataView, offset: number): string {
  return String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1),
    view.getUint8(offset + 2), view.getUint8(offset + 3));
}

function largeUnsigned(view: DataView, offset: number): number {
  return view.getUint32(offset) * UINT32_RANGE + view.getUint32(offset + 4);
}

function boxAt(view: DataView, offset: number, end: number): Mp4Box {
  if (offset + 8 > end || offset + 8 > view.byteLength) throw new Error('Truncated MP4 box header');
  const smallSize = view.getUint32(offset);
  const headerLength = smallSize === 1 ? 16 : 8;
  if (offset + headerLength > view.byteLength) throw new Error('Truncated extended MP4 box header');
  const size = smallSize === 1 ? largeUnsigned(view, offset + 8) : smallSize || end - offset;
  if (!Number.isSafeInteger(size) || size < headerLength || size > end - offset) {
    throw new Error('Invalid MP4 box size');
  }
  return { type: fourCharacters(view, offset + 4), start: offset, payload: offset + headerLength, end: offset + size };
}

function children(view: DataView, parent: Mp4Box): Mp4Box[] {
  const result: Mp4Box[] = [];
  let offset = parent.payload;
  while (offset < parent.end) {
    if (result.length === MAXIMUM_CHILDREN) throw new Error('Too many MP4 boxes');
    const box = boxAt(view, offset, parent.end);
    result.push(box);
    offset = box.end;
  }
  return result;
}

function findBox(boxes: Mp4Box[], type: string): Mp4Box | undefined {
  const matching = boxes.filter((item: Mp4Box) => item.type === type);
  if (matching.length > 1) throw new Error('Duplicate MP4 box');
  return matching[0];
}

function requireBox(boxes: Mp4Box[], type: string): Mp4Box {
  const box = findBox(boxes, type);
  if (box === undefined) throw new Error('Missing MP4 box');
  return box;
}

function hasSizedBox(view: DataView, start: number, size: number, type: string): boolean {
  return view.getUint32(start) === size && fourCharacters(view, start + 4) === type;
}

function readNeoTailThumbnail(view: DataView): Uint8Array | undefined {
  const terminalFree = NEO_TAIL_WINDOW_BYTES;
  const meta = terminalFree - 64;
  const xtra = meta - 211;
  // These boxes immediately follow the small thumbnail in the observed Neo 2 layout.
  if (!hasSizedBox(view, terminalFree, NEO_TERMINAL_FREE_BYTES, 'free') ||
    !hasSizedBox(view, xtra, 211, 'Xtra') || view.getUint32(xtra + 8) !== 203 ||
    !hasSizedBox(view, meta, 64, 'meta') || !hasSizedBox(view, meta + 8, 32, 'hdlr') ||
    !hasSizedBox(view, meta + 40, 16, 'keys') || !hasSizedBox(view, meta + 56, 8, 'ilst')) return undefined;

  let dataPayload = -1;
  for (let offset = 0; offset + 24 <= xtra; offset++) {
    if (view.getUint32(offset + 4) !== 0x746e616c || view.getUint32(offset) !== xtra - offset ||
      !hasSizedBox(view, offset + 8, xtra - offset - 8, 'data')) continue;
    if (dataPayload >= 0) return undefined;
    dataPayload = offset + 16;
  }
  if (dataPayload < 0 || view.getUint32(dataPayload + 4) !== 0) return undefined;
  const jpeg = embeddedJpeg(view, dataPayload, xtra);
  return jpeg !== undefined && hasNeoThumbnailDimensions(viewOf(jpeg)) ? jpeg.slice() : undefined;
}

function hasNeoThumbnailDimensions(view: DataView): boolean {
  const end = view.byteLength - 2;
  let offset = 2;
  while (offset + 4 <= end && view.getUint8(offset++) === 0xff) {
    while (offset < end && view.getUint8(offset) === 0xff) offset++;
    if (offset + 3 > end) return false;
    const marker = view.getUint8(offset++);
    if (marker < 0xc0 || (marker >= 0xd0 && marker <= 0xda)) return false;
    const length = view.getUint16(offset);
    if (length < 2 || length > end - offset) return false;
    if (marker >= 0xc0 && marker <= 0xc2) {
      if (length < 8) return false;
      const components = view.getUint8(offset + 7);
      return components > 0 && length === 8 + 3 * components && view.getUint8(offset + 2) === 8 &&
        view.getUint16(offset + 3) === 90 && view.getUint16(offset + 5) === 160;
    }
    offset += length;
  }
  return false;
}

function readEmbeddedThumbnail(view: DataView, movieContent: Mp4Box[]): Uint8Array | undefined {
  try {
    const userData = requireBox(movieContent, 'udta');
    const meta = requireBox(children(view, userData), 'meta');
    if (meta.end - meta.payload < 4 || view.getUint32(meta.payload) !== 0) return undefined;
    const metaContent: Mp4Box = { type: meta.type, start: meta.start, payload: meta.payload + 4, end: meta.end };
    const items = requireBox(children(view, metaContent), 'ilst');
    // Neo 2 stores its small grid JPEG in tnal alongside larger artwork.
    const thumbnail = requireBox(children(view, items), 'tnal');
    const data = requireBox(children(view, thumbnail), 'data');
    return embeddedJpeg(view, data.payload, data.end)?.slice();
  } catch (_) {
    return undefined;
  }
}

function embeddedJpeg(view: DataView, payload: number, end: number): Uint8Array | undefined {
  const start = payload + 8;
  const length = end - start;
  if (length < 4 || length > MAXIMUM_EMBEDDED_JPEG_BYTES || view.getUint32(payload) !== MP4_JPEG_DATA_TYPE ||
    view.getUint16(start) !== 0xffd8 || view.getUint16(end - 2) !== 0xffd9) return undefined;
  return new Uint8Array(view.buffer, view.byteOffset + start, length);
}

function makeCoverMetadata(view: DataView, movieContent: Mp4Box[], newSampleOffset: number): CoverMetadata {
  const movieHeader = requireBox(movieContent, 'mvhd');
  const movieTimescale = readTimescale(view, movieHeader);
  let cover: CoverMetadata | undefined;
  for (const track of movieContent) {
    if (track.type !== 'trak') continue;
    const trackBoxes = children(view, track);
    const media = children(view, requireBox(trackBoxes, 'mdia'));
    const handler = requireBox(media, 'hdlr');
    if (handler.end - handler.payload < 12) throw new Error('Truncated MP4 track handler');
    if (fourCharacters(view, handler.payload + 8) !== 'vide') continue;
    if (cover !== undefined) throw new Error('Multiple MP4 video tracks');
    const edit = findBox(trackBoxes, 'edts');
    if (edit !== undefined) requireStartAtZero(view, requireBox(children(view, edit), 'elst'));
    const mediaInformation = children(view, requireBox(media, 'minf'));
    const table = children(view, requireBox(mediaInformation, 'stbl'));
    const sample = firstTrackSample(view, table);
    const timeTable = requireBox(table, 'stts');
    if (tableCount(view, timeTable, 8) === 0 || view.getUint32(timeTable.payload + 8) === 0) {
      throw new Error('Missing MP4 sample timing');
    }
    const sampleDuration = view.getUint32(timeTable.payload + 12);
    if (sampleDuration === 0) throw new Error('Invalid MP4 sample duration');
    const mediaHeader = requireBox(media, 'mdhd');
    const movieDuration = Math.ceil(sampleDuration / readTimescale(view, mediaHeader) * movieTimescale);
    const mediaDataInfo = requireBox(mediaInformation, 'dinf');
    const description = readDescription(view, requireBox(table, 'stsd'), sample.description, mediaDataInfo);

    const coverTable = mp4Box('stbl', mp4Box('stsd', words(0, 1), description),
      mp4Box('stts', words(0, 1, 1, sampleDuration)), mp4Box('stsc', words(0, 1, 1, 1, 1)),
      mp4Box('stsz', words(0, 0, 1, sample.length)), mp4Box('stco', words(0, 1, newSampleOffset)));
    const coverInformation = mp4Box('minf', boxBytes(view, requireBox(mediaInformation, 'vmhd')),
      boxBytes(view, mediaDataInfo), coverTable);
    const coverMedia = mp4Box('mdia', headerWithDuration(view, mediaHeader, sampleDuration),
      boxBytes(view, handler), coverInformation);
    // Rewrite the duration field while preserving the track's display matrix and dimensions.
    const coverTrack = mp4Box('trak', headerWithDuration(view, requireBox(trackBoxes, 'tkhd'), movieDuration),
      coverMedia);
    cover = { sample: sample, movie: mp4Box('moov', headerWithDuration(view, movieHeader, movieDuration), coverTrack) };
  }
  if (cover === undefined) throw new Error('No MP4 video track');
  return cover;
}

function requireStartAtZero(view: DataView, edit: Mp4Box): void {
  const start = edit.payload;
  const length = edit.end - start;
  if (length < 8 || view.getUint32(start + 4) !== 1) throw new Error('Unsupported MP4 edit list');
  const version = view.getUint32(start);
  if (version === 0 && length === 20 && view.getUint32(start + 8) > 0 &&
    view.getUint32(start + 12) === 0 && view.getUint32(start + 16) === 0x00010000) return;
  if (version === 0x01000000 && length === 28 && largeUnsigned(view, start + 8) > 0 &&
    largeUnsigned(view, start + 16) === 0 && view.getUint32(start + 24) === 0x00010000) return;
  throw new Error('Unsupported MP4 edit start');
}

function firstTrackSample(view: DataView, table: Mp4Box[]): VideoSample {
  if (findBox(table, 'ctts') !== undefined) throw new Error('Unsupported MP4 composition offsets');
  const sync = findBox(table, 'stss');
  // The cover represents sample one. A later sync point would depict another frame.
  if (sync !== undefined && (tableCount(view, sync, 4) === 0 || view.getUint32(sync.payload + 8) !== 1)) {
    throw new Error('First MP4 sample is not a sync sample');
  }
  const sizes = requireBox(table, 'stsz');
  const sizeStart = sizes.payload;
  if (sizes.end - sizeStart < 12 || view.getUint32(sizeStart) !== 0) {
    throw new Error('Truncated or unsupported MP4 sample sizes');
  }
  const fixedSize = view.getUint32(sizeStart + 4);
  const samples = view.getUint32(sizeStart + 8);
  if (samples === 0 || sizes.end - sizeStart !== 12 + (fixedSize === 0 ? samples * 4 : 0)) {
    throw new Error('Invalid MP4 sample sizes');
  }
  const length = fixedSize || view.getUint32(sizeStart + 12);
  const mapping = requireBox(table, 'stsc');
  if (length === 0 || tableCount(view, mapping, 12) === 0 || view.getUint32(mapping.payload + 8) !== 1) {
    throw new Error('Invalid first MP4 chunk');
  }
  const inFirstChunk = view.getUint32(mapping.payload + 12);
  const description = view.getUint32(mapping.payload + 16);
  if (inFirstChunk === 0 || inFirstChunk > samples || description === 0) {
    throw new Error('Invalid first MP4 chunk mapping');
  }
  const narrow = findBox(table, 'stco');
  const wide = findBox(table, 'co64');
  if (narrow !== undefined && wide === undefined && tableCount(view, narrow, 4) > 0) {
    return { offset: view.getUint32(narrow.payload + 8), length: length, description: description };
  }
  if (wide !== undefined && narrow === undefined && tableCount(view, wide, 8) > 0) {
    const offset = largeUnsigned(view, wide.payload + 8);
    if (Number.isSafeInteger(offset)) return { offset: offset, length: length, description: description };
  }
  throw new Error('Invalid MP4 chunk offsets');
}

function readDescription(view: DataView, table: Mp4Box, index: number, mediaDataInfo: Mp4Box): Uint8Array {
  const descriptions = fullBoxItems(view, table);
  const description = descriptions[index - 1];
  if (description === undefined || description.end - description.payload < 78 ||
    view.getUint16(description.payload + 6) !== 1) {
    throw new Error('Invalid MP4 video description');
  }
  const dataReferences = fullBoxItems(view, requireBox(children(view, mediaDataInfo), 'dref'));
  if (dataReferences.length !== 1 || dataReferences[0].type !== 'url ' ||
    dataReferences[0].end - dataReferences[0].payload !== 4 || view.getUint32(dataReferences[0].payload) !== 1) {
    throw new Error('MP4 video track does not use a local data reference');
  }
  const hevc = description.type === 'hvc1' || description.type === 'hev1';
  if (!hevc && description.type !== 'avc1' && description.type !== 'avc3') {
    throw new Error('Unsupported MP4 video codec');
  }
  const visualProperties: Mp4Box = {
    type: description.type, start: description.start, payload: description.payload + 78, end: description.end
  };
  requireBox(children(view, visualProperties), hevc ? 'hvcC' : 'avcC');
  return boxBytes(view, description);
}

function fullBoxItems(view: DataView, box: Mp4Box): Mp4Box[] {
  if (box.end - box.payload < 8 || view.getUint32(box.payload) !== 0) throw new Error('Invalid full MP4 box');
  const parent: Mp4Box = { type: box.type, start: box.start, payload: box.payload + 8, end: box.end };
  const entries = children(view, parent);
  if (entries.length !== view.getUint32(box.payload + 4)) throw new Error('Invalid MP4 entry count');
  return entries;
}

function readTimescale(view: DataView, header: Mp4Box): number {
  const version = headerVersion(view, header);
  const offset = header.payload + (version === 0 ? 12 : 20);
  if (offset + 4 > header.end) throw new Error('Truncated MP4 timescale');
  const timescale = view.getUint32(offset);
  if (timescale === 0) throw new Error('Invalid MP4 timescale');
  return timescale;
}

function headerVersion(view: DataView, header: Mp4Box): number {
  if (header.end - header.payload < 4) throw new Error('Truncated MP4 full box header');
  const version = view.getUint8(header.payload);
  if (version > 1) throw new Error('Unsupported MP4 full box version');
  return version;
}

function headerWithDuration(view: DataView, header: Mp4Box, duration: number): Uint8Array {
  const version = headerVersion(view, header);
  const base = header.type === 'tkhd' ? 20 : 16;
  const offset = header.payload + base + (version === 0 ? 0 : 8);
  const length = version === 0 ? 4 : 8;
  if (offset + length > header.end || !Number.isSafeInteger(duration) || duration <= 0 ||
    (version === 0 && duration >= UINT32_RANGE)) {
    throw new Error('Invalid MP4 replacement duration');
  }
  const bytes = boxBytes(view, header).slice();
  const output = viewOf(bytes);
  if (version === 1) output.setUint32(offset - header.start, Math.floor(duration / UINT32_RANGE));
  output.setUint32(offset - header.start + length - 4, duration % UINT32_RANGE);
  return bytes;
}

function boxBytes(view: DataView, box: Mp4Box): Uint8Array {
  return new Uint8Array(view.buffer, view.byteOffset + box.start, box.end - box.start);
}

function words(...values: number[]): Uint8Array {
  const bytes = new Uint8Array(values.length * 4);
  const view = viewOf(bytes);
  values.forEach((value: number, index: number) => view.setUint32(index * 4, value));
  return bytes;
}

function mp4Box(type: string, ...payload: Uint8Array[]): Uint8Array {
  const header = words(8 + payload.reduce((length: number, part: Uint8Array) => length + part.length, 0), 0);
  for (let index = 0; index < 4; index++) header[index + 4] = type.charCodeAt(index);
  return joinBytes([header, ...payload]);
}

function joinBytes(parts: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((length: number, part: Uint8Array) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

function tableCount(view: DataView, box: Mp4Box, rowLength: number): number {
  const length = box.end - box.payload;
  if (length < 8 || view.getUint32(box.payload) !== 0) throw new Error('Invalid MP4 sample table');
  const count = view.getUint32(box.payload + 4);
  if (length !== 8 + count * rowLength) throw new Error('Invalid MP4 sample table length');
  return count;
}
