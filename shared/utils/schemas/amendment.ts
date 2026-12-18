import { z } from "zod/v4";
import type { BodyMatches, SchemaChecks } from "./checks";
import {
  GLOBAL_REPLACE_MAX_LENGTH,
  JUSTIFICATION_MAX_LENGTH,
  NOTE_MAX_LENGTH,
  MAX_AUTHORS,
  MAX_TRANSACTIONAL_SOURCES,
  MAX_ADMISSION_BATCH,
  MAX_PASSAGE_AMENDMENTS,
} from "../../constants/amendment";
import {
  AMENDMENT_KINDS,
  APPROVAL_METHODS,
  DECISION_METHODS,
  PROPONENT_POSITIONS,
  RELATION_KINDS,
} from "../../constants/domain";
import type {
  AcceptanceBody,
  PassageWordingBody,
  AdmissionBody,
  AmendmentAuthorsBody,
  AmendmentDraftBody,
  AmendmentUpdateBody,
  BulkAssentBody,
  OutcomeBody,
  PositionBody,
  PublishAmendmentsBody,
  ReclassifyBody,
  RelationBody,
  TransactionalBody,
  ValidateAmendmentsBody,
  VoteInput,
} from "../../types/api";
import { RECLASSIFIABLE_KINDS } from "../amendmentReclassify";
import { amendmentOpsSchema, normalizeText } from "./content";
import { BLOCK_ID_PATTERN, DOCUMENT_MAX_BLOCKS } from "../../constants/content";
import { voteInputSchema } from "./vote";
import { entityIdSchema, updatedAtSchema } from "./primitives";

/**
 * Request bodies of the amendment API (docs/api.md, "Amendments"). Each
 * schema is checked against its type in shared/types/api.ts below.
 */

const noteSchema = z
  .string()
  .max(NOTE_MAX_LENGTH)
  .transform((value) => normalizeText(value).trim())
  .nullable()
  .optional();

const justificationSchema = z
  .string()
  .max(JUSTIFICATION_MAX_LENGTH)
  .transform((value) => normalizeText(value).trim());

const uniqueIds = (max: number, min = 0) =>
  z
    .array(entityIdSchema)
    .min(min)
    .max(max)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "duplicate_id",
    });

const globalReplaceSchema = z
  .object({
    find: z.string().min(1).max(GLOBAL_REPLACE_MAX_LENGTH),
    replace: z.string().max(GLOBAL_REPLACE_MAX_LENGTH),
  })
  .nullable()
  .optional();

const draftKindSchema = z.enum(
  AMENDMENT_KINDS.filter(
    (
      kind,
    ): kind is Exclude<(typeof AMENDMENT_KINDS)[number], "transactional"> =>
      kind !== "transactional",
  ) as [
    Exclude<(typeof AMENDMENT_KINDS)[number], "transactional">,
    ...Exclude<(typeof AMENDMENT_KINDS)[number], "transactional">[],
  ],
);

// One vote input for every vote body (./vote.ts).
export { voteInputSchema };

const draftFields = {
  kind: draftKindSchema,
  ops: amendmentOpsSchema,
  justification: justificationSchema,
  authorMemberIds: uniqueIds(MAX_AUTHORS).optional(),
  /** Main author among the authors; required when there are several. */
  mainAuthorMemberId: entityIdSchema.nullable().optional(),
  globalReplace: globalReplaceSchema,
  onBehalfOfMemberId: entityIdSchema.nullable().optional(),
};

export const amendmentDraftBodySchema = z.object(draftFields);

export const amendmentUpdateBodySchema = z.object({
  kind: draftFields.kind.optional(),
  ops: draftFields.ops.optional(),
  justification: draftFields.justification.optional(),
  authorMemberIds: draftFields.authorMemberIds,
  mainAuthorMemberId: draftFields.mainAuthorMemberId,
  globalReplace: draftFields.globalReplace,
  onBehalfOfMemberId: draftFields.onBehalfOfMemberId,
  updatedAt: updatedAtSchema,
});

export const transactionalBodySchema = z.object({
  sourceIds: uniqueIds(MAX_TRANSACTIONAL_SOURCES, 1),
  ops: amendmentOpsSchema,
  justification: justificationSchema,
  authorMemberIds: uniqueIds(MAX_AUTHORS).optional(),
  mainAuthorMemberId: entityIdSchema.nullable().optional(),
  submit: z.boolean().optional(),
});

/** POST .../[amendment]/revisions (TransactionalRevisionBody). */
export const transactionalRevisionBodySchema = z.object({
  addSourceIds: uniqueIds(MAX_TRANSACTIONAL_SOURCES, 1),
  ops: amendmentOpsSchema,
  justification: justificationSchema,
});

export const admissionBodySchema = z
  .object({
    amendmentIds: uniqueIds(MAX_ADMISSION_BATCH, 1),
    decision: z.enum(["admitted", "inadmissible"]),
    method: z.enum(DECISION_METHODS),
    note: noteSchema,
    vote: voteInputSchema.nullable().optional(),
  })
  .refine((body) => body.method !== "vote" || Boolean(body.vote), {
    message: "vote_required",
    path: ["vote"],
  });

/** POST .../amendments/validate (ValidateAmendmentsBody). */
export const validateAmendmentsBodySchema = z.object({
  amendmentIds: uniqueIds(MAX_ADMISSION_BATCH, 1),
  publish: z.boolean(),
});

