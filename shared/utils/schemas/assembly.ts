import { z } from "zod/v4";
import type { BodyMatches, SchemaChecks } from "./checks";
import {
  ASSEMBLY_LOCATION_MAX_LENGTH,
  CONVOCATION_INTRO_MAX_LENGTH,
  AGENDA_TITLE_MAX_LENGTH,
  AGENDA_DESCRIPTION_MAX_LENGTH,
  AGENDA_MAX_ITEMS,
  LIVE_MESSAGE_MAX_LENGTH,
  SPEAKING_LIMIT_MIN_SECONDS,
  SPEAKING_LIMIT_MAX_SECONDS,
  MILESTONE_NOTE_MAX_LENGTH,
  LIVE_BLOC_MAX_AMENDMENTS,
  LIVE_POINTER_MAX_POINTS,
  LIVE_POINTER_MAX_EVENTS,
  LIVE_TALLY_REVEALS,
} from "../../constants/assembly";
import { ALL_ASSEMBLY_TYPES } from "../../constants/assemblyTypes";
import type { AssemblyType } from "../../constants/assemblyTypes";
import {
  ASSEMBLY_STATUSES,
  DOCUMENT_KINDS,
  LIVE_BLOC_PURPOSES,
  MAJORITIES,
  MILESTONE_KEYS,
  VOTE_METHODS,
  VOTE_SUBJECTS,
} from "../../constants/domain";
import type {
  AgendaCopyBody,
  AgendaItemBody,
  AgendaReorderBody,
  AssemblyCreateBody,
  AssemblyStatusBody,
  AssemblyUpdateBody,
  CalendarBody,
  LivePointerBody,
  LiveScrollBody,
  LiveTallyBody,
  ProjectionControlBody,
  LiveStateBody,
} from "../../types/api";
import { DRIVE_ASSEMBLY_FOLDER_NAME_MAX_LENGTH } from "../driveFolderName";
import { normalizeText } from "./content";
import {
  ELECTION_CANDIDATE_MAX_LENGTH,
  ELECTION_MAX_CANDIDATES,
  ELECTION_RULES,
} from "../election";
import { VOTE_QUESTION_MAX_LENGTH } from "../../constants/vote";
import {
  entityIdSchema,
  isoInstantSchema,
  updatedAtSchema,
} from "./primitives";

/**
 * Request bodies and queries of the assembly, calendar, agenda and live
 * session API (docs/api.md). Dates stay ISO strings, as in shared/types/api.ts;
 * handlers turn them into Date objects.
 */

const assemblyTypeSchema = z.enum(
  ALL_ASSEMBLY_TYPES as [AssemblyType, ...AssemblyType[]],
);

const singleLine = (max: number) =>
  z
    .string()
    .max(max)
    .transform((value) => normalizeText(value).replace(/\s+/g, " ").trim())
    .pipe(z.string().min(1));

const multiLine = (max: number) =>
  z
    .string()
    .max(max)
    .transform((value) => {
      const text = normalizeText(value).trim();
      return text === "" ? null : text;
    });

const endAfterStart = <T extends { startDate?: string; endDate?: string }>(
  body: T,
) =>
  !body.startDate ||
  !body.endDate ||
  new Date(body.endDate) >= new Date(body.startDate);

export const assemblyCreateBodySchema = z
  .object({
    number: z.number().int().min(1).max(9_999),
    type: assemblyTypeSchema,
    startDate: isoInstantSchema,
    endDate: isoInstantSchema,
    location: singleLine(ASSEMBLY_LOCATION_MAX_LENGTH),
    applyDefaultCalendar: z.boolean().optional(),
  })
  .refine(endAfterStart, { message: "end_before_start", path: ["endDate"] });

const assemblySettingsPatchSchema = z
  .object({
    tieRule: z.enum(["rejected", "repeat"]),
    denominator: z.enum(["valid_votes", "present"]),
    transactionalProposers: z.enum(["involved", "anyone"]),
  })
  .partial();

