import { bytesEqual, fromHex } from './Bytes';
import { DumlFrame } from './DumlCodec';

export const SELFIE_SHOT_SELECTION_HEX: string = '878867a30b000000';
export const SELFIE_SHOT_START_HEX: string = '010b00';
export const SELFIE_SHOT_PAUSE_HEX: string = '000300';
export const SELFIE_SHOT_STOP_HEX: string = '';
const HALF_BODY_FRAMING_HEX: string = '44ca413902000000';
const HALF_BODY_COMPOSITION_HEX: string = '257f093601';

export function selfieShotSelection(): Uint8Array { return fromHex(SELFIE_SHOT_SELECTION_HEX); }
export function selfieShotStart(): Uint8Array { return fromHex(SELFIE_SHOT_START_HEX); }
export function selfieShotPause(): Uint8Array { return fromHex(SELFIE_SHOT_PAUSE_HEX); }
export function selfieShotStop(): Uint8Array { return fromHex(SELFIE_SHOT_STOP_HEX); }

export function selfieShotHalfBodyConfig(): Uint8Array[] {
  return [fromHex(HALF_BODY_FRAMING_HEX), fromHex(HALF_BODY_COMPOSITION_HEX)];
}

export function validateSelfieShotRequest(receiver: number, set: number, id: number, payload: Uint8Array): void {
  if (receiver === 0x17 && set === 3 && id === 0xf9 && bytesEqual(payload, selfieShotSelection())) return;
  if (receiver === 0x92 && set === 3 && id === 0xf9 &&
    selfieShotHalfBodyConfig().some((item: Uint8Array): boolean => bytesEqual(payload, item))) return;
  if (receiver === 0x92 && set === 0x23) {
    if (id === 0x13 && bytesEqual(payload, selfieShotStart())) return;
    if (id === 0x18 && bytesEqual(payload, selfieShotPause())) return;
    if (id === 0x15 && bytesEqual(payload, selfieShotStop())) return;
  }
  throw new Error('请求不在抓包验证的 SelfieShot 范围内');
}

export function isSelfieShotStatusFrame(frame: DumlFrame): boolean {
  const payload = frame.payload;
  return frame.sender === 0x92 && frame.receiver === 2 && frame.flags === 0 &&
    frame.commandSet === 0x23 && frame.commandId === 0x17 && payload.length === 14 &&
    payload[0] === 0 && [0, 1, 3, 4, 6, 7].includes(payload[1]) && (payload[3] === 0 || payload[3] === 1);
}
