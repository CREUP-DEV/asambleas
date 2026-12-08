import { stat } from "node:fs/promises";
import { join } from "node:path";
import { getUploadDir } from "../../core/uploadPaths";
import {
  createTranslator,
  loadExportLabels,
  type ExportLocale,
} from "../labels";
import { loadPackageSource } from "./load";
import {
  planPackage,
  type PackageEntry,
  type PackagePlan,
  type PackageSource,
} from "./plan";
import { piecePath, type PackageFormat } from "./storage";

/*
 * Where a package's pieces are and which are there, apart from the build
 * (build.ts): the package's status, its download and the copy in Drive read
 * them on every request, and the build's code (JSZip, docx, the PDF
 * definitions) loads only when a package is built.
 */

/** The package as the current public state plans it. */
export async function planCurrentPackage(
  assemblyId: string,
  locale: ExportLocale,
  format: PackageFormat,
): Promise<{ source: PackageSource; plan: PackagePlan } | null> {
  const source = await loadPackageSource(assemblyId);
  if (!source) return null;
  await loadExportLabels(locale);
  return {
    source,
    plan: planPackage(source, { locale, ...format }, createTranslator(locale)),
  };
}

function extensionOf(entry: PackageEntry): "pdf" | "docx" {
  return entry.piece.kind === "document" && entry.piece.format === "docx"
    ? "docx"
    : "pdf";
}

/**
 * Where a piece's file is: an uploaded PDF, or a rendered piece. The copy in
 * Drive reads its files from here too (server/utils/drive/service.ts).
 */
export function sourcePath(assemblyId: string, entry: PackageEntry): string {
  return entry.piece.kind === "file"
    ? join(getUploadDir(), entry.piece.stored)
    : piecePath(assemblyId, entry.key, extensionOf(entry));
}

/**
 * The entries of a part whose files are all there, or null while a
 * rendered piece is missing (the whole package's build renders it). An
 * uploaded PDF missing on disk is left out, as the build leaves it out.
 */
export async function availablePackageEntries(
  assemblyId: string,
  entries: PackageEntry[],
): Promise<{ entries: PackageEntry[]; bytes: number } | null> {
  const available: PackageEntry[] = [];
  let bytes = 0;
  for (const entry of entries) {
    const size = await fileSize(sourcePath(assemblyId, entry));
    if (size === null) {
      if (entry.piece.kind === "file") continue;
      return null;
    }
    available.push(entry);
    bytes += size;
  }
  return { entries: available, bytes };
}

async function fileSize(path: string): Promise<number | null> {
  try {
    const info = await stat(path);
    return info.isFile() ? info.size : null;
  } catch {
    return null;
  }
}
