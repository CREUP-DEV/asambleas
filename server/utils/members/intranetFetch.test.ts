import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";

vi.mock("../core/logger", () => ({
  logWarn: vi.fn(),
  logError: vi.fn(),
  logInfo: vi.fn(),
}));
// fetchRegisteredAccounts never reaches the database here.
vi.mock("../../db", () => ({ db: {} }));

const {
  INTRANET_TIMEOUT_MS,
  fetchIntranetRoster,
  intranetFetch,
  lookupIntranetRole,
  resetIntranetConfigLogForTests,
} = await import("./intranet");
const { fetchAssemblyAttendees, fetchSeatingImage } =
  await import("../seating/intranet");
const { fetchRegisteredAccounts } = await import("../domain/headcountExpected");

// Pins what every call to the Intranet sends (URL, method, headers, body,
// redirect mode and timeout), so moving them onto intranetFetch changes
// nothing. Every answer here is invented: the real Intranet is never called.

const BASE = "https://intranet.example/api/asambleas/v1";

function stubFetch(answer: () => Response = () => new Response(null)) {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
    answer(),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** The only call made: its URL, its init without the signal, the header order. */
function onlyCall(fetchMock: ReturnType<typeof stubFetch>) {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0]!;
  const { signal, ...rest } = init ?? {};
  expect(signal).toBeInstanceOf(AbortSignal);
  return {
    url,
    init: rest,
    headerOrder: Object.keys((rest.headers ?? {}) as Record<string, string>),
  };
}

let timeoutSpy: MockInstance<typeof AbortSignal.timeout>;

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("NUXT_INTRANET_API_URL", BASE);
  vi.stubEnv("NUXT_ROLE_API_URL", undefined);
  vi.stubEnv("NUXT_INTRANET_API_TOKEN", "test-token");
  resetIntranetConfigLogForTests();
  timeoutSpy = vi.spyOn(AbortSignal, "timeout");
});

afterEach(() => {
  timeoutSpy.mockRestore();
  vi.unstubAllGlobals();
});

function expectTimeout(): void {
  expect(INTRANET_TIMEOUT_MS).toBe(10_000);
  expect(timeoutSpy).toHaveBeenCalledTimes(1);
  expect(timeoutSpy).toHaveBeenCalledWith(INTRANET_TIMEOUT_MS);
}

