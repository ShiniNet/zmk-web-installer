import { useState, type RefObject } from "react";
import type { BrowserNotice } from "../browserSupport";

interface BrowserCompatBannerProps {
  notice: BrowserNotice;
  releaseUrl?: string;
  releaseTag?: string;
  onOpenCompatList?: () => void;
}

export function BrowserCompatBanner({
  notice,
  releaseUrl,
  releaseTag,
  onOpenCompatList,
}: BrowserCompatBannerProps) {
  const [copied, setCopied] = useState(false);

  const handleCopyUrl = async () => {
    const url = typeof window !== "undefined" ? window.location.href : "";
    if (!url) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        const ta = document.createElement("textarea");
        ta.value = url;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  };

  const alertClass =
    notice.severity === "danger"
      ? "alert-danger"
      : notice.severity === "warn"
        ? "alert-warn"
        : "alert-info";

  const hasActions =
    Boolean(notice.showCopyUrlButton) ||
    Boolean(notice.showManualReleaseLink && releaseUrl) ||
    Boolean(notice.showCompatListButton && onOpenCompatList);

  return (
    <div className={`alert ${alertClass} compat-banner`} role="status">
      <div className="compat-banner-title">
        {notice.severity === "danger" ? "⚠️ " : notice.severity === "warn" ? "⚠️ " : "ℹ️ "}
        {notice.title}
      </div>
      <p className="compat-banner-body">{notice.body}</p>
      {hasActions && (
        <div className="compat-banner-actions">
          {notice.showManualReleaseLink && releaseUrl && (
            <a
              href={releaseUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-primary btn-sm"
            >
              公式リリース ZIP を開く{releaseTag ? `（${releaseTag}）` : ""} ↗
            </a>
          )}
          {notice.showCopyUrlButton && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => void handleCopyUrl()}
            >
              {copied ? "✓ URL をコピーしました" : "このページの URL をコピー"}
            </button>
          )}
          {notice.showCompatListButton && onOpenCompatList && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onOpenCompatList}
            >
              対応 OS・ブラウザ一覧を見る ↓
            </button>
          )}
        </div>
      )}
    </div>
  );
}

interface EnvironmentGuideProps {
  releasesUrl: string;
  guideUrl?: string;
  compatOpen: boolean;
  onCompatOpenChange: (open: boolean) => void;
  compatDetailsRef?: RefObject<HTMLDetailsElement | null>;
}

