import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The retention job's pure parts (cutoffs, batches, statements, which
// export files are due), its sweep on a real temporary folder, and the run
// with the database stubbed: not its SQL against PostgreSQL.

const state = vi.hoisted(() => ({
  /** What each db.execute resolves to (an Error: it throws), in call order. */
  results: [] as (number | Error)[],
  executed: 0,
}));

vi.mock("../../db", () => ({
  db: {
    execute: async () => {
      state.executed += 1;
      const next = state.results.shift() ?? 0;
      if (next instanceof Error) throw next;
      return { rowCount: next, rows: [] };
    },
  },
}));
vi.mock("../core/logger", () => ({ logError: vi.fn(), logInfo: vi.fn() }));

const {
  RETENTION_BATCH_ROWS,
  exportJobDue,
  groupExportFiles,
  inBatches,
  monthsBefore,
  retentionCutoffs,
  retentionStatements,
  runDataRetention,
  sweepExpiredExports,
} = await import("./dataRetention");
const { logError, logInfo } = await import("../core/logger");

const dialect = new PgDialect();
const DAY = 86_400_000;
const NOW = new Date("2026-12-10T03:15:00.000Z");
const JOB_A = "6f1c1c3e-0b7a-4e0e-9d55-0a1b2c3d4e5f";
const JOB_B = "7a2d2d4f-1c8b-4f1f-8e66-1b2c3d4e5f60";

describe("monthsBefore", () => {
  it("keeps the day and the time", () => {
    expect(monthsBefore(NOW, 12).toISOString()).toBe(
      "2025-12-10T03:15:00.000Z",
    );
    expect(monthsBefore(NOW, 24).toISOString()).toBe(
      "2024-12-10T03:15:00.000Z",
    );
  });

  it("falls on the month's last day when the day is missing", () => {
    expect(
      monthsBefore(new Date("2026-03-31T10:00:00.000Z"), 1).toISOString(),
    ).toBe("2026-02-28T10:00:00.000Z");
    expect(
      monthsBefore(new Date("2026-02-28T10:00:00.000Z"), 24)
        .toISOString()
        .slice(0, 10),
    ).toBe("2024-02-28");
    expect(
      monthsBefore(new Date("2025-03-31T10:00:00.000Z"), 13)
        .toISOString()
        .slice(0, 10),
    ).toBe("2024-02-29");
    expect(
      monthsBefore(new Date("2025-02-28T00:00:00.000Z"), 12)
        .toISOString()
        .slice(0, 10),
    ).toBe("2024-02-28");
    expect(
      monthsBefore(new Date("2026-05-31T00:00:00.000Z"), 3)
        .toISOString()
        .slice(0, 10),
    ).toBe("2026-02-28");
  });
});

describe("retentionCutoffs", () => {
  it("applies every period", () => {
    const cutoffs = retentionCutoffs(NOW);
    expect(cutoffs.clientData.toISOString()).toBe("2025-12-10T03:15:00.000Z");
    expect(cutoffs.sessions.getTime()).toBe(NOW.getTime() - 7 * DAY);
    expect(cutoffs.verifications.getTime()).toBe(NOW.getTime());
    expect(cutoffs.exports.getTime()).toBe(NOW.getTime() - 7 * DAY);
  });
});

describe("inBatches", () => {
  it("runs until a batch is not full", async () => {
    const counts = [RETENTION_BATCH_ROWS, RETENTION_BATCH_ROWS, 12];
    const batch = vi.fn(async () => counts.shift() ?? 0);
    expect(await inBatches(batch)).toBe(2 * RETENTION_BATCH_ROWS + 12);
    expect(batch).toHaveBeenCalledTimes(3);
  });

  it("stops after the cap of full batches", async () => {
    const batch = vi.fn(async () => 10);
    expect(await inBatches(batch, { size: 10, maxBatches: 3 })).toBe(30);
    expect(batch).toHaveBeenCalledTimes(3);
  });

  it("runs once when nothing is due", async () => {
    const batch = vi.fn(async () => 0);
    expect(await inBatches(batch)).toBe(0);
    expect(batch).toHaveBeenCalledTimes(1);
  });

  it("keeps the earlier batches' rows in its progress when one throws", async () => {
    const boom = new Error("boom");
    const outcomes: (number | Error)[] = [10, 10, boom];
    const progress = { total: 0 };
    await expect(
      inBatches(
        async () => {
          const next = outcomes.shift() ?? 0;
          if (next instanceof Error) throw next;
          return next;
        },
        { size: 10, progress },
      ),
    ).rejects.toBe(boom);
    expect(progress.total).toBe(20);
  });
});

