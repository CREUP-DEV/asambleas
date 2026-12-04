import type { DriveConfig } from "./config";

/**
 * A thin client of Google Drive's REST API (v3), on `fetch`: only what the
 * copy of the documentation needs. Every call names the shared drive
 * (`supportsAllDrives`), follows no redirect and times out. Failures throw
 * a DriveError with a code and Google's status, never its message (it may
 * carry names of files): callers log and store the code.
 *
 * The access token comes from the refresh token (DriveConfig), kept until a
 * minute before it expires. Google's limits answer 429 or 403 with a rate
 * reason; those and 5xx are tried again a few times with growing waits, and
 * writes keep a short gap between them, well under the per-user quota.
 * Creating a folder is not sent again after an answer that never came or a
 * 5xx (Google may have made it): the caller looks before trying again.
 *
 * The platform marks what it makes with `appProperties`, which only this
 * OAuth client can set or read: no person in Drive, nor another app, can
 * mark a file of theirs as the platform's to have it moved or overwritten.
 * A new OAuth client would not see the old one's marks, so the client is
 * never replaced: a new refresh token comes from the same client.
 */

export const DRIVE_FOLDER_MIME = "application/vnd.google-apps.folder";

export const DRIVE_ERROR_CODES = [
  /** The refresh token or the client was refused (revoked, wrong secret). */
  "unauthorized",
  /** The account may not do it (not a member, or a viewer only). */
  "forbidden",
  "not_found",
  /** Still limited after the retries. */
  "rate_limited",
  /** Google answered 5xx, or nothing, after the retries. */
  "unavailable",
  /** Google refused the request as malformed. */
  "invalid",
  /** A folder the assembly is bound to is not in the configured shared drive. */
  "outside_drive",
  /** A folder the assembly is bound to is gone or in the trash. */
  "folder_missing",
] as const;
export type DriveErrorCode = (typeof DRIVE_ERROR_CODES)[number];

export class DriveError extends Error {
  constructor(
    public readonly code: DriveErrorCode,
    public readonly status: number | null = null,
  ) {
    super(`Google Drive: ${code}${status ? ` (${status})` : ""}`);
    this.name = "DriveError";
  }

  /** Worth trying again later by itself (a retry of the job). */
  get transient(): boolean {
    return this.code === "rate_limited" || this.code === "unavailable";
  }
}

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  trashed: boolean;
  driveId: string | null;
  /** The copy's own marks (`creup*`), private to this OAuth client. */
  appProperties: Record<string, string>;
}

export interface DriveUpload {
  name: string;
  parentId: string;
  mimeType: string;
  appProperties: Record<string, string>;
  body: Buffer;
}

/** What the copy asks of Drive; DriveRestClient below, a fake in tests. */
export interface DriveApi {
  getFile(fileId: string): Promise<DriveFile | null>;
  /** The files and folders directly in a folder, trashed ones left out. */
  listChildren(folderId: string): Promise<DriveFile[]>;
  /** Everything in the shared drive carrying `appProperties[key] = value`. */
  listByAppProperty(key: string, value: string): Promise<DriveFile[]>;
  createFolder(input: {
    name: string;
    parentId: string;
    appProperties: Record<string, string>;
  }): Promise<DriveFile>;
  uploadFile(input: DriveUpload): Promise<DriveFile>;
  /** A new revision of the same file: its link and history stay. */
  updateContent(
    fileId: string,
    input: {
      mimeType: string;
      body: Buffer;
      appProperties: Record<string, string>;
    },
  ): Promise<DriveFile>;
  updateMetadata(
    fileId: string,
    input: {
      name?: string;
      addParents?: string[];
      removeParents?: string[];
      appProperties?: Record<string, string>;
    },
  ): Promise<DriveFile>;
  /** The shared drive's name, or null when this account cannot see it. */
  getSharedDrive(driveId: string): Promise<{ id: string; name: string } | null>;
}

const API = "https://www.googleapis.com/drive/v3";
const UPLOAD_API = "https://www.googleapis.com/upload/drive/v3";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const FILE_FIELDS = "id,name,mimeType,parents,trashed,driveId,appProperties";

const REQUEST_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 180_000;
/** Tries after the first one, for 429, rate-limited 403 and 5xx. */
const RETRIES = 4;
/** Shortest gap between two writes. */
const WRITE_GAP_MS = 300;

export interface DriveClientOptions {
  fetch?: typeof fetch;
  /** Waits between retries and writes; instant in tests. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

interface RequestInit2 {
  method?: string;
  query?: Record<string, string | undefined>;
  json?: unknown;
  body?: Buffer;
  headers?: Record<string, string>;
  timeoutMs?: number;
  write?: boolean;
  /**
   * Whether a call that may have been done (no answer, or a 5xx) is sent
   * again. False for a create, which would make a second one.
   */
  retryUnknown?: boolean;
}

