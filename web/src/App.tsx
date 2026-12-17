import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SerialPort } from "./types/webSerial";
import {
  buildBrowserNotice,
  detectBrowserSupport,
  detectIsBrave,
} from "./browserSupport";
import {
  fetchKeyboardManifest,
  getKeyboardById,
  KEYBOARD_CATALOG,
  resolveLocalBundlePlan,
  resolveReleaseFirmwarePlan,
} from "./catalog/releaseLoader";
import type {
  KeyboardReleaseManifest,
  ResolvedFirmwarePlan,
} from "./catalog/types";
import { BlePairingWarning } from "./components/BlePairingWarning";
import { DebugToolPanel } from "./components/DebugToolPanel";
import { BrowserCompatBanner, EnvironmentGuide } from "./components/EnvironmentGuide";
import { HalfFlashStep, type HalfFlashCompletion } from "./components/HalfFlashStep";
import { formatPortLabel } from "./dfu/nrfSerialDfu";

type WizardStep = "setup" | "ble_warning" | "flash_central" | "flash_peripheral" | "done";
type SourceMode = "release" | "local";

function nowTime(): string {
  const d = new Date();
  return d.toTimeString().slice(0, 8) + "." + String(d.getMilliseconds()).padStart(3, "0");
}

function getInitialKeyboardId(): string {
  if (typeof window === "undefined") return KEYBOARD_CATALOG.keyboards[0].id;
  const param = new URLSearchParams(window.location.search).get("keyboard");
  return getKeyboardById(param).id;
}

function getInitialShowPrereleases(): boolean {
  if (typeof window === "undefined") return false;
  const param = (new URLSearchParams(window.location.search).get("prerelease") ?? "").toLowerCase();
  return param === "1" || param === "true" || param === "yes";
}

