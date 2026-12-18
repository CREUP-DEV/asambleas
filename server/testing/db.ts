// What the suites on a real database (`*.db.test.ts`) share (ARQ-46). Kept
// out of server/utils so that Nitro never scans it.
//
// One switch for all of them, DB_TEST, and one way to run them:
// `pnpm test:db` (vitest.config.ts, `--mode db`), which makes a scratch
// database, migrates and seeds it before they start (./dbGlobalSetup.ts) and
// points every file at it (./dbEnv.ts). A suite wraps itself in describeDb,
// which skips it without DB_TEST, refuses any database isScratchDatabase does
// not accept and closes the pool at the end; it makes its own rows with
// ScratchData and deletes them again, since the suites share that database
// one after the other. Nothing touching the database is imported until a
// suite runs: server/db refuses to load without DATABASE_URL.
import { afterAll, beforeAll, describe } from "vitest";
import type { AssemblyStatus, MemberKind } from "~~/shared/constants/domain";
import type { SystemRoleName } from "~~/shared/constants/roles";
import type { AmendmentOp, Block } from "~~/shared/types/content";
import type { db as Database } from "../db";
import type { AssemblyRow } from "../utils/domain/assemblies";

/** The database's name in DATABASE_URL, or null when it has none. */
export function databaseName(
  url: string | undefined = process.env.DATABASE_URL,
): string | null {
  if (!url) return null;
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, "")) || null;
  } catch {
    return null;
  }
}

/**
 * Whether a database's name says it is for tests: a whole segment of it is
 * `scratch` or `test` (`drive_scratch`, `creup_test`), never a word that only
 * contains it (`creup_latest`).
 */
export function isScratchDatabase(name: string | null): name is string {
  return name !== null && /(^|[_-])(scratch|test)([_-]|$)/i.test(name);
}

/** Whether the suites on a real database run (DB_TEST, set by `pnpm test:db`). */
export const dbTestEnabled = ["1", "true"].includes(process.env.DB_TEST ?? "");

/**
 * A suite on a real database: skipped without DB_TEST; with it, it refuses
 * (its beforeAll throws) unless DATABASE_URL names a scratch database, and
 * ends the pool after the suite's own afterAll hooks (Vitest runs them last
 * registered first).
 */
export function describeDb(name: string, fn: () => void): void {
  describe.skipIf(!dbTestEnabled)(name, () => {
    beforeAll(() => {
      const database = databaseName();
      if (!isScratchDatabase(database)) {
        throw new Error(
          `${name}: runs only on a scratch or test database (DATABASE_URL names ${database ?? "none"}); use pnpm test:db`,
        );
      }
    });
    afterAll(async () => {
      const { db } = await import("../db");
      await db.$client.end();
    });
    fn();
  });
}

type Db = typeof Database;

/** A paragraph-only text for a seeded document, its blocks named after `prefix`. */
export function scratchBlocks(prefix: string, paragraphs = 3): Block[] {
  return [
    {
      id: `${prefix}-h`,
      type: "heading",
      level: 1,
      text: "Texto de prueba",
      marks: [],
    },
    ...Array.from({ length: paragraphs }, (_, index) => ({
      id: `${prefix}-p${index + 1}`,
      type: "paragraph" as const,
      text: `Párrafo ${index + 1} del texto de prueba, con palabras que enmendar.`,
      marks: [],
    })),
  ];
}

/** An amendment replacing the first word of a paragraph (`Párrafo`) with `text`. */
export function replaceFirstWord(block: Block, text: string): AmendmentOp[] {
  const word = block.text.split(" ")[0]!;
  return [
    {
      op: "replace",
      blockId: block.id,
      from: 0,
      to: word.length,
      text,
      baseText: word,
    },
  ];
}

/**
 * The rows a suite makes on the scratch database, and their deletion. Every
 * name and acronym carries a stamp of its own, and assemblies are numbered
 * from 90000 up, so that no two suites (nor the demo the setup seeds) clash.
 * `cleanup` deletes the assemblies with everything they held (their events
 * and audit rows included), then the accounts and the members.
 */
export class ScratchData {
  readonly stamp =
    `${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 2).toString(36)}`.toUpperCase();
  readonly assemblyIds: string[] = [];
  readonly userIds: string[] = [];
  readonly memberIds: string[] = [];
  private counter = 0;

  private async db(): Promise<Db> {
    return (await import("../db")).db;
  }

  /** A unique suffix for a slug, an acronym or an id. */
  next(): string {
    this.counter += 1;
    return `${this.stamp}${this.counter}`;
  }

