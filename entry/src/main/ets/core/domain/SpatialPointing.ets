import { VlmFrame } from '../media/VlmFrame';
import { SubjectBox } from './SubjectObservation';
import { rosterLabelInText } from './ReferenceCircle';

export type SpatialPointingMode = 'explicit' | 'deictic' | 'implicit';
export const POINTING_FRAME_WINDOW_MS: number = 4000;
export const POINTING_RECOVERY_MESSAGE: string = '正在准备可选主体，请保持指向…';
export const POINTING_SEARCH_MESSAGE: string = '正在转向寻人';

export interface VoicePointingSample {
  frame: VlmFrame;
  alternateFrame?: VlmFrame;
  sessionGeneration: number;
  controlGeneration: number;
  flightGeneration: number;
  decoderEpoch: number;
}

export function spatialPointingMode(text: string): SpatialPointingMode | undefined {
  const words = text.replace(/\s/g, '');
  if (rosterLabelInText(words) !== undefined || /妈妈|母亲|爸爸|父亲|姐姐|妹妹|哥哥|弟弟|老婆|丈夫|妻子/.test(words)) return undefined;
  if (/我(?:用手|手)?指(?:着|向)?(?:的)?(?:那个(?:人)?|这个(?:人)?|那位|这位|人)/.test(words)) return 'explicit';
  const clarifiesTarget = /(?:就是|说的是|指的是|拍的是)|[，,、；;].*(?:那个人|那位|这个人|这位|的人)/.test(words);
  if (clarifiesTarget || hasSpokenPointingAppearance(words)) {
    return undefined;
  }
  const refersToPerson = /(?:给|帮|为|替)(?:他|她|那个人|这个人|那位|这位)(?:拍|录|来|做|运镜)/.test(words) ||
    /(?:拍摄|拍|跟随|跟拍|锁定|选中|环绕|绕着)(?:他|她|那个人|这个人|那位|这位)(?:$|[，。！？、,.!?]|吧|一下|一个|一张|一段|的(?:特写|视频|照片|镜头))/.test(words);
  if (refersToPerson) return 'deictic';
  const bareRequest = words.replace(/^(?:请|麻烦|帮忙|来)+/, '');
  return /^(?:拍(?:摄)?(?:一下|个|一个|一张|一段)?(?:照|照片|视频|镜头|特写(?:照片|镜头|视频)?|希区柯克|滑动变焦)|录(?:制)?(?:个|一个|一段)?视频|录像)(?:一下|吧)?[。！？.!?]*$/
    .test(bareRequest) ? 'implicit' : undefined;
}

export function hasSpokenPointingAppearance(text: string): boolean {
  return /穿|戴|衣服|上衣|裤子|帽子|眼镜|头发|背包|衣着|长发|短发|高个|矮个|左边|右边|前面|后面|旁边|中间|男生|女生|男的|女的|小孩|撑伞|拿着|捧着|拎着|手里|拿手机|[红蓝绿黑白灰紫黄粉橙棕](?:色|衣|裙)/.test(text);
}

export function preferredPointingFrame(frames: VlmFrame[], startedAtMs: number, finishedAtMs: number): VlmFrame | undefined {
  // The recognizer waits for a pause before delivering the final transcript.
  const gestureAtMs = Math.max(startedAtMs, finishedAtMs - 800);
  const earliest = Math.max(startedAtMs, finishedAtMs - POINTING_FRAME_WINDOW_MS);
  let best: VlmFrame | undefined;
  for (const frame of frames) {
    if (!Number.isSafeInteger(frame.capturedAtMs) || frame.capturedAtMs < earliest || frame.capturedAtMs > finishedAtMs) continue;
    if (best === undefined || pointingFrameDistance(frame, gestureAtMs) < pointingFrameDistance(best, gestureAtMs)) {
      best = frame;
    }
  }
  return best;
}

function pointingFrameDistance(frame: VlmFrame, gestureAtMs: number): number {
  // Prefer a contemporaneous frame with numbered boxes when both are close to the gesture.
  return Math.abs(frame.capturedAtMs - gestureAtMs) + (frame.candidates.length === 0 ? 500 : 0);
}

export function matchingPointingCandidate(anchor: SubjectBox, candidates: SubjectBox[]): SubjectBox | undefined {
  const current = candidates.find((box: SubjectBox): boolean => box.id === anchor.id);
  if (current === undefined) return undefined;
  const width = Math.min(anchor.left + anchor.width, current.left + current.width) - Math.max(anchor.left, current.left);
  const height = Math.min(anchor.top + anchor.height, current.top + current.height) - Math.max(anchor.top, current.top);
  const minArea = Math.min(anchor.width * anchor.height, current.width * current.height);
  // A reused ID at another location must be selected again in the live view.
  return width > 0 && height > 0 && width * height >= minArea * 0.25 ? current : undefined;
}
