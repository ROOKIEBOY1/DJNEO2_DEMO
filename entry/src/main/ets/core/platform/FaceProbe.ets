import { image } from '@kit.ImageKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import faceComparator from '@hms.ai.face.faceComparator';
import faceDetector from '@hms.ai.face.faceDetector';
import { SubjectBox } from '../domain/SubjectObservation';

// Detection quality collapses below this, but the system also rejects tiny inputs,
// so a small crop is upscaled only to keep the call legal and is flagged when it is.
const MIN_EDGE: number = 224;

export interface ProbeRegion { x: number; y: number; width: number; height: number; }

export interface ProbeCandidateResult {
  id: number;
  boxWidth: number;
  boxHeight: number;
  upscaled: boolean;
  faceCount: number;
  faceWidth: number;
  faceHeight: number;
  faceFillRatio: number;
  yaw: number;
  pitch: number;
  roll: number;
  similarity: number;
  isSamePerson: boolean;
  detectMs: number;
  compareMs: number;
  error?: string;
}

export interface ProbeReport {
  ok: boolean;
  message: string;
  referenceLabel: string;
  referenceFaceCount: number;
  referenceFaceWidth: number;
  referenceFaceHeight: number;
  candidates: ProbeCandidateResult[];
  totalMs: number;
}

export interface ProbeFrame {
  rgba: ArrayBuffer;
  width: number;
  height: number;
}

