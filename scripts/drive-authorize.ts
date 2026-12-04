/**
 * Obtains the refresh token of the platform's Google account for the copy
 * in Drive (server/utils/drive/*), once, on a machine with a browser:
 *
 *   NUXT_DRIVE_CLIENT_ID=… NUXT_DRIVE_CLIENT_SECRET=… \
 *   [NUXT_DRIVE_SHARED_DRIVE_ID=…] pnpm drive:authorize
 *
 * The OAuth client is a "Desktop app" client of an Internal consent screen
 * (only accounts of the domain can sign in). The script listens on a free
 * port of 127.0.0.1, prints the address to open, and after the sign-in
 * with the platform's account (not a person's) prints the account it
 * signed in as and the refresh token, to be set as NUXT_DRIVE_REFRESH_TOKEN
 * on the server. With the shared drive's id it also checks that the account
 * sees it. DEPLOYMENT.md §3 walks through the whole setup.
 *
 * Nothing is written to disk: the token is printed once and only here.
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const SCOPE = "https://www.googleapis.com/auth/drive";
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const DRIVE_API = "https://www.googleapis.com/drive/v3";
const WAIT_MS = 5 * 60_000;

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    console.error(`Falta ${name} en el entorno.`);
    process.exit(1);
  }
  return value;
}

function base64url(buffer: Buffer): string {
  return buffer.toString("base64url");
}

/** Waits for Google's redirect with the code, on 127.0.0.1. */
function receiveCode(
  state: string,
): Promise<{ redirectUri: string; code: Promise<string> }> {
  return new Promise((resolveServer) => {
    let settle: (value: string) => void;
    let reject: (error: Error) => void;
    const code = new Promise<string>((res, rej) => {
      settle = res;
      reject = rej;
    });
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/") {
        response.writeHead(404).end();
        return;
      }
      const error = url.searchParams.get("error");
      const received = url.searchParams.get("code");
      const ok = !error && received && url.searchParams.get("state") === state;
      response
        .writeHead(ok ? 200 : 400, {
          "content-type": "text/plain; charset=utf-8",
        })
        .end(
          ok
            ? "Autorizado. Ya puedes cerrar esta pestaña y volver a la terminal."
            : "No se ha autorizado. Vuelve a la terminal.",
        );
      server.close();
      clearTimeout(timer);
      if (ok) settle(received!);
      else reject(new Error(error ?? "respuesta inesperada (state)"));
    });
    const timer = setTimeout(() => {
      server.close();
      reject(new Error("no ha llegado la autorización en 5 minutos"));
    }, WAIT_MS);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolveServer({ redirectUri: `http://127.0.0.1:${port}`, code });
    });
  });
}

/**
 * Why Drive refused a call, from Google's own answer: the API off in the
 * Cloud project, a shared drive the account is not a member of (Drive
 * answers 404 then, not 403) or something else, with Google's message.
 */
async function refusal(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as {
    error?: {
      message?: string;
      errors?: { reason?: string }[];
      details?: { reason?: string }[];
    };
  } | null;
  const reasons = [
    ...(body?.error?.errors ?? []),
    ...(body?.error?.details ?? []),
  ].map((entry) => entry.reason);
  const message = body?.error?.message ?? "";
  if (
    reasons.includes("accessNotConfigured") ||
    reasons.includes("SERVICE_DISABLED")
  ) {
    return `la API de Google Drive no está activada en el proyecto de Google Cloud del cliente (APIs y servicios → Biblioteca → Google Drive API → Habilitar; tarda unos minutos en valer). ${message}`;
  }
  if (response.status === 404) {
    return `Drive no la encuentra (HTTP 404): revisa el id, y que la cuenta sea miembro de la unidad como «Gestor de contenido». ${message}`;
  }
  return `HTTP ${response.status} ${reasons.filter(Boolean).join(", ")}. ${message}`;
}

async function main(): Promise<void> {
  const clientId = required("NUXT_DRIVE_CLIENT_ID");
  const clientSecret = required("NUXT_DRIVE_CLIENT_SECRET");
  const sharedDriveId = process.env.NUXT_DRIVE_SHARED_DRIVE_ID?.trim();

  const state = base64url(randomBytes(16));
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  const { redirectUri, code } = await receiveCode(state);

  const auth = new URL(AUTH_URL);
  auth.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: SCOPE,
    access_type: "offline",
    // Always a refresh token, even if the account had authorized before.
    prompt: "consent",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  console.log(
    "Abre esta dirección en el navegador e inicia sesión con la cuenta de la plataforma:\n",
  );
  console.log(auth.toString(), "\n");

  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code: await code,
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
      code_verifier: verifier,
    }),
  });
  const token = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    scope?: string;
    error?: string;
    error_description?: string;
  };
  if (!response.ok || !token.access_token) {
    throw new Error(
      `Google no ha dado el token: ${token.error ?? response.status} ${token.error_description ?? ""}`,
    );
  }
  if (!token.refresh_token) {
    throw new Error("Google no ha dado un refresh token; vuelve a intentarlo.");
  }
  if (!token.scope?.split(" ").includes(SCOPE)) {
    throw new Error(
      `Falta el permiso de Drive en lo autorizado (${token.scope}).`,
    );
  }
  const headers = { authorization: `Bearer ${token.access_token}` };

  const about = await fetch(`${DRIVE_API}/about?fields=user(emailAddress)`, {
    headers,
  });
  if (about.ok) {
    const { user } = (await about.json()) as {
      user?: { emailAddress?: string };
    };
    console.log(`Cuenta autorizada: ${user?.emailAddress ?? "(sin correo)"}`);
  } else {
    console.warn(`Drive no responde a la cuenta: ${await refusal(about)}`);
  }

  if (sharedDriveId) {
    const drive = await fetch(
      `${DRIVE_API}/drives/${encodeURIComponent(sharedDriveId)}?fields=id,name`,
      { headers },
    );
    if (drive.ok) {
      const { name } = (await drive.json()) as { name?: string };
      console.log(`La cuenta ve la unidad compartida «${name}».`);
    } else {
      console.warn(
        `La cuenta no ve la unidad compartida: ${await refusal(drive)}`,
      );
    }
  }

  console.log(
    "\nNUXT_DRIVE_REFRESH_TOKEN (guárdalo solo en el .env del servidor):\n",
  );
  console.log(token.refresh_token);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