  /** Members with made-up acronyms (at most 20 characters), in order. */
  async members(
    specs: {
      kind: MemberKind;
      name?: string;
      holderName?: string | null;
      intranetId?: number | null;
    }[],
  ): Promise<string[]> {
    const db = await this.db();
    const { members } = await import("../db/schema");
    const rows = await db
      .insert(members)
      .values(
        specs.map((spec) => {
          const suffix = this.next();
          return {
            kind: spec.kind,
            acronym: `Z${suffix}`,
            name: spec.name ?? `Miembro de prueba ${suffix}`,
            holderName: spec.holderName ?? null,
            intranetId: spec.intranetId ?? null,
          };
        }),
      )
      .returning({ id: members.id });
    const ids = rows.map((row) => row.id);
    this.memberIds.push(...ids);
    return ids;
  }

  /** An account, with a system role and a member when given. */
  async user(
    input: { name?: string; role?: SystemRoleName; memberId?: string } = {},
  ): Promise<{ id: string; name: string }> {
    const db = await this.db();
    const { roles, users } = await import("../db/schema");
    const { eq } = await import("drizzle-orm");
    const id = `db-test-${this.next().toLowerCase()}`;
    const name = input.name ?? `Cuenta de prueba ${id}`;
    let roleId: string | null = null;
    if (input.role) {
      const [role] = await db
        .select({ id: roles.id })
        .from(roles)
        .where(eq(roles.name, input.role));
      if (!role) throw new Error(`no role ${input.role}: is the RBAC seeded?`);
      roleId = role.id;
    }
    await db.insert(users).values({
      id,
      name,
      email: `${id}@example.test`,
      roleId,
      memberId: input.memberId ?? null,
    });
    this.userIds.push(id);
    return { id, name };
  }

  /** An AGO (or AGE) numbered from 90000 up, in the status given. */
  async assembly(
    input: { status: AssemblyStatus; type?: "AGO" | "AGE" } = {
      status: "in_session",
    },
  ): Promise<AssemblyRow> {
    const db = await this.db();
    const { assemblies } = await import("../db/schema");
    const { sql } = await import("drizzle-orm");
    const type = input.type ?? "AGO";
    // Retried on a number another suite took meanwhile.
    for (let attempt = 0; ; attempt += 1) {
      const [row] = (
        await db.execute<{ max: number | null }>(
          sql`select max(number) as max from assemblies where type = ${type} and number >= 90000`,
        )
      ).rows;
      const number = (row?.max ? Number(row.max) : 89_999) + 1 + attempt;
      try {
        const [created] = await db
          .insert(assemblies)
          .values({
            type,
            number,
            status: input.status,
            startDate: new Date("2099-11-18T09:00:00Z"),
            endDate: new Date("2099-11-22T14:00:00Z"),
            location: "Sala de pruebas",
          })
          .returning();
        this.assemblyIds.push(created!.id);
        return created!;
      } catch (error) {
        if (attempt >= 5) throw error;
      }
    }
  }

  /** An agenda item of the assembly. */
  async agendaItem(assemblyId: string, title = "Punto de prueba") {
    const db = await this.db();
    const { agendaItems } = await import("../db/schema");
    const [item] = await db
      .insert(agendaItems)
      .values({ assemblyId, title })
      .returning({ id: agendaItems.id });
    return item!.id;
  }

  /**
   * A published structured document with its base version (scratchBlocks
   * unless `blocks`), amendable and put to a vote unless told otherwise.
   * With `approved`, also a consolidated version with the same text and a
   * final vote that approved it.
   */
  async structuredDocument(input: {
    assemblyId: string;
    agendaItemId?: string;
    kind?: "positioning" | "resolution" | "regulation" | "budget" | "report";
    title?: string;
    proponentMemberId?: string | null;
    submittedByUserId?: string | null;
    amendable?: boolean;
    voted?: boolean;
    signed?: boolean;
    blocks?: Block[];
    approved?: boolean;
  }): Promise<{
    id: string;
    slug: string;
    baseVersionId: string;
    blocks: Block[];
  }> {
    const db = await this.db();
    const schema = await import("../db/schema");
    const { eq } = await import("drizzle-orm");
    const { hashBlocks } = await import("../utils/domain/documents");
    const suffix = this.next().toLowerCase();
    const slug = `documento-prueba-${suffix}`;
    const agendaItemId =
      input.agendaItemId ?? (await this.agendaItem(input.assemblyId));
    const [document] = await db
      .insert(schema.documents)
      .values({
        assemblyId: input.assemblyId,
        agendaItemId,
        slug,
        kind: input.kind ?? "positioning",
        format: "structured",
        title: input.title ?? `Documento de prueba ${suffix}`,
        status: "published",
        proponentMemberId: input.proponentMemberId ?? null,
        submittedByUserId: input.submittedByUserId ?? null,
        amendable: input.amendable ?? true,
        voted: input.voted ?? true,
        signed: input.signed ?? false,
        publishedAt: new Date(),
      })
      .returning({ id: schema.documents.id });
    const id = document!.id;
    const blocks = input.blocks ?? scratchBlocks(suffix);
    const contentHash = await hashBlocks(blocks);
    const [base] = await db
      .insert(schema.documentVersions)
      .values({ documentId: id, number: 1, kind: "base", blocks, contentHash })
      .returning({ id: schema.documentVersions.id });
    let consolidatedVersionId: string | null = null;
    let finalVoteId: string | null = null;
    if (input.approved) {
      const [consolidated] = await db
        .insert(schema.documentVersions)
        .values({
          documentId: id,
          number: 2,
          kind: "consolidated",
          blocks,
          contentHash,
        })
        .returning({ id: schema.documentVersions.id });
      consolidatedVersionId = consolidated!.id;
      const [vote] = await db
        .insert(schema.votes)
        .values({
          assemblyId: input.assemblyId,
          subjectType: "document",
          subjectId: id,
          method: "assent",
          majority: "simple",
          result: "approved",
        })
        .returning({ id: schema.votes.id });
      finalVoteId = vote!.id;
    }
    await db
      .update(schema.documents)
      .set({ baseVersionId: base!.id, consolidatedVersionId, finalVoteId })
      .where(eq(schema.documents.id, id));
    return { id, slug, baseVersionId: base!.id, blocks };
  }

