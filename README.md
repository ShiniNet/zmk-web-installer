# zmk-web-installer

ZMK ファームウェア向け **Web Serial DFU 自動インストーラー**（`web/`）および **独立 ZMK ヘルパーモジュール**（`zephyr/module.yml`, `src/`, `boards/shields/settings_reset_autoboot/`）の統合リポジトリです。

## 構成

- **ZMK モジュール（ルート直下）**
  - `CONFIG_ZMK_WEB_INSTALLER_METADATA`: フラッシュ内 `.rodata` にキーボード・左右・役割・バージョン識別子を埋め込み（RAM/消費電力影響ゼロ）
  - `CONFIG_ZMK_WEB_INSTALLER_RESET_AUTOBOOT` / `settings_reset_autoboot` シールド: `settings_reset` 完了後、USB VBUS 接続中であれば自動でブートローダーへ再突入
  - `CONFIG_ZMK_WEB_INSTALLER_1200_BAUD_TRIGGER`: USB CDC ACM への 1200bps タッチで自動ブートローダー移行
- **Web インストーラー（`web/`）**
  - Seeed Studio XIAO nRF52840（Adafruit nRF52 Bootloader）向け Nordic Legacy Serial DFU（SLIP / HCI）実装
  - `.uf2` 単体・公式リリース `.zip`・GitHub Actions 成果物 `firmware.zip` の自動読み込み対応
  - `web/catalog/keyboards.json` によるマルチ機種定義（LaLaPadGen2 / 将来の Gen2Mini / Gen3 拡張対応）

## ローカル開発（Phase 0 実機検証）

```powershell
npm --prefix modules/zmk-web-installer/web install
npm --prefix modules/zmk-web-installer/web test
npm --prefix modules/zmk-web-installer/web run dev
```

開発サーバー起動後、Chrome / Edge で `http://127.0.0.1:5174` を開きます。
