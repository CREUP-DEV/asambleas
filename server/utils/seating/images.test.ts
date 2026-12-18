import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// processSeatingImageJob with the database, the Intranet and the live
// stream stubbed: what it fetches, writes and names, not how it queries.

const state = vi.hoisted(() => ({
  row: null as {
    version: string | null;
    file: string | null;
    goneAt: Date | null;
    photosRemovedAt?: Date | null;
  } | null,
  /** The plan's retention stamp as the claim reads it under its lock. */
  claimPhotosRemovedAt: null as Date | null,
  claimed: true,
  sets: [] as Record<string, unknown>[],
  /** Locks taken, in order ("share" for the plan of a claim). */
  locks: [] as string[],
  /** The claim's update ran inside a transaction. */
  inTransaction: false,
}));

vi.mock("../../db", () => {
  const rows = () => (state.row ? [state.row] : []);
  const update = () => ({
    set: (values: Record<string, unknown>) => {
      state.sets.push(values);
      return {
        where: () => ({
          returning: async () => (state.claimed ? [{ id: "row" }] : []),
        }),
      };
    },
  });
  const where = () =>
    Object.assign(Promise.resolve(rows()), {
      for: async (strength: string) => {
        state.locks.push(strength);
        // The plan a claim locks, as the retention may have left it.
        return [{ id: "plan", photosRemovedAt: state.claimPhotosRemovedAt }];
      },
    });
  const select = () => ({
    from: () => ({ where, innerJoin: () => ({ where }) }),
  });
  return {
    db: {
      select,
      update,
      transaction: async (run: (tx: unknown) => Promise<unknown>) => {
        state.inTransaction = true;
        try {
          return await run({ select, update });
        } finally {
          state.inTransaction = false;
        }
      },
    },
  };
});
vi.mock("../core/logger", () => ({
  logWarn: vi.fn(),
  logError: vi.fn(),
  logInfo: vi.fn(),
}));
vi.mock("../domain/events", () => ({ notifyLive: vi.fn(async () => {}) }));
const queueInsert = vi.fn(async () => []);
const createNotifiedQueue = vi.fn(async () => undefined);
vi.mock("../export/queue", () => ({
  NOTIFIED_WORK_OPTIONS: { notifyPollingIntervalSeconds: 2 },
  createNotifiedQueue,
  getAppJobs: vi.fn(async () => ({ insert: queueInsert })),
}));
vi.mock("./intranet", async (original) => ({
  ...(await original<typeof import("./intranet")>()),
  fetchSeatingImage: vi.fn(),
}));

const { fetchSeatingImage } = await import("./intranet");
const { IntranetUnavailableError } = await import("../members/intranet");
const { forgetFailedSeatingImages } = await import("./failedImages");
const {
  enqueueSeatingImages,
  processSeatingImageJob,
  renderSeatingImage,
  sniffImageFormat,
  startSeatingImages,
  stopSeatingImages,
  sweepSeatingPhotoFiles,
} = await import("./images");
const { SVG_RENDER_LIMITS } = await import("../core/svgRender");

const PLAN = "p1b2c3d4e5f6g7h8i9j0k1l2";
const PERSON = "a1b2c3d4e5f6g7h8i9j0k1l2";
const job = {
  assemblyId: "cm0assemblyid000000000000",
  planId: PLAN,
  kind: "photo" as const,
  id: PERSON,
  intranetId: 501,
  version: "9f2c",
};
const FILE = `photo-${PERSON}-9f2c.webp`;

const png = (width: number, height: number) =>
  sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 200, g: 30, b: 60, alpha: 0.5 },
    },
  })
    .png()
    .toBuffer();

const SVG = Buffer.from(
  '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="300" height="100"><rect width="300" height="100" fill="#8a1538"/></svg>',
);

let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "seating-images-"));
  vi.stubEnv("UPLOAD_STORAGE_DIR", dir);
  state.row = { version: "9f2c", file: null, goneAt: null };
  state.claimPhotosRemovedAt = null;
  state.claimed = true;
  state.sets = [];
  state.locks = [];
  vi.mocked(fetchSeatingImage).mockReset();
});

afterEach(async () => {
  stopSeatingImages();
  await rm(dir, { recursive: true, force: true });
});

const planFiles = async () =>
  readdir(join(dir, "seating", PLAN)).catch(() => [] as string[]);

