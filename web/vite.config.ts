import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Dev-only plugin that exposes workspace ../../../firmware/*.uf2 both at
 * /__dev-firmware/ (debug tab) AND as a synthetic local release manifest at
 * /firmware/lalapadgen2/manifest.json so the full 5-step wizard can be tested
 * locally before GitHub Releases are mirrored.
 */
function devLocalFirmwarePlugin(): Plugin {
  const firmwareRoot = path.resolve(__dirname, "../../../firmware");

  function listUf2Files(dir: string, relBase = ""): Array<{ relPath: string; size: number; mtimeMs: number }> {
    if (!fs.existsSync(dir)) return [];
    const results: Array<{ relPath: string; size: number; mtimeMs: number }> = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        results.push(...listUf2Files(full, rel));
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".uf2")) {
        const stat = fs.statSync(full);
        results.push({ relPath: rel, size: stat.size, mtimeMs: stat.mtimeMs });
      }
    }
    return results.sort((a, b) => a.relPath.localeCompare(b.relPath));
  }

  function makeAsset(relPath: string, role: string, side?: string) {
    const full = path.join(firmwareRoot, relPath);
    if (!fs.existsSync(full)) return null;
    const buf = fs.readFileSync(full);
    return {
      role,
      ...(side ? { side } : {}),
      fileName: path.basename(relPath),
      url: `./__dev-firmware/${relPath.replace(/\\/g, "/")}`,
      size: buf.length,
      sha256: crypto.createHash("sha256").update(buf).digest("hex"),
    };
  }

  function buildDevManifest() {
    const rc = makeAsset("right_central/lalapadgen2_right_central.uf2", "central", "right");
    const lp = makeAsset("right_central/lalapadgen2_left_peripheral.uf2", "peripheral", "left");
    const lc = makeAsset("left_central/lalapadgen2_left_central.uf2", "central", "left");
    const rp = makeAsset("left_central/lalapadgen2_right_peripheral.uf2", "peripheral", "right");
    // Note: Keep settings_reset standard in firmware/ (案2). Built-in
    // xiao_ble_settings_reset_autoboot.uf2 handles auto-reenter resets.
    const rstStd = makeAsset("settings_reset.uf2", "settings_reset");

    const variants: Record<string, unknown> = {};
    if (rc && lp) {
      variants.right_central = {
        variantId: "right_central",
        sourceZipName: "local-workspace-build (right_central)",
        central: rc,
        peripheral: lp,
        ...(rstStd ? { reset: rstStd } : {}),
      };
    }
    if (lc && rp) {
      variants.left_central = {
        variantId: "left_central",
        sourceZipName: "local-workspace-build (left_central)",
        central: lc,
        peripheral: rp,
        ...(rstStd ? { reset: rstStd } : {}),
      };
    }

    const releases =
      Object.keys(variants).length > 0
        ? [
            {
              tag: "dev-local",
              name: "ローカル開発ビルド (firmware/)",
              publishedAt: new Date().toISOString(),
              prerelease: true,
              htmlUrl: "https://github.com/ShiniNet/zmk-config-LalaPadGen2/releases",
              notesPreview:
                "ローカルワークスペースの firmware/ ディレクトリから読み込んだ開発用ファームウェア（全ターゲット統一版）です。",
              variants,
            },
          ]
        : [];

    return {
      keyboardId: "lalapadgen2",
      repo: "ShiniNet/zmk-config-LalaPadGen2",
      generatedAt: new Date().toISOString(),
      isDevLocal: true,
      releases,
    };
  }

  return {
    name: "dev-local-firmware",
    configureServer(server) {
      server.middlewares.use("/firmware/lalapadgen2/manifest.json", (_req, res) => {
        res.setHeader("content-type", "application/json; charset=utf-8");
        res.end(JSON.stringify(buildDevManifest(), null, 2));
      });

      server.middlewares.use("/__dev-firmware", (req, res, next) => {
        const urlPath = decodeURIComponent((req.url ?? "/").split("?")[0]);
        if (urlPath === "/" || urlPath === "/index.json") {
          const files = listUf2Files(firmwareRoot);
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ root: firmwareRoot, files }, null, 2));
          return;
        }
        const safeRel = path.normalize(urlPath.replace(/^\/+/, ""));
        const resolved = path.resolve(firmwareRoot, safeRel);
        if (!resolved.startsWith(firmwareRoot) || !fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
          next();
          return;
        }
        res.setHeader("content-type", "application/octet-stream");
        fs.createReadStream(resolved).pipe(res);
      });
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [react(), devLocalFirmwarePlugin()],
});
