import { useRef, useState } from "react";
import type { SerialPort } from "../types/webSerial";
import {
  flashHalfSequence,
  formatPortLabel,
  isXiaoBootloaderPort,
  isZmkAppPort,
  SEEED_USB_VID,
  XIAO_NRF52_BOOTLOADER_PID,
  ZMK_USB_PID,
  ZMK_USB_VID,
  type DfuProgress,
  type HalfFlashStage,
} from "../dfu/nrfSerialDfu";
import type { ParsedUf2 } from "../dfu/uf2";

export interface HalfFlashCompletion {
  fileName: string;
  resetDone: boolean;
  elapsedMs: number;
}

interface HalfFlashStepProps {
  stepNumber: number;
  totalSteps: number;
  side: "left" | "right";
  role: "central" | "peripheral";
  isSecondHalf: boolean;
  previousHalfLabel?: string;
  targetUf2: ParsedUf2;
  doReset: boolean;
  resetUf2: ParsedUf2 | null;
  resetIsAutoboot: boolean;
  grantedPorts: SerialPort[];
  onPortsChanged: () => Promise<void>;
  onLog: (msg: string) => void;
  onBack: () => void;
  onComplete: (result: HalfFlashCompletion) => void;
}

const STAGE_LABEL: Record<HalfFlashStage, string> = {
  idle: "待機中",
  touch_1200: "1200bps リモート移行信号を送信中",
  waiting_bootloader: "ブートローダー起動を待機中",
  flashing_reset: "設定リセットファーム書き込み中",
  waiting_reset_reboot: "NVS 初期化 → ブートローダー自動復帰を待機中",
  flashing_firmware: "本体ファームウェア書き込み中",
  done: "書き込み完了",
};

