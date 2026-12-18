import { join, resolve } from "node:path";
import { uploadStorageDir } from "./env";

/**
 * The root of everything uploaded or fetched for the platform,
 * UPLOAD_STORAGE_DIR (default `private/uploads/documents` under the working
 * directory; the only folder a restore cannot rebuild, DEPLOYMENT.md):
 *
 * - `<name>.pdf` at the root: documents', convocatorias' and actas' PDFs,
 *   named by their rows (server/utils/domain/documents.ts and others);
 * - `images/`: document images (server/utils/domain/documentImages.ts);
 * - `avatars/`: the accounts' photos (server/utils/auth/avatarFiles.ts);
 * - `seating/<planId>/`: the room's logos and photos
 *   (server/utils/seating/files.ts).
 *
 * Generated files live apart, under EXPORT_STORAGE_DIR
 * (server/utils/export/storage.ts): exports and the packages.
 *
 * An empty variable reads as unset, as EXPORT_STORAGE_DIR does: it never
 * means the working directory.
 */
export function getUploadDir(): string {
  return resolve(
    uploadStorageDir() ?? join(process.cwd(), "private/uploads/documents"),
  );
}

/**
 * The random name a stored PDF has at the root of getUploadDir (a v4 UUID
 * and `.pdf`): documents', convocatorias' and actas' PDFs alike. Here, and
 * not in domain/documents.ts (which re-exports it), so that the acta's
 * signed file does not import documents.ts back (ARQ-39).
 */
export const STORED_PDF_NAME =
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.pdf$/;