describe("retentionStatements", () => {
  const statements = retentionStatements(retentionCutoffs(NOW), 50);
  const render = (key: keyof typeof statements) =>
    dialect.sqlToQuery(statements[key]);

  it("bounds every statement by the batch size", () => {
    for (const key of Object.keys(statements) as (keyof typeof statements)[]) {
      const query = render(key);
      expect(query.sql).toMatch(/limit \$\d+/);
      expect(query.params).toContain(50);
    }
  });

  it("matches only IPs not cleared yet, so the batches end", () => {
    for (const key of ["auditClientData", "impersonationClientData"] as const) {
      expect(render(key).sql).toContain(
        "(ip_address is not null or user_agent is not null)",
      );
    }
  });

  it("keeps the reading time, the email log and the outbox", () => {
    const sqlOf = Object.keys(
      retentionStatements(retentionCutoffs(NOW)),
    ) as (keyof ReturnType<typeof retentionStatements>)[];
    const all = sqlOf.map((key) => render(key).sql).join("\n");
    expect(all).not.toContain("document_views");
    expect(all).not.toContain("email_deliveries");
    expect(all).not.toContain("notification_outbox");
  });
});

describe("exportJobDue", () => {
  const cutoff = new Date(NOW.getTime() - 7 * DAY);
  const old = cutoff.getTime() - DAY;
  const fresh = cutoff.getTime() + DAY;
  const meta = (status: string, updatedAt: number) => ({
    status,
    createdAt: new Date(updatedAt - DAY).toISOString(),
    updatedAt: new Date(updatedAt).toISOString(),
  });

  it("deletes a finished export by its last change of status", () => {
    for (const status of ["done", "failed"]) {
      expect(
        exportJobDue(
          {
            jobId: JOB_A,
            pdf: { mtimeMs: old },
            json: { mtimeMs: fresh, metadata: meta(status, old) },
          },
          cutoff,
        ),
      ).toBe(true);
      expect(
        exportJobDue(
          {
            jobId: JOB_A,
            json: { mtimeMs: old, metadata: meta(status, fresh) },
          },
          cutoff,
        ),
      ).toBe(false);
    }
  });

  it("never deletes one queued, processing or of an unknown status", () => {
    for (const status of ["queued", "processing", "archived"]) {
      expect(
        exportJobDue(
          {
            jobId: JOB_A,
            pdf: { mtimeMs: old },
            json: { mtimeMs: old, metadata: meta(status, old) },
          },
          cutoff,
        ),
      ).toBe(false);
    }
  });

  it("falls back to createdAt, then to the file's mtime", () => {
    expect(
      exportJobDue(
        {
          jobId: JOB_A,
          json: {
            mtimeMs: fresh,
            metadata: {
              status: "done",
              createdAt: new Date(old).toISOString(),
            },
          },
        },
        cutoff,
      ),
    ).toBe(true);
    expect(
      exportJobDue(
        { jobId: JOB_A, json: { mtimeMs: old, metadata: { status: "done" } } },
        cutoff,
      ),
    ).toBe(true);
    expect(
      exportJobDue(
        {
          jobId: JOB_A,
          json: {
            mtimeMs: fresh,
            metadata: { status: "done", updatedAt: "x" },
          },
        },
        cutoff,
      ),
    ).toBe(false);
  });

  it("judges unreadable metadata by its newest file", () => {
    expect(
      exportJobDue(
        { jobId: JOB_A, json: { mtimeMs: old, metadata: null } },
        cutoff,
      ),
    ).toBe(true);
    expect(
      exportJobDue(
        {
          jobId: JOB_A,
          pdf: { mtimeMs: fresh },
          json: { mtimeMs: old, metadata: null },
        },
        cutoff,
      ),
    ).toBe(false);
  });

  it("deletes a lone PDF by its mtime", () => {
    expect(exportJobDue({ jobId: JOB_A, pdf: { mtimeMs: old } }, cutoff)).toBe(
      true,
    );
    expect(
      exportJobDue({ jobId: JOB_A, pdf: { mtimeMs: fresh } }, cutoff),
    ).toBe(false);
    expect(exportJobDue({ jobId: JOB_A }, cutoff)).toBe(false);
  });
});

describe("groupExportFiles", () => {
  it("keeps only an export's own files", () => {
    const jobs = groupExportFiles([
      `${JOB_A}.pdf`,
      `${JOB_A}.json`,
      `${JOB_B}.pdf`,
      "packages",
      "short.pdf",
      `${JOB_A}.docx`,
      `${JOB_A}.pdf.tmp`,
      "../escape.json",
    ]);
    expect([...jobs]).toEqual([
      [JOB_A, { pdf: true, json: true }],
      [JOB_B, { pdf: true, json: false }],
    ]);
  });
});

