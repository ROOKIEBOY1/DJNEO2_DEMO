import { normalizeDroneUtterance } from './VoiceUtterance';
import { SubjectBox, SubjectSnapshot } from './SubjectObservation';

export interface VisualCaptureIntent {
  condition: string;
  captureDescription: string;
  observationInstruction: string;
  actor: 'subject' | 'scene';
}

// Route conditional speech to classification without interpreting the event.
export function mayHaveVisualCaptureCondition(text: string): boolean {
  const spoken = normalizeDroneUtterance(text).replace(/\s/g, '')
    .replace(/^(?:现在|此时|这时)[，,。；;：:、]*/, '');
  const conditionHead = /(?:^|[，,。；;：:、])(?:请你?|麻烦你?)?(?:每当|每次|只有|只要|当(?!时|年|初)|等到?|如果|假如|假设|要是|一旦|你?(?:看到|看见|发现|检测到))/;
  if (conditionHead.test(spoken)) return true;
  if (/(?:^|[，,。；;：:、]|我|他|她|人)一(?!秒|米|度|倍|段|组|张|个|圈)[^，,。；;]{0,60}就/.test(spoken)) return true;
  const consequence = spoken.match(/^([^，,。；;：:、就]{2,60})[，,]*就(?:(?:给|帮|为)[^，,。；;：:、]{0,12})?(?:开始)?(?:拍|录)/);
  if (consequence !== null &&
    !/^(?:我|你)?(?:现在|此时|这时|立刻|马上|立即|直接|赶紧|快点)+$/.test(consequence[1])) return true;
  const movement = '(?:前进|后退|左移|右移|上升|下降|左转|右转|原地旋转|原地转圈)(?:[0-9一二三四五六七八九十半.]+(?:毫秒|秒))?';
  const sequence = new RegExp('^(?:先)?' + movement + '(?:(?:[，,、]*)(?:后再|之后再|以后再|然后|再|最后|接着)' + movement + ')+[。！!]*$');
  if (sequence.test(spoken)) return false;
  return /(?:的时候|的时侯|那一刻|之后|以后|后再)/.test(spoken) ||
    /(?:时|后)[，,。；;：:、]*(?:就|再|才|便|然后)?(?:请你?|麻烦你?)?(?:(?:给|帮|为)[^，,。；;：:、]{0,12})?(?:开始|开)?(?:拍|录|起飞|降落|返航|悬停|移|前进|后退|上升|下降|旋转|转向|绕|跟随|锁定|停止)/.test(spoken);
}

export const VISUAL_CAPTURE_HIT_TEXT: string = '事件已发生，开始运镜';

function safeBox(box: SubjectBox): boolean {
  return box !== undefined && box !== null && typeof box === 'object' && Number.isInteger(box.id) && box.id >= 0 && box.id <= 255 &&
    Number.isFinite(box.left) && Number.isFinite(box.top) && Number.isFinite(box.width) && Number.isFinite(box.height) &&
    box.left >= 0 && box.top >= 0 && box.width > 0 && box.height > 0 &&
    box.left + box.width <= 1 && box.top + box.height <= 1;
}

export function isUnambiguousVisualCaptureSubject(subject: SubjectSnapshot | undefined,
  subjectId: number, now: number): boolean {
  if (!Number.isInteger(subjectId) || subjectId < 0 || subjectId > 255 || !Number.isFinite(now) ||
    subject === undefined || !subject.tracking || subject.trackingAt === undefined || !Number.isFinite(subject.trackingAt) ||
    now < subject.trackingAt || now - subject.trackingAt > 500 ||
    (subject.selectedIdCandidate !== undefined && subject.selectedIdCandidate !== subjectId) ||
    !Array.isArray(subject.overlay) || subject.overlay.length !== 1 ||
    !safeBox(subject.overlay[0]) || subject.overlay[0].id !== subjectId || !Array.isArray(subject.candidates)) return false;

  // In tracking mode the aircraft can retire the candidate feed and send only the locked box.
  if (subject.detectionAt === undefined) return subject.candidates.length === 0 && subject.selectedIdCandidate === undefined;
  if (!Number.isFinite(subject.detectionAt) || now < subject.detectionAt || now - subject.detectionAt > 500) return false;
  return subject.candidates.length === 1 && safeBox(subject.candidates[0]) && subject.candidates[0].id === subjectId;
}
