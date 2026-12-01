import { AgentObservation } from './AgentAction';
import { SELF_LABEL } from './ReferenceCircle';

// This only routes a reference; the model still classifies the requested action.
export function isSelfSubjectRequest(description: string): boolean {
  const text = description.replace(/\s/g, '');
  if (/(?:不要|别|不用|不必|不想)(?:再)?(?:拍|跟随|跟着|围着|锁定|切换到)我|我(?:和|与|以及|还有)/.test(text)) return false;
  const beneficiary = text.match(/(?:给|为)我拍(?:摄)?(.*)/);
  if (beneficiary !== null) {
    // Unknown target wording stays with ordinary selection, including names or mixed targets.
    return /^(?:(?:一|二|三|两|[0-9]+)?[个张段组条次倍]|一下|照(?:片)?|相片|视频|镜头|运镜|组合|特写|半身|全身|远景|近景|希区柯克|滑动变焦|人像|吧|[，。！？,.!?])*$/.test(beneficiary[1]);
  }
  return /(?:拍|跟随|跟着|围着|锁定|切换到)我(?!的|们|朋友|同事|家人|附近|(?:身|旁|前|后|左|右|对)(?:边|侧|面|前|后|旁))/.test(text);
}

// A frozen roster label wins. The first-person regex below is only a safety net for the
// case where the cloud classified the action but omitted the label; the cloud now owns
// that mapping (小袁 is the user), so this path should stay dormant in normal use.
export function referenceLabelFor(observation: AgentObservation, description: string): string | undefined {
  if (observation.purpose !== 'subject_selection' || observation.frame === undefined) return undefined;
  if (observation.referenceLabel !== undefined) return observation.referenceLabel;
  return isSelfSubjectRequest(description) ? SELF_LABEL : undefined;
}

export function needsSelfReference(observation: AgentObservation, description: string): boolean {
  return referenceLabelFor(observation, description) !== undefined;
}
