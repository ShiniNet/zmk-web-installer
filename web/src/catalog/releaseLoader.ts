import { parseUf2, type ParsedUf2 } from "../dfu/uf2";
import { loadFirmwareBundle, type LoadedFirmwareEntry } from "../dfu/zipLoader";
import catalogJson from "../../catalog/keyboards.json";
import type {
  KeyboardCatalog,
  KeyboardDefinition,
  KeyboardReleaseManifest,
  MirroredReleaseEntry,
  ResolvedFirmwarePlan,
} from "./types";

export const KEYBOARD_CATALOG: KeyboardCatalog = catalogJson as KeyboardCatalog;

export function getKeyboardById(id: string | null | undefined): KeyboardDefinition {
  const found = KEYBOARD_CATALOG.keyboards.find((k) => k.id === id);
  return found ?? KEYBOARD_CATALOG.keyboards[0];
}

export async function sha256Hex(bytes: Uint8Array): Promise<string | null> {
  if (typeof crypto === "undefined" || !crypto.subtle) return null;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function fetchUf2Verified(
  url: string,
  fileName: string,
  expectedSha256?: string,
): Promise<ParsedUf2> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`ファームウェアの取得に失敗しました (${res.status}): ${url}`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (expectedSha256) {
    const actual = await sha256Hex(bytes);
    if (actual && actual.toLowerCase() !== expectedSha256.toLowerCase()) {
      throw new Error(
        `SHA-256 検証に失敗しました (${fileName})。ダウンロードが破損している可能性があります。`,
      );
    }
  }
  return parseUf2(bytes, fileName);
}

let cachedBuiltinReset: ParsedUf2 | null = null;

/**
 * Loads the built-in keyboard-agnostic xiao_ble settings_reset_autoboot.uf2
 * so even older releases or user-built Actions firmware.zip bundles benefit
 * from single-pass auto-reenter bootloader resets.
 */
