import { ALL_ASSEMBLY_TYPES } from "~~/shared/constants/assemblyTypes";
import {
  cleanDriveFolderName,
  isDriveAssemblyFolderName,
  isDriveTypeFolderName,
  parseDriveAssemblyFolderName,
} from "~~/shared/utils/driveFolderName";
import type { DriveApi, DriveFile } from "./client";
import { DRIVE_FOLDER_MIME, DriveError } from "./client";
import { isConvocationFolderName, isDocumentationFolderName } from "./plan";
import { PROPERTY_ASSEMBLY, RETIRED_FOLDER_NAME } from "./sync";

/**
 * The assembly's own folder in the shared drive, found or made inside its
 * type's folder («01. AGO»…) at the drive's top: what «Crear la carpeta»
 * does before binding it. Drive's search shows a folder a minute late, so
 * what the platform made lately is read by its id first (the store), and
 * the right to make one is claimed in one statement: a make whose answer
 * never came, or one another request is making, stops another for a while.
 * The sync never reads these rows (slot «root»): the folder carries none
 * of its marks.
 */

/** The slot of the assembly's folder in drive_items. */
export const DRIVE_ROOT_SLOT = "root";

export interface DriveRootStore {
  /** Folders made lately for this assembly (drive_items, slot «root»). */
  madeIds(): Promise<string[]>;
  /**
   * Before making it, the intent, in case its answer never comes: false
   * when a fresh one is there already (a make with no answer, or another
   * request making it now), in one statement.
   */
  claim(): Promise<boolean>;
  /** Made: read by its id for a while. */
  made(folderId: string): Promise<void>;
  /** Made or certainly not made: the intent goes. */
  settle(): Promise<void>;
}

export type DriveRootResult =
  | { kind: "found"; folderId: string; name: string }
  | { kind: "made"; folderId: string; name: string }
  /** No «0N. TYPE» folder at the drive's top, or more than one. */
  | { kind: "no_type_folder" }
  /** Two folders of this assembly already: a person picks with a link. */
  | { kind: "ambiguous"; names: string[] }
  /**
   * Asked for a moment ago with no answer yet (or being made now): it may
   * be there, and search cannot show it. Try again in a few minutes.
   */
  | { kind: "pending" };

const isLiveFolder = (file: DriveFile | null): file is DriveFile =>
  file !== null && !file.trashed && file.mimeType === DRIVE_FOLDER_MIME;

/**
 * Why a folder pasted for binding is not an assembly's own (`data.kind` of
 * the 422 `drive_folder_not_assembly`):
 * - `drive_root`: the shared drive itself (its id, or no parent at all);
 * - `top_level`: any folder at the drive's top («01. AGO», «02. AGE»,
 *   «03. AGET» or another): an assembly's sits at least one level down;
 * - `platform_folder`: one carrying the copy's marks, which an assembly's
 *   own folder never does («01»/«02» made by a bind, an item folder, a
 *   «Retirados»);
 * - `inner_folder`: a person's «01. Convocatoria(s)», «02. Documentación»
 *   or «Retirados», a link pasted one level too deep; also, from the
 *   database (assertFolderFree in service.ts), a bound assembly's «01» or
 *   «02» or a folder its copy writes into (`drive_folders`, an adopted
 *   «N. Título.» included, which carries no marks);
 * - `other_assembly`: a name that says another assembly («YYYYMMDD NN
 *   TYPE» with another number or an assembly's other type).
 */
export type DriveFolderRefusal =
  | "drive_root"
  | "top_level"
  | "platform_folder"
  | "inner_folder"
  | "other_assembly";

/**
 * Null when the folder may be the assembly's own: its name, or a free one
 * (a test folder, an unusual layout), anywhere below the drive's top. The
 * type's folder is not required as parent: a pasted link is the way out of
 * the usual layout.
 */
export function assemblyFolderRefusal(
  folder: DriveFile,
  sharedDriveId: string,
  assembly: { number: number; type: string },
): DriveFolderRefusal | null {
  if (folder.id === sharedDriveId || folder.parents.length === 0) {
    return "drive_root";
  }
  if (folder.parents.includes(sharedDriveId)) return "top_level";
  if (folder.appProperties[PROPERTY_ASSEMBLY]) return "platform_folder";
  if (
    isConvocationFolderName(folder.name) ||
    isDocumentationFolderName(folder.name) ||
    cleanDriveFolderName(folder.name) === RETIRED_FOLDER_NAME
  ) {
    return "inner_folder";
  }
  // Only an assembly's type makes it another assembly's: «20261119 80
  // Ordinaria ULE» is a free name.
  const named = parseDriveAssemblyFolderName(folder.name);
  if (
    named &&
    (ALL_ASSEMBLY_TYPES as readonly string[]).includes(named.type) &&
    !isDriveAssemblyFolderName(folder.name, assembly)
  ) {
    return "other_assembly";
  }
  return null;
}

export async function findOrMakeAssemblyFolder(input: {
  api: DriveApi;
  sharedDriveId: string;
  assembly: { number: number; type: string };
  /** The name for a new folder, already checked to be this assembly's. */
  name: string;
  store: DriveRootStore;
}): Promise<DriveRootResult> {
  const { api, assembly, store } = input;
  const typeFolders = (await api.listChildren(input.sharedDriveId)).filter(
    (file) =>
      isLiveFolder(file) && isDriveTypeFolderName(file.name, assembly.type),
  );
  if (typeFolders.length !== 1) return { kind: "no_type_folder" };
  const typeFolder = typeFolders[0]!;

  const isMine = (file: DriveFile | null): file is DriveFile =>
    isLiveFolder(file) &&
    file.driveId === input.sharedDriveId &&
    file.parents.includes(typeFolder.id) &&
    isDriveAssemblyFolderName(file.name, assembly);

  // The assembly's folders there: made by the platform a moment ago (by
  // id, search may not show them yet), a person's, or the platform's from
  // before; number and type match, whatever the day or the acronym.
  const mine = new Map<string, DriveFile>();
  for (const id of await store.madeIds()) {
    const folder = await api.getFile(id);
    if (isMine(folder)) mine.set(folder.id, folder);
  }
  for (const file of await api.listChildren(typeFolder.id)) {
    if (isMine(file)) mine.set(file.id, file);
  }
  const found = [...mine.values()];
  if (found.length > 1) {
    return { kind: "ambiguous", names: found.map((file) => file.name) };
  }
  if (found.length === 1) {
    return { kind: "found", folderId: found[0]!.id, name: found[0]!.name };
  }

  if (!(await store.claim())) return { kind: "pending" };
  let made: DriveFile;
  try {
    // No marks: the copy's own keys would make it one of the sync's folders.
    made = await api.createFolder({
      name: input.name,
      parentId: typeFolder.id,
      appProperties: {},
    });
  } catch (error) {
    // Refused: certainly not made. Otherwise the intent stays.
    if (error instanceof DriveError && !error.transient) await store.settle();
    throw error;
  }
  await store.made(made.id);
  await store.settle();
  return { kind: "made", folderId: made.id, name: made.name };
}