describe("sniffImageFormat", () => {
  it("tells the format by its bytes", async () => {
    expect(sniffImageFormat(await png(4, 4))).toBe("png");
    expect(
      sniffImageFormat(
        await sharp(await png(4, 4))
          .jpeg()
          .toBuffer(),
      ),
    ).toBe("jpeg");
    expect(
      sniffImageFormat(
        await sharp(await png(4, 4))
          .webp()
          .toBuffer(),
      ),
    ).toBe("webp");
    expect(sniffImageFormat(Buffer.from("GIF89a......"))).toBe("gif");
    expect(sniffImageFormat(SVG)).toBe("svg");
    expect(sniffImageFormat(Buffer.from('<svg viewBox="0 0 1 1"></svg>'))).toBe(
      "svg",
    );
    expect(sniffImageFormat(Buffer.from("<html><body></body></html>"))).toBe(
      null,
    );
    expect(sniffImageFormat(Buffer.from("BM......"))).toBe(null);
  });
});

describe("renderSeatingImage", () => {
  it("crops a photo to a 192 px square WebP", async () => {
    const out = await renderSeatingImage(await png(400, 300), "photo");
    expect(out).not.toBeNull();
    const meta = await sharp(out!).metadata();
    expect(meta).toMatchObject({ format: "webp", width: 192, height: 192 });
    expect(meta.hasAlpha).toBe(false);
  });

  // An SVG is drawn in a Node process of its own (core/svgRender.ts): starting
  // one and loading sharp takes seconds when the whole suite runs at once,
  // and at its usual low priority the suite's own workers starve it.
  const SLOW = { ...SVG_RENDER_LIMITS, timeoutMs: 60_000, priority: 0 };

  it("fits a logo, an SVG too, on white", { timeout: 90_000 }, async () => {
    const out = await renderSeatingImage(SVG, "logo", SLOW);
    expect(out).not.toBeNull();
    const meta = await sharp(out!).metadata();
    expect(meta).toMatchObject({ format: "webp", width: 192, height: 192 });
    // The top-left corner is the white it was fitted on.
    const { data } = await sharp(out!)
      .extract({ left: 0, top: 0, width: 1, height: 1 })
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect([...data].slice(0, 3).every((value) => value > 240)).toBe(true);
  });

  it(
    "gives up an SVG it cannot draw in time, killing its process",
    { timeout: 90_000 },
    async () => {
      // A heavy SVG would take minutes; a timeout shorter than the process
      // takes to start stands for it.
      expect(
        await renderSeatingImage(SVG, "logo", { ...SLOW, timeoutMs: 1 }),
      ).toBeNull();
      // The next one is drawn as usual.
      expect(await renderSeatingImage(SVG, "logo", SLOW)).not.toBeNull();
    },
  );

  // Pinned before the drawing moved to core/images.ts (renderSquareWebp,
  // ARQ-40): what each kind takes, by the image's bytes.
  it.each([
    ["jpeg", true, true],
    ["png", true, true],
    ["webp", true, true],
    ["avif", true, true],
    ["gif", false, true],
    ["tiff", false, false],
  ] as const)("a %s: photo %s, logo %s", async (format, photo, logo) => {
    const input = await sharp(await png(60, 40))
      [format]()
      .toBuffer();
    for (const [kind, taken] of [
      ["photo", photo],
      ["logo", logo],
    ] as const) {
      const out = await renderSeatingImage(input, kind);
      if (!taken) {
        expect(out).toBeNull();
        continue;
      }
      expect(out).not.toBeNull();
      const meta = await sharp(out!).metadata();
      expect(meta).toMatchObject({ format: "webp", width: 192, height: 192 });
    }
  });

  it("crops a photo and turns it upright, and fits a logo on white", async () => {
    // Wide, half red and half blue, stored sideways (orientation 6).
    const sideways = await sharp({
      create: { width: 200, height: 100, channels: 3, background: "#ff0000" },
    })
      .composite([
        {
          input: await sharp({
            create: {
              width: 100,
              height: 100,
              channels: 3,
              background: "#0000ff",
            },
          })
            .png()
            .toBuffer(),
          left: 100,
          top: 0,
        },
      ])
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const pixel = async (image: Buffer, left: number, top: number) => {
      const { data } = await sharp(image)
        .extract({ left, top, width: 1, height: 1 })
        .raw()
        .toBuffer({ resolveWithObject: true });
      return [...data].slice(0, 3);
    };
    // Upright it is tall, red above blue; the square crop keeps its centre.
    const photo = (await renderSeatingImage(sideways, "photo"))!;
    const [topRed, , topBlue] = await pixel(photo, 96, 2);
    const [bottomRed, , bottomBlue] = await pixel(photo, 96, 189);
    expect(topRed! > 200 && topBlue! < 60).toBe(true);
    expect(bottomBlue! > 200 && bottomRed! < 60).toBe(true);
    // A logo is never turned: fitted whole, wide, white above and below.
    const logo = (await renderSeatingImage(sideways, "logo"))!;
    const corner = await pixel(logo, 96, 2);
    expect(corner.every((value) => value > 240)).toBe(true);
  });

  it("refuses an SVG photo, a format it does not take and broken bytes", async () => {
    expect(await renderSeatingImage(SVG, "photo")).toBeNull();
    expect(
      await renderSeatingImage(Buffer.from("not an image"), "logo"),
    ).toBeNull();
    const broken = (await png(64, 64)).subarray(0, 40);
    expect(await renderSeatingImage(broken, "photo")).toBeNull();
  });
});

