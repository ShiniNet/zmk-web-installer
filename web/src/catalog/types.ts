import type { ParsedUf2 } from "../dfu/uf2";

export interface KeyboardHalfSpec {
  order: number;
  side: "left" | "right";
  role: "central" | "peripheral";
  label: string;
  uf2Pattern: string;
}

export interface KeyboardVariantSpec {
  id: string;
  label: string;
  centralSide: "left" | "right";
  zipPattern: string;
  halves: KeyboardHalfSpec[];
}

export interface KeyboardDefinition {
  id: string;
  name: string;
  board: string;
  mcu: string;
  repo: string;
  variants: KeyboardVariantSpec[];
  links?: {
    studio?: string;
    trackpadStudio?: string;
    guide?: string;
  };
}

export interface KeyboardCatalog {
  schemaVersion: number;
  keyboards: KeyboardDefinition[];
}

export interface MirroredUf2Asset {
  role: "central" | "peripheral" | "settings_reset" | "settings_reset_autoboot";
  side?: "left" | "right";
  fileName: string;
  url: string;
  size: number;
  sha256?: string;
}

export interface MirroredVariantRelease {
  variantId: string;
  sourceZipName: string;
  central: MirroredUf2Asset;
  peripheral: MirroredUf2Asset;
  reset?: MirroredUf2Asset;
}

export interface MirroredReleaseEntry {
  tag: string;
  name: string;
  publishedAt: string;
  prerelease: boolean;
  htmlUrl: string;
  notesPreview?: string;
  variants: Record<string, MirroredVariantRelease>;
}

export interface KeyboardReleaseManifest {
  keyboardId: string;
  repo: string;
  generatedAt: string;
  isDevLocal?: boolean;
  releases: MirroredReleaseEntry[];
}

export interface ResolvedFirmwarePlan {
  sourceKind: "release" | "local_zip" | "local_single";
  sourceLabel: string;
  variantId: "right_central" | "left_central" | "custom";
  variantLabel: string;
  centralSide: "left" | "right";
  peripheralSide: "left" | "right";
  centralUf2: ParsedUf2;
  peripheralUf2: ParsedUf2 | null;
  resetUf2: ParsedUf2 | null;
  resetIsAutoboot: boolean;
}
