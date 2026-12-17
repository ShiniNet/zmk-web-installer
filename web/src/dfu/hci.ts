import { calcCrc16 } from "./crc16";
import { slipEncode } from "./slip";

export const HCI_PACKET_TYPE_DFU = 14; // 0x0E
export const DATA_INTEGRITY_CHECK_PRESENT = 1;
export const RELIABLE_PACKET = 1;

export const DFU_INIT_PACKET = 1;
export const DFU_START_PACKET = 3;
export const DFU_DATA_PACKET = 4;
export const DFU_STOP_DATA_PACKET = 5;

export const DFU_UPDATE_MODE_NONE = 0;
export const DFU_UPDATE_MODE_SD = 1;
export const DFU_UPDATE_MODE_BL = 2;
export const DFU_UPDATE_MODE_APP = 4;

export const DFU_PACKET_MAX_SIZE = 512;

export function uint16LE(v: number): Uint8Array {
  return new Uint8Array([v & 0xff, (v >>> 8) & 0xff]);
}

export function uint32LE(v: number): Uint8Array {
  return new Uint8Array([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]);
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

/**
 * Packs the 4-byte Nordic/HCI Three-Wire UART header matching
 * nordicsemi.dfu.util.slip_parts_to_four_bytes().
 */
export function buildHciHeader(
  seq: number,
  dip: number,
  rp: number,
  pktType: number,
  pktLen: number,
): Uint8Array {
  const b0 = (seq & 0x07) | ((dip & 0x01) << 6) | ((rp & 0x01) << 7);
  const b1 = (pktType & 0x0f) | ((pktLen & 0x0f) << 4);
  const b2 = (pktLen >>> 4) & 0xff;
  const b3 = (~(b0 + b1 + b2) + 1) & 0xff;
  return new Uint8Array([b0, b1, b2, b3]);
}

/**
 * Builds a complete SLIP-encoded HCI packet with 4-byte header, payload, and
 * little-endian Nordic CRC-16 over (header + payload).
 */
export function encodeHciPacket(seq: number, payload: Uint8Array): Uint8Array {
  const header = buildHciHeader(
    seq,
    DATA_INTEGRITY_CHECK_PRESENT,
    RELIABLE_PACKET,
    HCI_PACKET_TYPE_DFU,
    payload.length,
  );
  const body = concatBytes(header, payload);
  const crc = calcCrc16(body, 0xffff);
  const withCrc = concatBytes(body, uint16LE(crc));
  return slipEncode(withCrc);
}

/**
 * Parses an incoming SLIP-decoded HCI ACK frame and returns the 3-bit ack number,
 * or null if the frame is invalid or fails header checksum verification.
 */
export function parseHciAck(frame: Uint8Array): number | null {
  if (frame.length < 4) return null;
  const checksum = (frame[0] + frame[1] + frame[2] + frame[3]) & 0xff;
  if (checksum !== 0) return null;
  return (frame[0] >>> 3) & 0x07;
}

export interface LegacyInitPacketOptions {
  devType?: number;
  devRev?: number;
  appVersion?: number;
  sdReq?: number[];
  crc16: number;
}

/**
 * Builds the 14-byte (for 1 sd_req) Nordic Legacy DFU Init Packet used by
 * adafruit-nrfutil / Adafruit_nRF52_Bootloader.
 *
 * Layout (all little-endian):
 *   u16 dev_type      (default 0x0052 for nRF52 / 0xFFFF wildcard)
 *   u16 dev_rev       (default 0xFFFF)
 *   u32 app_version   (default 0xFFFFFFFF)
 *   u16 sd_req_len    (default 1)
 *   u16 sd_req[...]   (default [0xFFFE] wildcard for any SoftDevice)
 *   u16 crc16         (Nordic CRC-16 of application binary)
 */
export function buildLegacyInitPacket(opts: LegacyInitPacketOptions): Uint8Array {
  const devType = opts.devType ?? 0x0052;
  const devRev = opts.devRev ?? 0xffff;
  const appVersion = opts.appVersion ?? 0xffffffff;
  const sdReq = opts.sdReq && opts.sdReq.length > 0 ? opts.sdReq : [0xfffe];

  const parts: Uint8Array[] = [
    uint16LE(devType),
    uint16LE(devRev),
    uint32LE(appVersion),
    uint16LE(sdReq.length),
  ];
  for (const sd of sdReq) {
    parts.push(uint16LE(sd));
  }
  parts.push(uint16LE(opts.crc16));
  return concatBytes(...parts);
}

export function buildStartDfuPayload(appSize: number, sdSize = 0, blSize = 0): Uint8Array {
  return concatBytes(
    uint32LE(DFU_START_PACKET),
    uint32LE(DFU_UPDATE_MODE_APP),
    uint32LE(sdSize),
    uint32LE(blSize),
    uint32LE(appSize),
  );
}

export function buildInitDfuPayload(initPacket: Uint8Array): Uint8Array {
  // Adafruit/Nordic legacy serial DFU requires 2 trailing padding bytes (0x0000).
  return concatBytes(uint32LE(DFU_INIT_PACKET), initPacket, uint16LE(0x0000));
}

export function buildDataDfuPayload(chunk: Uint8Array): Uint8Array {
  return concatBytes(uint32LE(DFU_DATA_PACKET), chunk);
}

export function buildStopDataDfuPayload(): Uint8Array {
  return uint32LE(DFU_STOP_DATA_PACKET);
}
