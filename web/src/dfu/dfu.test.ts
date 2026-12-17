import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";
import { calcCrc16 } from "./crc16";
import {
  buildHciHeader,
  buildInitDfuPayload,
  buildLegacyInitPacket,
  buildStartDfuPayload,
  DFU_DATA_PACKET,
  DFU_INIT_PACKET,
  DFU_START_PACKET,
  DFU_STOP_DATA_PACKET,
  encodeHciPacket,
  parseHciAck,
} from "./hci";
import {
  flashUf2ViaSerialDfu,
  isXiaoBootloaderPort,
  isZmkAppPort,
  parseIdentityLine,
} from "./nrfSerialDfu";
import { SLIP_END, SLIP_ESC, SlipDecoder, slipEncode } from "./slip";
import { NRF52840_FAMILY_ID, parseUf2 } from "./uf2";
import { loadFirmwareBundle } from "./zipLoader";
import { resolveLocalBundlePlan } from "../catalog/releaseLoader";
import type { SerialPort } from "../types/webSerial";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const workspaceFirmwareDir = path.resolve(__dirname, "../../../../firmware");

test("calcCrc16 matches standard CRC-16/CCITT-FALSE check value (0x29B1)", () => {
  const input = new TextEncoder().encode("123456789");
  assert.equal(calcCrc16(input, 0xffff), 0x29b1);
});

test("SLIP encode/decode round-trips special bytes across fragmented chunks", () => {
  const payload = new Uint8Array([0x01, SLIP_END, 0x02, SLIP_ESC, SLIP_END, SLIP_ESC, 0xff]);
  const encoded = slipEncode(payload);
  assert.equal(encoded[0], SLIP_END);
  assert.equal(encoded[encoded.length - 1], SLIP_END);

  const decoder = new SlipDecoder();
  const frames: Uint8Array[] = [];
  // Feed 1 byte at a time to verify streaming behavior
  for (let i = 0; i < encoded.length; i++) {
    decoder.push(encoded.subarray(i, i + 1), (f) => frames.push(f));
  }
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0], payload);
});

test("HCI header checksum sums to 0 mod 256 and parseHciAck extracts ack number", () => {
  const hdr = buildHciHeader(1, 1, 1, 14, 20);
  assert.equal((hdr[0] + hdr[1] + hdr[2] + hdr[3]) & 0xff, 0);
  assert.equal(hdr[0], 0xc1); // seq=1, dip=1, rp=1
  assert.equal(hdr[1], 0x4e); // pktType=14 (0x0E), low nibble of len=20 (0x04) << 4
  assert.equal(hdr[2], 0x01); // high byte of len=20 >> 4

  // Simulated bootloader ACK packet for ack=2: b0=(2<<3)=0x10, b1=0, b2=0, b3=(-0x10)&0xff=0xf0
  const ackFrame = new Uint8Array([0x10, 0x00, 0x00, 0xf0]);
  assert.equal(parseHciAck(ackFrame), 2);
  // Corrupted checksum should return null
  assert.equal(parseHciAck(new Uint8Array([0x10, 0x00, 0x00, 0xf1])), null);
});

test("Legacy Init Packet and DFU Start/Init payloads have exact byte layouts", () => {
  const initPkt = buildLegacyInitPacket({
    devType: 0x0052,
    devRev: 0xffff,
    appVersion: 0xffffffff,
    sdReq: [0xfffe],
    crc16: 0x29b1,
  });
  assert.equal(initPkt.length, 14);
  assert.deepEqual(
    Array.from(initPkt),
    [0x52, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01, 0x00, 0xfe, 0xff, 0xb1, 0x29],
  );

  const initPayload = buildInitDfuPayload(initPkt);
  assert.equal(initPayload.length, 20); // u32(1) + 14B + u16(0x0000)
  assert.equal(initPayload[0], DFU_INIT_PACKET);
  assert.equal(initPayload[18], 0x00);
  assert.equal(initPayload[19], 0x00);

  const startPayload = buildStartDfuPayload(0x1000);
  assert.equal(startPayload.length, 20);
  assert.equal(startPayload[0], DFU_START_PACKET);
  assert.equal(startPayload[4], 4); // DFU_UPDATE_MODE_APP
});

