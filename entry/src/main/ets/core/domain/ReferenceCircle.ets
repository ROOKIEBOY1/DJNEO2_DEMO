// Fixed local roster. The cloud only normalises the spoken wording onto one of
// these labels; it never invents a new label or maps one label onto another.
export interface ReferenceMember {
  label: string;
  resource: string;
}

export const REFERENCE_MEMBERS: ReferenceMember[] = [
  { label: '小羽', resource: 'circle/xiaoyu.jpg' },
  { label: '小鹏', resource: 'circle/xiaopeng.jpg' },
  { label: '小琳', resource: 'circle/xiaolin.jpg' },
  { label: '小袁', resource: 'circle/xiaoyuan.jpg' }
];

// The first-person path keeps using this member, so 「我」 and 「小袁」 share one photo.
export const SELF_LABEL: string = '小袁';

export function isKnownLabel(value?: string): boolean {
  if (value === undefined) return false;
  return REFERENCE_MEMBERS.some((member: ReferenceMember): boolean => member.label === value);
}

export function referenceResource(label: string): string | undefined {
  const member = REFERENCE_MEMBERS.find((item: ReferenceMember): boolean => item.label === label);
  return member?.resource;
}

// Deterministic containment over the fixed roster. This is not intent classification:
// it only answers "did the recognised wording literally name one of the saved people?",
// which is used to refuse a label-less reply instead of selecting somebody else.
export function rosterLabelInText(text: string): string | undefined {
  const compact = text.replace(/\s/g, '');
  const hit = REFERENCE_MEMBERS.find((member: ReferenceMember): boolean => compact.includes(member.label));
  return hit?.label;
}

export function knownLabelsText(): string {
  return REFERENCE_MEMBERS.map((member: ReferenceMember): string => member.label).join('、');
}

export function knownLabelList(): string[] {
  return REFERENCE_MEMBERS.map((member: ReferenceMember): string => member.label);
}