describe("sweepExpiredExports", () => {
  let dir: string;
  const cutoff = new Date(NOW.getTime() - 7 * DAY);
  const oldDate = new Date(cutoff.getTime() - DAY);

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "retention-"));
    vi.stubEnv("EXPORT_STORAGE_DIR", dir);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  async function put(name: string, content: string, at?: Date) {
    const path = join(dir, name);
    await writeFile(path, content);
    if (at) await utimes(path, at, at);
  }

  function metadata(jobId: string, status: string, at: Date) {
    return JSON.stringify({
      jobId,
      status,
      createdAt: at.toISOString(),
      updatedAt: at.toISOString(),
    });
  }

  it("deletes finished and lone old exports, and nothing else", async () => {
    const done = "11111111-1111-4111-8111-111111111111";
    const processing = "22222222-2222-4222-8222-222222222222";
    const lonePdf = "33333333-3333-4333-8333-333333333333";
    const freshPdf = "44444444-4444-4444-8444-444444444444";
    const corrupt = "55555555-5555-4555-8555-555555555555";
    await put(`${done}.pdf`, "%PDF", oldDate);
    await put(`${done}.json`, metadata(done, "done", oldDate));
    await put(`${processing}.pdf`, "%PDF", oldDate);
    await put(
      `${processing}.json`,
      metadata(processing, "processing", oldDate),
      oldDate,
    );
    await put(`${lonePdf}.pdf`, "%PDF", oldDate);
    await put(`${freshPdf}.pdf`, "%PDF");
    await put(`${corrupt}.json`, "{ half", oldDate);
    await put("notes.txt", "keep", oldDate);
    await mkdir(join(dir, "packages"));
    await put(join("packages", `${done}.pdf`), "%PDF", oldDate);

    expect(await sweepExpiredExports(cutoff)).toEqual({ jobs: 3, files: 4 });
    expect((await readdir(dir)).sort()).toEqual(
      [
        `${processing}.pdf`,
        `${processing}.json`,
        `${freshPdf}.pdf`,
        "notes.txt",
        "packages",
      ].sort(),
    );
    expect(await readdir(join(dir, "packages"))).toEqual([`${done}.pdf`]);
  });

  it("does nothing when the folder does not exist", async () => {
    vi.stubEnv("EXPORT_STORAGE_DIR", join(dir, "missing"));
    expect(await sweepExpiredExports(cutoff)).toEqual({ jobs: 0, files: 0 });
  });
});

describe("runDataRetention", () => {
  let dir: string;

  beforeEach(async () => {
    state.results = [];
    state.executed = 0;
    vi.mocked(logError).mockClear();
    vi.mocked(logInfo).mockClear();
    dir = await mkdtemp(join(tmpdir(), "retention-run-"));
    vi.stubEnv("EXPORT_STORAGE_DIR", join(dir, "exports"));
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  it("runs every step and logs the counts", async () => {
    // audit: a full batch then 3; every other step one batch.
    state.results = [RETENTION_BATCH_ROWS, 3, 2, 4, 5];
    const result = await runDataRetention(NOW);
    expect(result).toEqual({
      auditClientData: RETENTION_BATCH_ROWS + 3,
      impersonationClientData: 2,
      sessions: 4,
      verifications: 5,
      exportJobs: 0,
      exportFiles: 0,
    });
    expect(state.executed).toBe(5);
    expect(vi.mocked(logInfo)).toHaveBeenCalledWith("data.retention", result);
  });

  it("goes on after a failed step, then throws it", async () => {
    const boom = new Error("boom");
    state.results = [1, boom, 2, 3];
    await expect(runDataRetention(NOW)).rejects.toBe(boom);
    expect(state.executed).toBe(4);
    expect(vi.mocked(logError)).toHaveBeenCalledWith("data.retention", boom, {
      step: "impersonationClientData",
      touched: 0,
    });
    expect(vi.mocked(logInfo)).toHaveBeenCalledWith(
      "data.retention",
      expect.objectContaining({ auditClientData: 1, verifications: 3 }),
    );
  });

  it("counts the batches a failed step committed before failing", async () => {
    const boom = new Error("boom");
    // audit: a full batch, then the second throws; every other step one batch.
    state.results = [RETENTION_BATCH_ROWS, boom, 1, 2, 3];
    await expect(runDataRetention(NOW)).rejects.toBe(boom);
    expect(state.executed).toBe(5);
    expect(vi.mocked(logError)).toHaveBeenCalledWith("data.retention", boom, {
      step: "auditClientData",
      touched: RETENTION_BATCH_ROWS,
    });
    expect(vi.mocked(logInfo)).toHaveBeenCalledWith(
      "data.retention",
      expect.objectContaining({
        auditClientData: RETENTION_BATCH_ROWS,
        impersonationClientData: 1,
        verifications: 3,
      }),
    );
  });
});
