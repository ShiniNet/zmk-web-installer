import type { SerialPort } from "../types/webSerial";
import {
  buildDataDfuPayload,
  buildInitDfuPayload,
  buildLegacyInitPacket,
  buildStartDfuPayload,
  buildStopDataDfuPayload,
  DFU_PACKET_MAX_SIZE,
  encodeHciPacket,
  parseHciAck,
} from "./hci";
import { SlipDecoder } from "./slip";
import type { ParsedUf2 } from "./uf2";

export const SEEED_USB_VID = 0x2886;
export const XIAO_NRF52_BOOTLOADER_PID = 0x0044;
export const ZMK_USB_VID = 0x1d50;
export const ZMK_USB_PID = 0x615e;

export interface DfuProgress {
  phase: "opening" | "start" | "erasing" | "init" | "data" | "finalize" | "done";
  bytesSent: number;
  bytesTotal: number;
  packetIndex: number;
  packetTotal: number;
  percent: number;
  bytesPerSec: number;
}

export interface SerialDfuOptions {
  baudRate?: number;
  devType?: number;
  sdReq?: number[];
  maxRetries?: number;
  startTimeoutMs?: number;
  initTimeoutMs?: number;
  packetTimeoutMs?: number;
  stopTimeoutMs?: number;
  /** Override flash erase wait after DFU_START_PACKET (defaults to ~85ms per 4KB page). */
  postStartDelayMs?: number;
  /** Skip VID/PID bootloader guard (for advanced/debug use only). */
  allowUnknownPort?: boolean;
  onProgress?: (progress: DfuProgress) => void;
  onLog?: (message: string) => void;
  signal?: AbortSignal;
}

export function isXiaoBootloaderPort(port: SerialPort): boolean {
  const info = port.getInfo();
  return info.usbVendorId === SEEED_USB_VID && info.usbProductId === XIAO_NRF52_BOOTLOADER_PID;
}

export function isZmkAppPort(port: SerialPort): boolean {
  const info = port.getInfo();
  return info.usbVendorId === ZMK_USB_VID && info.usbProductId === ZMK_USB_PID;
}

export function formatPortLabel(port: SerialPort): string {
  const info = port.getInfo();
  const vid = info.usbVendorId !== undefined ? info.usbVendorId.toString(16).toUpperCase().padStart(4, "0") : "----";
  const pid = info.usbProductId !== undefined ? info.usbProductId.toString(16).toUpperCase().padStart(4, "0") : "----";
  if (isXiaoBootloaderPort(port)) {
    return `Seeed XIAO nRF52840 Bootloader (${vid}:${pid})`;
  }
  if (isZmkAppPort(port)) {
    return `ZMK Keyboard / CDC ACM (${vid}:${pid})`;
  }
  if (info.usbVendorId === SEEED_USB_VID) {
    return `Seeed Studio Serial (${vid}:${pid})`;
  }
  return `USB Serial (${vid}:${pid})`;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isDeviceLostError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const msg = `${err.name} ${err.message}`.toLowerCase();
  return (
    msg.includes("device has been lost") ||
    msg.includes("networkerror") ||
    msg.includes("port is closed") ||
    msg.includes("disconnected")
  );
}

/**
 * Triggers the classic 1200-baud touch sequence on a CDC ACM port to ask
 * compatible firmware (Arduino / Adafruit / zmk-web-installer module) to
 * reboot into UF2/DFU bootloader mode.
 */
