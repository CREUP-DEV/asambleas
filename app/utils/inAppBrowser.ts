/**
 * Marks of the browsers built into other apps, where Google refuses to
 * sign in (`disallowed_useragent`):
 * - `; wv)`: any Android WebView (Telegram, X and most apps on Android);
 * - Facebook and Messenger (`FBAN`, `FBAV`, `FB_IAB`, `FBIOS`), Instagram,
 *   LINE (`Line/`, case kept so `Linux` never matches), LinkedIn
 *   (`LinkedInApp`), X (`Twitter`), Telegram (`Telegram`), Snapchat,
 *   TikTok (`musical_ly`, `BytedanceWebview`) and WeChat (`MicroMessenger`),
 *   which name themselves on iOS too.
 *
 * Chrome Custom Tabs and SFSafariViewController, which Gmail, WhatsApp and
 * often Telegram open links in, send Chrome's or Safari's own agent and are
 * never flagged: Google lets them sign in. An iOS WKWebView that names no
 * app is not guessed at either (a missing `Safari/` token would also flag a
 * page added to the home screen).
 */
const IN_APP_BROWSER =
  /; wv\)|FBAN|FBAV|FB_IAB|FBIOS|Instagram|\bLine\/|LinkedInApp|Twitter|Telegram|Snapchat|musical_ly|BytedanceWebview|MicroMessenger/;

/**
 * Whether the user agent is a browser built into another app, where
 * signing in with Google fails. Only a hint for one notice on the login
 * page: it never hides the Google button.
 */
export function isInAppBrowser(userAgent: string | null | undefined): boolean {
  if (!userAgent) return false;
  return IN_APP_BROWSER.test(userAgent);
}

/** What copyToClipboard touches, passed in by tests. */
export interface CopyToClipboardEnv {
  clipboard?: Pick<Clipboard, "writeText"> | null;
  document?: Pick<Document, "createElement" | "execCommand" | "body"> | null;
}

/**
 * Copies `text` and says whether it really did: the Clipboard API, else
 * the old `execCommand("copy")`, whose answer is read rather than assumed
 * (VueUse's legacy copy never reports a failure). A browser built into an
 * app may block both: the login page then says so, and shows the link to
 * be selected by hand.
 */
export async function copyToClipboard(
  text: string,
  env: CopyToClipboardEnv = {
    clipboard: globalThis.navigator?.clipboard ?? null,
    document: globalThis.document ?? null,
  },
): Promise<boolean> {
  if (env.clipboard?.writeText) {
    try {
      await env.clipboard.writeText(text);
      return true;
    } catch {
      // Refused (no permission, no user gesture seen): try the old way.
    }
  }
  const doc = env.document;
  if (!doc?.body) return false;
  const area = doc.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  doc.body.appendChild(area);
  try {
    area.select();
    return doc.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
  }
}
