import { buildTunneledRequest, OBSERVED_TRAILER_PREFIX } from './CommandCodec';

// Captured 02 -> 04 / 04/0C custom speed control. The raw speed unit and
// trailing option bits are uncalibrated; preserve the observed layout.
export function buildGimbalSpeedPayload(speedRaw: number): Uint8Array {
  if (!Number.isInteger(speedRaw) || speedRaw < -32768 || speedRaw > 32767) {
    throw new Error('Gimbal speed must be a signed 16-bit integer');
  }
  const payload = new Uint8Array(8);
  new DataView(payload.buffer).setInt16(4, speedRaw, true);
  payload[6] = 0x80;
  return payload;
}

export function buildGimbalSpeedTunnel(speedRaw: number, innerSequence: number,
  outerSequence: number): Uint8Array {
  return buildTunneledRequest(4, 4, 0x0c, buildGimbalSpeedPayload(speedRaw), innerSequence,
    outerSequence, OBSERVED_TRAILER_PREFIX, 0);
}
