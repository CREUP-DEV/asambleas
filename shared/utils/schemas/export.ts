import { z } from "zod/v4";
import { LOCALE_CODES, type LocaleCode } from "../../constants/locales";

/** Locales an export can be rendered in: every app locale. */
export const EXPORT_LOCALES = LOCALE_CODES;
export type ExportLocale = LocaleCode;

/**
 * - `clean`: the consolidated text if stored, else the published base, else
 *   the working draft (editors only).
 * - `annotated`: the base with every approved amendment marked in place,
 *   followed by an annex of all amendments and their outcomes.
 */
export const EXPORT_VARIANTS = ["clean", "annotated"] as const;
export type ExportVariant = (typeof EXPORT_VARIANTS)[number];

/**
 * Whether the text of a PDF is justified: the reader's preference
 * (`useAccessibilityPreferences().justifiedText`), justified unless they
 * turned it off. A query string carries it as "1"/"0" or "true"/"false".
 */
const justifiedFlag = z
  .union([z.boolean(), z.enum(["true", "false", "1", "0"])])
  .default(true)
  .transform((value) => value === true || value === "true" || value === "1");

/** Body of POST /api/assemblies/[assembly]/export. */
export const assemblyExportSchema = z.object({
  locale: z.enum(EXPORT_LOCALES).default("es"),
  justified: justifiedFlag,
});

/** Body of POST /api/assemblies/[assembly]/documents/[document]/export. */
export const documentExportSchema = assemblyExportSchema.extend({
  variant: z.enum(EXPORT_VARIANTS).default("clean"),
});

export type AssemblyExportBody = z.input<typeof assemblyExportSchema>;
export type DocumentExportBody = z.input<typeof documentExportSchema>;

/**
 * Body of POST /api/assemblies/[assembly]/package and query of its status
 * and download: the language of the package and whether it carries the
 * Word versions of the texts.
 */
export const assemblyPackageSchema = z.object({
  locale: z.enum(EXPORT_LOCALES).default("es"),
  editable: z
    .union([z.boolean(), z.enum(["true", "false", "1", "0"])])
    .default(false)
    .transform((value) => value === true || value === "true" || value === "1"),
  justified: justifiedFlag,
});

/** Query of the package's status and download: a part names its filter. */
export const assemblyPackageQuerySchema = assemblyPackageSchema.extend({
  filter: z
    .string()
    .regex(/^[a-f0-9]{16}$/)
    .optional(),
});

const packageIdsSchema = (max: number) =>
  z.array(z.string().min(1).max(64)).max(max);

/**
 * A part of the package: some documents (all of them when null), whether
 * their texts go, and which amendments: all, none, those any of
 * `memberIds` signs, or `amendmentIds` (the control sheet's).
 */
export const packageSelectionSchema = z.object({
  documentIds: packageIdsSchema(2_000).nullable().default(null),
  texts: z.boolean().default(true),
  amendments: z.enum(["all", "none", "authors", "selected"]).default("all"),
  memberIds: packageIdsSchema(2_000).default([]),
  amendmentIds: packageIdsSchema(10_000).default([]),
});

export type PackageSelection = z.input<typeof packageSelectionSchema>;

/** Body of POST /api/assemblies/[assembly]/package. */
export const assemblyPackageRequestSchema = assemblyPackageSchema.extend({
  selection: packageSelectionSchema.nullable().default(null),
});

export type AssemblyPackageBody = z.input<typeof assemblyPackageRequestSchema>;