describe("what each Intranet call sends", () => {
  it("the role lookup posts JSON with the token", async () => {
    const fetchMock = stubFetch();
    await lookupIntranetRole({ email: "cdeub@ue.example", googleSub: null });
    const call = onlyCall(fetchMock);
    expect(call.url).toBe(`${BASE}/user/role`);
    expect(call.init).toStrictEqual({
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: "Bearer test-token",
      },
      body: JSON.stringify({ email: "cdeub@ue.example" }),
    });
    expect(call.headerOrder).toEqual([
      "Accept",
      "Content-Type",
      "Authorization",
    ]);
    expectTimeout();
  });

  it("the role lookup on another origin goes without the token", async () => {
    vi.stubEnv("NUXT_ROLE_API_URL", "https://other.example/role");
    const fetchMock = stubFetch();
    await lookupIntranetRole({ email: "cdeub@ue.example", googleSub: null });
    const call = onlyCall(fetchMock);
    expect(call.url).toBe("https://other.example/role");
    expect(call.init).toStrictEqual({
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email: "cdeub@ue.example" }),
    });
    expectTimeout();
  });

  it("the role lookup without a token sends no Authorization", async () => {
    vi.stubEnv("NUXT_INTRANET_API_TOKEN", undefined);
    const fetchMock = stubFetch();
    await lookupIntranetRole({ email: "cdeub@ue.example", googleSub: null });
    expect(onlyCall(fetchMock).init.headers).toStrictEqual({
      Accept: "application/json",
      "Content-Type": "application/json",
    });
  });

  it("a roster list is a GET of JSON with the token", async () => {
    const fetchMock = stubFetch();
    await fetchIntranetRoster(BASE, "asociado").catch(() => undefined);
    const call = onlyCall(fetchMock);
    expect(call.url).toBe(`${BASE}/usuarios/asociados`);
    expect(call.init).toStrictEqual({
      headers: {
        Accept: "application/json",
        Authorization: "Bearer test-token",
      },
    });
    expect(call.headerOrder).toEqual(["Accept", "Authorization"]);
    expectTimeout();
  });

  it("the attendees of an assembly are a GET of JSON with the token", async () => {
    const fetchMock = stubFetch();
    await fetchAssemblyAttendees("AGO", 80);
    const call = onlyCall(fetchMock);
    expect(call.url).toBe(`${BASE}/asambleas/AGO/80/asistentes`);
    expect(call.init).toStrictEqual({
      headers: {
        Accept: "application/json",
        Authorization: "Bearer test-token",
      },
    });
    expectTimeout();
  });

  it("a seating image is a GET of an image with the token", async () => {
    const fetchMock = stubFetch(() => new Response(null, { status: 404 }));
    await fetchSeatingImage("logo", 41);
    const call = onlyCall(fetchMock);
    expect(call.url).toBe(`${BASE}/cuentas/41/logo`);
    expect(call.init).toStrictEqual({
      headers: { Accept: "image/*", Authorization: "Bearer test-token" },
    });
    expectTimeout();
  });

  it("the registered accounts are a GET of JSON with the token", async () => {
    const fetchMock = stubFetch();
    await fetchRegisteredAccounts("AGE", 34);
    const call = onlyCall(fetchMock);
    expect(call.url).toBe(`${BASE}/asambleas/AGE/34/inscritos`);
    expect(call.init).toStrictEqual({
      headers: {
        Accept: "application/json",
        Authorization: "Bearer test-token",
      },
    });
    expectTimeout();
  });

  it("a GET without a token sends Accept alone", async () => {
    vi.stubEnv("NUXT_INTRANET_API_TOKEN", "  ");
    const fetchMock = stubFetch();
    await fetchAssemblyAttendees("AGO", 80);
    expect(onlyCall(fetchMock).init).toStrictEqual({
      headers: { Accept: "application/json" },
    });
  });
});

describe("intranetFetch", () => {
  it("sends a GET with Accept, the token and the timeout, nothing else", async () => {
    const fetchMock = stubFetch();
    await intranetFetch(`${BASE}/x`, { accept: "application/json" });
    const call = onlyCall(fetchMock);
    expect(call.url).toBe(`${BASE}/x`);
    expect(call.init).toStrictEqual({
      headers: {
        Accept: "application/json",
        Authorization: "Bearer test-token",
      },
    });
    expectTimeout();
  });

  it("never follows a redirect when asked (the signature)", async () => {
    const fetchMock = stubFetch();
    await intranetFetch(`${BASE}/firmas/secretaria`, {
      accept: "image/*",
      redirect: "manual",
    });
    const call = onlyCall(fetchMock);
    expect(call.init).toStrictEqual({
      headers: { Accept: "image/*", Authorization: "Bearer test-token" },
      redirect: "manual",
    });
    expectTimeout();
  });

  it("posts JSON, and leaves the token out when not authenticated", async () => {
    const fetchMock = stubFetch();
    await intranetFetch(`${BASE}/user/role`, {
      accept: "application/json",
      json: { email: "a@b.example" },
      authenticated: false,
    });
    expect(onlyCall(fetchMock).init).toStrictEqual({
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email: "a@b.example" }),
    });
  });

  it("passes a network failure through unchanged", async () => {
    const failure = new TypeError("fetch failed");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw failure;
      }),
    );
    await expect(
      intranetFetch(`${BASE}/x`, { accept: "application/json" }),
    ).rejects.toBe(failure);
  });
});
