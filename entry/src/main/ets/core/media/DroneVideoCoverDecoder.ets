import { image } from '@kit.ImageKit';
import { media } from '@kit.MediaKit';
import { CancellationToken } from '../domain/OperationResult';

const MAX_COVER_EDGE: number = 480;

export async function decodeDroneVideoCover(clip: Uint8Array,
  token?: CancellationToken): Promise<Uint8Array | undefined> {
  if (token?.isCancelled() || clip.byteLength === 0) {
    return undefined;
  }

  let extractor: media.AVMetadataExtractor | undefined;
  let frame: image.PixelMap | undefined;
  let packer: image.ImagePacker | undefined;
  let jpeg: ArrayBuffer | undefined;
  try {
    extractor = await media.createAVMetadataExtractor();
    if (token?.isCancelled()) return undefined;
    extractor.dataSrc = coverSource(clip, token);
    frame = await extractor.fetchFrameByTime(0, media.AVImageQueryOptions.AV_IMAGE_QUERY_NEXT_SYNC, {});
    if (token?.isCancelled()) return undefined;
    const info = await frame.getImageInfo();
    const longestEdge = Math.max(info.size.width, info.size.height);
    if (longestEdge > MAX_COVER_EDGE) {
      const scale = MAX_COVER_EDGE / longestEdge;
      await frame.scale(scale, scale);
    }
    if (token?.isCancelled()) return undefined;
    packer = image.createImagePacker();
    jpeg = await packer.packToData(frame, { format: 'image/jpeg', quality: 85 });
  } catch (_) {
    return undefined;
  } finally {
    try { await packer?.release(); } catch (_) {}
    try { await frame?.release(); } catch (_) {}
    try { await extractor?.release(); } catch (_) {}
  }
  return token?.isCancelled() || jpeg === undefined || jpeg.byteLength === 0 ? undefined : new Uint8Array(jpeg);
}

function coverSource(clip: Uint8Array, token?: CancellationToken): media.AVDataSrcDescriptor {
  let nextOffset = 0;
  return {
    fileSize: clip.byteLength,
    callback: (buffer: ArrayBuffer, length: number, offset?: number): number => {
      const position = offset ?? nextOffset;
      if (token?.isCancelled() || !Number.isSafeInteger(position) || position < 0 ||
        !Number.isSafeInteger(length) || length < 0 || length > buffer.byteLength) {
        return -2;
      }
      if (position >= clip.byteLength) return -1;

      const count = Math.min(length, clip.byteLength - position);
      nextOffset = position + count;
      new Uint8Array(buffer, 0, count).set(clip.subarray(position, nextOffset));
      return count;
    }
  };
}