export default function App() {
  const browserSupport = useMemo(() => detectBrowserSupport(), []);
  const [isBrave, setIsBrave] = useState(false);
  const [compatListOpen, setCompatListOpen] = useState(false);
  const compatDetailsRef = useRef<HTMLDetailsElement | null>(null);

  const handleOpenCompatList = useCallback(() => {
    setCompatListOpen(true);
    window.requestAnimationFrame(() => {
      compatDetailsRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  }, []);

  useEffect(() => {
    let active = true;
    void detectIsBrave().then((result) => {
      if (active) setIsBrave(result);
    });
    return () => {
      active = false;
    };
  }, []);

  const browserNotice = useMemo(
    () => buildBrowserNotice(browserSupport, isBrave),
    [browserSupport, isBrave],
  );
  const canFlashInBrowser = browserSupport.canFlash;

  const [step, setStep] = useState<WizardStep>("setup");
  const [keyboardId, setKeyboardId] = useState<string>(() => getInitialKeyboardId());
  const keyboard = getKeyboardById(keyboardId);

  const [sourceMode, setSourceMode] = useState<SourceMode>("release");
  const [manifest, setManifest] = useState<KeyboardReleaseManifest | null>(null);
  const [manifestLoading, setManifestLoading] = useState<boolean>(true);
  const [showPrereleases, setShowPrereleases] = useState<boolean>(() => getInitialShowPrereleases());
  const [selectedTag, setSelectedTag] = useState<string>("");
  const [variantId, setVariantId] = useState<"right_central" | "left_central">("right_central");
  const [doReset, setDoReset] = useState<boolean>(true);
  const [bleWarningConfirmed, setBleWarningConfirmed] = useState<boolean>(false);

  // Local ZIP / UF2 state
  const [localPlan, setLocalPlan] = useState<ResolvedFirmwarePlan | null>(null);
  const [localWarnings, setLocalWarnings] = useState<string[]>([]);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [preparing, setPreparing] = useState<boolean>(false);

  // Active resolved plan for flashing steps
  const [activePlan, setActivePlan] = useState<ResolvedFirmwarePlan | null>(null);
  const [centralResult, setCentralResult] = useState<HalfFlashCompletion | null>(null);
  const [peripheralResult, setPeripheralResult] = useState<HalfFlashCompletion | null>(null);
  const [showCentralDoneModal, setShowCentralDoneModal] = useState<boolean>(false);

  // Serial port tracking
  const [grantedPorts, setGrantedPorts] = useState<SerialPort[]>([]);
  const [eventCounts, setEventCounts] = useState({ connect: 0, disconnect: 0 });
  const [logs, setLogs] = useState<string[]>([]);

  const appendLog = useCallback((msg: string) => {
    setLogs((prev) => [...prev.slice(-400), `[${nowTime()}] ${msg}`]);
  }, []);

  const refreshPorts = useCallback(async () => {
    if (!navigator.serial) return;
    try {
      const ports = await navigator.serial.getPorts();
      setGrantedPorts(ports);
    } catch (err) {
      appendLog(`getPorts() error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [appendLog]);

  useEffect(() => {
    if (!navigator.serial) return;
    void refreshPorts();
    const onConnect = (ev: Event) => {
      const target = ev.target as SerialPort | null;
      setEventCounts((c) => ({ ...c, connect: c.connect + 1 }));
      appendLog(`EVENT serial.connect -> ${target ? formatPortLabel(target) : "unknown"}`);
      void refreshPorts();
    };
    const onDisconnect = (ev: Event) => {
      const target = ev.target as SerialPort | null;
      setEventCounts((c) => ({ ...c, disconnect: c.disconnect + 1 }));
      appendLog(`EVENT serial.disconnect -> ${target ? formatPortLabel(target) : "unknown"}`);
      void refreshPorts();
    };
    navigator.serial.addEventListener("connect", onConnect);
    navigator.serial.addEventListener("disconnect", onDisconnect);
    return () => {
      navigator.serial?.removeEventListener("connect", onConnect);
      navigator.serial?.removeEventListener("disconnect", onDisconnect);
    };
  }, [appendLog, refreshPorts]);

  // Load mirrored release manifest for selected keyboard
  useEffect(() => {
    let cancelled = false;
    setManifestLoading(true);
    setSetupError(null);
    fetchKeyboardManifest(keyboardId)
      .then((m) => {
        if (cancelled) return;
        setManifest(m);
        if (m && m.releases.length > 0) {
          const hasStable = m.releases.some((r) => !r.prerelease);
          const hasPre = m.releases.some((r) => r.prerelease);
          const effectiveShowPre = getInitialShowPrereleases() || (!hasStable && hasPre);
          setShowPrereleases(effectiveShowPre);
          const visible = effectiveShowPre ? m.releases : m.releases.filter((r) => !r.prerelease);
          const first = visible[0] ?? m.releases[0];
          setSelectedTag(first.tag);
          if (!first.variants[variantId]) {
            const avail = Object.keys(first.variants)[0] as "right_central" | "left_central" | undefined;
            if (avail) setVariantId(avail);
          }
          appendLog(
            `Loaded manifest for ${keyboardId} (${m.releases.length} release(s)${m.isDevLocal ? ", dev-local" : ""})`,
          );
        } else {
          setSelectedTag("");
        }
      })
      .finally(() => {
        if (!cancelled) setManifestLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [keyboardId]); // eslint-disable-line react-hooks/exhaustive-deps

  const allReleases = manifest?.releases ?? [];
  const hasStableReleases = allReleases.some((r) => !r.prerelease);
  const hasPrereleases = allReleases.some((r) => r.prerelease);
  const visibleReleases = showPrereleases
    ? allReleases
    : allReleases.filter((r) => !r.prerelease);
  const selectedRelease =
    visibleReleases.find((r) => r.tag === selectedTag) ?? visibleReleases[0] ?? null;

  // Keep selectedTag in sync when toggling pre-release visibility
  useEffect(() => {
    if (visibleReleases.length === 0) return;
    if (!visibleReleases.some((r) => r.tag === selectedTag)) {
      setSelectedTag(visibleReleases[0].tag);
    }
  }, [showPrereleases, visibleReleases, selectedTag]);

  // Ensure variantId stays valid when release tag changes
  useEffect(() => {
    if (!selectedRelease) return;
    if (!selectedRelease.variants[variantId]) {
      const firstKey = Object.keys(selectedRelease.variants)[0] as "right_central" | "left_central" | undefined;
      if (firstKey) setVariantId(firstKey);
    }
  }, [selectedRelease, variantId]);

  const handleLocalFile = async (file: File | null) => {
    if (!file) return;
    setSetupError(null);
    setLocalWarnings([]);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const { plan, warnings } = await resolveLocalBundlePlan(bytes, file.name, variantId, true);
      setLocalPlan(plan);
      setLocalWarnings(warnings);
      appendLog(
        `Loaded local bundle "${file.name}" -> variant=${plan.variantId}, central=${plan.centralUf2.fileName}, peripheral=${plan.peripheralUf2?.fileName ?? "none"}`,
      );
    } catch (err) {
      setLocalPlan(null);
      const msg = err instanceof Error ? err.message : String(err);
      setSetupError(msg);
      appendLog(`ERROR loading local file: ${msg}`);
    }
  };

  const handleProceedFromSetup = async () => {
    setSetupError(null);
    setPreparing(true);
    try {
      let plan: ResolvedFirmwarePlan;
      if (sourceMode === "release") {
        if (!selectedRelease) {
          throw new Error("選択できる公式リリースがありません。「ローカル ZIP / .uf2」タブから指定してください。");
        }
        appendLog(`Fetching & verifying release ${selectedRelease.tag} (${variantId})...`);
        plan = await resolveReleaseFirmwarePlan(selectedRelease, variantId, true);
      } else {
        if (!localPlan) {
          throw new Error("先にローカルの `.zip` または `.uf2` ファイルを読み込んでください。");
        }
        plan = localPlan;
      }

      setActivePlan(plan);
      setCentralResult(null);
      setPeripheralResult(null);
      setBleWarningConfirmed(false);
      appendLog(
        `Prepared install plan: ${plan.sourceLabel} | Central=${plan.centralUf2.fileName} (${plan.centralSide}) | Peripheral=${plan.peripheralUf2?.fileName ?? "none"} | Reset=${doReset ? plan.resetUf2?.fileName ?? "none" : "OFF"}`,
      );

      if (doReset) {
        setStep("ble_warning");
      } else {
        setStep("flash_central");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setSetupError(msg);
      appendLog(`Prepare plan error: ${msg}`);
    } finally {
      setPreparing(false);
    }
  };

  const resetWizard = () => {
    setStep("setup");
    setActivePlan(null);
    setCentralResult(null);
    setPeripheralResult(null);
    setBleWarningConfirmed(false);
    setShowCentralDoneModal(false);
  };

  const stepItems: Array<{ id: WizardStep; num: number; label: string; skipped?: boolean }> = [
    { id: "setup", num: 1, label: "ファーム選択" },
    { id: "ble_warning", num: 2, label: "BLE 注意確認", skipped: !doReset },
    { id: "flash_central", num: 3, label: "1台目（親機）" },
    {
      id: "flash_peripheral",
      num: 4,
      label: "2台目（子機）",
      skipped: Boolean(activePlan && !activePlan.peripheralUf2),
    },
    { id: "done", num: 5, label: "完了" },
  ];
  const currentStepIdx = stepItems.findIndex((s) => s.id === step);

  return (
    <div className="container">
      <header className="header">
        <div className="header-top">
          <div>
            <span className="badge">ZMK Web Installer</span>
            <h1>{keyboard.name} ファームウェア自動インストーラー</h1>
            <p className="subtitle">
              ブラウザから USB-C 接続だけで XIAO BLE（nRF52840）へ安全にファームウェアを書き込みます
            </p>
          </div>
          {KEYBOARD_CATALOG.keyboards.length > 1 && (
            <div className="kb-switcher">
              <label htmlFor="kb-select">対象機種</label>
              <select
                id="kb-select"
                value={keyboardId}
                disabled={step !== "setup"}
                onChange={(e) => setKeyboardId(e.target.value)}
              >
                {KEYBOARD_CATALOG.keyboards.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.name}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* 5-step progress indicator */}
        <nav className="stepper" aria-label="インストール手順">
          {stepItems.map((item, idx) => {
            const isActive = item.id === step;
            const isDone = idx < currentStepIdx && !item.skipped;
            return (
              <div
                key={item.id}
                className={`stepper-item ${isActive ? "active" : ""} ${isDone ? "done" : ""} ${item.skipped ? "skipped" : ""}`}
              >
                <span className="stepper-num">{isDone ? "✓" : item.num}</span>
                <span className="stepper-label">{item.label}</span>
              </div>
            );
          })}
        </nav>
      </header>

      {browserNotice && (
        <BrowserCompatBanner
          notice={browserNotice}
          releaseUrl={
            selectedRelease?.htmlUrl && selectedRelease.htmlUrl !== "#"
              ? selectedRelease.htmlUrl
              : `https://github.com/${keyboard.repo}/releases`
          }
          releaseTag={selectedRelease?.tag}
          onOpenCompatList={handleOpenCompatList}
        />
      )}

      {/* STEP 1: Setup */}
      {step === "setup" && (
        <section className="card wizard-card">
          <div className="step-eyebrow">STEP 1 / 5 — ファームウェアとオプションを選択</div>
          <h2>書き込むファームウェアを選んでください</h2>

          {setupError && (
            <div className="alert alert-danger">
              <strong>エラー:</strong> {setupError}
            </div>
          )}

          <div className="source-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={sourceMode === "release"}
              className={`tab-btn ${sourceMode === "release" ? "active" : ""}`}
              onClick={() => setSourceMode("release")}
            >
              公式リリースから自動取得（推奨）
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sourceMode === "local"}
              className={`tab-btn ${sourceMode === "local" ? "active" : ""}`}
              onClick={() => setSourceMode("local")}
            >
              ローカル ZIP / .uf2 を指定（デバッグ・カスタムビルド）
            </button>
          </div>

          {sourceMode === "release" ? (
            <div className="panel-section">
              {manifestLoading ? (
                <p className="muted">公式リリース一覧を読み込んでいます…</p>
              ) : manifest && manifest.releases.length > 0 ? (
                <>
                  {manifest.isDevLocal && (
                    <div className="alert alert-info">
                      ローカル開発モード：ワークスペース内の <code>firmware/</code> をリリース一覧として表示しています。
                    </div>
                  )}
                  <div className="form-row">
                    <label htmlFor="release-select">バージョン</label>
                    <select
                      id="release-select"
                      value={selectedRelease?.tag ?? ""}
                      onChange={(e) => setSelectedTag(e.target.value)}
                    >
                      {visibleReleases.map((rel) => (
                        <option key={rel.tag} value={rel.tag}>
                          {rel.name || rel.tag}
                          {rel.prerelease ? " [テスト版 / Pre-release]" : ""}
                        </option>
                      ))}
                    </select>
                    {hasPrereleases && hasStableReleases && (
                      <label className="inline-checkbox">
                        <input
                          type="checkbox"
                          checked={showPrereleases}
                          onChange={(e) => setShowPrereleases(e.target.checked)}
                        />
                        <span>プレリリース（テスト版）を表示</span>
                      </label>
                    )}
                  </div>

                  {selectedRelease && (
                    <>
                      {selectedRelease.prerelease && !manifest.isDevLocal && (
                        <div className="alert alert-warn" style={{ marginTop: 10, marginBottom: 0 }}>
                          <strong>テスト版（Pre-release）を選択中：</strong>
                          動作確認向けのプレリリースファームウェア（<code>{selectedRelease.tag}</code>）です。
                        </div>
                      )}
                      {selectedRelease.notesPreview && (
                        <p className="release-notes">{selectedRelease.notesPreview}</p>
                      )}

                      <div className="section-label" style={{ marginTop: 14 }}>
                        親機（セントラル）構成の選択
                      </div>
                      <div className="choice-grid">
                        {(["right_central", "left_central"] as const).map((vid) => {
                          const vSpec = keyboard.variants.find((v) => v.id === vid);
                          const available = Boolean(selectedRelease.variants[vid]);
                          const selected = variantId === vid;
                          return (
                            <button
                              key={vid}
                              type="button"
                              disabled={!available}
                              className={`choice-card ${selected ? "selected" : ""}`}
                              onClick={() => setVariantId(vid)}
                            >
                              <div className="choice-title">
                                {vSpec?.label ?? vid}
                                {vid === "right_central" && <span className="tag-default">標準</span>}
                              </div>
                              <div className="choice-desc">
                                {vid === "right_central"
                                  ? "右手側が親機（PC 接続・DYA Studio 接続先）、左手側が子機になります。"
                                  : "左手側が親機（PC 接続・DYA Studio 接続先）、右手側が子機になります。"}
                              </div>
                              {!available && <div className="choice-unavail">このバージョンには含まれていません</div>}
                            </button>
                          );
                        })}
                      </div>
                    </>
                  )}
                </>
              ) : (
                <div className="alert alert-warn">
                  公式リリースのミラーデータがまだ配置されていません。
                  <br />
                  GitHub Releases からダウンロードした ZIP（または GitHub Actions の <code>firmware.zip</code>）をお持ちの場合は、上の{" "}
                  <strong>「ローカル ZIP / .uf2 を指定」</strong> タブから直接読み込めます。
                </div>
              )}
            </div>
          ) : (
            <div className="panel-section">
              <div
                className="dropzone"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  void handleLocalFile(e.dataTransfer.files?.[0] ?? null);
                }}
              >
                <p>
                  ここに <strong>公式リリース ZIP</strong>・<strong>GitHub Actions 成果物 <code>firmware.zip</code></strong>・または単体{" "}
                  <strong><code>.uf2</code></strong> をドラッグ＆ドロップ
                </p>
                <input
                  type="file"
                  accept=".zip,.uf2"
                  onChange={(e) => void handleLocalFile(e.target.files?.[0] ?? null)}
                />
              </div>

              {localWarnings.map((w, i) => (
                <div key={i} className="alert alert-warn" style={{ marginTop: 10 }}>
                  {w}
                </div>
              ))}

              {localPlan && (
                <div className="bundle-summary">
                  <div className="section-label">読み込み結果（自動判定）</div>
                  <dl className="meta-grid">
                    <dt>ソース</dt>
                    <dd><code>{localPlan.sourceLabel}</code>（{localPlan.variantLabel}）</dd>
                    <dt>1台目（親機）</dt>
                    <dd>
                      <strong>{localPlan.centralSide === "right" ? "右手側" : "左手側"}</strong> →{" "}
                      <code>{localPlan.centralUf2.fileName}</code> ({(localPlan.centralUf2.bin.length / 1024).toFixed(1)} KB)
                    </dd>
                    <dt>2台目（子機）</dt>
                    <dd>
                      {localPlan.peripheralUf2 ? (
                        <>
                          <strong>{localPlan.peripheralSide === "right" ? "右手側" : "左手側"}</strong> →{" "}
                          <code>{localPlan.peripheralUf2.fileName}</code> ({(localPlan.peripheralUf2.bin.length / 1024).toFixed(1)} KB)
                        </>
                      ) : (
                        <span className="muted">なし（単体 UF2 モード）</span>
                      )}
                    </dd>
                    <dt>リセット用ファーム</dt>
                    <dd>
                      <code>{localPlan.resetUf2?.fileName ?? "なし"}</code>{" "}
                      {localPlan.resetIsAutoboot ? "（自動ブートローダー復帰対応）" : ""}
                    </dd>
                  </dl>
                </div>
              )}
            </div>
          )}

          {/* Reset selection */}
          <div className="panel-section">
            <div className="section-label">設定リセット（settings_reset）の実行有無</div>
            <div className="choice-grid">
              <button
                type="button"
                className={`choice-card ${doReset ? "selected" : ""}`}
                onClick={() => setDoReset(true)}
              >
                <div className="choice-title">
                  設定リセットを実行する <span className="tag-warn">初回・移行時推奨</span>
                </div>
                <div className="choice-desc">
                  v1.x からのアップデート、右手親機 ↔ 左手親機の切り替え、左右が繋がらないトラブル修復時に推奨。
                  <br />
                  ※ キーマップ・トラックパッド設定・BLE ペアリング情報が初期化されます（次画面で BLE 削除の注意を表示します）。
                </div>
              </button>

              <button
                type="button"
                className={`choice-card ${!doReset ? "selected" : ""}`}
                onClick={() => setDoReset(false)}
              >
                <div className="choice-title">リセットせず上書き更新する</div>
                <div className="choice-desc">
                  同じ構成（v2.x 同士）のマイナーアップデート向け。DYA Studio / Trackpad Studio の保存設定や BLE ペアリング情報を維持したまま更新します。
                </div>
              </button>
            </div>
          </div>

          <div className="wizard-nav">
            <div className="muted">
              {!canFlashInBrowser && browserNotice?.disabledReason ? (
                <span className="disabled-reason">{browserNotice.disabledReason}</span>
              ) : (
                <>
                  両手分を <strong>片方ずつ</strong> 順番に USB-C 接続して書き込みます。
                </>
              )}
            </div>
            <button
              type="button"
              className="btn btn-primary btn-lg"
              title={!canFlashInBrowser ? browserNotice?.disabledReason : undefined}
              disabled={
                !canFlashInBrowser ||
                preparing ||
                (sourceMode === "release" && !selectedRelease) ||
                (sourceMode === "local" && !localPlan)
              }
              onClick={() => void handleProceedFromSetup()}
            >
              {preparing ? "ファームウェア検証中…" : doReset ? "次へ（BLE ペアリング注意確認）→" : "インストール手順へ進む →"}
            </button>
          </div>
        </section>
      )}

      {/* STEP 2: BLE Pairing Deletion Warning */}
      {step === "ble_warning" && (
        <BlePairingWarning
          deviceName="LalapadGen2"
          confirmed={bleWarningConfirmed}
          onConfirmChange={setBleWarningConfirmed}
          onBack={() => setStep("setup")}
          onNext={() => setStep("flash_central")}
        />
      )}

      {/* STEP 3: 1st Half (Central) */}
      {step === "flash_central" && activePlan && (
        <HalfFlashStep
          key="central"
          stepNumber={3}
          totalSteps={5}
          side={activePlan.centralSide}
          role="central"
          isSecondHalf={false}
          targetUf2={activePlan.centralUf2}
          doReset={doReset}
          resetUf2={activePlan.resetUf2}
          resetIsAutoboot={activePlan.resetIsAutoboot}
          grantedPorts={grantedPorts}
          isLinux={browserSupport.isLinux}
          onPortsChanged={refreshPorts}
          onLog={appendLog}
          onBack={() => setStep(doReset ? "ble_warning" : "setup")}
          onComplete={(res) => {
            setCentralResult(res);
            if (activePlan.peripheralUf2) {
              setShowCentralDoneModal(true);
            } else {
              setStep("done");
            }
          }}
        />
      )}

      {/* Modal: Explicit notification when Central is done & prompt to swap cable to Peripheral */}
      {showCentralDoneModal && activePlan && centralResult && (
        <div className="modal-backdrop" role="presentation">
          <div
            className="modal-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="central-done-title"
          >
            <div className="modal-badge">1 台目（親機）完了</div>
            <h2 id="central-done-title">
              ✅ {activePlan.centralSide === "right" ? "右手側" : "左手側"}（親機）の書き込みが完了しました！
            </h2>
            <p className="modal-summary">
              <code>{centralResult.fileName}</code> の書き込みが正常に終了しました（
              {(centralResult.elapsedMs / 1000).toFixed(1)} 秒
              {centralResult.resetDone ? "・設定リセット済み" : ""}）。
            </p>

            <div className="modal-next-box">
              <div className="section-label">
                次に 2 台目（{activePlan.peripheralSide === "right" ? "右手側" : "左手側"}・子機）を書き込む準備をしてください
              </div>
              <ol className="guide-list">
                <li>
                  <strong>
                    1 台目（{activePlan.centralSide === "right" ? "右手側" : "左手側"}・親機）の USB-C ケーブルを PC から抜く
                  </strong>
                </li>
                <li>
                  <strong>
                    2 台目（{activePlan.peripheralSide === "right" ? "右手側" : "左手側"}・子機）の USB-C ケーブルを PC に接続する
                  </strong>
                </li>
              </ol>
            </div>

            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-primary btn-lg"
                onClick={() => {
                  setShowCentralDoneModal(false);
                  setStep("flash_peripheral");
                }}
              >
                ケーブルを差し替えました — 2 台目（子機）の書き込みへ進む →
              </button>
            </div>
          </div>
        </div>
      )}

      {/* STEP 4: 2nd Half (Peripheral) */}
      {step === "flash_peripheral" && activePlan && activePlan.peripheralUf2 && (
        <HalfFlashStep
          key="peripheral"
          stepNumber={4}
          totalSteps={5}
          side={activePlan.peripheralSide}
          role="peripheral"
          isSecondHalf={true}
          previousHalfLabel={`${activePlan.centralSide === "right" ? "右手側" : "左手側"}（親機）`}
          targetUf2={activePlan.peripheralUf2}
          doReset={doReset}
          resetUf2={activePlan.resetUf2}
          resetIsAutoboot={activePlan.resetIsAutoboot}
          grantedPorts={grantedPorts}
          isLinux={browserSupport.isLinux}
          onPortsChanged={refreshPorts}
          onLog={appendLog}
          onBack={() => setStep("flash_central")}
          onComplete={(res) => {
            setPeripheralResult(res);
            setStep("done");
          }}
        />
      )}

      {/* STEP 5: Done */}
      {step === "done" && activePlan && (
        <section className="card wizard-card">
          <div className="step-eyebrow">STEP 5 / 5 — 完了</div>
          <h2>🎉 ファームウェアのインストールが完了しました！</h2>

          <div className="alert alert-success">
            <strong>書き込み結果サマリー（{activePlan.variantLabel}）</strong>
            <ul className="result-list">
              {centralResult && (
                <li>
                  <strong>1台目（{activePlan.centralSide === "right" ? "右手" : "左手"}・親機）</strong>:{" "}
                  <code>{centralResult.fileName}</code>（{(centralResult.elapsedMs / 1000).toFixed(1)} 秒
                  {centralResult.resetDone ? "・設定リセット済み" : ""}）
                </li>
              )}
              {peripheralResult && (
                <li>
                  <strong>2台目（{activePlan.peripheralSide === "right" ? "右手" : "左手"}・子機）</strong>:{" "}
                  <code>{peripheralResult.fileName}</code>（{(peripheralResult.elapsedMs / 1000).toFixed(1)} 秒
                  {peripheralResult.resetDone ? "・設定リセット済み" : ""}）
                </li>
              )}
            </ul>
          </div>

          <div className="instruction-box">
            <div className="section-label">次のステップ（起動・ペアリング確認）</div>
            <ol className="guide-list">
              <li>USB-C ケーブルをキーボードから取り外します。</li>
              <li>
                <strong>親機側（{activePlan.centralSide === "right" ? "右手側" : "左手側"}）→ 子機側（{activePlan.peripheralSide === "right" ? "右手側" : "左手側"}）</strong>{" "}
                の順に電源スイッチを ON にし、左右が自動でペアリングされるのを数秒待ちます。
              </li>
              {doReset && (
                <li>
                  <strong>Bluetooth 再ペアリング：</strong>PC・スマホ側の Bluetooth 設定に古い <code>LalapadGen2</code> が残っていないことを確認したうえで、新しくペアリングしてください。
                </li>
              )}
              <li>キー入力・トラックパッド動作を確認し、必要に応じて下の Web ツールでキーマップや感度を調整してください。</li>
            </ol>
          </div>

          {keyboard.links && (
            <div className="link-cards">
              {keyboard.links.studio && (
                <a className="link-card" href={keyboard.links.studio} target="_blank" rel="noreferrer">
                  <strong>DYA Studio を開く ↗</strong>
                  <span>キーマップ・マクロ・コンボ・スリープ設定</span>
                </a>
              )}
              {keyboard.links.trackpadStudio && (
                <a className="link-card" href={keyboard.links.trackpadStudio} target="_blank" rel="noreferrer">
                  <strong>IQS9151 Trackpad Studio を開く ↗</strong>
                  <span>カーソル感度・回転・慣性・ジェスチャー詳細調整</span>
                </a>
              )}
              {keyboard.links.guide && (
                <a className="link-card" href={keyboard.links.guide} target="_blank" rel="noreferrer">
                  <strong>使い方ガイドを見る ↗</strong>
                  <span>デフォルトキーマップ・トラブルシューティング</span>
                </a>
              )}
            </div>
          )}

          <div className="wizard-nav">
            <button type="button" className="btn btn-secondary" onClick={resetWizard}>
              最初からやり直す
            </button>
          </div>
        </section>
      )}

      {/* Collapsible environment compatibility & troubleshooting drawers */}
      <EnvironmentGuide
        releasesUrl={`https://github.com/${keyboard.repo}/releases`}
        guideUrl={keyboard.links?.guide}
        compatOpen={compatListOpen}
        onCompatOpenChange={setCompatListOpen}
        compatDetailsRef={compatDetailsRef}
      />

      {/* Collapsible developer & troubleshooting drawer */}
      <DebugToolPanel
        logs={logs}
        onLog={appendLog}
        onClearLogs={() => setLogs([])}
        grantedPorts={grantedPorts}
        eventCounts={eventCounts}
        onRefreshPorts={refreshPorts}
      />
    </div>
  );
}
