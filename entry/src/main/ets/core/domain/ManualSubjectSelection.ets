import { SubjectBox, SubjectSnapshot } from './SubjectObservation';
import { SubjectTaskSnapshot } from './SubjectTaskWorkflow';
import { VideoPreviewSnapshot } from '../media/VideoPreview';

export interface ManualSubjectContext {
  detectionAtMs: number;
  sessionGeneration: number;
  flightGeneration: number;
  decoderEpoch: number;
}

export interface ManualSubjectPick extends ManualSubjectContext {
  subjectId: number;
}

export interface ManualSubjectHit {
  status: 'hit' | 'none' | 'ambiguous';
  subjectId?: number;
}

function validCandidate(box: SubjectBox): boolean {
  return Number.isInteger(box.id) && box.id >= 0 && box.id <= 255 &&
    Number.isFinite(box.left) && Number.isFinite(box.top) &&
    Number.isFinite(box.width) && Number.isFinite(box.height) &&
    box.left >= 0 && box.top >= 0 && box.width > 0 && box.height > 0 &&
    box.left + box.width <= 1 && box.top + box.height <= 1;
}

export function manualSubjectCandidates(task: SubjectTaskSnapshot, subject: SubjectSnapshot | undefined,
  preview: VideoPreviewSnapshot, nowMs: number): SubjectBox[] {
  return task.stage === 'confirm' && task.active ? freshSubjectCandidates(subject, preview, nowMs) : [];
}

export function freshSubjectCandidates(subject: SubjectSnapshot | undefined,
  preview: VideoPreviewSnapshot, nowMs: number): SubjectBox[] {
  if (subject?.detectionAt === undefined) return [];
  const stats = preview.stats;
  const age = nowMs - subject.detectionAt;
  if (!Number.isFinite(nowMs) || !Number.isSafeInteger(subject.detectionAt) || subject.detectionAt < 0 ||
    age < 0 || age > 500 || preview.state !== 'live' || !stats?.running || stats.waitingForKey ||
    stats.recoveryPaused === true || !Number.isFinite(stats.lastRenderedAgeMs) ||
    stats.lastRenderedAgeMs < 0 || stats.lastRenderedAgeMs > 1000 ||
    !Number.isSafeInteger(stats.decoderEpoch) || (stats.decoderEpoch ?? -1) < 0) return [];
  // Keep telemetry geometry intact. The selected gradient is inset for display only.
  return subject.candidates.filter((box: SubjectBox): boolean => validCandidate(box) &&
    subject.candidates.filter((candidate: SubjectBox): boolean => candidate.id === box.id).length === 1);
}

export function hitTestManualSubjectCandidates(candidates: SubjectBox[], x: number, y: number): ManualSubjectHit {
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
    return { status: 'none' };
  }
  const hits = candidates.filter((box: SubjectBox): boolean => validCandidate(box) &&
    x >= box.left && x <= box.left + box.width && y >= box.top && y <= box.top + box.height);
  if (hits.length === 0) return { status: 'none' };
  if (hits.length !== 1) return { status: 'ambiguous' };
  return { status: 'hit', subjectId: hits[0].id };
}