export const assemblyUpdateBodySchema = z
  .object({
    number: z.number().int().min(1).max(9_999).optional(),
    type: assemblyTypeSchema.optional(),
    startDate: isoInstantSchema.optional(),
    endDate: isoInstantSchema.optional(),
    location: singleLine(ASSEMBLY_LOCATION_MAX_LENGTH).optional(),
    convocationIntro: multiLine(CONVOCATION_INTRO_MAX_LENGTH)
      .nullable()
      .optional(),
    settings: assemblySettingsPatchSchema.optional(),
    updatedAt: updatedAtSchema,
  })
  .refine(endAfterStart, { message: "end_before_start", path: ["endDate"] });

export const assemblyStatusBodySchema = z.object({
  status: z.enum(ASSEMBLY_STATUSES),
  updatedAt: updatedAtSchema,
});

export const calendarBodySchema = z.object({
  milestones: z
    .array(
      z.object({
        key: z.enum(MILESTONE_KEYS),
        at: isoInstantSchema.nullable(),
        note: multiLine(MILESTONE_NOTE_MAX_LENGTH).nullable().optional(),
      }),
    )
    .max(MILESTONE_KEYS.length)
    .refine(
      (milestones) =>
        new Set(milestones.map((milestone) => milestone.key)).size ===
        milestones.length,
      { message: "duplicate_milestone" },
    ),
});

export const assemblyListQuerySchema = z.object({
  status: z.enum(ASSEMBLY_STATUSES).optional(),
  type: assemblyTypeSchema.optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

// Agenda -----------------------------------------------------------------

export const agendaItemBodySchema = z.object({
  parentId: entityIdSchema.nullable().optional(),
  title: singleLine(AGENDA_TITLE_MAX_LENGTH),
  description: multiLine(AGENDA_DESCRIPTION_MAX_LENGTH).nullable().optional(),
  acceptsSubmissions: z.boolean().optional(),
  submissionKinds: z
    .array(z.enum(DOCUMENT_KINDS))
    .max(DOCUMENT_KINDS.length)
    .refine((kinds) => new Set(kinds).size === kinds.length, {
      message: "duplicate_kind",
    })
    .optional(),
  // Never a default: a PUT that leaves it out keeps what is stored.
  voted: z.boolean().optional(),
  confirmFinal: z.boolean().optional(),
});

/** DELETE of an item has no body: the confirmation travels in the query. */
/**
 * PUT .../drive: the assembly's folder in the shared drive, as its link
 * («https://drive.google.com/drive/folders/<id>») or its bare id, and the
 * binding the page read (`boundAt` of AssemblyDriveDto, null when it read
 * none): the lock, which a sync never moves.
 */
export const driveBindSchema = z.object({
  folder: z.string().trim().min(1).max(500),
  boundAt: isoInstantSchema.nullable(),
});

/**
 * POST .../drive/folder: the name for the assembly's own folder, if the
 * platform has to make it («20261119 80 AGO ULE»: it must start with a
 * day, the assembly's number and its type), and the binding the page read.
 */
export const driveFolderCreateSchema = z.object({
  name: z.string().trim().min(1).max(DRIVE_ASSEMBLY_FOLDER_NAME_MAX_LENGTH),
  boundAt: isoInstantSchema.nullable(),
});

/** DELETE .../drive: the binding the page read (`boundAt`), for the lock. */
export const driveUnbindQuerySchema = z.object({
  boundAt: isoInstantSchema,
});

/** DELETE of the signed convocatoria: `updatedAt` of the assembly, for the lock. */
export const convocationDeleteQuerySchema = z.object({
  updatedAt: updatedAtSchema,
});

export const agendaItemDeleteQuerySchema = z.object({
  confirmFinal: z
    .enum(["true", "false"])
    .optional()
    .transform((value) => value === "true"),
});

/**
 * PUT on an existing item: `updatedAt` is required for optimistic locking.
 * The create body above has none: a POST that sends one has it dropped.
 */
export const agendaItemUpdateBodySchema = agendaItemBodySchema.extend({
  updatedAt: updatedAtSchema,
});

export const agendaReorderBodySchema = z.object({
  items: z
    .array(
      z.object({
        id: entityIdSchema,
        parentId: entityIdSchema.nullable(),
        order: z.number().int().min(0).max(100_000),
      }),
    )
    .min(1)
    .max(AGENDA_MAX_ITEMS)
    .refine(
      (items) => new Set(items.map((item) => item.id)).size === items.length,
      {
        message: "duplicate_id",
      },
    ),
  confirmFinal: z.boolean().optional(),
});

/** POST .../agenda/copy (UXS-16): whose agenda is copied. */
export const agendaCopyBodySchema = z.object({
  sourceAssemblyId: entityIdSchema,
  confirmFinal: z.boolean().optional(),
});

// Live session -----------------------------------------------------------

export const liveStateBodySchema = z.object({
  agendaItemId: entityIdSchema.nullable().optional(),
  documentId: entityIdSchema.nullable().optional(),
  amendmentId: entityIdSchema.nullable().optional(),
  amendmentBloc: z
    .array(entityIdSchema)
    .max(LIVE_BLOC_MAX_AMENDMENTS)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "duplicate_id",
    })
    .nullable()
    .optional(),
  // The bloc as alternatives: each option's amendments (nextLivePointer
  // checks they split the bloc exactly).
  amendmentBlocOptions: z
    .array(z.array(entityIdSchema).min(1).max(LIVE_BLOC_MAX_AMENDMENTS))
    .min(2)
    .max(10)
    .nullable()
    .optional(),
  // What the bloc proposes besides approving it (nextLivePointer checks it
  // comes with a bloc and without options).
  amendmentBlocPurpose: z.enum(LIVE_BLOC_PURPOSES).nullable().optional(),
  voteId: entityIdSchema.nullable().optional(),
  message: multiLine(LIVE_MESSAGE_MAX_LENGTH).nullable().optional(),
  speakersVisible: z.boolean().optional(),
  recess: z
    .object({ until: isoInstantSchema.nullable() })
    .nullable()
    .optional(),
  speakingLimitSeconds: z
    .number()
    .int()
    .min(SPEAKING_LIMIT_MIN_SECONDS)
    .max(SPEAKING_LIMIT_MAX_SECONDS)
    .optional(),
});