  /**
   * An amendment as its flows leave it, written straight to the table:
   * presented by `authors` (the first is the main author), numbered and
   * coded in the document's order. `stage` says how far it went:
   * `submitted` (presented, not validated), `validated` (validated and
   * admitted, private) or `published` (also public; the default). `status`
   * and `admission` override what the stage gives.
   */
  async amendment(input: {
    documentId: string;
    baseVersionId: string;
    authors: string[];
    ops: AmendmentOp[];
    stage?: "submitted" | "validated" | "published";
    status?: "submitted" | "approved" | "rejected" | "withdrawn" | "lapsed";
    admission?: "pending" | "admitted" | "inadmissible";
    createdByUserId?: string | null;
  }): Promise<string> {
    const db = await this.db();
    const schema = await import("../db/schema");
    const { sql, eq } = await import("drizzle-orm");
    const stage = input.stage ?? "published";
    const now = new Date();
    const [row] = (
      await db.execute<{ max: number | null }>(
        sql`select max(number) as max from amendments where document_id = ${input.documentId}`,
      )
    ).rows;
    const number = (row?.max ? Number(row.max) : 0) + 1;
    const [main] = await db
      .select({ acronym: schema.members.acronym })
      .from(schema.members)
      .where(eq(schema.members.id, input.authors[0]!));
    const [created] = await db
      .insert(schema.amendments)
      .values({
        documentId: input.documentId,
        baseVersionId: input.baseVersionId,
        number,
        memberSeq: number,
        code: `${main!.acronym} ${number}`,
        kind: "partial",
        status: input.status ?? "submitted",
        admission:
          input.admission ?? (stage === "submitted" ? "pending" : "admitted"),
        ops: input.ops,
        positionKey: number,
        createdByUserId: input.createdByUserId ?? null,
        submittedByUserId: input.createdByUserId ?? null,
        submittedAt: now,
        validatedAt: stage === "submitted" ? null : now,
        publishedAt: stage === "published" ? now : null,
        decidedAt:
          input.status && input.status !== "submitted" ? now : undefined,
      })
      .returning({ id: schema.amendments.id });
    await db.insert(schema.amendmentAuthors).values(
      input.authors.map((memberId) => ({
        amendmentId: created!.id,
        memberId,
      })),
    );
    return created!.id;
  }

  /** Deletes what this instance made (see the class). */
  async cleanup(): Promise<void> {
    const db = await this.db();
    const { assemblies, auditLog, events, members, users } =
      await import("../db/schema");
    const { inArray } = await import("drizzle-orm");
    if (this.assemblyIds.length > 0) {
      await db
        .delete(auditLog)
        .where(inArray(auditLog.assemblyId, this.assemblyIds));
      await db
        .delete(events)
        .where(inArray(events.assemblyId, this.assemblyIds));
      await db
        .delete(assemblies)
        .where(inArray(assemblies.id, this.assemblyIds));
    }
    if (this.userIds.length > 0) {
      await db.delete(auditLog).where(inArray(auditLog.targetId, this.userIds));
      await db.delete(users).where(inArray(users.id, this.userIds));
    }
    if (this.memberIds.length > 0) {
      await db.delete(members).where(inArray(members.id, this.memberIds));
    }
  }
}

/**
 * A ScratchData for the enclosing describeDb, emptied after its tests
 * (before describeDb ends the pool).
 */
export function useScratchData(): ScratchData {
  const data = new ScratchData();
  afterAll(() => data.cleanup());
  return data;
}
