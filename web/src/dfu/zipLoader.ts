import { unzipSync } from "fflate";
import { parseUf2, type ParsedUf2 } from "./uf2";

export type ZipEntryRole =
  | "right_central"
  | "left_peripheral"
  | "left_central"
  | "right_peripheral"
  | "settings_reset_autoboot"
  | "settings_reset"
  | "other";

export interface LoadedFirmwareEntry {
  pathInArchive: string;
  fileName: string;
  role: ZipEntryRole;
  isDebug: boolean;
  parsed: ParsedUf2;
}

export function classifyUf2FileName(fileName: string): { role: ZipEntryRole; isDebug: boolean } {
  const lower = fileName.toLowerCase();
  const isDebug = lower.includes("_debug") || lower.includes("-debug");

  if (lower.includes("settings_reset") && lower.includes("autoboot")) {
    return { role: "settings_reset_autoboot", isDebug };
  }
  if (lower.includes("settings_reset")) {
    return { role: "settings_reset", isDebug };
  }
  if (lower.includes("right_central")) {
    return { role: "right_central", isDebug };
  }
  if (lower.includes("left_peripheral")) {
    return { role: "left_peripheral", isDebug };
  }
  if (lower.includes("left_central")) {
    return { role: "left_central", isDebug };
  }
  if (lower.includes("right_peripheral")) {
    return { role: "right_peripheral", isDebug };
  }
  return { role: "other", isDebug };
}

/**
 * Loads either a single .uf2 file or a .zip archive (both official release ZIPs
 * and GitHub Actions firmware.zip artifacts) and parses every contained .uf2.
 */
export function loadFirmwareBundle(bytes: Uint8Array, fileName: string): LoadedFirmwareEntry[] {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".uf2")) {
    const { role, isDebug } = classifyUf2FileName(fileName);
    return [
      {
        pathInArchive: fileName,
        fileName,
        role,
        isDebug,
        parsed: parseUf2(bytes, fileName),
      },
    ];
  }

  if (lower.endsWith(".zip")) {
    const unpacked = unzipSync(bytes);
    const entries: LoadedFirmwareEntry[] = [];
    for (const [entryPath, data] of Object.entries(unpacked)) {
      if (!entryPath.toLowerCase().endsWith(".uf2") || data.length === 0) continue;
      const leaf = entryPath.split("/").pop() || entryPath;
      if (leaf.startsWith("._")) continue; // Ignore macOS resource forks
      const { role, isDebug } = classifyUf2FileName(leaf);
      entries.push({
        pathInArchive: entryPath,
        fileName: leaf,
        role,
        isDebug,
        parsed: parseUf2(data, leaf),
      });
    }
    if (entries.length === 0) {
      throw new Error(`ZIP archive "${fileName}" does not contain any .uf2 files.`);
    }
    return entries.sort((a, b) => a.fileName.localeCompare(b.fileName));
  }

  throw new Error(`Unsupported file "${fileName}". Select a .uf2 or .zip file.`);
}
