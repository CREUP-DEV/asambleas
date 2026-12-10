import { describe, expect, it, vi } from "vitest";
import { copyToClipboard, isInAppBrowser } from "./inAppBrowser";

describe("isInAppBrowser", () => {
  it.each([
    [
      "an Android WebView (Telegram's built-in browser)",
      "Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36",
    ],
    [
      "Telegram on Android naming itself",
      "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP2A.240805.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/127.0.6533.103 Mobile Safari/537.36 Telegram-Android/11.2.3 (Google Pixel 8; Android 14; SDK 34; HIGH)",
    ],
    [
      "Instagram on Android",
      "Mozilla/5.0 (Linux; Android 13; SM-A536B Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.230 Mobile Safari/537.36 Instagram 312.0.0.32.112 Android (33/13; 450dpi; 1080x2177; samsung; SM-A536B; a53x; s5e8825; es_ES; 548323757)",
    ],
    [
      "Instagram on iOS",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 325.0.0.35.91 (iPhone15,2; iOS 17_4; es_ES; es; scale=3.00; 1179x2556; 583216442)",
    ],
    [
      "Facebook on iOS",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBDV/iPhone14,5;FBMD/iPhone;FBSN/iOS;FBSV/16.6;FBSS/3;FBID/phone;FBLC/es_ES;FBOP/5]",
    ],
    [
      "Facebook on Android",
      "Mozilla/5.0 (Linux; Android 12; moto g(60)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.6045.163 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/442.0.0.33.113;]",
    ],
    [
      "LINE on iOS",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/13.20.0",
    ],
    [
      "LinkedIn on iOS",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [LinkedInApp]/9.29.6918",
    ],
    [
      "X on iOS",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Twitter for iPhone/10.28",
    ],
    [
      "TikTok on iOS",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 musical_ly_32.5.0 JsSdk/2.0 NetType/WIFI Channel/App Store ByteLocale/es Region/ES",
    ],
  ])("flags %s", (_, userAgent) => {
    expect(isInAppBrowser(userAgent)).toBe(true);
  });

  it.each([
    [
      "Chrome on Android (also what a Custom Tab sends)",
      "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    ],
    [
      "Samsung Internet",
      "Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36",
    ],
    [
      "Safari on iOS (also what SFSafariViewController sends)",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
    ],
    [
      "Chrome on iOS",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
    ],
    [
      "Firefox on Linux, whose «Linux» is no LINE",
      "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
    ],
    [
      "Chrome on Windows",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    ],
    [
      "Safari on macOS",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
    ],
  ])("does not flag %s", (_, userAgent) => {
    expect(isInAppBrowser(userAgent)).toBe(false);
  });

  it("does not flag a missing user agent", () => {
    expect(isInAppBrowser("")).toBe(false);
    expect(isInAppBrowser(null)).toBe(false);
    expect(isInAppBrowser(undefined)).toBe(false);
  });
});

describe("copyToClipboard", () => {
  /** A document whose execCommand("copy") answers `copied`. */
  const fakeDocument = (copied: boolean | "throws") => {
    const area = {
      value: "",
      style: {} as Record<string, string>,
      setAttribute: vi.fn(),
      select: vi.fn(),
      remove: vi.fn(),
    };
    const doc = {
      body: { appendChild: vi.fn() },
      createElement: vi.fn(() => area),
      execCommand: vi.fn(() => {
        if (copied === "throws") throw new Error("blocked");
        return copied;
      }),
    };
    return { area, doc: doc as unknown as Document };
  };

  it("uses the Clipboard API when it works", async () => {
    const writeText = vi.fn(async () => undefined);
    const { doc } = fakeDocument(false);
    expect(
      await copyToClipboard("https://example.test/login", {
        clipboard: { writeText },
        document: doc,
      }),
    ).toBe(true);
    expect(writeText).toHaveBeenCalledWith("https://example.test/login");
    expect(doc.execCommand).not.toHaveBeenCalled();
  });

  it("falls back to execCommand and reads its answer", async () => {
    const writeText = vi.fn(async () => {
      throw new Error("NotAllowedError");
    });
    const copied = fakeDocument(true);
    expect(
      await copyToClipboard("x", {
        clipboard: { writeText },
        document: copied.doc,
      }),
    ).toBe(true);
    expect(copied.area.remove).toHaveBeenCalled();

    const refused = fakeDocument(false);
    expect(
      await copyToClipboard("x", { clipboard: null, document: refused.doc }),
    ).toBe(false);
    expect(refused.area.remove).toHaveBeenCalled();

    const blocked = fakeDocument("throws");
    expect(
      await copyToClipboard("x", { clipboard: null, document: blocked.doc }),
    ).toBe(false);
    expect(blocked.area.remove).toHaveBeenCalled();
  });

  it("reports a failure with neither way at hand", async () => {
    expect(
      await copyToClipboard("x", { clipboard: null, document: null }),
    ).toBe(false);
  });
});
