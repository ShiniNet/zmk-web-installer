export interface BrowserEnvSnapshot {
  userAgent: string;
  platform: string;
  maxTouchPoints: number;
  hasSerial: boolean;
  isSecureContext: boolean;
}

export interface BrowserSupportInfo {
  hasSerial: boolean;
  isSecureContext: boolean;
  isIOS: boolean;
  isIPadOS: boolean;
  isBluefy: boolean;
  isAndroid: boolean;
  isLinux: boolean;
  isMacOS: boolean;
  isWindows: boolean;
  isChromeOS: boolean;
  isInAppBrowser: boolean;
  inAppBrowserName: string | null;
  isFirefox: boolean;
  isSafari: boolean;
  canFlash: boolean;
}

export interface BrowserNotice {
  severity: "danger" | "warn" | "info";
  title: string;
  body: string;
  showCopyUrlButton?: boolean;
  showManualReleaseLink?: boolean;
  disabledReason?: string;
}

function readCurrentEnv(): BrowserEnvSnapshot {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return {
      userAgent: "",
      platform: "",
      maxTouchPoints: 0,
      hasSerial: true,
      isSecureContext: true,
    };
  }
  const nav = navigator as Navigator & { serial?: unknown };
  return {
    userAgent: navigator.userAgent || "",
    platform: navigator.platform || "",
    maxTouchPoints: navigator.maxTouchPoints || 0,
    hasSerial: "serial" in navigator && Boolean(nav.serial),
    isSecureContext: typeof window.isSecureContext === "boolean" ? window.isSecureContext : true,
  };
}

function detectInAppBrowserName(ua: string): string | null {
  if (/\bLine\//i.test(ua)) return "LINE";
  if (/\bTwitter\b|\bX-Client\b/i.test(ua)) return "X（Twitter）";
  if (/\bInstagram\b/i.test(ua)) return "Instagram";
  if (/\bFBAN\b|\bFBAV\b|\bFB_IAB\b/i.test(ua)) return "Facebook";
  if (/\bDiscord\b/i.test(ua)) return "Discord";
  if (/\bMicroMessenger\b/i.test(ua)) return "WeChat";
  if (/;\s*wv\)/i.test(ua)) return "アプリ内ブラウザ";
  return null;
}

export function detectBrowserSupport(override?: Partial<BrowserEnvSnapshot>): BrowserSupportInfo {
  const env: BrowserEnvSnapshot = {
    ...readCurrentEnv(),
    ...override,
  };

  const ua = env.userAgent;
  const isAndroid = /Android/i.test(ua);
  const isIPadOS =
    /iPad/i.test(ua) || (env.platform === "MacIntel" && env.maxTouchPoints > 1);
  const isIOS = /iPhone|iPod/i.test(ua) || isIPadOS;
  const isBluefy = /Bluefy/i.test(ua);
  const isChromeOS = /\bCrOS\b/i.test(ua);
  const isWindows = /Windows/i.test(ua);
  const isMacOS = !isIOS && /Macintosh|Mac OS X/i.test(ua);
  const isLinux = !isAndroid && !isChromeOS && /Linux/i.test(ua);

  const inAppBrowserName = detectInAppBrowserName(ua);
  const isInAppBrowser = inAppBrowserName !== null;
  const isFirefox = /Firefox|FxiOS/i.test(ua);
  const isSafari =
    /Safari/i.test(ua) &&
    !/Chrome|Chromium|CriOS|Edg|EdgiOS|OPR|Opera|Firefox|FxiOS/i.test(ua);

  return {
    hasSerial: env.hasSerial,
    isSecureContext: env.isSecureContext,
    isIOS,
    isIPadOS,
    isBluefy,
    isAndroid,
    isLinux,
    isMacOS,
    isWindows,
    isChromeOS,
    isInAppBrowser,
    inAppBrowserName,
    isFirefox,
    isSafari,
    canFlash: env.hasSerial && env.isSecureContext,
  };
}

export async function detectIsBrave(): Promise<boolean> {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as Navigator & {
    brave?: { isBrave?: () => Promise<boolean> };
  };
  if (typeof nav.brave?.isBrave !== "function") return false;
  try {
    return Boolean(await nav.brave.isBrave());
  } catch {
    return false;
  }
}