export function EnvironmentGuide({
  releasesUrl,
  guideUrl,
  compatOpen,
  onCompatOpenChange,
  compatDetailsRef,
}: EnvironmentGuideProps) {
  return (
    <section className="env-guide-stack" aria-label="対応環境とトラブルシューティング">
      <details
        ref={compatDetailsRef}
        className="guide-drawer"
        open={compatOpen}
        onToggle={(e) => onCompatOpenChange(e.currentTarget.open)}
      >
        <summary>対応 OS・ブラウザ一覧（USB / Web Serial API 専用）</summary>
        <div className="guide-drawer-body">
          <p className="muted" style={{ marginTop: 0, marginBottom: 12 }}>
            本ツールはキーボードのブートローダーへ USB 経由（Web Serial API）で直接書き込みます。
            <strong>PC 版 Google Chrome / Microsoft Edge</strong> を推奨しています（Trackpad Studio と異なり、Bluetooth / Bluefy 経由での書き込みはできません）。
          </p>

          <div className="compat-table-wrap">
            <table className="compat-table">
              <thead>
                <tr>
                  <th>OS</th>
                  <th>ブラウザ</th>
                  <th>自動書き込み</th>
                  <th>備考</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Windows 10 / 11</td>
                  <td>Chrome / Edge / Firefox 151+</td>
                  <td><span className="compat-ok">◎ 対応</span></td>
                  <td>Chrome / Edge 推奨（追加ドライバ不要）</td>
                </tr>
                <tr>
                  <td>macOS</td>
                  <td>Chrome / Edge / Firefox 151+</td>
                  <td><span className="compat-ok">◎ 対応</span></td>
                  <td>Safari は非対応</td>
                </tr>
                <tr>
                  <td>ChromeOS</td>
                  <td>Chrome</td>
                  <td><span className="compat-ok">◎ 対応</span></td>
                  <td>標準ブラウザでそのまま利用可能</td>
                </tr>
                <tr>
                  <td>Linux</td>
                  <td>Chrome / Edge / Firefox 151+</td>
                  <td><span className="compat-ok">◎ 対応</span></td>
                  <td><code>dialout</code>（Arch 系は <code>uucp</code>）権限が必要</td>
                </tr>
                <tr>
                  <td>PC（非対応ブラウザ）</td>
                  <td>Safari / Firefox 150 以下</td>
                  <td><span className="compat-ng">✕ 非対応</span></td>
                  <td>Web Serial API 未実装のため対応ブラウザを利用</td>
                </tr>
                <tr>
                  <td>Android</td>
                  <td>Chrome 148+ / その他</td>
                  <td><span className="compat-partial">△ 環境依存</span></td>
                  <td>
                    Chrome 148 以降は USB-OTG で自動書き込み可（端末依存）。不可の場合は{" "}
                    <a href={releasesUrl} target="_blank" rel="noopener noreferrer" className="inline-link">
                      GitHub Releases ↗
                    </a>{" "}
                    から ZIP を取得し <code>XIAO-BOOT</code> へ手動コピー可
                  </td>
                </tr>
                <tr>
                  <td>iOS / iPadOS</td>
                  <td>Safari / Chrome / Bluefy</td>
                  <td><span className="compat-ng">✕ 非対応</span></td>
                  <td>OS の USB 制限により非対応（Bluefy も BLE 専用のため不可）</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </details>

      <details className="guide-drawer">
        <summary>接続できないとき・困ったときは（よくある原因と対処）</summary>
        <div className="guide-drawer-body">
          <dl className="troubleshoot-list">
            <div>
              <dt>「ポートを開けませんでした」とエラーが出る（ポート競合）</dt>
              <dd>
                <strong>DYA Studio・IQS9151 Trackpad Studio・ZMK Studio・シリアルモニタ</strong> などの別タブやアプリがキーボードに接続しているとポート競合で失敗します。他のタブを閉じてから再試行してください。
              </dd>
            </div>
            <div>
              <dt>ポート一覧にキーボードやブートローダーが表示されない</dt>
              <dd>
                <strong>充電専用 USB-C ケーブル</strong> ではなく、<strong>データ通信対応ケーブル</strong> を使用しているか確認してください。また USB ハブ経由で認識が不安定な場合は PC の USB ポートへ直接接続してください。
              </dd>
            </div>
            <div>
              <dt>自動でブートローダーに切り替わらない</dt>
              <dd>
                旧バージョン（v1.x 等）や新品の XIAO BLE は自動移行（1200bps）に未対応です。基板上の <strong>リセットボタンを素早く 2 回押し</strong> てブートローダーに入ってからポートを選択してください。一度本ツール対応版を書き込めば、次回以降は自動で切り替わります。
              </dd>
            </div>
            <div>
              <dt>Linux でポートを開けない（Access denied / Failed to open）</dt>
              <dd>
                現在のユーザーを <code>dialout</code>（Arch 系では <code>uucp</code>）グループに追加して再ログインしてください（例: <code>sudo usermod -aG dialout $USER</code>）。
              </dd>
            </div>
            <div>
              <dt>設定リセット後に PC / スマホと Bluetooth 再接続できない</dt>
              <dd>
                リセット実行時は PC・スマホ側 OS の Bluetooth 設定から古い <code>LalapadGen2</code> のペアリング情報を削除してから再ペアリングしてください。
              </dd>
            </div>
          </dl>
          {guideUrl && (
            <div className="troubleshoot-footer">
              詳しい使い方・デフォルトキーマップは{" "}
              <a href={guideUrl} target="_blank" rel="noopener noreferrer" className="inline-link">
                LaLaPadGen2 使い方ガイド ↗
              </a>{" "}
              をご覧ください。
            </div>
          )}
        </div>
      </details>
    </section>
  );
}
