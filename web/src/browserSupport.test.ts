import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildBrowserNotice,
  classifySerialError,
  detectBrowserSupport,
  formatSerialError,
} from "./browserSupport";

describe("detectBrowserSupport & buildBrowserNotice", () => {
  it("supports desktop Windows Chrome with Web Serial on HTTPS (no warning banner)", () => {
    const info = detectBrowserSupport({
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36",
      platform: "Win32",
      maxTouchPoints: 0,
      hasSerial: true,
      isSecureContext: true,
    });
    assert.equal(info.canFlash, true);
    assert.equal(info.isWindows, true);
    assert.equal(info.isIOS, false);
    assert.equal(info.isSafari, false);
    assert.equal(info.chromeMajorVersion, 148);
    assert.equal(buildBrowserNotice(info, false), null);
  });

  it("supports desktop Firefox 151+ with native Web Serial (no warning banner)", () => {
    const info = detectBrowserSupport({
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:151.0) Gecko/20100101 Firefox/151.0",
      platform: "Win32",
      maxTouchPoints: 0,
      hasSerial: true,
      isSecureContext: true,
    });
    assert.equal(info.isFirefox, true);
    assert.equal(info.firefoxMajorVersion, 151);
    assert.equal(info.canFlash, true);
    assert.equal(buildBrowserNotice(info, false), null);
  });

  it("detects iPadOS desktop-mode UA via MacIntel + maxTouchPoints > 1 and blocks even if polyfilled", () => {
    const info = detectBrowserSupport({
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
      platform: "MacIntel",
      maxTouchPoints: 5,
      hasSerial: true,
      isSecureContext: true,
    });
    assert.equal(info.isIPadOS, true);
    assert.equal(info.isIOS, true);
    assert.equal(info.isMacOS, false);
    assert.equal(info.canFlash, false);

    const notice = buildBrowserNotice(info, false);
    assert.ok(notice);
    assert.equal(notice.severity, "danger");
    assert.match(notice.title, /iPadOS/);
    assert.match(notice.body, /Bluefy/);
    assert.equal(notice.showCopyUrlButton, true);
    assert.equal(notice.showCompatListButton, true);
  });

  it("detects iOS Bluefy and explains USB-only limitation", () => {
    const info = detectBrowserSupport({
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Bluefy/2.0",
      platform: "iPhone",
      maxTouchPoints: 5,
      hasSerial: false,
      isSecureContext: true,
    });
    assert.equal(info.isIOS, true);
    assert.equal(info.isBluefy, true);
    const notice = buildBrowserNotice(info, false);
    assert.ok(notice);
    assert.equal(notice.severity, "danger");
    assert.match(notice.body, /Bluefy は Bluetooth 専用/);
  });

  it("handles Android browsers across no-serial, Chrome 138-147 (BT-only), and Chrome 148+ (USB)", () => {
    const noSerial = detectBrowserSupport({
      userAgent:
        "Mozilla/5.0 (Android 14; Mobile; rv:136.0) Gecko/136.0 Firefox/136.0",
      platform: "Linux armv8l",
      maxTouchPoints: 5,
      hasSerial: false,
      isSecureContext: true,
    });
    assert.equal(noSerial.isAndroid, true);
    assert.equal(noSerial.isLinux, false);
    assert.equal(noSerial.canFlash, false);
    const noSerialNotice = buildBrowserNotice(noSerial, false);
    assert.ok(noSerialNotice);
    assert.equal(noSerialNotice.severity, "danger");
    assert.equal(noSerialNotice.showManualReleaseLink, true);
    assert.equal(noSerialNotice.showCopyUrlButton, true);

    const chrome140 = detectBrowserSupport({
      userAgent:
        "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
      platform: "Linux armv8l",
      maxTouchPoints: 5,
      hasSerial: true,
      isSecureContext: true,
    });
    const chrome140Notice = buildBrowserNotice(chrome140, false);
    assert.ok(chrome140Notice);
    assert.equal(chrome140Notice.severity, "warn");
    assert.match(chrome140Notice.title, /Chrome 140/);
    assert.equal(chrome140Notice.showManualReleaseLink, true);

    const chrome148 = detectBrowserSupport({
      userAgent:
        "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Mobile Safari/537.36",
      platform: "Linux armv8l",
      maxTouchPoints: 5,
      hasSerial: true,
      isSecureContext: true,
    });
    assert.equal(chrome148.canFlash, true);
    const chrome148Notice = buildBrowserNotice(chrome148, false);
    assert.ok(chrome148Notice);
    assert.equal(chrome148Notice.severity, "info");
    assert.match(chrome148Notice.title, /Android/);
    assert.equal(chrome148Notice.showManualReleaseLink, true);
    assert.equal(chrome148Notice.showCompatListButton, true);
  });

  it("detects in-app browsers such as LINE and X/Twitter", () => {
    const lineInfo = detectBrowserSupport({
      userAgent:
        "Mozilla/5.0 (Linux; Android 15; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/134.0.0.0 Mobile Safari/537.36 Line/14.2.0",
      platform: "Linux armv8l",
      maxTouchPoints: 5,
      hasSerial: false,
      isSecureContext: true,
    });
    assert.equal(lineInfo.isInAppBrowser, true);
    assert.equal(lineInfo.inAppBrowserName, "LINE");
    const notice = buildBrowserNotice(lineInfo, false);
    assert.ok(notice);
    assert.match(notice.title, /LINE/);
    assert.equal(notice.showCopyUrlButton, true);
  });

  it("detects legacy Firefox (without serial) and macOS Safari as unsupported", () => {
    const firefox = detectBrowserSupport({
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:136.0) Gecko/20100101 Firefox/136.0",
      platform: "Win32",
      maxTouchPoints: 0,
      hasSerial: false,
      isSecureContext: true,
    });
    const ffNotice = buildBrowserNotice(firefox, false);
    assert.ok(ffNotice);
    assert.equal(ffNotice.severity, "danger");
    assert.match(ffNotice.title, /Firefox/);

    const safari = detectBrowserSupport({
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
      platform: "MacIntel",
      maxTouchPoints: 0,
      hasSerial: false,
      isSecureContext: true,
    });
    assert.equal(safari.isSafari, true);
    assert.equal(safari.isIOS, false);
    const sfNotice = buildBrowserNotice(safari, false);
    assert.ok(sfNotice);
    assert.equal(sfNotice.severity, "danger");
    assert.match(sfNotice.title, /Safari/);
  });

  it("shows info notice on Brave and Linux Chrome while allowing flashing", () => {
    const winChrome = detectBrowserSupport({
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/148.0.0.0 Safari/537.36",
      platform: "Win32",
      maxTouchPoints: 0,
      hasSerial: true,
      isSecureContext: true,
    });
    const braveNotice = buildBrowserNotice(winChrome, true);
    assert.ok(braveNotice);
    assert.equal(braveNotice.severity, "info");
    assert.match(braveNotice.title, /Brave/);

    const linuxChrome = detectBrowserSupport({
      userAgent:
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/148.0.0.0 Safari/537.36",
      platform: "Linux x86_64",
      maxTouchPoints: 0,
      hasSerial: true,
      isSecureContext: true,
    });
    assert.equal(linuxChrome.isLinux, true);
    assert.equal(linuxChrome.canFlash, true);
    const linuxNotice = buildBrowserNotice(linuxChrome, false);
    assert.ok(linuxNotice);
    assert.equal(linuxNotice.severity, "info");
    assert.match(linuxNotice.body, /dialout/);
  });

  it("blocks flashing in non-HTTPS insecure context", () => {
    const info = detectBrowserSupport({
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/148.0.0.0 Safari/537.36",
      platform: "Win32",
      maxTouchPoints: 0,
      hasSerial: true,
      isSecureContext: false,
    });
    assert.equal(info.canFlash, false);
    const notice = buildBrowserNotice(info, false);
    assert.ok(notice);
    assert.equal(notice.severity, "danger");
    assert.match(notice.title, /HTTPS/);
  });
});