describe("processSeatingImageJob", () => {
  it("fetches, draws, writes and names the file", async () => {
    vi.mocked(fetchSeatingImage).mockResolvedValue({
      outcome: "ok",
      data: await png(300, 300),
    });
    expect(await processSeatingImageJob(job)).toBe("cached");
    expect(fetchSeatingImage).toHaveBeenCalledWith("photo", 501);
    expect(await planFiles()).toEqual([FILE]);
    expect(state.sets).toEqual([expect.objectContaining({ photoFile: FILE })]);
    // Named under the plan's lock, as a sync writes the rows under it.
    expect(state.locks).toEqual(["share"]);
  });

  it("skips a row whose version moved on, or that already has the file", async () => {
    state.row = { version: "aaaa", file: null, goneAt: null };
    expect(await processSeatingImageJob(job)).toBe("skipped");
    state.row = { version: "9f2c", file: FILE, goneAt: null };
    expect(await processSeatingImageJob(job)).toBe("skipped");
    state.row = { version: "9f2c", file: null, goneAt: new Date() };
    expect(await processSeatingImageJob(job)).toBe("skipped");
    state.row = null;
    expect(await processSeatingImageJob(job)).toBe("skipped");
    expect(await processSeatingImageJob({ ...job, version: "../x" })).toBe(
      "skipped",
    );
    expect(fetchSeatingImage).not.toHaveBeenCalled();
  });

  it("removes what it wrote when a sync changed the version meanwhile", async () => {
    vi.mocked(fetchSeatingImage).mockResolvedValue({
      outcome: "ok",
      data: await png(300, 300),
    });
    state.claimed = false;
    expect(await processSeatingImageJob(job)).toBe("stale");
    expect(await planFiles()).toEqual([]);
  });

  it("never fetches a photo of a plan whose photos the retention deleted", async () => {
    state.row = {
      version: "9f2c",
      file: null,
      goneAt: null,
      photosRemovedAt: new Date(),
    };
    expect(await processSeatingImageJob(job)).toBe("skipped");
    expect(fetchSeatingImage).not.toHaveBeenCalled();
  });

  it("never names a photo when the retention stamps the plan meanwhile", async () => {
    vi.mocked(fetchSeatingImage).mockResolvedValue({
      outcome: "ok",
      data: await png(300, 300),
    });
    state.claimPhotosRemovedAt = new Date();
    expect(await processSeatingImageJob(job)).toBe("stale");
    expect(state.sets).toEqual([]);
    expect(await planFiles()).toEqual([]);
  });

  it("still caches a logo of a plan whose photos were deleted", async () => {
    vi.mocked(fetchSeatingImage).mockResolvedValue({
      outcome: "ok",
      data: await png(300, 300),
    });
    state.claimPhotosRemovedAt = new Date();
    expect(await processSeatingImageJob({ ...job, kind: "logo" })).toBe(
      "cached",
    );
    expect(await planFiles()).toEqual([`logo-${PERSON}-9f2c.webp`]);
  });

  it("gives up an image the Intranet does not serve or sharp cannot read", async () => {
    vi.mocked(fetchSeatingImage).mockResolvedValue({
      outcome: "missing",
      reason: "not_found",
    });
    expect(await processSeatingImageJob(job)).toBe("missing");
    vi.mocked(fetchSeatingImage).mockResolvedValue({
      outcome: "ok",
      data: Buffer.from("<html></html>"),
    });
    expect(await processSeatingImageJob(job)).toBe("unreadable");
    expect(await planFiles()).toEqual([]);
    expect(state.sets).toEqual([]);
  });

  it("lets the queue retry when the Intranet cannot answer", async () => {
    vi.mocked(fetchSeatingImage).mockRejectedValue(
      new IntranetUnavailableError("asistentes/501/foto", "status 503"),
    );
    await expect(processSeatingImageJob(job)).rejects.toBeInstanceOf(
      IntranetUnavailableError,
    );
  });
});