test("parseUf2 parses real LaLaPadGen2 UF2 firmware files cleanly", () => {
  const rcPath = path.join(workspaceFirmwareDir, "right_central", "lalapadgen2_right_central.uf2");
  const lpPath = path.join(workspaceFirmwareDir, "right_central", "lalapadgen2_left_peripheral.uf2");
  const rstPath = path.join(workspaceFirmwareDir, "settings_reset.uf2");

  if (!fs.existsSync(rcPath)) {
    return; // Skip when running standalone outside workspace
  }

  const rc = parseUf2(new Uint8Array(fs.readFileSync(rcPath)), "lalapadgen2_right_central.uf2");
  assert.equal(rc.baseAddr, 0x27000);
  assert.equal(rc.isNrf52840, true);
  assert.equal(rc.familyId, NRF52840_FAMILY_ID);
  assert.equal(rc.detectedKind, "central");
  assert.ok(rc.bin.length > 300_000);

  const lp = parseUf2(new Uint8Array(fs.readFileSync(lpPath)), "lalapadgen2_left_peripheral.uf2");
  assert.equal(lp.baseAddr, 0x27000);
  assert.equal(lp.isNrf52840, true);
  assert.equal(lp.detectedKind, "peripheral");

  const rst = parseUf2(new Uint8Array(fs.readFileSync(rstPath)), "settings_reset.uf2");
  assert.equal(rst.baseAddr, 0x27000);
  assert.equal(rst.detectedKind, "settings_reset");

  // Also test ZIP bundle unpacking (GitHub Actions naming style)
  const zipBytes = zipSync({
    "lalapadgen2_right_central rgbled_adapter-xiao_ble-zmk.uf2": new Uint8Array(fs.readFileSync(rcPath)),
    "settings_reset-xiao_ble-zmk.uf2": new Uint8Array(fs.readFileSync(rstPath)),
  });
  const loaded = loadFirmwareBundle(zipBytes, "firmware.zip");
  assert.equal(loaded.length, 2);
  assert.equal(loaded.find((e) => e.role === "right_central")?.parsed.detectedKind, "central");
  assert.equal(loaded.find((e) => e.role === "settings_reset")?.parsed.detectedKind, "settings_reset");
});

test("flashUf2ViaSerialDfu completes full Start->Init->Data->Stop handshake with mock bootloader", async () => {
  // Build a synthetic 2-block UF2 (1200 bytes binary -> 3 DFU data packets)
  const payloadBin = new Uint8Array(1200);
  for (let i = 0; i < payloadBin.length; i++) payloadBin[i] = (i * 31 + 7) & 0xff;
  const fakeUf2 = {
    fileName: "mock.uf2",
    uf2Bytes: 2560,
    blockCount: 5,
    baseAddr: 0x27000,
    endAddr: 0x27000 + payloadBin.length,
    familyId: NRF52840_FAMILY_ID,
    isNrf52840: true,
    bin: payloadBin,
    crc16: calcCrc16(payloadBin, 0xffff),
    embeddedMeta: null,
    detectedKind: "unknown" as const,
    detectedHints: [],
  };

  // Mock Adafruit nRF52 Bootloader SerialPort verifying every HCI packet, CRC16, seq, and reassembled binary
  const rxDecoder = new SlipDecoder();
  const receivedOpcodes: number[] = [];
  const receivedDataChunks: Uint8Array[] = [];
  let expectedAppSize = 0;
  let expectedCrc = 0;

  let readController: ReadableStreamDefaultController<Uint8Array> | null = null;
  let isOpen = false;

  class MockSerialPort extends EventTarget implements SerialPort {
    readable: ReadableStream<Uint8Array> | null = null;
    writable: WritableStream<Uint8Array> | null = null;
    getInfo() {
      return { usbVendorId: 0x2886, usbProductId: 0x0044 };
    }
    async open() {
      isOpen = true;
      this.readable = new ReadableStream<Uint8Array>({
        start(controller) {
          readController = controller;
        },
      });
      this.writable = new WritableStream<Uint8Array>({
        write(chunk) {
          rxDecoder.push(chunk, (frame) => {
            // Verify HCI header checksum & CRC16
            assert.ok(frame.length >= 6);
            assert.equal((frame[0] + frame[1] + frame[2] + frame[3]) & 0xff, 0);
            const body = frame.subarray(0, frame.length - 2);
            const gotCrc = frame[frame.length - 2] | (frame[frame.length - 1] << 8);
            assert.equal(gotCrc, calcCrc16(body, 0xffff));

            const seq = frame[0] & 0x07;
            const payload = body.subarray(4);
            const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
            const opcode = view.getUint32(0, true);
            receivedOpcodes.push(opcode);

            if (opcode === DFU_START_PACKET) {
              expectedAppSize = view.getUint32(16, true);
            } else if (opcode === DFU_INIT_PACKET) {
              expectedCrc = view.getUint16(16, true);
            } else if (opcode === DFU_DATA_PACKET) {
              receivedDataChunks.push(new Uint8Array(payload.subarray(4)));
            }

            // Send SLIP-encoded HCI ACK with ack = (seq + 1) % 8
            const ackNr = (seq + 1) & 0x07;
            const b0 = ackNr << 3;
            const b3 = (~b0 + 1) & 0xff;
            const ackSlip = slipEncode(new Uint8Array([b0, 0x00, 0x00, b3]));
            readController?.enqueue(ackSlip);
          });
        },
      });
    }
    async close() {
      isOpen = false;
      try {
        readController?.close();
      } catch {
        // Ignore if already closed
      }
      this.readable = null;
      this.writable = null;
    }
    async setSignals() {}
  }

  const mockPort: SerialPort = new MockSerialPort();

  const result = await flashUf2ViaSerialDfu(mockPort, fakeUf2, {
    postStartDelayMs: 5,
    startTimeoutMs: 1000,
    packetTimeoutMs: 1000,
    stopTimeoutMs: 1000,
  });

  assert.equal(isOpen, false);
  assert.equal(result.bytesWritten, payloadBin.length);
  assert.equal(expectedAppSize, payloadBin.length);
  assert.equal(expectedCrc, fakeUf2.crc16);
  assert.deepEqual(receivedOpcodes, [
    DFU_START_PACKET,
    DFU_INIT_PACKET,
    DFU_DATA_PACKET,
    DFU_DATA_PACKET,
    DFU_DATA_PACKET,
    DFU_STOP_DATA_PACKET,
  ]);

  const reassembled = new Uint8Array(payloadBin.length);
  let off = 0;
  for (const c of receivedDataChunks) {
    reassembled.set(c, off);
    off += c.length;
  }
  assert.deepEqual(reassembled, payloadBin);
});

