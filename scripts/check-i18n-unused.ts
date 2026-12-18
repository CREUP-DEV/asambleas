#!/usr/bin/env tsx
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The keys of es.json that no code reaches (ARQ-37), one per line, and exit
 * 1 when there is any. It reads the source of app/, server/, shared/ and the
 * config files (nuxt, i18n, app) (tests left out: a key only a test reads is dead), and
 * counts a key as reached when the code writes:
 *
 * - the key whole, as a string literal ("session.card.voteCounts");
 * - a literal prefix of it in a template, `ns.group.${value}`, the one way
 *   a key may be built (AGENTS.md, «Language, i18n And Accessibility»);
 * - a namespace of it whole, with a dot ("amendment.position.answersByMesa",
 *   a group a map hands to `${group}.${value}`);
 * - a literal ending in a dot ("session.card." + value), as a prefix;
 * - any of those after `export.pdf.`, since createTranslator
 *   (server/utils/export/labels.ts) adds that prefix itself;
 *
 * or when another message links it (`@:key`). It cannot see a key glued
 * from pieces (a suffix after a variable): the convention forbids
 * those, and what it lists is what to delete, in all six locales.
 *
 *   pnpm i18n:unused            the unreached keys
 *   pnpm i18n:unused --prefix   also the template prefixes it found
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE_DIRS = ["app", "server", "shared"];
const ROOT_FILES = ["nuxt.config.ts", "i18n.config.ts", "app/app.config.ts"];
const EXTENSIONS = new Set([".ts", ".vue", ".js", ".mjs"]);
/** createTranslator's namespace (labels.ts, NAMESPACE). */
const EXPORT_NAMESPACE = "export.pdf.";

type JSONValue =
  | string
  | number
  | boolean
  | null
  | JSONValue[]
  | { [key: string]: JSONValue };

function leaves(value: JSONValue, prefix = ""): [string, JSONValue][] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return [[prefix, value]];
  }
  return Object.entries(value).flatMap(([key, child]) =>
    leaves(child, prefix ? `${prefix}.${key}` : key),
  );
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (EXTENSIONS.has(extname(name)) && !/\.test\.ts$/.test(name)) {
      out.push(path);
    }
  }
  return out;
}

/** A string that may name a key or a namespace: dotted words. */
const KEY_LIKE = /^[A-Za-z][\w-]*(\.[\w-]+)*\.?$/;

/** The whole literals and the template prefixes a file writes. */
function literalsOf(source: string): { whole: string[]; prefixes: string[] } {
  const whole: string[] = [];
  const prefixes: string[] = [];
  // Each kind of quote on its own: in a Vue template one sits inside
  // another (`:label="t('common.save')"`).
  for (const match of source.matchAll(/"((?:\\.|[^"\\\n])*)"/g)) {
    whole.push(match[1]!);
  }
  for (const match of source.matchAll(/'((?:\\.|[^'\\\n])*)'/g)) {
    whole.push(match[1]!);
  }
  for (const match of source.matchAll(/`([^`$]*)(\$\{)?/g)) {
    if (match[2]) prefixes.push(match[1]!);
    else whole.push(match[1]!);
  }
  // A template's piece after `}` up to the next `${` or backtick: a full
  // segment there (`}.x.${`) names nothing alone, but `${base}.label` does
  // not either; only heads count, as the convention writes keys.
  return {
    whole: whole.filter((text) => KEY_LIKE.test(text)),
    // A prefix names a namespace: «a${x}» or «A${x}» names no key.
    prefixes: prefixes.filter(
      (text) => text.includes(".") && KEY_LIKE.test(text),
    ),
  };
}

function main() {
  const es = JSON.parse(
    readFileSync(resolve(ROOT, "i18n/locales/es.json"), "utf8"),
  ) as JSONValue;
  const keys = leaves(es);

  const whole = new Set<string>();
  const prefixes = new Set<string>();
  const files = [
    ...SOURCE_DIRS.flatMap((dir) => sourceFiles(resolve(ROOT, dir))),
    ...ROOT_FILES.map((file) => resolve(ROOT, file)).filter((file) => {
      try {
        return statSync(file).isFile();
      } catch {
        return false;
      }
    }),
  ];
  for (const file of files) {
    const found = literalsOf(readFileSync(file, "utf8"));
    for (const text of found.whole) {
      whole.add(text);
      whole.add(EXPORT_NAMESPACE + text);
      // «"ns.group." + value» names every key under it.
      if (text.endsWith(".") && text.includes(".", 1)) {
        prefixes.add(text);
        prefixes.add(EXPORT_NAMESPACE + text);
      }
    }
    for (const text of found.prefixes) {
      prefixes.add(text);
      prefixes.add(EXPORT_NAMESPACE + text);
    }
  }
  // Messages that link another (`@:key`, `@.lower:key`).
  for (const [, value] of keys) {
    if (typeof value !== "string") continue;
    for (const match of value.matchAll(/@(?:\.\w+)?:([\w.-]+)/g)) {
      whole.add(match[1]!);
    }
  }

  const prefixList = [...prefixes];
  const reached = (key: string) => {
    if (whole.has(key)) return true;
    // A namespace written whole (with a dot): its keys are handed on.
    for (
      let at = key.lastIndexOf(".");
      at > 0;
      at = key.lastIndexOf(".", at - 1)
    ) {
      const namespace = key.slice(0, at);
      if (namespace.includes(".") && whole.has(namespace)) return true;
    }
    return prefixList.some((prefix) => key.startsWith(prefix));
  };

  if (process.argv.includes("--prefix")) {
    for (const prefix of prefixList.sort()) console.log(`prefix ${prefix}`);
  }
  const unused = keys.map(([key]) => key).filter((key) => !reached(key));
  for (const key of unused) console.log(key);
  console.error(
    `${unused.length} of ${keys.length} keys of es.json unreached by ${files.length} files under ${SOURCE_DIRS.map((dir) => relative(ROOT, resolve(ROOT, dir))).join(", ")}.`,
  );
  if (unused.length > 0) process.exitCode = 1;
}

main();