describe("sweepSeatingPhotoFiles", () => {
  it("deletes the photos and their temporaries, never a logo", async () => {
    const folder = join(dir, "seating", PLAN);
    await mkdir(folder, { recursive: true });
    const names = [
      FILE,
      `photo-${PERSON}-aaaa.webp`,
      `.photo-${PERSON}-9f2c.webp.0a1b2c3d4e5f`,
      `logo-${PERSON}-9f2c.webp`,
      `.logo-${PERSON}-9f2c.webp.0a1b2c3d4e5f`,
      "notes.txt",
    ];
    for (const name of names) await writeFile(join(folder, name), "x");
    expect(await sweepSeatingPhotoFiles(PLAN)).toBe(3);
    expect((await planFiles()).sort()).toEqual(
      [
        `.logo-${PERSON}-9f2c.webp.0a1b2c3d4e5f`,
        `logo-${PERSON}-9f2c.webp`,
        "notes.txt",
      ].sort(),
    );
  });

  it("counts none for a plan with no folder", async () => {
    expect(await sweepSeatingPhotoFiles(PLAN)).toBe(0);
  });
});

describe("enqueueSeatingImages", () => {
  beforeEach(() => {
    queueInsert.mockClear();
    forgetFailedSeatingImages();
  });
  afterEach(() => forgetFailedSeatingImages());

  const queued = () =>
    queueInsert.mock.calls.flatMap(
      (call) => (call as unknown[])[1] as { singletonKey: string }[],
    );

  it("queues each image once per version", async () => {
    await enqueueSeatingImages([job]);
    expect(queued()).toEqual([
      { data: job, singletonKey: `photo:${PERSON}:9f2c` },
    ]);
  });

  it.each([
    ["not served", { outcome: "missing", reason: "not_found" }],
    ["too large", { outcome: "missing", reason: "too_large" }],
    ["unreadable", { outcome: "ok", data: Buffer.from("<html></html>") }],
  ] as const)(
    "does not fetch again an image that failed for good (%s) until its version changes",
    async (_case, answer) => {
      vi.mocked(fetchSeatingImage).mockResolvedValue(
        answer as Awaited<ReturnType<typeof fetchSeatingImage>>,
      );
      await processSeatingImageJob(job);
      await enqueueSeatingImages([job]);
      expect(queueInsert).not.toHaveBeenCalled();

      const next = { ...job, version: "4b1c" };
      await enqueueSeatingImages([job, next]);
      expect(queued()).toEqual([expect.objectContaining({ data: next })]);
    },
  );

  it("queues again an image whose failure may mend (the Intranet down)", async () => {
    vi.mocked(fetchSeatingImage).mockRejectedValue(
      new IntranetUnavailableError("asistentes/501/foto", "status 503"),
    );
    await expect(processSeatingImageJob(job)).rejects.toBeInstanceOf(
      IntranetUnavailableError,
    );
    await enqueueSeatingImages([job]);
    expect(queued()).toHaveLength(1);
  });
});

// Someone waits for the room's images: their jobs start when queued, and
// a room's batch drains at the base poll, not one per worker every 30 s.
describe("startSeatingImages", () => {
  it("creates its queue notified and starts its worker", async () => {
    const work = vi.fn(async () => "worker");
    const boss = { work };
    await startSeatingImages(boss as never);
    expect(createNotifiedQueue).toHaveBeenCalledWith(
      boss,
      "seating-images",
      expect.objectContaining({ policy: "short" }),
    );
    expect(work).toHaveBeenCalledWith(
      "seating-images",
      expect.objectContaining({
        localConcurrency: 2,
        notifyPollingIntervalSeconds: 2,
      }),
      expect.any(Function),
    );
  });
});
