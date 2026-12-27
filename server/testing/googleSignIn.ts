import { vi } from "vitest";

/** What Google says about an account in its id token. */
export interface GoogleProfile {
  sub: string;
  email: string;
  name?: string;
  emailVerified?: boolean;
  /** The Workspace of the account; a personal one has none. */
  hd?: string;
}

interface AuthHandler {
  handler: (request: Request) => Promise<Response>;
}

const ORIGIN = "http://localhost:3000";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";

const base64url = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

let clients = 0;

function cookiesOf(response: Response) {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0]!)
    .filter((cookie) => !cookie.endsWith("="))
    .join("; ");
}

/**
 * Signs in through better-auth's real OAuth callback, with only Google's token
 * endpoint faked; any other request fails, so a test never reaches a real
 * service. Returns the session cookie, or the `?error=` code of the
 * refusal.
 */
export async function signInWithGoogle(
  auth: AuthHandler,
  profile: GoogleProfile,
) {
  const claims = {
    iss: "https://accounts.google.com",
    sub: profile.sub,
    email: profile.email,
    email_verified: profile.emailVerified ?? true,
    name: profile.name ?? "Test account",
    ...(profile.hd && { hd: profile.hd }),
  };
  // A client of its own, or the tests would share better-auth's rate limit.
  clients += 1;
  const ip = `203.0.113.${clients % 256}`;
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.startsWith(TOKEN_ENDPOINT)) {
        throw new Error(`unexpected request to ${new URL(url).host}`);
      }
      return Response.json({
        access_token: "access-token",
        token_type: "Bearer",
        expires_in: 3600,
        id_token: `${base64url({ alg: "none" })}.${base64url(claims)}.signature`,
      });
    });

  try {
    const start = await auth.handler(
      new Request(`${ORIGIN}/api/auth/sign-in/social`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: ORIGIN,
          "x-forwarded-for": ip,
        },
        body: JSON.stringify({ provider: "google", callbackURL: "/" }),
      }),
    );
    const { url } = (await start.json()) as { url: string };
    const state = new URL(url).searchParams.get("state")!;
    const callback = await auth.handler(
      new Request(
        `${ORIGIN}/api/auth/callback/google?code=code&state=${state}`,
        {
          headers: { cookie: cookiesOf(start), "x-forwarded-for": ip },
        },
      ),
    );
    const location = new URL(callback.headers.get("location") ?? "/", ORIGIN);
    return {
      error: location.searchParams.get("error"),
      cookie: location.searchParams.has("error") ? null : cookiesOf(callback),
    };
  } finally {
    fetchSpy.mockRestore();
  }
}