export function buildBrowserNotice(
  info: BrowserSupportInfo,
  isBrave: boolean,
): BrowserNotice | null {
  if (!info.isSecureContext) {
    return {
      severity: "danger",
      title: "安全な接続（HTTPS）ではないため書き込みできません",
      body: "Web Serial API は HTTPS（または localhost）環境でのみ動作します。公式 URL（https://shininet.github.io/zmk-web-installer/）からアクセスしてください。",
      showCopyUrlButton: true,
      disabledReason: "HTTPS 環境でのみ書き込みできます",
    };
  }

  if (!info.hasSerial) {
    if (info.isInAppBrowser) {
      return {
        severity: "danger",
        title: `${info.inAppBrowserName ?? "アプリ内ブラウザ"} では USB 書き込みに非対応です`,
        body: info.isIOS || info.isAndroid
          ? "アプリ内ブラウザおよびスマートフォンからは USB 書き込みができません。下のボタンで URL をコピーし、PC（Windows / macOS / Linux / Chromebook）版の Google Chrome または Microsoft Edge で開いてください。"
          : "アプリ内ブラウザでは Web Serial API が利用できません。URL をコピーし、PC 版の Google Chrome または Microsoft Edge で開き直してください。",
        showCopyUrlButton: true,
        showManualReleaseLink: info.isAndroid,
        disabledReason: "アプリ内ブラウザは非対応です（PC 版 Chrome / Edge をご利用ください）",
      };
    }

    if (info.isIOS) {
      const deviceLabel = info.isIPadOS ? "iPadOS" : "iOS";
      const bluefyNote = info.isBluefy
        ? "（Bluefy は Bluetooth 専用のため、USB 書き込みには利用できません）"
        : "（Trackpad Studio と異なり Bluetooth 書き込みはできないため、Bluefy アプリでも非対応です）";
      return {
        severity: "danger",
        title: `${deviceLabel} はファームウェアの自動書き込みに非対応です`,
        body: `本ツールは USB 経由（Web Serial API）でブートローダーへ直接書き込むため、${deviceLabel} からは利用できません${bluefyNote}。PC（Windows / macOS / Linux / Chromebook）版の Google Chrome または Microsoft Edge で開いてください。`,
        showCopyUrlButton: true,
        disabledReason: `${deviceLabel} は USB 自動書き込み非対応です`,
      };
    }

    if (info.isAndroid) {
      return {
        severity: "danger",
        title: "Android ブラウザは USB 自動書き込み（Web Serial）に非対応です",
        body: "Android 版 Chrome 等は標準の USB Web Serial に非対応のため、PC 版 Google Chrome / Microsoft Edge の利用を推奨します。Android 単体で更新する場合は、下のリンクから公式リリース ZIP をダウンロード・展開し、USB-OTG 接続で XIAO-BOOT ドライブへ .uf2 を手動コピーしてください。",
        showCopyUrlButton: true,
        showManualReleaseLink: true,
        disabledReason: "Android ブラウザは USB 自動書き込み非対応です（手動 ZIP ダウンロードをご利用ください）",
      };
    }

    const browserLabel = info.isFirefox
      ? "Firefox"
      : info.isSafari
        ? "Safari"
        : "このブラウザ";
    return {
      severity: "danger",
      title: `${browserLabel} は Web Serial API（USB 書き込み）に非対応です`,
      body: "ファームウェアの自動書き込みには PC 版の Google Chrome または Microsoft Edge が必要です（Firefox / Safari は非対応）。下のボタンで URL をコピーして Chrome / Edge で開いてください。",
      showCopyUrlButton: true,
      disabledReason: `${browserLabel} は Web Serial API 非対応です（Chrome / Edge をご利用ください）`,
    };
  }

  if (isBrave) {
    return {
      severity: "info",
      title: "Brave ブラウザをご利用中です",
      body: "Brave でも通常は USB 書き込み可能ですが、ポート認識や DFU 転送が不安定な場合は Google Chrome または Microsoft Edge をお試しください。",
    };
  }

  if (info.isLinux) {
    return {
      severity: "info",
      title: "Linux 環境での USB シリアルポート権限について",
      body: "ポートを開けない場合は、現在のユーザーが dialout（Arch 系では uucp）グループに所属しているか、および udev ルール（VID 2886 / 1D50）を確認してください。",
    };
  }

  return null;
}

export type SerialErrorCode =
  | "aborted"
  | "serial_not_supported"
  | "port_busy"
  | "permission_denied"
  | "device_disconnected"
  | "not_bootloader"
  | "dfu_timeout"
  | "unknown";

