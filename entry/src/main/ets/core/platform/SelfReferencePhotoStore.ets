import { Context } from '@kit.AbilityKit';
import { image } from '@kit.ImageKit';
import { util } from '@kit.ArkTS';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { SELF_LABEL, isKnownLabel, knownLabelsText, referenceResource } from '../domain/ReferenceCircle';

export interface SelfReferencePhotoProvider {
  read: (label: string) => Promise<string | undefined>;
}

const SOURCE_LIMIT: number = 8 * 1024 * 1024;
// Kept in step with isValidReferenceJpeg in DeepSeekPayload: a forwarded file must
// already fit the upload budget, so the packed and direct paths share one ceiling.
const JPEG_LIMIT: number = 750000;
const LONGEST_EDGE: number = 1024;
// A bundled photo larger than this is re-encoded; the four roster photos are far below.
const DIRECT_EDGE: number = 2048;

export class SelfReferencePhotoStore implements SelfReferencePhotoProvider {
  private readonly context: Context;
  private readonly cached: Map<string, Promise<string | undefined>> = new Map<string, Promise<string | undefined>>();

  constructor(context: Context) { this.context = context; }

  read(label: string = SELF_LABEL): Promise<string | undefined> {
    const existing = this.cached.get(label);
    if (existing !== undefined) return existing;
    const pending = this.normalize(label).catch((error: Error) => {
      this.cached.delete(label);
      const detail = error instanceof Error ? error.message : '';
      throw new Error(detail.length > 0 ? `“${label}”的参考照片不可用（${detail}）` :
        `“${label}”的参考照片不可用，请检查本机参考照片`);
    });
    this.cached.set(label, pending);
    return pending;
  }

  private async normalize(label: string): Promise<string> {
    if (!isKnownLabel(label)) throw new Error(`未知的参考称呼，可用：${knownLabelsText()}`);
    const resource = referenceResource(label);
    if (resource === undefined) throw new Error('参考照片缺少对应的资源文件');
    const raw = await this.context.resourceManager.getRawFileContent(resource);
    const format = detectSourceFormat(raw);
    if (raw.byteLength > SOURCE_LIMIT || format === undefined) {
      throw new Error('参考照片无效、格式不支持或过大');
    }
    if (format === 'jpeg') {
      const size = jpegDimensions(raw);
      if (size !== undefined && raw.byteLength <= JPEG_LIMIT &&
        Math.max(size.width, size.height) <= DIRECT_EDGE && !hasNonDefaultOrientation(raw)) {
        // The bundled photos already satisfy the upload budget and carry no pending
        // rotation, so forward them untouched. This keeps the platform image pipeline
        // off the selection path entirely, which is where the device failure appeared.
        const forwarded = trimAfterEoi(raw);
        hilog.info(0, 'NeoRef', '参考照片直通 label=%{public}s %{public}dx%{public}d %{public}dB trimmed=%{public}d',
          label, size.width, size.height, raw.byteLength, raw.byteLength - forwarded.byteLength);
        return `data:image/jpeg;base64,${new util.Base64Helper().encodeToStringSync(forwarded)}`;
      }
    }
    hilog.info(0, 'NeoRef', '参考照片转重编码 label=%{public}s format=%{public}s %{public}dB',
      label, format, raw.byteLength);
    return await this.reencode(raw);
  }

  // Fallback for oversized, non-JPEG or rotated sources. Kept off the common path so a
  // platform image failure cannot block selection for the bundled roster.
  private async reencode(raw: Uint8Array): Promise<string> {
    let step = 'createImageSource';
    let source: image.ImageSource | undefined;
    let pixels: image.PixelMap | undefined;
    let packer: image.ImagePacker | undefined;
    try {
      source = image.createImageSource(new Uint8Array(raw).buffer);
      step = 'getImageInfo';
      const info = await source.getImageInfo();
      const size = info.size;
      if (!validSize(size)) throw new Error('参考照片尺寸无效');
      step = 'getImageProperty';
      const orientation = await source.getImageProperty(image.PropertyKey.ORIENTATION, { defaultValue: 'Top-left' });
      if (!['Top-left', 'Top-right', 'Bottom-right', 'Bottom-left',
        'Left-top', 'Right-top', 'Right-bottom', 'Left-bottom'].includes(orientation)) {
        throw new Error('参考照片方向无效');
      }
      const scale = Math.min(1, LONGEST_EDGE / Math.max(size.width, size.height));
      step = 'createPixelMap';
      pixels = await source.createPixelMap({ editable: true,
        desiredSize: { width: Math.max(1, Math.floor(size.width * scale)), height: Math.max(1, Math.floor(size.height * scale)) } });
      // SDK Orientation labels describe the transform of the stored pixels; bake it into the JPEG.
      step = 'transform';
      if (orientation === 'Top-right' || orientation === 'Left-top' || orientation === 'Right-bottom') {
        await pixels.flip(true, false);
      } else if (orientation === 'Bottom-left') {
        await pixels.flip(false, true);
      }
      if (orientation === 'Bottom-right') await pixels.rotate(180);
      else if (orientation === 'Right-top' || orientation === 'Right-bottom') await pixels.rotate(90);
      else if (orientation === 'Left-top' || orientation === 'Left-bottom') await pixels.rotate(270);
      const normalized = (await pixels.getImageInfo()).size;
      if (!validSize(normalized) || Math.max(normalized.width, normalized.height) > LONGEST_EDGE) {
        throw new Error('参考照片缩放失败');
      }
      step = 'packToData';
      packer = image.createImagePacker();
      const jpeg = await packer.packToData(pixels, { format: 'image/jpeg', quality: 82, needsPackProperties: false });
      if (jpeg.byteLength > JPEG_LIMIT || !hasJpegMarkers(new Uint8Array(jpeg))) throw new Error('参考照片编码无效或过大');
      return `data:image/jpeg;base64,${new util.Base64Helper().encodeToStringSync(new Uint8Array(jpeg))}`;
    } catch (error) {
      hilog.error(0, 'NeoRef', '参考照片重编码失败 step=%{public}s %{public}s', step,
        error instanceof Error ? error.message : String(error));
      throw error as Error;
    } finally {
      try { await packer?.release(); } catch (_) {}
      try { await pixels?.release(); } catch (_) {}
      try { await source?.release(); } catch (_) {}
    }
  }
}