/** Quotes a value for a Drive query (`q`). */
export function driveQueryString(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

function toDriveFile(raw: Record<string, unknown>): DriveFile {
  return {
    id: String(raw.id),
    name: typeof raw.name === "string" ? raw.name : "",
    mimeType: typeof raw.mimeType === "string" ? raw.mimeType : "",
    parents: Array.isArray(raw.parents) ? raw.parents.map(String) : [],
    trashed: raw.trashed === true,
    driveId: typeof raw.driveId === "string" ? raw.driveId : null,
    appProperties:
      raw.appProperties && typeof raw.appProperties === "object"
        ? Object.fromEntries(
            Object.entries(raw.appProperties as Record<string, unknown>).map(
              ([key, value]) => [key, String(value)],
            ),
          )
        : {},
  };
}

/** Whether a 403 is Google's rate limit rather than a refusal. */
async function isRateLimited403(response: Response): Promise<boolean> {
  try {
    const body = (await response.clone().json()) as {
      error?: { errors?: { reason?: string }[] };
    };
    return (body.error?.errors ?? []).some((error) =>
      /rateLimitExceeded|userRateLimitExceeded/.test(error.reason ?? ""),
    );
  } catch {
    return false;
  }
}

function codeOf(status: number): DriveErrorCode {
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "unavailable";
  return "invalid";
}

export class DriveRestClient implements DriveApi {
  private readonly fetch: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private token: { value: string; expiresAt: number } | null = null;
  private lastWrite = 0;

  constructor(
    private readonly config: DriveConfig,
    options: DriveClientOptions = {},
  ) {
    this.fetch = options.fetch ?? globalThis.fetch;
    this.sleep =
      options.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
    this.now = options.now ?? Date.now;
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > this.now())
      return this.token.value;
    let response: Response;
    try {
      response = await this.fetch(TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: this.config.clientId,
          client_secret: this.config.clientSecret,
          refresh_token: this.config.refreshToken,
          grant_type: "refresh_token",
        }).toString(),
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new DriveError("unavailable");
    }
    if (response.status === 400 || response.status === 401) {
      // invalid_grant (revoked or expired) or invalid_client.
      throw new DriveError("unauthorized", response.status);
    }
    if (!response.ok)
      throw new DriveError(codeOf(response.status), response.status);
    const body = (await response.json()) as {
      access_token?: string;
      expires_in?: number;
    };
    if (!body.access_token) throw new DriveError("unauthorized");
    this.token = {
      value: body.access_token,
      expiresAt:
        this.now() + Math.max(0, (body.expires_in ?? 3600) - 60) * 1000,
    };
    return this.token.value;
  }

  private async request(
    url: string,
    init: RequestInit2 = {},
  ): Promise<Response> {
    // Every call on files says the shared drive is fine; drives.get takes
    // no such parameter.
    const query = new URLSearchParams(
      url.includes("/files") ? { supportsAllDrives: "true" } : {},
    );
    for (const [key, value] of Object.entries(init.query ?? {})) {
      if (value !== undefined) query.set(key, value);
    }
    const target = url.includes("?") ? url : `${url}?${query.toString()}`;
    for (let attempt = 0; ; attempt += 1) {
      if (init.write) {
        const wait = this.lastWrite + WRITE_GAP_MS - this.now();
        if (wait > 0) await this.sleep(wait);
        this.lastWrite = this.now();
      }
      const headers: Record<string, string> = {
        Authorization: `Bearer ${await this.accessToken()}`,
        ...init.headers,
      };
      let body: BodyInit | undefined;
      if (init.json !== undefined) {
        headers["Content-Type"] = "application/json; charset=UTF-8";
        body = JSON.stringify(init.json);
      } else if (init.body) {
        body = new Uint8Array(init.body);
      }
      let response: Response | null;
      try {
        response = await this.fetch(target, {
          method: init.method ?? "GET",
          headers,
          body,
          redirect: "error",
          signal: AbortSignal.timeout(init.timeoutMs ?? REQUEST_TIMEOUT_MS),
        });
      } catch {
        response = null;
      }
      if (response?.ok) return response;
      if (response?.status === 401 && attempt === 0) {
        // An access token revoked early: ask for a new one once.
        this.token = null;
        continue;
      }
      const unknown = response === null || response.status >= 500;
      const limited =
        response !== null &&
        (response.status === 429 ||
          (response.status === 403 && (await isRateLimited403(response))));
      const retriable = limited || (unknown && (init.retryUnknown ?? true));
      if (retriable && attempt < RETRIES) {
        await this.sleep(1000 * 2 ** attempt + Math.floor(Math.random() * 500));
        continue;
      }
      if (response === null) throw new DriveError("unavailable");
      if (response.status === 403 && limited) {
        throw new DriveError("rate_limited", 403);
      }
      throw new DriveError(codeOf(response.status), response.status);
    }
  }

  private async json(url: string, init: RequestInit2 = {}) {
    const response = await this.request(url, init);
    return (await response.json()) as Record<string, unknown>;
  }

  async getFile(fileId: string): Promise<DriveFile | null> {
    try {
      return toDriveFile(
        await this.json(`${API}/files/${encodeURIComponent(fileId)}`, {
          query: { fields: FILE_FIELDS },
        }),
      );
    } catch (error) {
      if (error instanceof DriveError && error.code === "not_found")
        return null;
      throw error;
    }
  }

  private async list(q: string): Promise<DriveFile[]> {
    const files: DriveFile[] = [];
    let pageToken: string | undefined;
    do {
      const page = await this.json(`${API}/files`, {
        query: {
          q,
          corpora: "drive",
          driveId: this.config.sharedDriveId,
          includeItemsFromAllDrives: "true",
          pageSize: "1000",
          fields: `nextPageToken,files(${FILE_FIELDS})`,
          pageToken,
        },
      });
      for (const raw of (page.files as Record<string, unknown>[]) ?? []) {
        files.push(toDriveFile(raw));
      }
      pageToken =
        typeof page.nextPageToken === "string" ? page.nextPageToken : undefined;
    } while (pageToken);
    return files;
  }

  listChildren(folderId: string): Promise<DriveFile[]> {
    return this.list(
      `${driveQueryString(folderId)} in parents and trashed = false`,
    );
  }

  listByAppProperty(key: string, value: string): Promise<DriveFile[]> {
    return this.list(
      `appProperties has { key=${driveQueryString(key)} and value=${driveQueryString(value)} } and trashed = false`,
    );
  }

  async createFolder(input: {
    name: string;
    parentId: string;
    appProperties: Record<string, string>;
  }): Promise<DriveFile> {
    return toDriveFile(
      await this.json(`${API}/files`, {
        method: "POST",
        query: { fields: FILE_FIELDS },
        json: {
          name: input.name,
          mimeType: DRIVE_FOLDER_MIME,
          parents: [input.parentId],
          appProperties: input.appProperties,
        },
        write: true,
        retryUnknown: false,
      }),
    );
  }

  /** A resumable upload: the session (metadata), then the bytes. */
  private async upload(
    method: "POST" | "PATCH",
    url: string,
    metadata: Record<string, unknown>,
    mimeType: string,
    body: Buffer,
  ): Promise<DriveFile> {
    const session = await this.request(url, {
      method,
      query: { uploadType: "resumable", fields: FILE_FIELDS },
      json: metadata,
      headers: {
        "X-Upload-Content-Type": mimeType,
        "X-Upload-Content-Length": String(body.length),
      },
      write: true,
    });
    const location = session.headers.get("location");
    if (!location?.startsWith(`${UPLOAD_API}/`)) {
      throw new DriveError("invalid", session.status);
    }
    return toDriveFile(
      (await (
        await this.request(location, {
          method: "PUT",
          body,
          headers: { "Content-Type": mimeType },
          timeoutMs: UPLOAD_TIMEOUT_MS,
        })
      ).json()) as Record<string, unknown>,
    );
  }

  uploadFile(input: DriveUpload): Promise<DriveFile> {
    return this.upload(
      "POST",
      `${UPLOAD_API}/files`,
      {
        name: input.name,
        parents: [input.parentId],
        mimeType: input.mimeType,
        appProperties: input.appProperties,
      },
      input.mimeType,
      input.body,
    );
  }

  updateContent(
    fileId: string,
    input: {
      mimeType: string;
      body: Buffer;
      appProperties: Record<string, string>;
    },
  ): Promise<DriveFile> {
    return this.upload(
      "PATCH",
      `${UPLOAD_API}/files/${encodeURIComponent(fileId)}`,
      { appProperties: input.appProperties },
      input.mimeType,
      input.body,
    );
  }

  async updateMetadata(
    fileId: string,
    input: {
      name?: string;
      addParents?: string[];
      removeParents?: string[];
      appProperties?: Record<string, string>;
    },
  ): Promise<DriveFile> {
    const json: Record<string, unknown> = {};
    if (input.name !== undefined) json.name = input.name;
    if (input.appProperties !== undefined)
      json.appProperties = input.appProperties;
    return toDriveFile(
      await this.json(`${API}/files/${encodeURIComponent(fileId)}`, {
        method: "PATCH",
        query: {
          fields: FILE_FIELDS,
          addParents: input.addParents?.length
            ? input.addParents.join(",")
            : undefined,
          removeParents: input.removeParents?.length
            ? input.removeParents.join(",")
            : undefined,
        },
        json,
        write: true,
      }),
    );
  }

  async getSharedDrive(
    driveId: string,
  ): Promise<{ id: string; name: string } | null> {
    try {
      const body = await this.json(
        `${API}/drives/${encodeURIComponent(driveId)}`,
        {
          query: { fields: "id,name" },
        },
      );
      return { id: String(body.id), name: String(body.name ?? "") };
    } catch (error) {
      if (error instanceof DriveError && error.code === "not_found")
        return null;
      throw error;
    }
  }
}
