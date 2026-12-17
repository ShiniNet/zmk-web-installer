import { useEffect, useRef, useState } from "react";
import type { SerialPort } from "../types/webSerial";
import {
  flashUf2ViaSerialDfu,
  formatPortLabel,
  SEEED_USB_VID,
  trigger1200BaudTouch,
  XIAO_NRF52_BOOTLOADER_PID,
  type DfuProgress,
} from "../dfu/nrfSerialDfu";
import { loadFirmwareBundle, type LoadedFirmwareEntry } from "../dfu/zipLoader";

interface DevFirmwareItem {
  relPath: string;
  size: number;
}

interface DebugToolPanelProps {
  logs: string[];
  onLog: (msg: string) => void;
  onClearLogs: () => void;
  grantedPorts: SerialPort[];
  eventCounts: { connect: number; disconnect: number };
  onRefreshPorts: () => Promise<void>;
}

export function DebugToolPanel({
  logs,
  onLog,
  onClearLogs,
  grantedPorts,
  eventCounts,
  onRefreshPorts,
}: DebugToolPanelProps) {
  const [devFiles, setDevFiles] = useState<DevFirmwareItem[]>([]);
  const [entries, setEntries] = useState<LoadedFirmwareEntry[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [selectedPort, setSelectedPort] = useState<SerialPort | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<DfuProgress | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const logEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [logs]);

  useEffect(() => {
    fetch("./__dev-firmware/index.json")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { files?: DevFirmwareItem[] } | null) => {
        if (data?.files) setDevFiles(data.files);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!selectedPort || !grantedPorts.includes(selectedPort)) {
      setSelectedPort(grantedPorts[0] ?? null);
    }
  }, [grantedPorts, selectedPort]);

  const loadDevFile = async (relPath: string) => {
    setMsg(null);
    const res = await fetch(`./__dev-firmware/${encodeURI(relPath)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const loaded = loadFirmwareBundle(bytes, relPath.split("/").pop() || relPath);
    setEntries(loaded);
    setSelectedIdx(0);
    onLog(`[Debug] Loaded ${relPath} (${loaded[0].parsed.bin.length}B)`);
  };

  const handleRequestAnyPort = async (bootloaderOnly: boolean) => {
    if (!navigator.serial) return;
    try {
      const port = await navigator.serial.requestPort(
        bootloaderOnly
          ? { filters: [{ usbVendorId: SEEED_USB_VID, usbProductId: XIAO_NRF52_BOOTLOADER_PID }] }
          : {},
      );
      setSelectedPort(port);
      onLog(`[Debug] Selected ${formatPortLabel(port)}`);
      await onRefreshPorts();
    } catch {
      // Cancelled
    }
  };

  const handleSingleFlash = async () => {
    const entry = entries[selectedIdx];
    if (!entry || !selectedPort) return;
    setBusy(true);
    setMsg(null);
    setProgress(null);
    try {
      const r = await flashUf2ViaSerialDfu(selectedPort, entry.parsed, {
        onProgress: setProgress,
        onLog,
      });
      setMsg(`完了: ${entry.fileName} (${(r.elapsedMs / 1000).toFixed(2)}秒)`);
    } catch (err) {
      setMsg(`エラー: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
      await onRefreshPorts();
    }
  };

  const handleTouch1200 = async () => {
    if (!selectedPort) return;
    setBusy(true);
    setMsg(null);
    try {
      await trigger1200BaudTouch(selectedPort, onLog);
      setMsg("1200bps タッチ送信完了");
    } catch (err) {
      setMsg(`エラー: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
      await onRefreshPorts();
    }
  };

  return (
    <details className="debug-drawer">
      <summary>開発者・トラブルシュート用パネル（通信ログ / 単体 DFU / 1200bps テスト）</summary>
      <div className="debug-body">
        <div className="debug-grid">
          <div>
            <div className="section-label">
              許可済みポート (`getPorts()`) — 接続: {eventCounts.connect} / 切断: {eventCounts.disconnect}
            </div>
            <div className="controls-row">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() => void handleRequestAnyPort(true)}
              >
                Bootloader 選択
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() => void handleRequestAnyPort(false)}
              >
                全ポートから選択
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy || !selectedPort}
                onClick={() => void handleTouch1200()}
              >
                1200bps 送信
              </button>
            </div>
            <ul className="port-list compact">
              {grantedPorts.length === 0 && <li className="muted">なし</li>}
              {grantedPorts.map((p, i) => (
                <li key={i} className={p === selectedPort ? "port-item selected" : "port-item"}>
                  <button
                    type="button"
                    className="port-select-btn"
                    onClick={() => setSelectedPort(p)}
                  >
                    {p === selectedPort ? "● " : "○ "}
                    {formatPortLabel(p)}
                  </button>
                </li>
              ))}
            </ul>
          </div>

          {devFiles.length > 0 && (
            <div>
              <div className="section-label">ローカル `firmware/` 単体書き込み（Dev 専用）</div>
              <div className="chip-row">
                {devFiles.map((f) => (
                  <button
                    key={f.relPath}
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy}
                    onClick={() => void loadDevFile(f.relPath)}
                  >
                    {f.relPath}
                  </button>
                ))}
              </div>
              {entries[selectedIdx] && (
                <div className="controls-row" style={{ marginTop: 8 }}>
                  <button
                    type="button"
                    className="btn btn-success btn-sm"
                    disabled={busy || !selectedPort}
                    onClick={() => void handleSingleFlash()}
                  >
                    単体 DFU 書込: {entries[selectedIdx].fileName}
                  </button>
                </div>
              )}
              {progress && (
                <div className="muted" style={{ marginTop: 6 }}>
                  {progress.phase}: {progress.percent.toFixed(0)}%
                </div>
              )}
              {msg && <div className="muted" style={{ marginTop: 6 }}>{msg}</div>}
            </div>
          )}
        </div>

        <div className="log-header" style={{ marginTop: 14 }}>
          <div className="section-label" style={{ margin: 0 }}>通信・DFU プロトコルログ</div>
          <div className="controls-row">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void navigator.clipboard?.writeText(logs.join("\n"))}
            >
              ログをコピー
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={onClearLogs}>
              クリア
            </button>
          </div>
        </div>
        <pre className="log-view">
          {logs.length === 0 ? "（ログはまだありません）" : logs.join("\n")}
          <div ref={logEndRef} />
        </pre>
      </div>
    </details>
  );
}
