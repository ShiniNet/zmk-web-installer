#!/usr/bin/env node
/**
 * Mirrors public GitHub Releases from every keyboard registered in
 * web/catalog/keyboards.json into web/public/firmware/<keyboardId>/ so
 * GitHub Pages serves manifest.json and unpacked .uf2 files from the same
 * origin (zero CORS errors, zero GitHub API rate-limit issues, zero .uf2
 * files committed to Git).
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(__dirname, "..");
const catalogPath = path.join(webDir, "catalog", "keyboards.json");
const outRoot = path.join(webDir, "public", "firmware");

const MAX_STABLE_RELEASES = Number(process.env.MAX_STABLE_RELEASES || 5);
const MAX_PRERELEASES = Number(process.env.MAX_PRERELEASES || 3);
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || "";

function globToRegex(pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`, "i");
}

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function summarizeNotes(body) {
  if (!body) return "";
  const lines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("<!--"));
  return lines.slice(0, 6).join("\n").slice(0, 420);
}

async function ghFetch(url, accept = "application/vnd.github+json") {
  const headers = {
    "User-Agent": "zmk-web-installer-release-mirror",
    Accept: accept,
  };
  if (GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${GITHUB_TOKEN}`;
  }
  const res = await fetch(url, { headers, redirect: "follow" });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res;
}

async function syncKeyboard(kb) {
  console.log(`\n=== Syncing ${kb.id} (${kb.repo}) ===`);
  const kbDir = path.join(outRoot, kb.id);
  fs.rmSync(kbDir, { recursive: true, force: true });
  fs.mkdirSync(kbDir, { recursive: true });

  let rawReleases = [];
  try {
    const res = await ghFetch(`https://api.github.com/repos/${kb.repo}/releases?per_page=15`);
    rawReleases = await res.json();
  } catch (err) {
    console.warn(`[WARN] Could not fetch releases for ${kb.repo}: ${err.message}`);
  }

  const nonDraft = rawReleases.filter((r) => !r.draft);
  const stableList = nonDraft.filter((r) => !r.prerelease).slice(0, MAX_STABLE_RELEASES);
  const preList = nonDraft.filter((r) => r.prerelease).slice(0, MAX_PRERELEASES);
  // Keep chronological order (newest first) while ensuring both latest stable and latest pre-releases are mirrored
  const selectedIds = new Set([...stableList, ...preList].map((r) => r.id));
  const published = nonDraft.filter((r) => selectedIds.has(r.id));
  const manifestReleases = [];

  for (const rel of published) {
    const tag = rel.tag_name;
    const safeTag = tag.replace(/[^A-Za-z0-9._-]/g, "_");
    const variantsOut = {};

    for (const variant of kb.variants) {
      const zipRe = globToRegex(variant.zipPattern);
      const asset = (rel.assets || []).find(
        (a) => zipRe.test(a.name) || (a.label && zipRe.test(a.label)),
      );
      if (!asset) {
        continue;
      }

      console.log(`  Downloading ${tag} / ${variant.id}: ${asset.name} (${asset.size} B)`);
      const zipRes = await ghFetch(asset.browser_download_url, "application/octet-stream");
      const zipBytes = new Uint8Array(await zipRes.arrayBuffer());
      const files = unzipSync(zipBytes);

      const uf2Files = Object.entries(files)
        .filter(([p, data]) => p.toLowerCase().endsWith(".uf2") && data.length > 0)
        .map(([p, data]) => ({ leaf: p.split("/").pop() || p, data }))
        .filter((f) => !f.leaf.startsWith("._") && !f.leaf.toLowerCase().includes("_debug"));

      const centralHalf = variant.halves.find((h) => h.role === "central");
      const periphHalf = variant.halves.find((h) => h.role === "peripheral");
      if (!centralHalf || !periphHalf) continue;

      const centralRe = globToRegex(centralHalf.uf2Pattern);
      const periphRe = globToRegex(periphHalf.uf2Pattern);

      const centralFile = uf2Files.find((f) => centralRe.test(f.leaf));
      const periphFile = uf2Files.find((f) => periphRe.test(f.leaf));
      const resetAutoFile = uf2Files.find(
        (f) => f.leaf.toLowerCase().includes("settings_reset") && f.leaf.toLowerCase().includes("autoboot"),
      );
      const resetStdFile = uf2Files.find((f) => f.leaf.toLowerCase().includes("settings_reset"));

      if (!centralFile || !periphFile) {
        console.warn(`  [WARN] ${asset.name} missing expected central/peripheral UF2s; skipping variant ${variant.id}.`);
        continue;
      }

      const targetDir = path.join(kbDir, safeTag, variant.id);
      fs.mkdirSync(targetDir, { recursive: true });

      const writeAsset = (fileObj, role, side) => {
        const dest = path.join(targetDir, fileObj.leaf);
        fs.writeFileSync(dest, fileObj.data);
        return {
          role,
          ...(side ? { side } : {}),
          fileName: fileObj.leaf,
          url: `./firmware/${kb.id}/${safeTag}/${variant.id}/${encodeURIComponent(fileObj.leaf)}`,
          size: fileObj.data.length,
          sha256: sha256(fileObj.data),
        };
      };

      const resetChoice = resetAutoFile || resetStdFile;
      variantsOut[variant.id] = {
        variantId: variant.id,
        sourceZipName: asset.name,
        central: writeAsset(centralFile, "central", centralHalf.side),
        peripheral: writeAsset(periphFile, "peripheral", periphHalf.side),
        ...(resetChoice
          ? {
              reset: writeAsset(
                resetChoice,
                resetAutoFile ? "settings_reset_autoboot" : "settings_reset",
              ),
            }
          : {}),
      };
    }

    if (Object.keys(variantsOut).length > 0) {
      manifestReleases.push({
        tag,
        name: rel.name || tag,
        publishedAt: rel.published_at || rel.created_at || "",
        prerelease: Boolean(rel.prerelease),
        htmlUrl: rel.html_url || `https://github.com/${kb.repo}/releases/tag/${encodeURIComponent(tag)}`,
        notesPreview: summarizeNotes(rel.body || ""),
        variants: variantsOut,
      });
    }
  }

  const manifest = {
    keyboardId: kb.id,
    repo: kb.repo,
    generatedAt: new Date().toISOString(),
    releases: manifestReleases,
  };
  fs.writeFileSync(path.join(kbDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(`  Wrote manifest.json with ${manifestReleases.length} release(s).`);
}

async function main() {
  const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf-8"));
  fs.mkdirSync(outRoot, { recursive: true });
  for (const kb of catalog.keyboards || []) {
    await syncKeyboard(kb);
  }
  console.log("\nRelease mirror sync complete.");
}

main().catch((err) => {
  console.error("[sync-releases] Fatal error:", err);
  process.exit(1);
});
