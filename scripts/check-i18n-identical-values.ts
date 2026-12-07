#!/usr/bin/env tsx
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_LOCALE,
  LOCALE_DEFINITIONS,
} from "../shared/constants/locales";

const __dirname = dirname(fileURLToPath(import.meta.url));
const LOCALES_DIR = resolve(__dirname, "../i18n/locales");
const BASE_LOCALE = LOCALE_DEFINITIONS.find(
  (entry) => entry.code === DEFAULT_LOCALE,
)!.file;

/**
 * English shares almost no words with Spanish, so any message identical to
 * the Spanish one is a candidate and fails the check. Galician, Catalan and
 * Valencian share whole sentences with it («Iniciar sesión con Google» is
 * Galician too), so for them only long messages are listed, for a reader to
 * look at, and the check fails only when there are many of them: the sign of
 * a block left untranslated, not of a language close to Spanish.
 */
const STRICT_LOCALES = new Set(["en"]);
const MIN_WORDS = 8;
const MAX_LOOSE_CANDIDATES = 20;

/** Words of the longest plural form, placeholders left out. */
const words = (value: string) =>
  Math.max(
    ...value.split(" | ").map(
      (form) =>
        form
          .replace(/\{[^}]*\}/g, " ")
          .split(/\s+/)
          .filter(Boolean).length,
    ),
  );

type JSONValue =
  | string
  | number
  | boolean
  | null
  | JSONValue[]
  | { [key: string]: JSONValue };

type IdenticalMatch = {
  key: string;
  value: string;
};

type AllowlistEntry = {
  pattern: RegExp;
  reason: string;
};

const ALLOWLIST: AllowlistEntry[] = [
  {
    pattern: /^assembly\.dateRangeShort$/,
    reason: "Arrow-only format string for numeric date ranges.",
  },
  {
    pattern: /^app\.title$/,
    reason: "Brand name stays the same across locales.",
  },
  {
    pattern: /^controlSheet\.moreMembers$/,
    reason: "«+N» followed by the names: only placeholders and punctuation.",
  },
  {
    pattern: /^session\.headcount\.history\.(member|figures)$/,
    reason: "«A: B → C» and «A → B»: only placeholders and punctuation.",
  },
  {
    pattern: /^common\.no$/,
    reason: "Short negative answer is identical in Spanish and English.",
  },
  {
    pattern: /^assembly\.typesShort\.(AGO|AGE|AGET)$/,
    reason: "Assembly type acronyms are official names.",
  },
  {
    pattern: /^assembly\.statuses\.provisional$/,
    reason: "Workflow status term is identical in Spanish and English.",
  },
  {
    pattern: /^document\.types\.pdf$/,
    reason: "File format acronym stays the same across locales.",
  },
  {
    pattern: /^shell\.memberKinds\.executive$/,
    reason: "The CEA is the association's own acronym in every locale.",
  },
  {
    pattern:
      /^(amendment\.mesaWording|export\.pdf\.mesaCode|session\.wording\.code)$|\.mesa(\.title)?$/,
    reason:
      "The Mesa is the body's own name, kept untranslated in English too (user's decision of 2026-12-02).",
  },
  {
    pattern: /^shell\.(roles|memberKinds)\.sectorial$/,
    reason:
      "«Sectorial» is the word CREUP's website uses in English for its sectorial associations.",
  },
  {
    pattern: /^assembly\.drive\.form\.placeholder$/,
    reason:
      "The shape of a Google Drive folder's link, the same in every locale.",
  },
  {
    pattern: /^amendment\.vote\.alternatives\.optionCount$/,
    reason: "Placeholders and punctuation only: «{option}: {count}».",
  },
];

function loadLocale(file: string): JSONValue {
  const raw = readFileSync(resolve(LOCALES_DIR, file), "utf-8");
  return JSON.parse(raw) as JSONValue;
}

function collectIdenticalStrings(
  base: JSONValue,
  target: JSONValue | undefined,
  prefix = "",
): IdenticalMatch[] {
  if (typeof base === "string" && typeof target === "string") {
    // A vue-i18n linked message ("@:other.key") points at a key that is
    // audited on its own; the link itself is the same in every locale.
    return base === target && !base.startsWith("@:")
      ? [{ key: prefix, value: base }]
      : [];
  }

  if (
    !base ||
    !target ||
    typeof base !== "object" ||
    typeof target !== "object" ||
    Array.isArray(base) ||
    Array.isArray(target)
  ) {
    return [];
  }

  return Object.entries(base).flatMap(([key, value]) => {
    const targetValue = (target as Record<string, JSONValue>)[key];
    const nextPrefix = prefix ? `${prefix}.${key}` : key;
    return collectIdenticalStrings(value, targetValue, nextPrefix);
  });
}

function isAllowed(key: string): AllowlistEntry | undefined {
  return ALLOWLIST.find((entry) => entry.pattern.test(key));
}

const base = loadLocale(BASE_LOCALE);
let failed = false;

for (const entry of LOCALE_DEFINITIONS) {
  if (entry.file === BASE_LOCALE) continue;
  const target = loadLocale(entry.file);
  const strict = STRICT_LOCALES.has(entry.code);
  const matches = collectIdenticalStrings(base, target).filter(
    (match) => strict || words(match.value) >= MIN_WORDS,
  );
  const allowedMatches = matches.filter((match) => isAllowed(match.key));
  const reviewCandidates = matches.filter((match) => !isAllowed(match.key));

  console.log(
    `Locale identical-value audit: ${entry.file} vs ${BASE_LOCALE}${strict ? "" : ` (messages of ${MIN_WORDS}+ words)`}`,
  );

  if (allowedMatches.length > 0) {
    console.log(`  Allowed identical strings (${allowedMatches.length}).`);
  }

  if (reviewCandidates.length > 0) {
    if (strict || reviewCandidates.length > MAX_LOOSE_CANDIDATES) {
      failed = true;
    }
    console.log(`  Review candidates (${reviewCandidates.length}):`);
    for (const match of reviewCandidates.slice(0, 100)) {
      console.log(`    - ${match.key}: ${match.value}`);
    }
    if (reviewCandidates.length > 100) {
      console.log(`    … and ${reviewCandidates.length - 100} more`);
    }
  } else {
    console.log("  No review candidates found.");
  }
  console.log("");
}

if (failed) {
  console.log("One or more identical strings need translation review.");
  process.exit(1);
}
