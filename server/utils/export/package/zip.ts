import { createReadStream, type ReadStream } from "node:fs";
import { Readable } from "node:stream";
import { Zip, ZipPassThrough } from "fflate";
import type { PackageEntry } from "./plan";
import { sourcePath } from "./sources";

/**
 * A ZIP of `entries` as a stream: stored, not compressed (PDFs and DOCX
 * already are), each file read as it is written. Apart from the package's
 * build (build.ts), so the download of a part never loads the PDF builder,
 * the fonts or docx.
 *
 * fflate's streaming Zip, not JSZip (some 0.6 MB of heap against 1.4, and
 * its CRC without JSZip's setImmediate chunking): one file open at a time,
 * in order, each one paused while the reader of the ZIP is behind, so a
 * slow download holds one read buffer, not the package. Each entry carries
 * a data descriptor (its CRC and size follow its data), and a name outside
 * ASCII is marked UTF-8.
 */
export function packageZipStream(
  assemblyId: string,
  entries: PackageEntry[],
): Readable {
  const mtime = new Date();
  let index = 0;
  let started = false;
  let source: ReadStream | null = null;

  const output = new Readable({
    read() {
      if (!started) {
        started = true;
        next();
      } else source?.resume();
    },
    destroy(error, callback) {
      source?.destroy();
      source = null;
      zip.terminate();
      callback(error);
    },
  });

  const zip = new Zip((error, chunk, final) => {
    if (error) {
      output.destroy(error);
      return;
    }
    if (!output.push(chunk)) source?.pause();
    if (final) output.push(null);
  });

  function next(): void {
    if (output.destroyed) return;
    const entry = entries[index++];
    if (!entry) {
      zip.end();
      return;
    }
    const file = new ZipPassThrough(entry.path);
    file.mtime = mtime;
    zip.add(file);
    const stream = createReadStream(sourcePath(assemblyId, entry));
    source = stream;
    stream.on("data", (chunk) => file.push(chunk as Buffer));
    stream.on("end", () => {
      source = null;
      file.push(new Uint8Array(0), true);
      next();
    });
    stream.on("error", (error) => output.destroy(error));
    // The previous file's end may have left the reader behind.
    if (output.readableLength >= output.readableHighWaterMark) stream.pause();
  }

  return output;
}