/**
 * POST .../amendments/assent (BulkAssentBody): the amendments of a bloc
 * approved by assent in one request, each with the version it was seen at.
 */
export const bulkAssentBodySchema = z.object({
  items: z
    .array(z.object({ id: entityIdSchema, updatedAt: updatedAtSchema }))
    .min(1)
    .max(MAX_ADMISSION_BATCH)
    .refine(
      (items) => new Set(items.map((item) => item.id)).size === items.length,
      { message: "duplicate_ids" },
    ),
});

/** POST .../amendments/publish (PublishAmendmentsBody). */
export const publishAmendmentsBodySchema = z.object({
  amendmentIds: uniqueIds(MAX_ADMISSION_BATCH, 1),
});

export const positionBodySchema = z.object({
  position: z.enum(PROPONENT_POSITIONS),
  comment: noteSchema,
  /** PositionDto.updatedAt the client saw, null when there was none. */
  positionUpdatedAt: updatedAtSchema.nullable().optional(),
});

export const acceptanceBodySchema = z.object({
  decision: z.enum(["accepted", "rejected"]),
  memberId: entityIdSchema.nullable().optional(),
});

const nonVoteApprovalMethods = APPROVAL_METHODS.filter(
  (method): method is Exclude<(typeof APPROVAL_METHODS)[number], "vote"> =>
    method !== "vote",
) as [
  Exclude<(typeof APPROVAL_METHODS)[number], "vote">,
  ...Exclude<(typeof APPROVAL_METHODS)[number], "vote">[],
];

export const outcomeBodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("approve"),
    method: z.enum(nonVoteApprovalMethods),
    note: noteSchema,
    updatedAt: updatedAtSchema,
  }),
  z.object({
    action: z.literal("vote"),
    vote: voteInputSchema,
    updatedAt: updatedAtSchema,
    project: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("withdraw"),
    note: noteSchema,
    updatedAt: updatedAtSchema,
  }),
  z.object({
    action: z.literal("lapse"),
    note: noteSchema,
    updatedAt: updatedAtSchema,
  }),
  z.object({
    action: z.literal("reopen"),
    note: noteSchema,
    wholeVote: z.boolean().optional(),
    updatedAt: updatedAtSchema,
  }),
]);

export const relationBodySchema = z
  .object({
    fromId: entityIdSchema,
    toId: entityIdSchema,
    kind: z.enum(RELATION_KINDS),
    note: noteSchema,
  })
  .refine((body) => body.fromId !== body.toId, {
    message: "same_amendment",
    path: ["toId"],
  });

/**
 * Body of PUT .../documents/[document]/wordings (PassageWordingBody): the
 * Mesa's wording of a passage where approved amendments collide.
 */
export const passageWordingBodySchema = z.object({
  amendmentIds: uniqueIds(MAX_PASSAGE_AMENDMENTS, 1),
  blockIds: z
    .array(z.string().regex(BLOCK_ID_PATTERN))
    .min(1)
    .max(DOCUMENT_MAX_BLOCKS)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "duplicate_id",
    }),
  ops: amendmentOpsSchema.min(1),
  note: noteSchema,
});

/** Body of POST .../amendments/[amendment]/reclassify (ReclassifyBody). */
export const reclassifyBodySchema = z.object({
  kind: z.enum(RECLASSIFIABLE_KINDS),
  updatedAt: updatedAtSchema,
});

/** Body of POST .../amendments/[amendment]/authors (AmendmentAuthorsBody). */
export const amendmentAuthorsBodySchema = z.object({
  authorMemberIds: uniqueIds(MAX_AUTHORS, 1),
  mainAuthorMemberId: entityIdSchema,
  updatedAt: updatedAtSchema,
});

// Compile-time checks (./checks.ts): each parsed body is assignable to its
// API type and keeps every key of it.
export type _AmendmentSchemaChecks = SchemaChecks<
  [
    BodyMatches<
      AmendmentAuthorsBody,
      z.output<typeof amendmentAuthorsBodySchema>
    >,
    BodyMatches<ReclassifyBody, z.output<typeof reclassifyBodySchema>>,
    BodyMatches<VoteInput, z.output<typeof voteInputSchema>>,
    BodyMatches<AmendmentDraftBody, z.output<typeof amendmentDraftBodySchema>>,
    BodyMatches<
      AmendmentUpdateBody,
      z.output<typeof amendmentUpdateBodySchema>
    >,
    BodyMatches<TransactionalBody, z.output<typeof transactionalBodySchema>>,
    BodyMatches<AdmissionBody, z.output<typeof admissionBodySchema>>,
    BodyMatches<
      ValidateAmendmentsBody,
      z.output<typeof validateAmendmentsBodySchema>
    >,
    BodyMatches<
      PublishAmendmentsBody,
      z.output<typeof publishAmendmentsBodySchema>
    >,
    BodyMatches<BulkAssentBody, z.output<typeof bulkAssentBodySchema>>,
    BodyMatches<PositionBody, z.output<typeof positionBodySchema>>,
    BodyMatches<AcceptanceBody, z.output<typeof acceptanceBodySchema>>,
    BodyMatches<OutcomeBody, z.output<typeof outcomeBodySchema>>,
    BodyMatches<RelationBody, z.output<typeof relationBodySchema>>,
    BodyMatches<PassageWordingBody, z.output<typeof passageWordingBodySchema>>,
  ]
>;