export function HalfFlashStep({
  stepNumber,
  totalSteps,
  side,
  role,
  isSecondHalf,
  previousHalfLabel,
  targetUf2,
  doReset,
  resetUf2,
  resetIsAutoboot,
  grantedPorts,
  onPortsChanged,
  onLog,
  onBack,
  onComplete,
}: HalfFlashStepProps) {
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<HalfFlashStage>("idle");
  const [stageMessage, setStageMessage] = useState<string>("");
  const [progress, setProgress] = useState<DfuProgress | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [needsManualBoot, setNeedsManualBoot] = useState(false);
  const [resetAlreadyDone, setResetAlreadyDone] = useState(false);

  const abortRef = useRef<AbortController | null>(null);

  const sideJa = side === "right" ? "右手側" : "左手側";
  const roleJa = role === "central" ? "親機（セントラル）" : "子機（ペリフェラル）";
  const halfTitle = `${sideJa} — ${roleJa}`;

  const autoBootPort = grantedPorts.find(isXiaoBootloaderPort) ?? null;
  const autoZmkPort = grantedPorts.find(isZmkAppPort) ?? null;

  const runFlashWithPort = async (port: SerialPort, skipResetOverride = false) => {
    setBusy(true);
    setErrorMsg(null);
    setNeedsManualBoot(false);
    setProgress(null);

    const controller = new AbortController();
    abortRef.current = controller;
    const effectiveReset = doReset && !resetAlreadyDone && !skipResetOverride ? resetUf2 : null;

    try {
      onLog(`=== [${halfTitle}] Start flashing (port=${formatPortLabel(port)}, reset=${Boolean(effectiveReset)}) ===`);
      const res = await flashHalfSequence({
        initialPort: port,
        targetUf2,
        resetUf2: effectiveReset,
        onStageChange: (st, msg) => {
          setStage(st);
          setStageMessage(msg);
        },
        onProgress: setProgress,
        onLog,
        signal: controller.signal,
      });

      if (res.status === "success") {
        onLog(`=== [${halfTitle}] Complete in ${(res.totalElapsedMs / 1000).toFixed(1)}s ===`);
        onComplete({
          fileName: targetUf2.fileName,
          resetDone: res.resetDone || resetAlreadyDone,
          elapsedMs: res.totalElapsedMs,
        });
      } else if (res.status === "manual_bootloader_needed") {
        setNeedsManualBoot(true);
        setStage("idle");
        setErrorMsg(res.message);
      } else if (res.status === "manual_reenter_after_reset_needed") {
        setResetAlreadyDone(true);
        setNeedsManualBoot(true);
        setStage("idle");
        setErrorMsg(res.message);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
      setStage("idle");
      onLog(`[${halfTitle}] ERROR: ${msg}`);
    } finally {
      abortRef.current = null;
      setBusy(false);
      await onPortsChanged();
    }
  };

  const handlePickAndFlash = async (mode: "bootloader" | "auto_central", skipResetOverride = false) => {
    if (!navigator.serial) return;
    setErrorMsg(null);
    try {
      const filters =
        mode === "bootloader"
          ? [{ usbVendorId: SEEED_USB_VID, usbProductId: XIAO_NRF52_BOOTLOADER_PID }]
          : [
              { usbVendorId: SEEED_USB_VID, usbProductId: XIAO_NRF52_BOOTLOADER_PID },
              { usbVendorId: ZMK_USB_VID, usbProductId: ZMK_USB_PID },
            ];
      const port = await navigator.serial.requestPort({ filters });
      onLog(`User selected port: ${formatPortLabel(port)}`);
      await onPortsChanged();
      await runFlashWithPort(port, skipResetOverride);
    } catch (err) {
      if (err instanceof DOMException && err.name === "NotFoundError") {
        onLog("Port picker cancelled by user.");
        return;
      }
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <section className="card wizard-card">
      <div className="step-eyebrow">
        STEP {stepNumber} / {totalSteps} — {isSecondHalf ? "2 台目" : "1 台目"}の書き込み
      </div>

      <div className="half-banner">
        <div className={`side-pill ${side}`}>{sideJa}</div>
        <div>
          <h2>{halfTitle} を書き込む</h2>
          <div className="target-file-meta">
            対象ファイル: <code>{targetUf2.fileName}</code>（{(targetUf2.bin.length / 1024).toFixed(1)} KB）
            {doReset && !resetAlreadyDone && resetUf2 && (
              <span className="pill-reset">
                ＋ 事前リセット（{resetIsAutoboot ? "自動復帰対応" : "手動再起動"}）
              </span>
            )}
            {resetAlreadyDone && <span className="pill-done">リセット済み</span>}
          </div>
        </div>
      </div>

      {isSecondHalf && (
        <div className="alert alert-warn">
          <strong>⚠️ 必ず 1 台目のケーブルを抜いてください！</strong>
          <br />
          先ほど書き込んだ <strong>{previousHalfLabel}</strong> の USB ケーブルを PC から外してから、
          <strong>{halfTitle}</strong> だけを PC に接続してください（両方つないだままだと取り違えの原因になります）。
        </div>
      )}

      {errorMsg && (
        <div className="alert alert-danger">
          <strong>案内 / エラー:</strong> {errorMsg}
        </div>
      )}

      {/* Guided instructions */}
      <div className="instruction-box">
        {role === "central" && !needsManualBoot ? (
          <>
            <div className="section-label">接続手順（親機／セントラル）</div>
            <ol className="guide-list">
              <li>
                <strong>{sideJa}</strong> のみを USB-C ケーブルで PC に接続します。
              </li>
              <li>
                <strong>v2.x 以降（1200bps 対応ファーム）</strong> をお使いの場合は、リセットボタンを押さずに下の{" "}
                <strong>「接続して書き込み開始」</strong> を押すだけで自動でブートローダーへ切り替わります。
              </li>
              <li>
                <strong>v1.x / 現行 v2.0.0 / 新品 XIAO</strong> の場合は、基板の{" "}
                <strong>リセットボタンを素早く 2 回押し</strong>（または <code>MO(1)+MO(2)+J</code>）てから下のボタンを押してください。
              </li>
            </ol>
          </>
        ) : (
          <>
            <div className="section-label">
              接続手順（{role === "peripheral" ? "子機／ペリフェラル" : "手動ブートローダーモード"}）
            </div>
            <ol className="guide-list">
              {isSecondHalf && (
                <li>
                  1 台目（{previousHalfLabel}）の USB ケーブルを PC から外します。
                </li>
              )}
              <li>
                <strong>{sideJa}</strong> を USB-C ケーブルで PC に接続します。
              </li>
              <li>
                <strong>{sideJa}</strong> の基板上にある <strong>リセットボタンを素早く 2 回押し</strong> てブートローダーモードに入ります。
              </li>
              <li>
                下のボタンから表示される <code>USB シリアル デバイス (COMx)</code> を選択すると自動で書き込みが始まります
                {doReset && resetIsAutoboot && !resetAlreadyDone
                  ? "（リセット後の 2 回目ブートローダー移行も自動で行われます）"
                  : ""}
                。
              </li>
            </ol>
          </>
        )}
      </div>

      {/* Primary action buttons */}
      <div className="flash-actions">
        {autoBootPort && !busy && (
          <button
            type="button"
            className="btn btn-success btn-lg"
            onClick={() => void runFlashWithPort(autoBootPort, resetAlreadyDone)}
          >
            ⚡ ブートローダー自動検出済み — このまま{resetAlreadyDone ? "本ファームを" : ""}書き込む
          </button>
        )}

        {role === "central" && !needsManualBoot && !resetAlreadyDone && (
          <>
            {autoZmkPort && !autoBootPort && !busy && (
              <button
                type="button"
                className="btn btn-primary btn-lg"
                onClick={() => void runFlashWithPort(autoZmkPort)}
              >
                🔄 検出済みキーボードへ自動移行して書き込む
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary btn-lg"
              disabled={busy}
              onClick={() => void handlePickAndFlash("auto_central")}
            >
              {busy ? "書き込み中…" : "ポートを選択して書き込み開始（自動移行／ブートローダー両対応）"}
            </button>
          </>
        )}

        {(role === "peripheral" || needsManualBoot || resetAlreadyDone) && (
          <button
            type="button"
            className="btn btn-primary btn-lg"
            disabled={busy}
            onClick={() => void handlePickAndFlash("bootloader", resetAlreadyDone)}
          >
            {busy
              ? "書き込み中…"
              : resetAlreadyDone
                ? "ブートローダーを選択して本ファームを書き込む"
                : "ブートローダーポートを選択して書き込み開始"}
          </button>
        )}

        {role === "central" && !needsManualBoot && !resetAlreadyDone && !busy && (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void handlePickAndFlash("bootloader")}
          >
            ブートローダー（2886:0044）のみ表示して選ぶ
          </button>
        )}

        {busy && (
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => abortRef.current?.abort()}
          >
            中断
          </button>
        )}
      </div>

      {/* Live stage & progress */}
      {(busy || stage !== "idle") && (
        <div className="stage-panel">
          <div className="stage-title">
            <span className="spinner" aria-hidden="true" />
            <strong>{STAGE_LABEL[stage]}</strong>
          </div>
          {stageMessage && <p className="stage-desc">{stageMessage}</p>}

          {progress && (
            <div className="progress-box">
              <div className="progress-head">
                <span>
                  {progress.phase === "erasing"
                    ? "フラッシュ消去中（数秒お待ちください）…"
                    : progress.phase === "finalize"
                      ? "検証・再起動中…"
                      : `転送中: ${(progress.bytesSent / 1024).toFixed(1)} / ${(progress.bytesTotal / 1024).toFixed(1)} KB`}
                </span>
                <span>
                  {progress.percent.toFixed(0)}% ({(progress.bytesPerSec / 1024).toFixed(1)} KB/s)
                </span>
              </div>
              <div className="progress-track">
                <div
                  className={`progress-fill ${progress.phase === "erasing" ? "indeterminate" : ""}`}
                  style={{ width: progress.phase === "erasing" ? "100%" : `${progress.percent}%` }}
                />
              </div>
            </div>
          )}
        </div>
      )}

      <div className="wizard-nav">
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onBack}>
          ← 戻る
        </button>
        <div className="muted">
          書き込み完了まで USB ケーブルを抜かないでください。
        </div>
      </div>
    </section>
  );
}
