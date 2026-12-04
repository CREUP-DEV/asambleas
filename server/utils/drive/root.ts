import {
  isDriveAssemblyFolderName,
  isDriveTypeFolderName,
} from "~~/shared/utils/driveFolderName";
import type { DriveApi, DriveFile } from "./client";
import { DRIVE_FOLDER_MIME, DriveError } from "./client";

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
