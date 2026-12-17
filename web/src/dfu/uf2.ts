import { calcCrc16 } from "./crc16";

export const UF2_MAGIC_START0 = 0x0a324655; // "UF2\n"
export const UF2_MAGIC_START1 = 0x9e5d5157;
export const UF2_MAGIC_END = 0x0ab16f30;
export const UF2_BLOCK_SIZE = 512;

export const UF2_FLAG_NOFLASH = 0x00000001;
export const UF2_FLAG_FAMILY_ID_PRESENT = 0x00002000;

export const NRF52840_FAMILY_ID = 0xada52840;

export interface EmbeddedFirmwareMeta {
  kb?: string;
  side?: string;
  role?: string;
  ver?: string;
  raw: string;
}

export interface ParsedUf2 {
  fileName: string;
  uf2Bytes: number;
  blockCount: number;
  baseAddr: number;
  endAddr: number;
  familyId: number | null;
  isNrf52840: boolean;
  bin: Uint8Array;
  crc16: number;
  embeddedMeta: EmbeddedFirmwareMeta | null;
  detectedKind: "central" | "peripheral" | "settings_reset" | "unknown";
  detectedHints: string[];
}

interface RawBlock {
  targetAddr: number;
  data: Uint8Array;
}

function scanLatin1(bin: Uint8Array): string {
  // Chunked conversion avoids call-stack limits for large binaries (~400KB).
  const parts: string[] = [];
  const step = 16384;
  for (let i = 0; i < bin.length; i += step) {
    const slice = bin.subarray(i, Math.min(i + step, bin.length));
    let s = "";
    for (let j = 0; j < slice.length; j++) {
      s += String.fromCharCode(slice[j]);
    }
    parts.push(s);
  }
  return parts.join("");
}

function parseEmbeddedMeta(text: string): EmbeddedFirmwareMeta | null {
  const m = text.match(/ZMK_WEB_INSTALLER_META:([A-Za-z0-9_.;=-]+)/);
  if (!m) return null;
  const meta: EmbeddedFirmwareMeta = { raw: m[0] };
  for (const kv of m[1].split(";")) {
    const [k, v] = kv.split("=");
    if (!k || !v) continue;
    if (k === "kb") meta.kb = v;
    else if (k === "side") meta.side = v;
    else if (k === "role") meta.role = v;
    else if (k === "ver") meta.ver = v;
  }
  return meta;
}

function detectFirmwareHints(text: string, meta: EmbeddedFirmwareMeta | null): {
  kind: ParsedUf2["detectedKind"];
  hints: string[];
} {
  const hints: string[] = [];
  if (meta) {
    hints.push(`META: ${meta.raw}`);
  }
  const hasSettingsReset = text.includes("SETTINGS RESET") || text.includes("settings_reset");
  const hasLalapad = text.includes("LalapadGen2");
  const hasStudio = text.includes("cormoran__") || text.includes("ZMK Studio");
  const hasIqs9151 = text.includes("shininet__iqs9151") || text.includes("iqs9151");

  if (hasLalapad) hints.push("LalapadGen2");
  if (hasStudio) hints.push("DYA/ZMK Studio RPC");
  if (hasIqs9151) hints.push("IQS9151 Trackpad");
  if (hasSettingsReset) hints.push("settings_reset");

  if (meta?.role === "central") return { kind: "central", hints };
  if (meta?.role === "peripheral") return { kind: "peripheral", hints };
  if (hasSettingsReset && !hasIqs9151 && !hasLalapad) return { kind: "settings_reset", hints };
  if (hasLalapad || hasStudio) return { kind: "central", hints };
  if (hasIqs9151) return { kind: "peripheral", hints };
  return { kind: "unknown", hints };
}

/**
 * Parses a UF2 binary into a contiguous application binary suitable for
 * Nordic Legacy Serial DFU flashing on Adafruit nRF52 Bootloader (XIAO BLE).
 */
export function parseUf2(bytes: Uint8Array, fileName = "firmware.uf2"): ParsedUf2 {
  if (bytes.length === 0 || bytes.length % UF2_BLOCK_SIZE !== 0) {
    throw new Error(
      `Invalid UF2 file size (${bytes.length} bytes; must be a non-zero multiple of ${UF2_BLOCK_SIZE}).`,
    );
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const blocks: RawBlock[] = [];
  let familyId: number | null = null;

  for (let off = 0; off < bytes.length; off += UF2_BLOCK_SIZE) {
    const magic0 = view.getUint32(off + 0, true);
    const magic1 = view.getUint32(off + 4, true);
    const flags = view.getUint32(off + 8, true);
    const targetAddr = view.getUint32(off + 12, true);
    const payloadSize = view.getUint32(off + 16, true);
    const blockFamily = view.getUint32(off + 28, true);
    const magicEnd = view.getUint32(off + 508, true);

    if (magic0 !== UF2_MAGIC_START0 || magic1 !== UF2_MAGIC_START1 || magicEnd !== UF2_MAGIC_END) {
      throw new Error(`Invalid UF2 magic at block offset 0x${off.toString(16)}.`);
    }

    if ((flags & UF2_FLAG_NOFLASH) !== 0) {
      continue;
    }

    if (payloadSize === 0 || payloadSize > 476) {
      throw new Error(`Invalid UF2 payload size (${payloadSize}) at block offset 0x${off.toString(16)}.`);
    }

    if ((flags & UF2_FLAG_FAMILY_ID_PRESENT) !== 0) {
      if (familyId === null) {
        familyId = blockFamily;
      } else if (familyId !== blockFamily) {
        throw new Error(
          `Mixed UF2 family IDs detected: 0x${familyId.toString(16)} vs 0x${blockFamily.toString(16)}.`,
        );
      }
    }

    blocks.push({
      targetAddr,
      data: bytes.subarray(off + 32, off + 32 + payloadSize),
    });
  }

  if (blocks.length === 0) {
    throw new Error("UF2 file contains no flashable blocks.");
  }

  blocks.sort((a, b) => a.targetAddr - b.targetAddr);
  const baseAddr = blocks[0].targetAddr;
  let endAddr = baseAddr;
  for (const blk of blocks) {
    const blkEnd = blk.targetAddr + blk.data.length;
    if (blkEnd > endAddr) endAddr = blkEnd;
  }

  const span = endAddr - baseAddr;
  if (span > 1024 * 1024) {
    throw new Error(`UF2 address span is unexpectedly large (${span} bytes; 0x${baseAddr.toString(16)}..0x${endAddr.toString(16)}).`);
  }

  const bin = new Uint8Array(span);
  bin.fill(0xff);
  for (const blk of blocks) {
    bin.set(blk.data, blk.targetAddr - baseAddr);
  }

  const crc16 = calcCrc16(bin, 0xffff);
  const text = scanLatin1(bin);
  const embeddedMeta = parseEmbeddedMeta(text);
  const { kind, hints } = detectFirmwareHints(text, embeddedMeta);

  return {
    fileName,
    uf2Bytes: bytes.length,
    blockCount: blocks.length,
    baseAddr,
    endAddr,
    familyId,
    isNrf52840: familyId === null || familyId === NRF52840_FAMILY_ID,
    bin,
    crc16,
    embeddedMeta,
    detectedKind: kind,
    detectedHints: hints,
  };
}