function validSize(size: image.Size): boolean {
  return Number.isInteger(size.width) && Number.isInteger(size.height) && size.width > 0 && size.height > 0;
}

const HEIC_BRANDS: string[] = ['heic', 'heix', 'hevc', 'heim', 'heis', 'mif1', 'msf1'];

// Only formats ImageSource can decode are accepted. JPEG may be forwarded unchanged;
// everything else is re-encoded, so the source format never reaches the cloud.
function detectSourceFormat(bytes: Uint8Array): string | undefined {
  const length = bytes.byteLength;
  if (length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'png';
  if (length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'webp';
  if (length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70 &&
    HEIC_BRANDS.includes(String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]))) return 'heic';
  return undefined;
}

interface JpegSize { width: number; height: number; }

// Some sources (WeChat transfers, certain cameras) append bytes after the EOI marker.
// Those bytes are harmless to decoders but fail the strict end-marker check used by
// isValidReferenceJpeg, so the forwarded copy is cut back to the real end of image.
export function trimAfterEoi(bytes: Uint8Array): Uint8Array {
  const length = bytes.byteLength;
  if (length < 4) return bytes;
  if (bytes[length - 2] === 0xff && bytes[length - 1] === 0xd9) return bytes;
  for (let index = length - 2; index >= 2; index--) {
    if (bytes[index] === 0xff && bytes[index + 1] === 0xd9) return bytes.subarray(0, index + 2);
  }
  return bytes;
}

// Reads the frame header directly so a forwarded photo needs no platform decoder.
function jpegDimensions(bytes: Uint8Array): JpegSize | undefined {
  const length = bytes.byteLength;
  let offset = 2;
  while (offset + 4 <= length) {
    if (bytes[offset] !== 0xff) { offset++; continue; }
    const marker = bytes[offset + 1];
    if (marker === 0xff) { offset++; continue; }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) return undefined;
    const segment = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (segment < 2) return undefined;
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (offset + 9 > length) return undefined;
      const height = (bytes[offset + 5] << 8) | bytes[offset + 6];
      const width = (bytes[offset + 7] << 8) | bytes[offset + 8];
      return width > 0 && height > 0 ? { width: width, height: height } : undefined;
    }
    offset += 2 + segment;
  }
  return undefined;
}

// A forwarded JPEG cannot be rotated, so any EXIF orientation other than the default
// forces the re-encode path where the transform is baked in.
function hasNonDefaultOrientation(bytes: Uint8Array): boolean {
  const length = bytes.byteLength;
  let offset = 2;
  while (offset + 4 <= length) {
    if (bytes[offset] !== 0xff) { offset++; continue; }
    const marker = bytes[offset + 1];
    if (marker === 0xff) { offset++; continue; }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) return false;
    const segment = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (segment < 2) return false;
    if (marker === 0xe1 && offset + 10 + 8 <= length &&
      bytes[offset + 4] === 0x45 && bytes[offset + 5] === 0x78 &&
      bytes[offset + 6] === 0x69 && bytes[offset + 7] === 0x66) {
      const tiff = offset + 10;
      const little = bytes[tiff] === 0x49;
      const read16 = (at: number): number => little ?
        (bytes[at] | (bytes[at + 1] << 8)) : ((bytes[at] << 8) | bytes[at + 1]);
      const read32 = (at: number): number => little ?
        (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) :
        ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]);
      const ifd = tiff + read32(tiff + 4);
      if (ifd + 2 > length) return false;
      const count = read16(ifd);
      for (let index = 0; index < count; index++) {
        const entry = ifd + 2 + index * 12;
        if (entry + 12 > length) return false;
        if (read16(entry) === 0x0112) {
          const value = read16(entry + 8);
          return value > 1 && value <= 8;
        }
      }
      return false;
    }
    offset += 2 + segment;
  }
  return false;
}

// A forwarded JPEG keeps its original markers; a packed one is checked strictly.
function hasJpegMarkers(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 &&
    bytes[bytes.byteLength - 2] === 0xff && bytes[bytes.byteLength - 1] === 0xd9;
}