export async function trigger1200BaudTouch(
  port: SerialPort,
  onLog?: (msg: string) => void,
): Promise<void> {
  onLog?.(`Opening ${formatPortLabel(port)} at 1200 bps (1200-baud touch)...`);
  try {
    await port.open({ baudRate: 1200, flowControl: "none" });
    try {
      await port.setSignals({ dataTerminalReady: true });
    } catch {
      // Some platforms/drivers ignore setSignals
    }
    await sleep(120);
    try {
      await port.setSignals({ dataTerminalReady: false });
    } catch {
      // Ignore
    }
    await sleep(60);
    await port.close();
    onLog?.("1200-baud touch sent and port closed.");
  } catch (err) {
    if (isDeviceLostError(err)) {
      onLog?.("Device disconnected immediately during 1200-baud touch (rebooting into bootloader).");
      return;
    }
    try {
      await port.close();
    } catch {
      // Ignore
    }
    throw err;
  }
}

export interface WaitForBootloaderOptions {
  /** Wait for an already-connected bootloader port to disconnect/re-enumerate first. */
  requireFreshConnect?: boolean;
  /** Minimum delay before checking existing getPorts() list when requireFreshConnect is true. */
  minWaitMs?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  onLog?: (msg: string) => void;
}

/**
 * Waits for a previously granted Seeed XIAO nRF52840 Bootloader (2886:0044)
 * serial port to connect via Web Serial events / getPorts() polling.
 * Returns null on timeout (caller can prompt manual port selection).
 */
export async function waitForBootloaderPort(
  opts: WaitForBootloaderOptions = {},
): Promise<SerialPort | null> {
  const serial = navigator.serial;
  if (!serial) return null;

  const timeoutMs = opts.timeoutMs ?? 10000;
  const requireFreshConnect = opts.requireFreshConnect ?? false;
  const minWaitMs = opts.minWaitMs ?? (requireFreshConnect ? 900 : 0);
  const startedAt = performance.now();

  if (!requireFreshConnect) {
    const existing = (await serial.getPorts()).find(isXiaoBootloaderPort);
    if (existing) return existing;
  }

  return new Promise<SerialPort | null>((resolve) => {
    let settled = false;

    const finish = (port: SerialPort | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearInterval(pollTimer);
      serial.removeEventListener("connect", onConnect);
      opts.signal?.removeEventListener("abort", onAbort);
      resolve(port);
    };

    const onAbort = () => finish(null);

    const onConnect = (ev: Event) => {
      const target = ev.target as SerialPort | null;
      if (target && isXiaoBootloaderPort(target)) {
        opts.onLog?.(`Auto-detected ${formatPortLabel(target)} via serial.connect event.`);
        finish(target);
      }
    };

    const pollTimer = setInterval(() => {
      if (settled) return;
      if (performance.now() - startedAt < minWaitMs) return;
      void serial.getPorts().then((ports) => {
        if (settled) return;
        const found = ports.find(isXiaoBootloaderPort);
        if (found) {
          opts.onLog?.(`Auto-detected ${formatPortLabel(found)} via getPorts().`);
          finish(found);
        }
      });
    }, 300);

    const timeoutTimer = setTimeout(() => finish(null), timeoutMs);

    serial.addEventListener("connect", onConnect);
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    if (opts.signal?.aborted) {
      finish(null);
    }
  });
}

/**
 * Flashes a parsed UF2 application binary onto an Adafruit nRF52 Bootloader
 * (e.g. Seeed Studio XIAO nRF52840) via Web Serial using Nordic Legacy DFU
 * over SLIP/HCI (matching adafruit-nrfutil --singlebank).
 */
