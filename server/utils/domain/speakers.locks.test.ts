import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The speaking turns' writes take the assembly FOR SHARE and then their
 * own advisory lock (lockSpeakers, CON-1), so they no longer wait for a
 * vote being saved; "Row locks" in documents.ts lists it.
 */
const source = (file: string) =>
  readFileSync(new URL(file, import.meta.url), "utf8");

describe("speaking turns' locks (CON-1)", () => {
  it("every write goes through lockSpeakers, never lockAssembly", () => {
    const speakers = source("./speakers.ts");
    expect(speakers).not.toMatch(/\blockAssembly\(/);
    expect(
      speakers.match(/await lockSpeakers\(tx, assembly\.id\)/g),
    ).toHaveLength(4);
    expect(speakers).toMatch(
      /async function lockSpeakers[^]*?shareLockAssembly\(tx, assemblyId\)[^]*?pg_advisory_xact_lock\(hashtext\(\$\{`speakers:\$\{assemblyId\}`\}\)\)/,
    );
  });

  it("is in the lock order of documents.ts", () => {
    expect(source("./documents.ts")).toMatch(/`speakers:<assembly id>`/);
  });
});