test("encodeHciPacket produces valid SLIP-wrapped frame", () => {
  const pkt = encodeHciPacket(1, new Uint8Array([3, 0, 0, 0]));
  assert.equal(pkt[0], SLIP_END);
  assert.equal(pkt[pkt.length - 1], SLIP_END);
});

test("flashUf2ViaSerialDfu rejects non-bootloader ZMK app port (1D50:615E) by default", async () => {
  class ZmkAppPort extends EventTarget implements SerialPort {
    readable = null;
    writable = null;
    getInfo() {
      return { usbVendorId: 0x1d50, usbProductId: 0x615e };
    }
    async open() {
      throw new Error("Should not open non-bootloader port for DFU");
    }
    async close() {}
    async setSignals() {}
  }

  const port = new ZmkAppPort();
  assert.equal(isZmkAppPort(port), true);
  assert.equal(isXiaoBootloaderPort(port), false);

  const dummyBin = new Uint8Array([1, 2, 3, 4]);
  await assert.rejects(
    () =>
      flashUf2ViaSerialDfu(port, {
        fileName: "test.uf2",
        uf2Bytes: 512,
        blockCount: 1,
        baseAddr: 0x27000,
        endAddr: 0x27004,
        familyId: NRF52840_FAMILY_ID,
        isNrf52840: true,
        bin: dummyBin,
        crc16: calcCrc16(dummyBin),
        embeddedMeta: null,
        detectedKind: "unknown",
        detectedHints: [],
      }),
    /ブートローダー（2886:0044）ではありません/,
  );
});

test("resolveLocalBundlePlan auto-detects both right_central release ZIP and GitHub Actions firmware.zip", async () => {
  const rcPath = path.join(workspaceFirmwareDir, "right_central", "lalapadgen2_right_central.uf2");
  const lpPath = path.join(workspaceFirmwareDir, "right_central", "lalapadgen2_left_peripheral.uf2");
  const rstPath = path.join(workspaceFirmwareDir, "settings_reset.uf2");
  if (!fs.existsSync(rcPath) || !fs.existsSync(lpPath)) return;

  // 1. Official release ZIP
  const relZip = zipSync({
    "lalapadgen2_right_central.uf2": new Uint8Array(fs.readFileSync(rcPath)),
    "lalapadgen2_left_peripheral.uf2": new Uint8Array(fs.readFileSync(lpPath)),
    "settings_reset.uf2": new Uint8Array(fs.readFileSync(rstPath)),
  });
  const res1 = await resolveLocalBundlePlan(relZip, "firmware_v2.0.0_right_central.zip", undefined, false);
  assert.equal(res1.plan.variantId, "right_central");
  assert.equal(res1.plan.centralSide, "right");
  assert.equal(res1.plan.peripheralSide, "left");
  assert.equal(res1.plan.centralUf2.fileName, "lalapadgen2_right_central.uf2");
  assert.equal(res1.plan.peripheralUf2?.fileName, "lalapadgen2_left_peripheral.uf2");
  assert.equal(res1.plan.resetUf2?.fileName, "settings_reset.uf2");

  // 2. GitHub Actions artifact firmware.zip
  const ghZip = zipSync({
    "lalapadgen2_right_central rgbled_adapter-xiao_ble-zmk.uf2": new Uint8Array(fs.readFileSync(rcPath)),
    "lalapadgen2_left_peripheral rgbled_adapter-xiao_ble-zmk.uf2": new Uint8Array(fs.readFileSync(lpPath)),
    "settings_reset-xiao_ble-zmk.uf2": new Uint8Array(fs.readFileSync(rstPath)),
  });
  const res2 = await resolveLocalBundlePlan(ghZip, "firmware.zip", undefined, false);
  assert.equal(res2.plan.variantId, "right_central");
  assert.equal(res2.plan.centralUf2.fileName, "lalapadgen2_right_central rgbled_adapter-xiao_ble-zmk.uf2");
  assert.equal(res2.plan.peripheralUf2?.fileName, "lalapadgen2_left_peripheral rgbled_adapter-xiao_ble-zmk.uf2");
});