export async function flashUf2ViaSerialDfu(
  port: SerialPort,
  uf2: ParsedUf2,
  opts: SerialDfuOptions = {},
): Promise<{ elapsedMs: number; bytesWritten: number; averageBytesPerSec: number }> {
  const baudRate = opts.baudRate ?? 115200;
  const maxRetries = opts.maxRetries ?? 3;
  const startTimeoutMs = opts.startTimeoutMs ?? 12000;
  const initTimeoutMs = opts.initTimeoutMs ?? 15000;
  const packetTimeoutMs = opts.packetTimeoutMs ?? 5000;
  const stopTimeoutMs = opts.stopTimeoutMs ?? 12000;
  // nRF52840 erases 4KB flash pages at ~85ms/page after ACKing DFU_START_PACKET.
  const pageCount = Math.ceil(uf2.bin.length / 4096);
  const postStartDelayMs = opts.postStartDelayMs ?? Math.min(12000, Math.max(400, pageCount * 85));
  const log = opts.onLog ?? (() => {});

  if (!uf2.isNrf52840) {
    throw new Error(
      `UF2 family ID (0x${uf2.familyId?.toString(16)}) does not match nRF52840 (0xada52840). Aborting for safety.`,
    );
  }

  if (!opts.allowUnknownPort && !isXiaoBootloaderPort(port)) {
    throw new Error(
      `選択されたポートはブートローダー（2886:0044）ではありません（現在: ${formatPortLabel(port)}）。誤送信防止のため中断しました。ブートローダーモードへ切り替えてから再実行してください。`,
    );
  }

  const bin = uf2.bin;
  const packetTotal = Math.ceil(bin.length / DFU_PACKET_MAX_SIZE);
  const startedAt = performance.now();

  const emitProgress = (
    phase: DfuProgress["phase"],
    bytesSent: number,
    packetIndex: number,
  ) => {
    const elapsedSec = Math.max((performance.now() - startedAt) / 1000, 0.001);
    opts.onProgress?.({
      phase,
      bytesSent,
      bytesTotal: bin.length,
      packetIndex,
      packetTotal,
      percent: bin.length > 0 ? Math.min(100, (bytesSent / bin.length) * 100) : 100,
      bytesPerSec: bytesSent / elapsedSec,
    });
  };

  emitProgress("opening", 0, 0);
  log(
    `Opening serial port at ${baudRate} bps for ${uf2.fileName} (${bin.length} bytes, CRC16=0x${uf2.crc16
      .toString(16)
      .padStart(4, "0")})...`,
  );

  await port.open({
    baudRate,
    dataBits: 8,
    stopBits: 1,
    parity: "none",
    flowControl: "none",
    bufferSize: 4096,
  });

  await sleep(100);

  if (!port.readable || !port.writable) {
    await port.close();
    throw new Error("Serial port opened without readable/writable streams.");
  }

  const reader = port.readable.getReader();
  const writer = port.writable.getWriter();
  const slipDecoder = new SlipDecoder();
  const ackQueue: number[] = [];
  let ackWaiter: ((ack: number) => void) | null = null;
  let readError: Error | null = null;
  let readingStopped = false;

  const pushAck = (ack: number) => {
    if (ackWaiter) {
      const resolve = ackWaiter;
      ackWaiter = null;
      resolve(ack);
    } else {
      ackQueue.push(ack);
    }
  };

  const readerLoop = (async () => {
    try {
      while (!readingStopped) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.length > 0) {
          slipDecoder.push(value, (frame) => {
            const ack = parseHciAck(frame);
            if (ack !== null) {
              pushAck(ack);
            } else {
              log(
                `Ignored non-ACK SLIP frame (${frame.length}B): ${Array.from(frame.slice(0, 12))
                  .map((b) => b.toString(16).padStart(2, "0"))
                  .join(" ")}`,
              );
            }
          });
        }
      }
    } catch (err) {
      if (!readingStopped) {
        readError = err instanceof Error ? err : new Error(String(err));
      }
    }
  })();

  const waitForAck = (timeoutMs: number): Promise<number | null> => {
    if (ackQueue.length > 0) {
      return Promise.resolve(ackQueue.shift()!);
    }
    if (readError) {
      return Promise.reject(readError);
    }
    return new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (ackWaiter === onAck) ackWaiter = null;
        resolve(null);
      }, timeoutMs);
      const onAck = (ack: number) => {
        clearTimeout(timer);
        resolve(ack);
      };
      ackWaiter = onAck;
      if (readError) {
        clearTimeout(timer);
        ackWaiter = null;
        reject(readError);
      }
    });
  };

  let seq = 0;
  let lastAck: number | null = null;

  const sendHciReliable = async (
    payload: Uint8Array,
    label: string,
    timeoutMs: number,
  ): Promise<number> => {
    seq = (seq + 1) % 8;
    const wireBytes = encodeHciPacket(seq, payload);

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      if (opts.signal?.aborted) {
        throw new Error("DFU transfer aborted by user.");
      }

      ackQueue.length = 0;
      await writer.write(wireBytes);

      const deadline = performance.now() + timeoutMs;
      while (true) {
        const remainingMs = deadline - performance.now();
        if (remainingMs <= 0) {
          log(
            `[${label}] Timed out after ${timeoutMs}ms waiting for ACK (seq=${seq}), attempt ${attempt}/${maxRetries}`,
          );
          break;
        }

        const ack = await waitForAck(remainingMs);
        if (ack === null) {
          log(
            `[${label}] Timed out after ${timeoutMs}ms waiting for ACK (seq=${seq}), attempt ${attempt}/${maxRetries}`,
          );
          break;
        }

        if (lastAck === null) {
          lastAck = ack;
          return ack;
        }

        const expectedAck = (lastAck + 1) % 8;
        if (ack === expectedAck) {
          lastAck = ack;
          return ack;
        }

        // Ignore stale/duplicate ACKs from earlier packets and keep waiting
        // within the current timeout window rather than immediately burning a retry.
        log(
          `[${label}] Ignored stale ACK=${ack} (expecting ${expectedAck}, seq=${seq}); continuing to wait...`,
        );
      }

      if (attempt < maxRetries) {
        await sleep(200);
      }
    }

    throw new Error(
      `Failed to receive valid ACK for ${label} (seq=${seq}) after ${maxRetries} attempts. Ensure XIAO BLE is in bootloader mode (double-tap RST).`,
    );
  };

  let stopAcked = false;

  try {
    // 1. DFU_START_PACKET
    emitProgress("start", 0, 0);
    log(`Sending DFU_START_PACKET (app_size=${bin.length}, ${pageCount} flash pages)...`);
    const startAck = await sendHciReliable(
      buildStartDfuPayload(bin.length, 0, 0),
      "DFU_START_PACKET",
      startTimeoutMs,
    );
    emitProgress("erasing", 0, 0);
    log(`DFU_START_PACKET ACKed (ack=${startAck}). Waiting ${(postStartDelayMs / 1000).toFixed(1)}s for flash erase...`);
    await sleep(postStartDelayMs);

    // 2. DFU_INIT_PACKET
    emitProgress("init", 0, 0);
    const initPacket = buildLegacyInitPacket({
      devType: opts.devType ?? 0x0052,
      sdReq: opts.sdReq ?? [0xfffe],
      crc16: uf2.crc16,
    });
    log(
      `Sending DFU_INIT_PACKET (${initPacket.length}B: ${Array.from(initPacket)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join(" ")})...`,
    );
    const initAck = await sendHciReliable(
      buildInitDfuPayload(initPacket),
      "DFU_INIT_PACKET",
      initTimeoutMs,
    );
    log(`DFU_INIT_PACKET ACKed (ack=${initAck}). Settling 150ms before streaming ${packetTotal} data packets...`);
    await sleep(150);

    // 3. DFU_DATA_PACKET loop
    let bytesSent = 0;
    for (let i = 0; i < packetTotal; i++) {
      const start = i * DFU_PACKET_MAX_SIZE;
      const end = Math.min(start + DFU_PACKET_MAX_SIZE, bin.length);
      const chunk = bin.subarray(start, end);

      await sendHciReliable(
        buildDataDfuPayload(chunk),
        `DFU_DATA_PACKET #${i + 1}/${packetTotal}`,
        packetTimeoutMs,
      );

      bytesSent = end;
      if (i === 0 || (i + 1) % 8 === 0 || i + 1 === packetTotal) {
        emitProgress("data", bytesSent, i + 1);
      }
    }

    // 4. DFU_STOP_DATA_PACKET
    emitProgress("finalize", bin.length, packetTotal);
    log("Sending DFU_STOP_DATA_PACKET (validating & activating)...");
    const stopAck = await sendHciReliable(
      buildStopDataDfuPayload(),
      "DFU_STOP_DATA_PACKET",
      stopTimeoutMs,
    );
    stopAcked = true;
    log(`DFU_STOP_DATA_PACKET ACKed (ack=${stopAck}). Device is rebooting into new firmware!`);

    const elapsedMs = performance.now() - startedAt;
    emitProgress("done", bin.length, packetTotal);

    return {
      elapsedMs,
      bytesWritten: bin.length,
      averageBytesPerSec: bin.length / Math.max(elapsedMs / 1000, 0.001),
    };
  } finally {
    readingStopped = true;
    try {
      await reader.cancel();
    } catch {
      // Expected if device already rebooted & disconnected
    }
    try {
      reader.releaseLock();
    } catch {
      // Ignore
    }
    try {
      writer.releaseLock();
    } catch {
      // Ignore
    }
    await readerLoop.catch(() => {});
    try {
      await port.close();
    } catch (err) {
      if (!stopAcked && !isDeviceLostError(err)) {
        log(`Warning while closing port: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
}

export type HalfFlashStage =
  | "idle"
  | "probing_identity"
  | "touch_1200"
  | "waiting_bootloader"
  | "flashing_reset"
  | "waiting_reset_reboot"
  | "flashing_firmware"
  | "done";

export interface ProbedDeviceIdentity {
  kb?: string;
  side?: string;
  role?: string;
  ver?: string;
  id?: string;
  raw: string;
}

export function parseIdentityLine(line: string): ProbedDeviceIdentity | null {
  const m = line.match(/ZMK_WEB_INSTALLER_META:([A-Za-z0-9_.;=-]+)/);
  if (!m) return null;
  const info: ProbedDeviceIdentity = { raw: m[0] };
  for (const kv of m[1].split(";")) {
    const [k, v] = kv.split("=");
    if (!k || !v) continue;
    if (k === "kb") info.kb = v;
    else if (k === "side") info.side = v;
    else if (k === "role") info.role = v;
    else if (k === "ver") info.ver = v;
    else if (k === "id") info.id = v;
  }
  return info;
}

/**
 * Probes a connected ZMK CDC ACM port (1D50:615E) with "ZMK_META?\n".
 * Peripherals built with CONFIG_ZMK_WEB_INSTALLER_IDENTITY_QUERY reply within
 * ~5-20ms; Centrals or legacy firmware ignore it and time out cleanly in 280ms.
 */
export async function probeDeviceIdentity(
  port: SerialPort,
  onLog?: (msg: string) => void,
  timeoutMs = 280,
): Promise<ProbedDeviceIdentity | null> {
  if (!isZmkAppPort(port)) return null;
  try {
    await port.open({ baudRate: 115200, flowControl: "none" });
  } catch {
    return null;
  }

  if (!port.readable || !port.writable) {
    try {
      await port.close();
    } catch {
      // Ignore
    }
    return null;
  }

  const reader = port.readable.getReader();
  const writer = port.writable.getWriter();
  let acc = "";
  let found: ProbedDeviceIdentity | null = null;

  try {
    await writer.write(new TextEncoder().encode("ZMK_META?\n"));
    const deadline = performance.now() + timeoutMs;

    while (performance.now() < deadline) {
      const remain = Math.max(10, deadline - performance.now());
      const readRes = await Promise.race([
        reader.read(),
        sleep(remain).then(() => ({ value: undefined, done: true, timedOut: true as const })),
      ]);
      if ("timedOut" in readRes || readRes.done) break;
      if (readRes.value && readRes.value.length > 0) {
        acc += new TextDecoder().decode(readRes.value);
        const parsed = parseIdentityLine(acc);
        if (parsed) {
          found = parsed;
          onLog?.(`Device identity detected: ${parsed.raw}`);
          break;
        }
      }
    }
  } catch {
    // Non-fatal; continue to 1200-baud touch
  } finally {
    try {
      await reader.cancel();
    } catch {
      // Ignore
    }
    try {
      reader.releaseLock();
    } catch {
      // Ignore
    }
    try {
      writer.releaseLock();
    } catch {
      // Ignore
    }
    try {
      await port.close();
    } catch {
      // Ignore
    }
  }

  return found;
}

export interface FlashHalfSequenceOptions {
  initialPort: SerialPort;
  targetUf2: ParsedUf2;
  resetUf2?: ParsedUf2 | null;
  expectedSide?: "left" | "right";
  expectedRole?: "central" | "peripheral";
  skipIdentityCheck?: boolean;
  onStageChange?: (stage: HalfFlashStage, message: string) => void;
  onProgress?: (progress: DfuProgress) => void;
  onLog?: (message: string) => void;
  signal?: AbortSignal;
}

export interface FlashHalfSequenceResult {
  status:
    | "success"
    | "identity_mismatch"
    | "manual_bootloader_needed"
    | "manual_reenter_after_reset_needed";
  totalElapsedMs: number;
  resetDone: boolean;
  firmwareDone: boolean;
  detectedIdentity?: ProbedDeviceIdentity | null;
  message: string;
}

/**
 * Orchestrates flashing one split keyboard half end-to-end:
 * 1. If connected to a normal ZMK port (1D50:615E), probes device identity (if
 *    supported), warns on side/role mismatch unless bypassed, then tries
 *    1200-baud touch and waits for Seeed XIAO Bootloader (2886:0044) to auto-connect.
 * 2. If resetUf2 is provided, flashes settings_reset_autoboot first and waits for
 *    automatic bootloader re-entry (~2.2s on real hardware).
 * 3. Flashes targetUf2 and completes cleanly.
 */
export async function flashHalfSequence(
  opts: FlashHalfSequenceOptions,
): Promise<FlashHalfSequenceResult> {
  const startedAt = performance.now();
  const log = opts.onLog ?? (() => {});
  let bootPort: SerialPort | null = null;
  let detectedIdentity: ProbedDeviceIdentity | null = null;

  if (isXiaoBootloaderPort(opts.initialPort)) {
    bootPort = opts.initialPort;
  } else if (isZmkAppPort(opts.initialPort)) {
    if (!opts.skipIdentityCheck && (opts.expectedSide || opts.expectedRole)) {
      opts.onStageChange?.("probing_identity", "接続された基板の現在ファーム（左右・役割）を確認中…");
      detectedIdentity = await probeDeviceIdentity(opts.initialPort, log);
      if (detectedIdentity) {
        const sideMismatch =
          opts.expectedSide && detectedIdentity.side && detectedIdentity.side !== opts.expectedSide;
        const roleMismatch =
          opts.expectedRole && detectedIdentity.role && detectedIdentity.role !== opts.expectedRole;
        if (sideMismatch || roleMismatch) {
          const gotSideJa =
            detectedIdentity.side === "right" ? "右手側" : detectedIdentity.side === "left" ? "左手側" : detectedIdentity.side;
          const gotRoleJa =
            detectedIdentity.role === "central"
              ? "親機（Central）"
              : detectedIdentity.role === "peripheral"
                ? "子機（Peripheral）"
                : detectedIdentity.role;
          const expSideJa = opts.expectedSide === "right" ? "右手側" : "左手側";
          const expRoleJa = opts.expectedRole === "central" ? "親機（Central）" : "子機（Peripheral）";
          return {
            status: "identity_mismatch",
            totalElapsedMs: performance.now() - startedAt,
            resetDone: false,
            firmwareDone: false,
            detectedIdentity,
            message: `接続された基板には現在「${gotSideJa}・${gotRoleJa}」のファームウェアが入っています（現在の手順は「${expSideJa}・${expRoleJa}」用です）。取り違えでないか確認してください（右手親機↔左手親機の切り替え中であれば、そのまま上書きして問題ありません）。`,
          };
        }
      }
      await sleep(80);
    }

    opts.onStageChange?.("touch_1200", "通常起動中のキーボードへ 1200bps リモート移行信号を送信しています…");
    await trigger1200BaudTouch(opts.initialPort, log);

    opts.onStageChange?.("waiting_bootloader", "ブートローダーモード（2886:0044）の出現を待機中…");
    bootPort = await waitForBootloaderPort({
      requireFreshConnect: true,
      minWaitMs: 350,
      timeoutMs: 4500,
      signal: opts.signal,
      onLog: log,
    });

    if (!bootPort) {
      return {
        status: "manual_bootloader_needed",
        totalElapsedMs: performance.now() - startedAt,
        resetDone: false,
        firmwareDone: false,
        detectedIdentity,
        message:
          "1200bps リモート移行に未対応の既存ファーム（v1.x / 現行 v2.0.0 等）か、ブートローダーポートが未許可です。リセットボタンを素早く 2 回押してから「ブートローダーポートを選択」を押してください。",
      };
    }

    // Give Windows usbser.sys & Adafruit bootloader a brief settle window after USB re-enumeration
    log("Bootloader enumerated after 1200-baud touch. Waiting 400ms to settle...");
    await sleep(400);
  } else {
    throw new Error(
      `未対応のポートです（${formatPortLabel(opts.initialPort)}）。XIAO Bootloader (2886:0044) または ZMK (1D50:615E) を選択してください。`,
    );
  }

  let resetDone = false;
  if (opts.resetUf2) {
    opts.onStageChange?.("flashing_reset", `設定リセットファーム（${opts.resetUf2.fileName}）を書き込み中…`);
    await flashUf2ViaSerialDfu(bootPort, opts.resetUf2, {
      onProgress: opts.onProgress,
      onLog: log,
      signal: opts.signal,
    });
    resetDone = true;

    opts.onStageChange?.(
      "waiting_reset_reboot",
      "NVS 設定を初期化しています。ブートローダーへ自動復帰するのを待機中（約 2〜3 秒）…",
    );
    log("Waiting for settings_reset_autoboot to wipe NVS and re-enter bootloader...");

    const reconnected = await waitForBootloaderPort({
      requireFreshConnect: true,
      minWaitMs: 1400,
      timeoutMs: 12000,
      signal: opts.signal,
      onLog: log,
    });

    if (!reconnected) {
      return {
        status: "manual_reenter_after_reset_needed",
        totalElapsedMs: performance.now() - startedAt,
        resetDone: true,
        firmwareDone: false,
        detectedIdentity,
        message:
          "設定リセットの書き込みは完了しましたが、ブートローダーの自動再検知がタイムアウトしました。リセットボタンを素早く 2 回押して「本ファームのみ続けて書き込む」を押してください。",
      };
    }

    await sleep(350);
    bootPort = reconnected;
  }

  opts.onStageChange?.("flashing_firmware", `本体ファームウェア（${opts.targetUf2.fileName}）を書き込み中…`);
  await flashUf2ViaSerialDfu(bootPort, opts.targetUf2, {
    onProgress: opts.onProgress,
    onLog: log,
    signal: opts.signal,
  });

  opts.onStageChange?.("done", "書き込みが完了しました！");
  return {
    status: "success",
    totalElapsedMs: performance.now() - startedAt,
    resetDone,
    firmwareDone: true,
    detectedIdentity,
    message: `${opts.targetUf2.fileName} の書き込みが完了しました。`,
  };
}
