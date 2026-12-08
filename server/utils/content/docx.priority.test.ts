// DOCX import: the converter process runs below the app's priority (INF-8),
// though above the PDF render's.

import type { ChildProcess } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import {
  convert,
  documentXml,
  docxWith,
  DOCX_TEST_TIMEOUT,
  p,
  stored,
} from "../../testing/docx";

const spawned = vi.hoisted(() => ({
  children: [] as ChildProcess[],
  priorities: [] as [number, number][],
  refuse: false,
}));

vi.mock("node:child_process", async (importOriginal) => {
  const childProcess =
    await importOriginal<typeof import("node:child_process")>();
  const spawn = childProcess.spawn as (...args: unknown[]) => ChildProcess;
  return {
    ...childProcess,
    spawn: (...args: unknown[]) => {
      const child = spawn(...args);
      spawned.children.push(child);
      return child;
    },
  };
});

vi.mock("node:os", async (importOriginal) => {
  const os = await importOriginal<typeof import("node:os")>();
  const setPriority = (pid: number, priority: number) => {
    spawned.priorities.push([pid, priority]);
    if (spawned.refuse) throw new Error("EACCES");
    os.setPriority(pid, priority);
  };
  return { ...os, default: { ...os, setPriority }, setPriority };
});

const docx = () =>
  docxWith(stored("word/document.xml", documentXml(p(null, "Texto"))));

describe(
  "the converter process's share",
  { timeout: DOCX_TEST_TIMEOUT },
  () => {
    it("lowers the converter's priority to 5", async () => {
      spawned.children.length = 0;
      spawned.priorities.length = 0;
      const result = await convert(docx());
      expect(result.blocks.map((block) => block.text)).toEqual(["Texto"]);
      expect(spawned.children).toHaveLength(1);
      expect(spawned.priorities).toEqual([[spawned.children[0]!.pid, 5]]);
    });

    it("still converts where the priority cannot be lowered", async () => {
      spawned.refuse = true;
      try {
        const result = await convert(docx());
        expect(result.blocks.map((block) => block.text)).toEqual(["Texto"]);
      } finally {
        spawned.refuse = false;
      }
    });
  },
);