describe("classifySerialError & formatSerialError", () => {
  it("classifies port busy / NetworkError and gives DYA Studio conflict hint", () => {
    const err = new DOMException("Failed to open serial port.", "NetworkError");
    assert.equal(classifySerialError(err), "port_busy");
    const formatted = formatSerialError(err);
    assert.match(formatted.message, /開けませんでした/);
    assert.match(formatted.hint, /DYA Studio/);
    assert.equal(formatted.technicalDetail, "Failed to open serial port.");

    const linuxFormatted = formatSerialError(err, { isLinux: true });
    assert.match(linuxFormatted.hint, /dialout/);
  });

  it("classifies DFU ACK timeout separately from non-bootloader port error", () => {
    const ackTimeout = new Error(
      "Failed to receive valid ACK for DFU_DATA_PACKET #2/117 (seq=4) after 3 attempts. Ensure XIAO BLE is in bootloader mode (double-tap RST).",
    );
    assert.equal(classifySerialError(ackTimeout), "dfu_timeout");
    const formattedTimeout = formatSerialError(ackTimeout);
    assert.match(formattedTimeout.message, /タイムアウト/);

    const wrongPort = new Error(
      "Selected port is not a XIAO BLE bootloader (expected VID:PID 2886:0044).",
    );
    assert.equal(classifySerialError(wrongPort), "not_bootloader");
    const formattedWrong = formatSerialError(wrongPort);
    assert.match(formattedWrong.message, /ブートローダーではありません/);
  });

  it("classifies user abort and USB disconnection", () => {
    assert.equal(classifySerialError(new Error("Aborted by user")), "aborted");
    assert.equal(
      classifySerialError(new Error("The device has been lost.")),
      "device_disconnected",
    );
    const disc = formatSerialError(new Error("The device has been lost."));
    assert.match(disc.hint, /充電専用/);
  });
});