test("parseIdentityLine extracts kb, side, role, ver, and chip id", () => {
  const parsed = parseIdentityLine(
    "ZMK_WEB_INSTALLER_META:kb=lalapadgen2;side=right;role=peripheral;ver=2.0.0;id=0123456789abcdef;\n",
  );
  assert.ok(parsed);
  assert.equal(parsed.kb, "lalapadgen2");
  assert.equal(parsed.side, "right");
  assert.equal(parsed.role, "peripheral");
  assert.equal(parsed.ver, "2.0.0");
  assert.equal(parsed.id, "0123456789abcdef");
  assert.equal(parseIdentityLine("random noise"), null);
});

test("flashUf2ViaSerialDfu ignores stale/duplicate ACKs without burning retries", async () => {
  const payloadBin = new Uint8Array(600);
  for (let i = 0; i < payloadBin.length; i++) payloadBin[i] = i & 0xff;
  const rxDecoder = new SlipDecoder();
  let readController: ReadableStreamDefaultController<Uint8Array> | null = null;
  let dataCount = 0;

  class StaleAckBootloaderPort extends EventTarget implements SerialPort {
    readable: ReadableStream<Uint8Array> | null = null;
    writable: WritableStream<Uint8Array> | null = null;
    getInfo() {
      return { usbVendorId: 0x2886, usbProductId: 0x0044 };
    }
    async open() {
      this.readable = new ReadableStream<Uint8Array>({
        start(c) {
          readController = c;
        },
      });
      this.writable = new WritableStream<Uint8Array>({
        write(chunk) {
          rxDecoder.push(chunk, (frame) => {
            const seq = frame[0] & 0x07;
            const opcode = new DataView(frame.buffer, frame.byteOffset + 4, 4).getUint32(0, true);
            const sendAck = (ackNr: number) => {
              const b0 = (ackNr & 0x07) << 3;
              const b3 = (~b0 + 1) & 0xff;
              readController?.enqueue(slipEncode(new Uint8Array([b0, 0x00, 0x00, b3])));
            };
            if (opcode === DFU_DATA_PACKET) {
              dataCount++;
              if (dataCount === 2) {
                // Inject 4 duplicate stale ACKs from previous packet before the real ACK
                sendAck(seq);
                sendAck(seq);
                sendAck(seq);
                sendAck(seq);
              }
            }
            sendAck((seq + 1) & 0x07);
          });
        },
      });
    }
    async close() {
      try {
        readController?.close();
      } catch {
        // Ignore
      }
      this.readable = null;
      this.writable = null;
    }
    async setSignals() {}
  }

  const res = await flashUf2ViaSerialDfu(
    new StaleAckBootloaderPort(),
    {
      fileName: "stale-ack.uf2",
      uf2Bytes: 1536,
      blockCount: 3,
      baseAddr: 0x27000,
      endAddr: 0x27000 + payloadBin.length,
      familyId: NRF52840_FAMILY_ID,
      isNrf52840: true,
      bin: payloadBin,
      crc16: calcCrc16(payloadBin),
      embeddedMeta: null,
      detectedKind: "unknown",
      detectedHints: [],
    },
    { postStartDelayMs: 5, maxRetries: 2, packetTimeoutMs: 1000 },
  );
  assert.equal(res.bytesWritten, payloadBin.length);
  assert.equal(dataCount, 2);
});