export interface FormattedSerialError {
  code: SerialErrorCode;
  message: string;
  hint: string;
  technicalDetail?: string;
}

export function classifySerialError(err: unknown): SerialErrorCode {
  const raw = err instanceof Error ? err.message : String(err);
  const domName = err instanceof DOMException ? err.name : "";

  if (
    domName === "AbortError" ||
    /Aborted by user|cancelled by user/i.test(raw)
  ) {
    return "aborted";
  }

  if (/Web Serial API is not supported/i.test(raw)) {
    return "serial_not_supported";
  }

  if (
    /not a XIAO BLE bootloader|Ensure XIAO BLE is in bootloader mode/i.test(raw) &&
    !/Failed to receive valid ACK/i.test(raw)
  ) {
    return "not_bootloader";
  }

  if (/Failed to receive valid ACK|Timed out/i.test(raw)) {
    return "dfu_timeout";
  }

  if (/device has been lost|disconnected|break|framing/i.test(raw)) {
    return "device_disconnected";
  }

  if (
    domName === "SecurityError" ||
    domName === "NotAllowedError" ||
    /Access denied|Permission denied|EACCES/i.test(raw)
  ) {
    return "permission_denied";
  }

  if (
    /Failed to open serial port|Failed to open the serial port|port is already open/i.test(raw) ||
    domName === "NetworkError" ||
    domName === "InvalidStateError"
  ) {
    return "port_busy";
  }

  return "unknown";
}

export function formatSerialError(
  err: unknown,
  context: { isLinux?: boolean } = {},
): FormattedSerialError {
  const raw = err instanceof Error ? err.message : String(err);
  const code = classifySerialError(err);

  switch (code) {
    case "aborted":
      return {
        code,
        message: "書き込み処理を中断しました。",
        hint: "再度書き込む場合は、下のボタンからやり直してください。",
      };

    case "serial_not_supported":
      return {
        code,
        message: "お使いのブラウザは Web Serial API に対応していません。",
        hint: "PC 版の Google Chrome または Microsoft Edge でページを開き直してください。",
      };

    case "port_busy":
      return {
        code,
        message: "USB シリアルポートを開けませんでした（ポート競合または権限エラー）。",
        hint: context.isLinux
          ? "DYA Studio / Trackpad Studio 等の他タブ・アプリを閉じ、Linux の dialout（または uucp）グループ権限・udev 設定を確認してから再試行してください。"
          : "DYA Studio・Trackpad Studio・ZMK Studio・シリアルモニタ等の他タブ／アプリがキーボードに接続中の場合、ポート競合で開けません。先にタブを閉じるか、USB ケーブルを抜き差しして再試行してください。",
        technicalDetail: raw,
      };

    case "permission_denied":
      return {
        code,
        message: "USB シリアルポートへのアクセスが拒否されました。",
        hint: context.isLinux
          ? "Linux ではユーザーが dialout（Arch 系は uucp）グループに所属している必要があります（設定後は再ログインが必要です）。"
          : "ブラウザのシリアルポート権限設定と、他アプリがポートを占有していないか確認してください。",
        technicalDetail: raw,
      };

    case "device_disconnected":
      return {
        code,
        message: "書き込み中に USB 接続が切断されました。",
        hint: "データ通信対応の USB-C ケーブル（充電専用ケーブル不可）を使用し、ハブを経由せず PC へ直接接続してから、基板のリセットボタンを 2 回押して再試行してください。",
        technicalDetail: raw,
      };

    case "not_bootloader":
      return {
        code,
        message: "選択されたポートは XIAO BLE ブートローダーではありませんでした。",
        hint: "基板のリセットボタンを素早く 2 回押してブートローダーモードに入ってから、再度ポートを選択してください。",
        technicalDetail: raw,
      };

    case "dfu_timeout":
      return {
        code,
        message: "ブートローダーからの応答がタイムアウトしました。",
        hint: "ブートローダーが起動済みであれば上の「ブートローダー自動検出済み」ボタンから続行できます。解消しない場合は USB を抜き差しし、基板のリセットボタンを 2 回押してから再試行してください。",
        technicalDetail: raw,
      };

    case "unknown":
    default:
      return {
        code,
        message: raw,
        hint: "DYA Studio 等の他タブを閉じ、USB ケーブル（データ通信対応）がしっかり接続されているか確認してから再試行してください。",
      };
  }
}
