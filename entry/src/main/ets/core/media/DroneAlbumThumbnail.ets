const EXIF_SIGNATURE: Uint8Array = new Uint8Array([0x45, 0x78, 0x69, 0x66, 0, 0]);
const JPEG_OFFSET_TAG: number = 0x0201;
const JPEG_LENGTH_TAG: number = 0x0202;

export function embeddedJpegThumbnail(prefix: Uint8Array): Uint8Array | undefined {
  if (prefix[0] !== 0xff || prefix[1] !== 0xd8) {
    return undefined;
  }

  let offset = 2;
  while (offset < prefix.length && prefix[offset] === 0xff) {
    while (prefix[offset] === 0xff) {
      offset++;
    }
    const marker = prefix[offset++];
    if (marker === 0xda || marker === 0xd9 || offset + 2 > prefix.length) {
      return undefined;
    }
    const length = prefix[offset] * 256 + prefix[offset + 1];
    const end = offset + length;
    if (length < 2 || end > prefix.length) {
      return undefined;
    }
    if (marker === 0xe1) {
      const thumbnail = readExifThumbnail(prefix.subarray(offset + 2, end));
      if (thumbnail !== undefined) {
        return thumbnail;
      }
    }
    offset = end;
  }
  return undefined;
}

function readExifThumbnail(segment: Uint8Array): Uint8Array | undefined {
  if (segment.length < EXIF_SIGNATURE.length + 8 ||
    !EXIF_SIGNATURE.every((byte: number, index: number) => segment[index] === byte)) {
    return undefined;
  }
  const tiff = new DataView(segment.buffer, segment.byteOffset + EXIF_SIGNATURE.length,
    segment.byteLength - EXIF_SIGNATURE.length);
  const byteOrder = tiff.getUint16(0);
  const littleEndian = byteOrder === 0x4949;
  if ((!littleEndian && byteOrder !== 0x4d4d) || tiff.getUint16(2, littleEndian) !== 42) {
    return undefined;
  }

  const primaryDirectory = tiff.getUint32(4, littleEndian);
  const primaryEnd = directoryEntriesEnd(tiff, primaryDirectory, littleEndian);
  if (primaryEnd === undefined) {
    return undefined;
  }
  const thumbnailDirectory = tiff.getUint32(primaryEnd, littleEndian);
  const thumbnailEnd = directoryEntriesEnd(tiff, thumbnailDirectory, littleEndian);
  if (thumbnailEnd === undefined ||
    (thumbnailDirectory < primaryEnd + 4 && primaryDirectory < thumbnailEnd + 4)) {
    return undefined;
  }
  let jpegOffset: number | undefined;
  let jpegLength: number | undefined;
  for (let entry = thumbnailDirectory + 2; entry < thumbnailEnd; entry += 12) {
    const tag = tiff.getUint16(entry, littleEndian);
    if (tag !== JPEG_OFFSET_TAG && tag !== JPEG_LENGTH_TAG) {
      continue;
    }
    if (tiff.getUint16(entry + 2, littleEndian) !== 4 || tiff.getUint32(entry + 4, littleEndian) !== 1) {
      return undefined;
    }
    const value = tiff.getUint32(entry + 8, littleEndian);
    if (tag === JPEG_OFFSET_TAG && jpegOffset === undefined) {
      jpegOffset = value;
    } else if (tag === JPEG_LENGTH_TAG && jpegLength === undefined) {
      jpegLength = value;
    } else {
      return undefined;
    }
  }
  if (jpegOffset === undefined || jpegLength === undefined || jpegOffset < 8 || jpegLength < 4 ||
    jpegOffset + jpegLength > tiff.byteLength) {
    return undefined;
  }
  const start = EXIF_SIGNATURE.length + jpegOffset;
  const end = start + jpegLength;
  return segment[start] === 0xff && segment[start + 1] === 0xd8 &&
    segment[end - 2] === 0xff && segment[end - 1] === 0xd9 ? segment.slice(start, end) : undefined;
}

function directoryEntriesEnd(tiff: DataView, offset: number, littleEndian: boolean): number | undefined {
  if (offset < 8 || offset + 2 > tiff.byteLength) {
    return undefined;
  }
  const end = offset + 2 + tiff.getUint16(offset, littleEndian) * 12;
  return end + 4 <= tiff.byteLength ? end : undefined;
}