/** POST .../live-scroll: where the Mesa has the document in debate. */
/** A console's browser tab id (crypto.randomUUID or similar). */
export const consoleTabIdSchema = z
  .string()
  .min(8)
  .max(64)
  .regex(/^[A-Za-z0-9-]+$/);

export const projectionControlBodySchema = z.object({
  tabId: consoleTabIdSchema,
  action: z.enum(["beat", "take", "leave"]),
});

export const liveScrollBodySchema = z.object({
  documentId: entityIdSchema,
  anchor: z.union([
    z.object({
      block: z.string().min(1).max(100),
      offset: z.number().min(0).max(1),
    }),
    z.object({
      page: z.number().int().min(1).max(10_000),
      offset: z.number().min(0).max(1),
    }),
  ]),
});

const fraction = z.number().min(0).max(1);
const livePointSchema = z.union([
  z.object({ block: z.string().min(1).max(100), x: fraction, y: fraction }),
  z.object({
    page: z.number().int().min(1).max(10_000),
    x: fraction,
    y: fraction,
  }),
]);

const spanPointSchema = z.object({
  blockId: z.string().min(1).max(100),
  offset: z.number().int().min(0).max(1_000_000),
});

/** POST .../live-pointer: what the Mesa's pointer did on the document. */
export const livePointerBodySchema = z.object({
  documentId: entityIdSchema,
  events: z
    .array(
      z.discriminatedUnion("type", [
        z.object({
          type: z.literal("move"),
          point: livePointSchema.nullable(),
        }),
        z.object({ type: z.literal("click"), point: livePointSchema }),
        z.object({
          type: z.literal("select"),
          span: z
            .object({ start: spanPointSchema, end: spanPointSchema })
            .nullable(),
        }),
        z.object({
          type: z.literal("stroke"),
          id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
          points: z.array(livePointSchema).max(LIVE_POINTER_MAX_POINTS),
          end: z.boolean(),
          pinned: z.boolean(),
        }),
        z.object({ type: z.literal("clear") }),
      ]),
    )
    .min(1)
    .max(LIVE_POINTER_MAX_EVENTS),
});

