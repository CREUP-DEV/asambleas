import { createReadStream } from "node:fs";
import JSZip from "jszip";
import type { PackageEntry } from "./plan";
import { sourcePath } from "./sources";

/**
 * A ZIP of `entries` as a stream: stored, not compressed (PDFs and DOCX
 * already are), each file read as it is written. Apart from the package's
 * build (build.ts), so the download of a part never loads the PDF builder,
 * the fonts or docx.
 */
export function packageZipStream(
  assemblyId: string,
  entries: PackageEntry[],
): NodeJS.ReadableStream {
  const zip = new JSZip();
  const date = new Date();
  for (const entry of entries) {
    zip.file(entry.path, createReadStream(sourcePath(assemblyId, entry)), {
      binary: true,
      date,
    });
  }
  return zip.generateNodeStream({
    type: "nodebuffer",
    streamFiles: true,
    compression: "STORE",
  });
}
