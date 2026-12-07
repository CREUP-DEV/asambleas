#!/usr/bin/env tsx
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_LOCALE,
  LOCALE_DEFINITIONS,
} from "../shared/constants/locales";

/**
 * Every locale file against the base (es.json), for every locale in
 * shared/constants/locales.ts: the same leaf keys, and in each message the
 * same `{placeholders}`, the same linked messages (`@:key`), the same
 * literal interpolations (`{'@'}`), the same number of plural forms
 * (`a | b`; one form alone is allowed, for wording that does not vary with
 * the number) and no empty text where Spanish has some. `--missing <code>`
 * prints only the keys that locale lacks, one per line.
 */

const __dirname = dirname(fileURLToPath(import.meta.url));
const LOCALES_DIR = resolve(__dirname, "../i18n/locales");

type JSONValue =
  | string
  | number
  | boolean
  | null
  | JSONValue[]
  | { [key: string]: JSONValue };

function flattenLeaves(
  obj: JSONValue,
  prefix = "",
): Array<[string, JSONValue]> {
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
    return [[prefix, obj]];
  }

  return Object.entries(obj).flatMap(([key, value]) =>
    flattenLeaves(value, prefix ? `${prefix}.${key}` : key),
  );
}

function loadLocale(file: string): Map<string, JSONValue> {
  const raw = readFileSync(resolve(LOCALES_DIR, file), "utf-8");
  const parsed = JSON.parse(raw) as JSONValue;
  return new Map(flattenLeaves(parsed));
}

const sorted = (values: Iterable<string>) => [...new Set(values)].sort();

/** What must match between two translations of one message. */
function signature(value: string): Record<string, string> {
  return {
    placeholders: sorted(
      [...value.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1]!),
    ).join(","),
    links: sorted(
      [...value.matchAll(/@(?:\.\w+)?:[\w.]+/g)].map((match) => match[0]),
    ).join(","),
    literals: sorted(
      [...value.matchAll(/\{'[^']*'\}/g)].map((match) => match[0]),
    ).join(","),
    plurals: String(value.replace(/\{'[^']*'\}/g, "").split("|").length),
  };
}

const base = LOCALE_DEFINITIONS.find((entry) => entry.code === DEFAULT_LOCALE)!;
const baseKeys = loadLocale(base.file);
const missingFor = process.argv.includes("--missing")
  ? process.argv[process.argv.indexOf("--missing") + 1]
  : undefined;

if (missingFor) {
  const entry = LOCALE_DEFINITIONS.find((item) => item.code === missingFor);
  if (!entry) throw new Error(`Unknown locale ${missingFor}`);
  const target = loadLocale(entry.file);
  for (const key of baseKeys.keys()) if (!target.has(key)) console.log(key);
  process.exit(0);
}

let hasErrors = false;

for (const entry of LOCALE_DEFINITIONS) {
  if (entry.code === base.code) continue;
  const file = entry.file;
  const targetLocale = loadLocale(file);

  const missingInTarget = [...baseKeys.keys()].filter(
    (k) => !targetLocale.has(k),
  );
  const extraInTarget = [...targetLocale.keys()].filter(
    (k) => !baseKeys.has(k),
  );
  const mismatches = [...baseKeys.entries()].flatMap(([key, baseValue]) => {
    const targetValue = targetLocale.get(key);
    if (typeof baseValue !== "string" || typeof targetValue !== "string") {
      return [];
    }
    if (baseValue.trim() !== "" && targetValue.trim() === "") {
      return [`${key} — empty`];
    }
    const expected = signature(baseValue);
    const actual = signature(targetValue);
    return (
      Object.keys(expected)
        .filter((part) => expected[part] !== actual[part])
        // A language whose wording does not change with the number
        // ("{count} validated") may give a single form for every count.
        .filter((part) => !(part === "plurals" && actual[part] === "1"))
        .map(
          (part) =>
            `${key} — ${part}: ${base.file} [${expected[part]}] | ${file} [${actual[part]}]`,
        )
    );
  });

  if (
    missingInTarget.length === 0 &&
    extraInTarget.length === 0 &&
    mismatches.length === 0
  ) {
    console.log(
      `✓ ${file} — keys, placeholders, links and plurals match ${base.file}`,
    );
    continue;
  }

  hasErrors = true;
  console.error(`\n✗ ${file} — mismatch with ${base.file}`);

  if (missingInTarget.length > 0) {
    console.error(
      `  Missing keys (${missingInTarget.length}, in ${base.file} but not in ${file}):`,
    );
    for (const key of missingInTarget.slice(0, 50)) {
      console.error(`    - ${key}`);
    }
    if (missingInTarget.length > 50) {
      console.error(
        `    … and ${missingInTarget.length - 50} more (--missing ${entry.code})`,
      );
    }
  }

  if (extraInTarget.length > 0) {
    console.error(`  Extra keys (in ${file} but not in ${base.file}):`);
    for (const key of extraInTarget) {
      console.error(`    + ${key}`);
    }
  }

  if (mismatches.length > 0) {
    console.error(`  Message mismatches:`);
    for (const mismatch of mismatches) {
      console.error(`    ! ${mismatch}`);
    }
  }
}

if (hasErrors) {
  process.exit(1);
}
