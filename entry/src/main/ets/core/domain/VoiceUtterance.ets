// Correct complete known ASR aliases only. The model still decides intent, including negation and questions.
// Roster homophones (小猿 / 小袁) are deliberately NOT corrected here: the cloud model owns that
// mapping, so the App never guesses which saved person the user meant.
export function normalizeDroneUtterance(text: string): string {
  // The wake word is part of the recognised text and carries no instruction.
  const spoken = text.replace(/^\s*(?:小艺){1,2}[，,。.！!？?、\s]*/, '');
  if (!/拍|运镜|镜头|视频|录像/.test(spoken)) return spoken;
  return spoken.replace(/(?:戏曲|希区|西区)\s*[QqＱｑ]\s*[QqＱｑ]/g, '希区柯克')
    .replace(/西区柯克|西区科克|希区科克/g, '希区柯克');
}