export async function loadBuiltinResetAutoboot(): Promise<ParsedUf2> {
  if (cachedBuiltinReset) return cachedBuiltinReset;
  const res = await fetch("./builtin/xiao_ble_settings_reset_autoboot.uf2");
  if (!res.ok) {
    throw new Error(`内蔵リセットファームの読込に失敗しました (${res.status})`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  cachedBuiltinReset = parseUf2(bytes, "xiao_ble_settings_reset_autoboot.uf2");
  return cachedBuiltinReset;
}

export async function fetchKeyboardManifest(keyboardId: string): Promise<KeyboardReleaseManifest | null> {
  try {
    const res = await fetch(`./firmware/${encodeURIComponent(keyboardId)}/manifest.json`, {
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = (await res.json()) as KeyboardReleaseManifest;
    if (!data || !Array.isArray(data.releases)) return null;
    return data;
  } catch {
    return null;
  }
}

export async function resolveReleaseFirmwarePlan(
  release: MirroredReleaseEntry,
  variantId: "right_central" | "left_central",
  preferBuiltinAutobootReset = true,
): Promise<ResolvedFirmwarePlan> {
  const variant = release.variants[variantId];
  if (!variant) {
    throw new Error(`選択されたバージョン (${release.tag}) には構成 "${variantId}" が含まれていません。`);
  }

  const [centralUf2, peripheralUf2] = await Promise.all([
    fetchUf2Verified(variant.central.url, variant.central.fileName, variant.central.sha256),
    fetchUf2Verified(variant.peripheral.url, variant.peripheral.fileName, variant.peripheral.sha256),
  ]);

  let resetUf2: ParsedUf2 | null = null;
  let resetIsAutoboot = false;

  if (variant.reset?.role === "settings_reset_autoboot") {
    resetUf2 = await fetchUf2Verified(variant.reset.url, variant.reset.fileName, variant.reset.sha256);
    resetIsAutoboot = true;
  } else if (preferBuiltinAutobootReset) {
    resetUf2 = await loadBuiltinResetAutoboot();
    resetIsAutoboot = true;
  } else if (variant.reset) {
    resetUf2 = await fetchUf2Verified(variant.reset.url, variant.reset.fileName, variant.reset.sha256);
    resetIsAutoboot = false;
  }

  return {
    sourceKind: "release",
    sourceLabel: `${release.name || release.tag} (${variant.sourceZipName})`,
    variantId,
    variantLabel: variantId === "right_central" ? "右手親機（デフォルト）" : "左手親機（オプション）",
    centralSide: variantId === "right_central" ? "right" : "left",
    peripheralSide: variantId === "right_central" ? "left" : "right",
    centralUf2,
    peripheralUf2,
    resetUf2,
    resetIsAutoboot,
  };
}

/**
 * Resolves a local .zip (official release ZIP or GitHub Actions firmware.zip) or
 * single .uf2 file into a structured firmware installation plan.
 */
export async function resolveLocalBundlePlan(
  bytes: Uint8Array,
  fileName: string,
  preferredVariant?: "right_central" | "left_central",
  preferBuiltinAutobootReset = true,
): Promise<{ plan: ResolvedFirmwarePlan; entries: LoadedFirmwareEntry[]; warnings: string[] }> {
  const entries = loadFirmwareBundle(bytes, fileName);
  const warnings: string[] = [];

  const nonDebug = entries.filter((e) => !e.isDebug);
  const pool = nonDebug.length > 0 ? nonDebug : entries;
  if (nonDebug.length < entries.length) {
    warnings.push("デバッグログ付き (`*_debug.uf2`) ファイルが含まれていたため通常版を優先選択しました。");
  }

  const rc = pool.find((e) => e.role === "right_central");
  const lp = pool.find((e) => e.role === "left_peripheral");
  const lc = pool.find((e) => e.role === "left_central");
  const rp = pool.find((e) => e.role === "right_peripheral");
  const rstAuto = pool.find((e) => e.role === "settings_reset_autoboot");
  const rstStd = pool.find((e) => e.role === "settings_reset");

  let resetUf2: ParsedUf2 | null = null;
  let resetIsAutoboot = false;
  if (rstAuto) {
    resetUf2 = rstAuto.parsed;
    resetIsAutoboot = true;
  } else if (preferBuiltinAutobootReset) {
    try {
      resetUf2 = await loadBuiltinResetAutoboot();
      resetIsAutoboot = true;
    } catch {
      resetUf2 = rstStd?.parsed ?? null;
      resetIsAutoboot = false;
    }
  } else if (rstStd) {
    resetUf2 = rstStd.parsed;
    resetIsAutoboot = false;
  }

  const hasRightPair = Boolean(rc && lp);
  const hasLeftPair = Boolean(lc && rp);

  if (hasRightPair && (!hasLeftPair || preferredVariant !== "left_central")) {
    return {
      entries,
      warnings,
      plan: {
        sourceKind: "local_zip",
        sourceLabel: fileName,
        variantId: "right_central",
        variantLabel: "右手親機（ZIP 自動判定）",
        centralSide: "right",
        peripheralSide: "left",
        centralUf2: rc!.parsed,
        peripheralUf2: lp!.parsed,
        resetUf2,
        resetIsAutoboot,
      },
    };
  }

  if (hasLeftPair) {
    return {
      entries,
      warnings,
      plan: {
        sourceKind: "local_zip",
        sourceLabel: fileName,
        variantId: "left_central",
        variantLabel: "左手親機（ZIP 自動判定）",
        centralSide: "left",
        peripheralSide: "right",
        centralUf2: lc!.parsed,
        peripheralUf2: rp!.parsed,
        resetUf2,
        resetIsAutoboot,
      },
    };
  }

  // Fallback for generic / single-file .uf2 or custom keyboard ZIP
  const centralGuess =
    pool.find((e) => e.parsed.detectedKind === "central") ??
    pool.find((e) => e.role !== "settings_reset" && e.role !== "settings_reset_autoboot") ??
    pool[0];
  const periphGuess = pool.find(
    (e) =>
      e !== centralGuess &&
      e.role !== "settings_reset" &&
      e.role !== "settings_reset_autoboot",
  );

  if (!periphGuess && entries.length === 1) {
    warnings.push("単体 `.uf2` ファイルのため、1 台目のみの書き込みモードとして読み込みました。");
  } else if (!hasRightPair && !hasLeftPair) {
    warnings.push(
      "ファイル名から右手親機／左手親機の自動判定ができなかったため、検出順で割り当てています。ファイル名を確認してください。",
    );
  }

  return {
    entries,
    warnings,
    plan: {
      sourceKind: entries.length === 1 ? "local_single" : "local_zip",
      sourceLabel: fileName,
      variantId: "custom",
      variantLabel: entries.length === 1 ? "単体 UF2 モード" : "汎用 ZIP モード",
      centralSide: preferredVariant === "left_central" ? "left" : "right",
      peripheralSide: preferredVariant === "left_central" ? "right" : "left",
      centralUf2: centralGuess.parsed,
      peripheralUf2: periphGuess?.parsed ?? null,
      resetUf2,
      resetIsAutoboot,
    },
  };
}