export function probeRegion(box: SubjectBox, width: number, height: number): ProbeRegion {
  const left = Math.max(0, Math.min(width - 1, Math.round(box.left * width)));
  const top = Math.max(0, Math.min(height - 1, Math.round(box.top * height)));
  const right = Math.min(width, Math.max(left + 1, Math.round((box.left + box.width) * width)));
  const bottom = Math.min(height, Math.max(top + 1, Math.round((box.top + box.height) * height)));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

// Pure byte copy so the full-frame buffer is never mutated by a crop.
export function cropRgba(source: ArrayBuffer, width: number, height: number, region: ProbeRegion): ProbeFrame {
  const input = new Uint8Array(source);
  const stride = region.width * 4;
  const output = new Uint8Array(stride * region.height);
  for (let row = 0; row < region.height; row++) {
    const from = ((region.y + row) * width + region.x) * 4;
    output.set(input.subarray(from, from + stride), row * stride);
  }
  const frame: ProbeFrame = { rgba: output.buffer as ArrayBuffer,
    width: region.width, height: region.height };
  return frame;
}

// The largest detected face is the best proxy for "the person in this box".
export function dominantFace(faces: faceDetector.Face[]): faceDetector.Face | undefined {
  let best: faceDetector.Face | undefined;
  let bestArea = 0;
  for (const face of faces) {
    const area = face.rect.width * face.rect.height;
    if (area > bestArea) { bestArea = area; best = face; }
  }
  return best;
}

export function formatProbeReport(report: ProbeReport): string {
  if (!report.ok) return `人脸比对失败：${report.message}`;
  const lines: string[] = [
    `参考『${report.referenceLabel}』人脸 ${report.referenceFaceWidth}x${report.referenceFaceHeight}px` +
      `（检出 ${report.referenceFaceCount} 张）`
  ];
  for (const item of report.candidates) {
    if (item.error !== undefined) {
      lines.push(`候选#${item.id} 失败：${item.error}`);
      continue;
    }
    lines.push(`候选#${item.id} 人体 ${item.boxWidth}x${item.boxHeight}px` +
      `${item.upscaled ? '(已放大)' : ''} 人脸 ${item.faceWidth}x${item.faceHeight}px` +
      ` 相似度 ${item.similarity.toFixed(3)} ${item.isSamePerson ? '判定同一人' : '判定不同人'}` +
      ` 偏航 ${item.yaw.toFixed(0)}° 耗时 ${item.detectMs + item.compareMs}ms`);
  }
  lines.push(`合计 ${report.totalMs}ms`);
  return lines.join('\n');
}

// Measured on 2026-11-17: the roster owner scored 0.730-0.873, everyone else 0.506-0.544.
// 0.70 keeps a margin above the best impostor while staying under the owner's floor.
export const REFERENCE_MATCH_THRESHOLD: number = 0.70;
// Two candidates closer than this are treated as indistinguishable rather than guessed.
export const REFERENCE_MATCH_MARGIN: number = 0.08;

export interface ReferencePick {
  status: 'found' | 'ambiguous' | 'not_found';
  subjectId?: number;
  similarity: number;
  runnerUp: number;
  message: string;
}

export function pickReferenceMatch(scores: ProbeCandidateResult[],
  threshold: number = REFERENCE_MATCH_THRESHOLD,
  margin: number = REFERENCE_MATCH_MARGIN): ReferencePick {
  const ranked = scores.filter((item: ProbeCandidateResult): boolean => item.error === undefined)
    .sort((a: ProbeCandidateResult, b: ProbeCandidateResult): number => b.similarity - a.similarity);
  if (ranked.length === 0) {
    return { status: 'not_found', similarity: 0, runnerUp: 0, message: '端侧未取得可比对的人脸' };
  }
  const best = ranked[0];
  const runner = ranked.length > 1 ? ranked[1] : undefined;
  const runnerUp = runner?.similarity ?? 0;
  if (best.similarity < threshold) {
    return { status: 'not_found', similarity: best.similarity, runnerUp: runnerUp, message: '' };
  }
  if (runner !== undefined && best.similarity - runner.similarity < margin) {
    return { status: 'ambiguous', similarity: best.similarity, runnerUp: runnerUp,
      message: '画面中有多个相近的人脸，请靠近或换个角度' };
  }
  return { status: 'found', subjectId: best.id, similarity: best.similarity, runnerUp: runnerUp, message: '' };
}

export class FaceProbeRunner {
  private reference?: image.PixelMap;
  private referenceLabel: string = '';
  private referenceFaceCount: number = 0;
  private referenceFaceWidth: number = 0;
  private referenceFaceHeight: number = 0;

  // Decoding the stored JPEG is done once, on an explicit user action, and cached.
  // The selection path never decodes, so a decode failure can only affect this probe.
  async loadReference(label: string, jpeg: Uint8Array): Promise<void> {
    if (this.reference !== undefined && this.referenceLabel === label) return;
    this.releaseReference();
    const source = image.createImageSource(new Uint8Array(jpeg).buffer);
    try {
      const pixelMap = await source.createPixelMap({ editable: false,
        desiredPixelFormat: image.PixelMapFormat.RGBA_8888 });
      this.reference = pixelMap;
      this.referenceLabel = label;
      try {
        await faceDetector.init();
        const faces = await faceDetector.detect({ pixelMap: pixelMap });
        this.referenceFaceCount = faces.length;
        const dominant = dominantFace(faces);
        this.referenceFaceWidth = dominant?.rect.width ?? 0;
        this.referenceFaceHeight = dominant?.rect.height ?? 0;
      } finally {
        try { await faceDetector.release(); } catch (_) {}
      }
      hilog.info(0, 'NeoFace', '参考照片已解码 label=%{public}s 人脸=%{public}dx%{public}d 张数=%{public}d',
        label, this.referenceFaceWidth, this.referenceFaceHeight, this.referenceFaceCount);
    } finally {
      try { await source.release(); } catch (_) {}
    }
  }

  async run(frame: ProbeFrame, candidates: SubjectBox[]): Promise<ProbeReport> {
    const startedAt = Date.now();
    const report: ProbeReport = { ok: false, message: '', referenceLabel: this.referenceLabel,
      referenceFaceCount: this.referenceFaceCount, referenceFaceWidth: this.referenceFaceWidth,
      referenceFaceHeight: this.referenceFaceHeight, candidates: [], totalMs: 0 };
    if (this.reference === undefined) {
      report.message = '尚未加载参考照片';
      return report;
    }
    if (candidates.length === 0) {
      report.message = '当前画面没有候选人体';
      return report;
    }
    let detectorReady = false;
    let comparatorReady = false;
    try {
      detectorReady = await faceDetector.init();
      if (!detectorReady) throw new Error('人脸检测服务初始化失败');
      comparatorReady = await faceComparator.init();
      if (!comparatorReady) throw new Error('人脸比对服务初始化失败');
      // The comparator is a single instance; candidates are compared strictly in sequence.
      for (const box of candidates) {
        report.candidates.push(await this.probeOne(box, frame));
      }
      report.ok = true;
      report.message = '人脸比对完成';
    } catch (error) {
      report.message = error instanceof Error ? error.message : String(error);
      hilog.error(0, 'NeoFace', '人脸比对中断 %{public}s', report.message);
    } finally {
      if (detectorReady) { try { await faceDetector.release(); } catch (_) {} }
      if (comparatorReady) { try { await faceComparator.release(); } catch (_) {} }
    }
    report.totalMs = Date.now() - startedAt;
    return report;
  }

  private async probeOne(box: SubjectBox, frame: ProbeFrame): Promise<ProbeCandidateResult> {
    const result: ProbeCandidateResult = { id: box.id, boxWidth: 0, boxHeight: 0, upscaled: false,
      faceCount: 0, faceWidth: 0, faceHeight: 0, faceFillRatio: 0, yaw: 0, pitch: 0, roll: 0,
      similarity: 0, isSamePerson: false, detectMs: 0, compareMs: 0 };
    const region = probeRegion(box, frame.width, frame.height);
    result.boxWidth = region.width;
    result.boxHeight = region.height;
    let cropped: ProbeFrame;
    try {
      cropped = cropRgba(frame.rgba, frame.width, frame.height, region);
    } catch (error) {
      logProbeFailure(box.id, 'crop', frame, region, undefined, 1, error);
      throw error instanceof Error ? error : new Error(String(error));
    }
    let pixelMap: image.PixelMap | undefined;
    let stage: string = 'map';
    let scaleRequested: number = 1;
    try {
      pixelMap = await image.createPixelMap(cropped.rgba, {
        size: { width: cropped.width, height: cropped.height },
        srcPixelFormat: image.PixelMapFormat.RGBA_8888, pixelFormat: image.PixelMapFormat.RGBA_8888 });
      if (cropped.height < MIN_EDGE) {
        const factor = MIN_EDGE / cropped.height;
        stage = 'scale'; scaleRequested = factor;
        await pixelMap.scale(factor, factor);
        result.upscaled = true;
      }
      stage = 'detect';
      const detectStarted = Date.now();
      const faces = await faceDetector.detect({ pixelMap: pixelMap });
      result.detectMs = Date.now() - detectStarted;
      result.faceCount = faces.length;
      const dominant = dominantFace(faces);
      if (dominant !== undefined) {
        result.faceWidth = Math.round(dominant.rect.width);
        result.faceHeight = Math.round(dominant.rect.height);
        result.faceFillRatio = cropRatio(dominant.rect.width, region.width);
        result.yaw = dominant.pose.yaw;
        result.pitch = dominant.pose.pitch;
        result.roll = dominant.pose.roll;
      }
      stage = 'compare';
      const compareStarted = Date.now();
      const compared = await faceComparator.compareFaces(
        { pixelMap: this.reference as image.PixelMap }, { pixelMap: pixelMap });
      result.compareMs = Date.now() - compareStarted;
      result.similarity = compared.similarity;
      result.isSamePerson = compared.isSamePerson;
      hilog.info(0, 'NeoFace',
        '候选#%{public}d 人体=%{public}dx%{public}d 放大=%{public}s 人脸=%{public}dx%{public}d ' +
        '相似度=%{public}s 同一人=%{public}s 偏航=%{public}s',
        box.id, result.boxWidth, result.boxHeight, String(result.upscaled), result.faceWidth,
        result.faceHeight, result.similarity.toFixed(3), String(result.isSamePerson), result.yaw.toFixed(0));
    } catch (error) {
      result.error = error instanceof Error ? `${error.message}${businessCode(error)}` : String(error);
      hilog.error(0, 'NeoFace', '候选#%{public}d 失败 %{public}s', box.id, result.error);
      logProbeFailure(box.id, stage, frame, region, cropped, scaleRequested, error);
    } finally {
      try { await pixelMap?.release(); } catch (_) {}
    }
    return result;
  }

  private releaseReference(): void {
    const current = this.reference;
    this.reference = undefined; this.referenceLabel = '';
    if (current !== undefined) { current.release().catch(() => {}); }
  }

  release(): void { this.releaseReference(); }
}

function cropRatio(faceWidth: number, boxWidth: number): number {
  return boxWidth > 0 ? Math.round(faceWidth / boxWidth * 1000) / 1000 : 0;
}

// Metadata only: no pixel bytes, reference label or detected-face information is logged here.
function logProbeFailure(id: number, stage: string, frame: ProbeFrame, region: ProbeRegion,
  cropped: ProbeFrame | undefined, scaleRequested: number, error: Object): void {
  try {
    const detail = `stage=${stage} frame=${frame.width}x${frame.height} format=RGBA_8888` +
      ` frameBytes=${frame.rgba.byteLength} crop=${region.width}x${region.height}` +
      ` cropBytes=${cropped?.rgba.byteLength ?? 'unavailable'} mapRequested=${region.width}x${region.height}` +
      ` scaleRequested=${scaleRequested} ${probeErrorDetails(error)}`;
    hilog.error(0, 'NeoFace', '候选#%{public}d 故障诊断 %{public}s', id, detail);
  } catch (_) {
    // Diagnostic formatting must never replace the original SDK/crop failure.
  }
}

function probeErrorDetails(error: Object): string {
  if (error === null || error === undefined) return `error=${String(error)}`;
  const fields = error as Record<string, Object>;
  const parts: string[] = [];
  for (const key of ['name', 'code', 'message']) {
    const value = fields[key];
    if (typeof value === 'string' || typeof value === 'number') {
      parts.push(`${key}=${String(value).replace(/[\r\n]/g, ' ').slice(0, 512)}`);
    }
  }
  return parts.length > 0 ? parts.join(' ') : `error=${String(error).replace(/[\r\n]/g, ' ').slice(0, 512)}`;
}

function businessCode(error: Object): string {
  const code = (error as Record<string, Object>)['code'];
  return typeof code === 'number' ? `（错误码 ${code}）` : '';
}