const ballotCount = z.number().int().min(0).max(100_000);

/**
 * POST .../live-tally: a secret vote the Mesa is counting (what is voted,
 * its question, how the count is shown and, ballot by ballot, the count),
 * or null.
 */
export const liveTallyBodySchema = z.object({
  tally: z
    .object({
      subject: z
        .object({
          type: z.enum(VOTE_SUBJECTS),
          id: entityIdSchema.nullable(),
        })
        .nullable(),
      question: z
        .string()
        .max(VOTE_QUESTION_MAX_LENGTH)
        .transform((value) => normalizeText(value).trim() || null)
        .nullable(),
      method: z.enum(VOTE_METHODS),
      reveal: z.enum(LIVE_TALLY_REVEALS),
      counts: z
        .object({
          inFavor: ballotCount,
          against: ballotCount,
          blank: ballotCount,
          invalid: ballotCount,
        })
        .nullable(),
      options: z.array(ballotCount).max(10).nullable().optional(),
      election: z
        .object({
          candidates: z
            .array(
              z
                .string()
                .max(ELECTION_CANDIDATE_MAX_LENGTH)
                .transform((value) => normalizeText(value).trim()),
            )
            .min(1)
            .max(ELECTION_MAX_CANDIDATES),
          counts: z.array(ballotCount).max(ELECTION_MAX_CANDIDATES),
          ballots: ballotCount.nullable(),
          posts: z.number().int().min(1).max(ELECTION_MAX_CANDIDATES),
          maxChoices: z.number().int().min(1).max(ELECTION_MAX_CANDIDATES),
          rule: z.enum(ELECTION_RULES),
        })
        .nullable()
        .optional(),
      group: z
        .discriminatedUnion("kind", [
          z.object({
            kind: z.literal("bloc"),
            amendmentIds: z.array(entityIdSchema).max(LIVE_BLOC_MAX_AMENDMENTS),
          }),
          z.object({
            kind: z.literal("alternatives"),
            options: z
              .array(z.array(entityIdSchema).max(LIVE_BLOC_MAX_AMENDMENTS))
              .max(10),
          }),
        ])
        .nullable()
        .optional(),
      present: ballotCount.nullable(),
      majority: z.enum(MAJORITIES),
    })
    .nullable(),
});

// Compile-time checks (./checks.ts): each parsed body is assignable to its
// API type and keeps every key of it.
export type _AssemblySchemaChecks = SchemaChecks<
  [
    BodyMatches<AssemblyCreateBody, z.output<typeof assemblyCreateBodySchema>>,
    BodyMatches<AssemblyUpdateBody, z.output<typeof assemblyUpdateBodySchema>>,
    BodyMatches<AssemblyStatusBody, z.output<typeof assemblyStatusBodySchema>>,
    BodyMatches<CalendarBody, z.output<typeof calendarBodySchema>>,
    // A create drops the lock token (AgendaItemBody.updatedAt).
    BodyMatches<
      Omit<AgendaItemBody, "updatedAt">,
      z.output<typeof agendaItemBodySchema>
    >,
    BodyMatches<AgendaItemBody, z.output<typeof agendaItemUpdateBodySchema>>,
    BodyMatches<AgendaReorderBody, z.output<typeof agendaReorderBodySchema>>,
    BodyMatches<AgendaCopyBody, z.output<typeof agendaCopyBodySchema>>,
    BodyMatches<LiveStateBody, z.output<typeof liveStateBodySchema>>,
    BodyMatches<LiveScrollBody, z.output<typeof liveScrollBodySchema>>,
    BodyMatches<LivePointerBody, z.output<typeof livePointerBodySchema>>,
    BodyMatches<LiveTallyBody, z.output<typeof liveTallyBodySchema>>,
    BodyMatches<
      ProjectionControlBody,
      z.output<typeof projectionControlBodySchema>
    >,
  ]
>;
