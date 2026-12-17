import { useState } from "react";

type OsTab = "windows" | "macos" | "android" | "ios";

function detectDefaultOs(): OsTab {
  if (typeof navigator === "undefined") return "windows";
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes("iphone") || ua.includes("ipad") || ua.includes("ipod")) return "ios";
  if (ua.includes("android")) return "android";
  if (ua.includes("mac os") || ua.includes("macintosh")) return "macos";
  return "windows";
}

interface BlePairingWarningProps {
  deviceName: string;
  confirmed: boolean;
  onConfirmChange: (checked: boolean) => void;
  onBack: () => void;
  onNext: () => void;
}

export function BlePairingWarning({
  deviceName,
  confirmed,
  onConfirmChange,
  onBack,
  onNext,
}: BlePairingWarningProps) {
  const [osTab, setOsTab] = useState<OsTab>(() => detectDefaultOs());

  return (
    <section className="card wizard-card">
      <div className="step-eyebrow">STEP 2 / 5 — リセット実行前の重要確認</div>
      <h2>PC・スマホ側の Bluetooth ペアリング情報を削除してください</h2>

      <div className="alert alert-danger">
        <strong>なぜ削除が必要ですか？</strong>
        <br />
        設定リセット（<code>settings_reset</code>）を実行すると、キーボード側の Bluetooth 暗号鍵が消去されます。
        <strong>
          接続していた PC・スマートフォン・タブレット側に古いペアリング情報（<code>{deviceName}</code>）が残っていると、古い鍵で再接続を繰り返して接続が固まる・ペアリングできない原因になります。
        </strong>
      </div>

      <div className="os-guide-box">
        <div className="os-tabs" role="tablist">
          {(
            [
              ["windows", "Windows"],
              ["macos", "macOS"],
              ["android", "Android"],
              ["ios", "iOS / iPadOS"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={osTab === id}
              className={`tab-btn ${osTab === id ? "active" : ""}`}
              onClick={() => setOsTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="os-guide-body">
          {osTab === "windows" && (
            <ol className="guide-list">
              <li>
                <strong>設定 → Bluetooth とデバイス → デバイス</strong> を開きます。
              </li>
              <li>
                一覧にある <code>{deviceName}</code> の右側メニュー（<code>…</code>）から{" "}
                <strong>「デバイスの削除」</strong> をクリックします。
              </li>
              <li>複数のスロットで別 PC・スマホにも登録していた場合は、そちらからも削除してください。</li>
            </ol>
          )}
          {osTab === "macos" && (
            <ol className="guide-list">
              <li>
                <strong>システム設定 → Bluetooth</strong> を開きます。
              </li>
              <li>
                <code>{deviceName}</code> の右側の <code>i</code> アイコン →{" "}
                <strong>「このデバイスの登録を解除」</strong> をクリックします。
              </li>
              <li>他にもペアリング済みの端末がある場合は、同様に登録を解除してください。</li>
            </ol>
          )}
          {osTab === "android" && (
            <ol className="guide-list">
              <li>
                <strong>設定 → 接続済みのデバイス</strong> を開きます。
              </li>
              <li>
                <code>{deviceName}</code> の歯車アイコン → <strong>「削除」</strong>（または「ペア設定を解除」）をタップします。
              </li>
            </ol>
          )}
          {osTab === "ios" && (
            <ol className="guide-list">
              <li>
                <strong>設定 → Bluetooth</strong> を開きます。
              </li>
              <li>
                <code>{deviceName}</code> の右側の <code>i</code> アイコン →{" "}
                <strong>「このデバイスの登録を解除」</strong> をタップします。
              </li>
            </ol>
          )}
        </div>
      </div>

      <label className="confirm-gate">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(e) => onConfirmChange(e.target.checked)}
        />
        <span>
          <strong>確認しました：</strong>接続していたすべての PC・スマホの Bluetooth 設定から既存の{" "}
          <code>{deviceName}</code> を削除しました（または書き込み完了直後に削除してから再ペアリングします）。
        </span>
      </label>

      <div className="wizard-nav">
        <button type="button" className="btn btn-secondary" onClick={onBack}>
          ← 戻る
        </button>
        <button type="button" className="btn btn-primary btn-lg" disabled={!confirmed} onClick={onNext}>
          確認してインストールへ進む →
        </button>
      </div>
    </section>
  );
}
