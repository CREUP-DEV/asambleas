import { createHash } from "node:crypto";
import type { DriveSyncSummary } from "../../db/schema/drive";
import {
  DRIVE_FOLDER_MIME,
  DriveError,
  type DriveApi,
  type DriveFile,
} from "./client";
import {
  CONVOCATION_FOLDER,
  DOCUMENTATION_FOLDER,
  matchFolders,
  type DriveFileSpec,
  type DriveFolderSpec,
  type DrivePlan,
} from "./plan";

/**
 * Brings an assembly's folder in Drive to what the plan says (plan.ts),
 * touching only what the platform made:
 *
 * - everything it makes carries `appProperties` (creupAssembly, creupSlot,
 *   creupKey on files), which only its OAuth client can set or read, and a
 *   search by them, with what it wrote lately read by id (ourItems), is the
 *   truth of what is there: a file someone deleted or trashed is uploaded
 *   again, one moved or renamed is put back;
 * - a slot whose content changed gets a new revision of the same file (its
 *   link and history stay), a name or folder change renames or moves it;
 *   when one slot has two copies, the one in place is kept, never by the
 *   order Drive lists them;
 * - a slot gone from the plan (a document withdrawn, an amendment
 *   unpublished) moves its file into a «Retirados» folder beside it, and
 *   back if it returns; a folder the platform made and no longer needs goes
 *   there too, renamed «Retirado» so its title is no longer shown;
 * - a file a person put in the folder under the same name stands for the
 *   slot: nothing is uploaded over it («covered»);
 * - folders: a folder a person made for an item is found by its title (or
 *   its number) and used as it is (adopted: never renamed, moved or
 *   retired); otherwise the platform makes it and keeps its name and place
 *   in step;
 * - only the bound tree: a folder or file the platform made elsewhere (the
 *   folder the assembly was bound to before) is left there, except a file a
 *   slot still needs, which is moved in rather than uploaded twice.
 *
 * With `dryRun` it only reads and answers what it would do. `guard` runs
 * before every write and throws (DriveSyncAborted) once the assembly is no
 * longer bound to the same folder.
 */

export const PROPERTY_ASSEMBLY = "creupAssembly";
export const PROPERTY_SLOT = "creupSlot";
export const PROPERTY_KEY = "creupKey";

export const RETIRED_FOLDER_NAME = "Retirados";
/** A folder the platform made and no longer needs, once retired. */
export const RETIRED_ITEM_FOLDER_NAME = "Retirado";

const RETIRED_SLOT = "retired:";

/**
 * The mark of a file's content: a digest of the package piece's key, of a
 * fixed length, as Drive takes at most 124 bytes for an appProperty's key
 * and value together.
 */
export function contentMark(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 40);
}

export interface FolderBinding {
  slot: string;
  folderId: string;
  name: string;
  parentFolderId: string;
  adopted: boolean;
}

/** An item the platform made or changed in Drive, as its database knows it. */
export interface KnownDriveItem {
  fileId: string;
  /** Written to lately: Drive's search may not show it, or show it as before. */
  recent: boolean;
}

/**
 * What the sync keeps in the database: the bindings of an assembly's
 * folders (drive_folders) and the items it wrote to (drive_items).
 */
export interface DriveSyncStore {
  load(): Promise<Map<string, FolderBinding>>;
  save(binding: FolderBinding): Promise<void>;
  remove(slot: string): Promise<void>;
  loadItems(): Promise<KnownDriveItem[]>;
  /** After every write: the item is read by its id until search catches up. */
  touchItem(fileId: string, slot: string): Promise<void>;
  forgetItems(fileIds: string[]): Promise<void>;
  /**
   * Before the run's first write to Drive, committed: the bound folder holds
   * something of the copy from now on (drive_written_roots). Throws
   * DriveSyncAborted when the assembly is gone or bound elsewhere.
   */
  markWritten(): Promise<void>;
}

export type DriveOperation =
  | { kind: "folder_create"; slot: string; name: string }
  | { kind: "folder_adopt"; slot: string; name: string; folderName: string }
  | { kind: "folder_rename"; slot: string; name: string }
  | { kind: "folder_move"; slot: string; name: string }
  | { kind: "folder_retire"; slot: string; name: string }
  | { kind: "upload"; slot: string; name: string }
  | { kind: "update"; slot: string; name: string }
  | { kind: "rename"; slot: string; name: string }
  | { kind: "move"; slot: string; name: string }
  | { kind: "retire"; slot: string; name: string }
  | { kind: "covered"; slot: string; name: string }
  /** Its file is not on disk (an uploaded PDF lost): left as it is. */
  | { kind: "missing"; slot: string; name: string };

export interface DriveSyncInput {
  assemblyId: string;
  /** The configured shared drive: an item of the platform elsewhere is not its. */
  sharedDriveId: string;
  convocationFolderId: string;
  documentationFolderId: string;
  plan: DrivePlan;
  api: DriveApi;
  store: DriveSyncStore;
  /** The bytes of a file, or null when its piece is not on disk. */
  readPiece: (spec: DriveFileSpec) => Promise<Buffer | null>;
  /** Before every write: throws when the sync must stop. */
  guard?: () => Promise<void>;
  dryRun?: boolean;
}

export interface DriveSyncResult {
  operations: DriveOperation[];
  summary: DriveSyncSummary;
  /**
   * Slots left for a later sync: a sync before asked Drive to make their
   * file or folder and got no answer, and Drive's search does not show it
   * yet, so making it now could make it twice.
   */
  deferred: string[];
}

/** The assembly was unbound, or bound elsewhere, while it synced. */
export class DriveSyncAborted extends Error {
  constructor() {
    super("Drive sync aborted: the binding changed");
    this.name = "DriveSyncAborted";
  }
}

/**
 * The server is shutting down: the sync stopped before a write, so nothing
 * was asked of Drive without an answer, and its job runs again.
 */
export class DriveSyncInterrupted extends Error {
  constructor() {
    super("Drive sync interrupted: the server is shutting down");
    this.name = "DriveSyncInterrupted";
  }
}

const PENDING = "pending:";
/**
 * A drive_items row written before something is made, under this key and
 * its slot: if the answer never comes (a lost connection, a crash, a
 * database error right after), the next sync knows it may be there. The
 * kind tells a folder from a file of the same slot («01. Convocatoria(s)»
 * and the convocatoria's PDF are both `convocation`).
 */
export const DRIVE_INTENT_PREFIX = "intent:";

export type DriveIntentKind = "file" | "folder";

export function intentKey(kind: DriveIntentKind, slot: string): string {
  return `${DRIVE_INTENT_PREFIX}${kind}:${slot}`;
}

/** Whether a Drive error leaves it unknown whether the write happened. */
function maybeWritten(error: unknown): boolean {
  return !(error instanceof DriveError) || error.transient;
}
/** How far up a folder is followed to see whether it is in the bound tree. */
const MAX_DEPTH = 32;

function isFolder(file: DriveFile): boolean {
  return file.mimeType === DRIVE_FOLDER_MIME;
}

export function emptyDriveSummary(): DriveSyncSummary {
  return {
    files: 0,
    created: 0,
    updated: 0,
    renamed: 0,
    moved: 0,
    retired: 0,
    covered: 0,
    foldersCreated: 0,
    foldersUpdated: 0,
    foldersRetired: 0,
  };
}

/** Whether a summary says Drive was written to. */
export function driveSummaryChanged(summary: DriveSyncSummary): boolean {
  return (
    summary.created +
      summary.updated +
      summary.renamed +
      summary.moved +
      summary.retired +
      summary.foldersCreated +
      summary.foldersUpdated +
      summary.foldersRetired >
    0
  );
}

function byId(a: DriveFile, b: DriveFile): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Everything the platform has in the drive for an assembly. Drive's search
 * (by the marks) answers what it had indexed a minute or so earlier: an
 * item made, moved or renamed since may be missing from it or shown as it
 * was, and a sync right after another would upload it again. So every item
 * the platform wrote to lately, or that search leaves out, is read by its
 * id, which Drive answers as it is now; one gone (deleted, trashed, its
 * marks lost, moved to another shared drive) is forgotten. Once search
 * shows an item and it has not been written to lately, the database no
 * longer needs it. `uncertain`: the keys of recent intents (intentKey).
 */
async function ourItems(
  assemblyId: string,
  sharedDriveId: string,
  api: DriveApi,
  store: DriveSyncStore,
  dryRun: boolean,
): Promise<{ files: DriveFile[]; uncertain: Set<string> }> {
  const listed = new Map(
    (await api.listByAppProperty(PROPERTY_ASSEMBLY, assemblyId)).map((file) => [
      file.id,
      file,
    ]),
  );
  const forget: string[] = [];
  const uncertain = new Set<string>();
  for (const item of await store.loadItems()) {
    if (item.fileId.startsWith(DRIVE_INTENT_PREFIX)) {
      if (item.recent) uncertain.add(item.fileId);
      else forget.push(item.fileId);
      continue;
    }
    if (listed.has(item.fileId) && !item.recent) {
      forget.push(item.fileId);
      continue;
    }
    const now = await api.getFile(item.fileId);
    if (
      !now ||
      now.trashed ||
      now.driveId !== sharedDriveId ||
      now.appProperties[PROPERTY_ASSEMBLY] !== assemblyId
    ) {
      listed.delete(item.fileId);
      forget.push(item.fileId);
      continue;
    }
    listed.set(item.fileId, now);
  }
  if (!dryRun && forget.length > 0) await store.forgetItems(forget);
  return { files: [...listed.values()], uncertain };
}

export async function syncDrive(
  input: DriveSyncInput,
): Promise<DriveSyncResult> {
  const { api, store, plan, dryRun = false } = input;
  const operations: DriveOperation[] = [];
  const summary = emptyDriveSummary();
  const marks = (slot: string): Record<string, string> => ({
    [PROPERTY_ASSEMBLY]: input.assemblyId,
    [PROPERTY_SLOT]: slot,
  });
  let markedWritten = false;
  /** Before every write; the first one also records that the folder is written to. */
  const guard = async () => {
    if (input.guard) await input.guard();
    if (dryRun || markedWritten) return;
    await store.markWritten();
    markedWritten = true;
  };

  // What the platform has in the drive for this assembly.
  const { files: ours, uncertain } = await ourItems(
    input.assemblyId,
    input.sharedDriveId,
    api,
    store,
    dryRun,
  );
  /** Records a write, so the next sync reads the item by its id. */
  const touch = async (fileId: string, slot: string) => {
    if (!dryRun) await store.touchItem(fileId, slot);
  };
  /** Before making something: in case its answer never comes. */
  const intend = async (kind: DriveIntentKind, slot: string) => {
    if (!dryRun) await store.touchItem(intentKey(kind, slot), slot);
  };
  /** Made, or certainly not made (Drive refused it). */
  const settle = async (kind: DriveIntentKind, slot: string) => {
    if (!dryRun) await store.forgetItems([intentKey(kind, slot)]);
  };
  /** Intents left as they are: their item may be there, search cannot tell. */
  const deferredKeys = new Set<string>();
  const defer = (kind: DriveIntentKind, slot: string): boolean => {
    const key = intentKey(kind, slot);
    if (!uncertain.has(key)) return false;
    deferredKeys.add(key);
    return true;
  };
  const ourFolders = new Map<string, DriveFile[]>();
  const ourFoldersById = new Map<string, DriveFile>();
  const ourFiles = new Map<string, DriveFile[]>();
  for (const file of ours) {
    const slot = file.appProperties[PROPERTY_SLOT];
    if (!slot) continue;
    const into = isFolder(file) ? ourFolders : ourFiles;
    const list = into.get(slot) ?? [];
    list.push(file);
    into.set(slot, list);
    if (isFolder(file)) ourFoldersById.set(file.id, file);
  }
  const isRetiredFolder = (folderId: string | undefined) =>
    folderId !== undefined &&
    (ourFoldersById
      .get(folderId)
      ?.appProperties[PROPERTY_SLOT]?.startsWith(RETIRED_SLOT) ??
      false);

  const children = new Map<string, Promise<DriveFile[]>>();
  const childrenOf = (folderId: string): Promise<DriveFile[]> => {
    if (folderId.startsWith(PENDING)) return Promise.resolve([]);
    let list = children.get(folderId);
    if (!list) {
      list = api.listChildren(folderId);
      children.set(folderId, list);
    }
    return list;
  };

  // Folders ------------------------------------------------------------------
  const folderIds = new Map<string, string>([
    [CONVOCATION_FOLDER, input.convocationFolderId],
    [DOCUMENTATION_FOLDER, input.documentationFolderId],
  ]);
  const roots = new Set([
    input.convocationFolderId,
    input.documentationFolderId,
  ]);
  /** Where adopted folders sit (they carry no marks to say it). */
  const adoptedParents = new Map<string, string>();
  /**
   * Folders a person made that were adopted for an item no longer planned:
   * they stay as they are, but what the platform put in them is retired.
   */
  const staleAdopted = new Map<string, string>();
  const parentOf = (folderId: string): string | undefined =>
    ourFoldersById.get(folderId)?.parents[0] ??
    adoptedParents.get(folderId) ??
    staleAdopted.get(folderId);
  /** Whether a folder is under the bound «01» or «02», or one of them. */
  const inTree = (folderId: string | undefined): boolean => {
    let id = folderId;
    for (let depth = 0; id && depth < MAX_DEPTH; depth += 1) {
      if (roots.has(id)) return true;
      id = parentOf(id);
    }
    return false;
  };

  const planned = new Set(plan.folders.map((spec) => spec.slot));
  const bindings = await store.load();
  // Bindings of items no longer planned are forgotten: their folders are
  // free to be found again by another item. Their rows go at the end, once
  // what the platform put in them is retired, so a sync that fails halfway
  // still knows them next time.
  const pruned: FolderBinding[] = [];
  for (const binding of [...bindings.values()]) {
    if (planned.has(binding.slot)) {
      if (binding.adopted) {
        adoptedParents.set(binding.folderId, binding.parentFolderId);
      }
      continue;
    }
    bindings.delete(binding.slot);
    pruned.push(binding);
    if (binding.adopted) {
      staleAdopted.set(binding.folderId, binding.parentFolderId);
    }
  }
  const boundIds = new Set([...bindings.values()].map((b) => b.folderId));

  /**
   * Makes a folder, or answers null when a sync before may have made it
   * without an answer (deferred until search can tell).
   */
  const createFolder = async (
    slot: string,
    name: string,
    parentId: string,
  ): Promise<string | null> => {
    if (defer("folder", slot)) return null;
    operations.push({ kind: "folder_create", slot, name });
    summary.foldersCreated += 1;
    if (dryRun) return `${PENDING}${slot}`;
    await guard();
    await intend("folder", slot);
    let created: DriveFile;
    try {
      created = await api.createFolder({
        name,
        parentId,
        appProperties: marks(slot),
      });
    } catch (error) {
      // No answer, or a 5xx: Google may have made it. Look before the job
      // tries again, so there is never a second one.
      if (!maybeWritten(error)) {
        await settle("folder", slot);
        throw error;
      }
      const found = (await api.listChildren(parentId)).find(
        (file) =>
          isFolder(file) &&
          file.appProperties[PROPERTY_ASSEMBLY] === input.assemblyId &&
          file.appProperties[PROPERTY_SLOT] === slot,
      );
      if (!found) throw error;
      created = found;
    }
    await touch(created.id, slot);
    await settle("folder", slot);
    ourFolders.set(slot, [created, ...(ourFolders.get(slot) ?? [])]);
    ourFoldersById.set(created.id, created);
    return created.id;
  };

  const save = async (binding: FolderBinding) => {
    if (!dryRun) await store.save(binding);
  };

  /**
   * The folder the platform made for a slot: by its binding, or by its
   * marks when the binding was lost (a database restored from before it),
   * but only inside the bound tree. Of two, the one already in place.
   */
  const ownFolder = (
    spec: DriveFolderSpec,
    parentId: string,
    bound: FolderBinding | undefined,
  ): DriveFile | undefined => {
    const byBinding = bound ? ourFoldersById.get(bound.folderId) : undefined;
    if (byBinding) return byBinding;
    return (ourFolders.get(spec.slot) ?? [])
      .filter((folder) => inTree(folder.id))
      .sort(
        (a, b) =>
          Number(!a.parents.includes(parentId)) -
            Number(!b.parents.includes(parentId)) ||
          Number(isRetiredFolder(a.parents[0])) -
            Number(isRetiredFolder(b.parents[0])) ||
          byId(a, b),
      )[0];
  };

  /** A slot the platform already has a folder for; false when it has none. */
  const resolveExisting = async (
    spec: DriveFolderSpec,
    parentId: string,
  ): Promise<boolean> => {
    let bound = bindings.get(spec.slot);
    if (bound?.adopted) {
      // Still where it was found? A person may have deleted or moved it:
      // then it is looked for again, or made.
      const there = (await childrenOf(parentId)).some(
        (file) => file.id === bound!.folderId && isFolder(file),
      );
      if (there) {
        folderIds.set(spec.slot, bound.folderId);
        return true;
      }
      boundIds.delete(bound.folderId);
      adoptedParents.delete(bound.folderId);
      bindings.delete(spec.slot);
      if (!dryRun) await store.remove(spec.slot);
      bound = undefined;
    }
    const own = ownFolder(spec, parentId, bound);
    if (!own) {
      if (bound) {
        boundIds.delete(bound.folderId);
        bindings.delete(spec.slot);
        if (!dryRun) await store.remove(spec.slot);
      }
      return false;
    }
    const renamed = own.name !== spec.name;
    const moved = !own.parents.includes(parentId);
    if (renamed) {
      operations.push({
        kind: "folder_rename",
        slot: spec.slot,
        name: spec.name,
      });
    }
    if (moved) {
      operations.push({
        kind: "folder_move",
        slot: spec.slot,
        name: spec.name,
      });
    }
    if (renamed || moved) {
      summary.foldersUpdated += 1;
      if (!dryRun) {
        await guard();
        const canMove = moved && !parentId.startsWith(PENDING);
        await api.updateMetadata(own.id, {
          name: spec.name,
          ...(canMove
            ? { addParents: [parentId], removeParents: own.parents }
            : {}),
        });
        await touch(own.id, spec.slot);
        own.name = spec.name;
        if (canMove) own.parents = [parentId];
      }
    }
    folderIds.set(spec.slot, own.id);
    boundIds.add(own.id);
    await save({
      slot: spec.slot,
      folderId: own.id,
      name: spec.name,
      parentFolderId: parentId,
      adopted: false,
    });
    return true;
  };

  /** One parent's folders, all at once (matchFolders). */
  const ensureGroup = async (
    parent: string,
    specs: DriveFolderSpec[],
  ): Promise<void> => {
    const parentId = folderIds.get(parent);
    if (!parentId) return;
    const open: DriveFolderSpec[] = [];
    for (const spec of specs) {
      if (!(await resolveExisting(spec, parentId))) open.push(spec);
    }
    if (open.length === 0) return;
    // Folders a person made for them, not bound to anything else.
    const candidates = (await childrenOf(parentId)).filter(
      (file) =>
        isFolder(file) &&
        !file.appProperties[PROPERTY_ASSEMBLY] &&
        !boundIds.has(file.id),
    );
    const matches = matchFolders(open, candidates);
    for (const spec of open) {
      const found = matches.get(spec.slot);
      if (found) {
        boundIds.add(found.id);
        adoptedParents.set(found.id, parentId);
        operations.push({
          kind: "folder_adopt",
          slot: spec.slot,
          name: spec.name,
          folderName: found.name,
        });
        folderIds.set(spec.slot, found.id);
        await save({
          slot: spec.slot,
          folderId: found.id,
          name: found.name,
          parentFolderId: parentId,
          adopted: true,
        });
        continue;
      }
      const id = await createFolder(spec.slot, spec.name, parentId);
      // Its files wait with it.
      if (id === null) continue;
      folderIds.set(spec.slot, id);
      boundIds.add(id);
      await save({
        slot: spec.slot,
        folderId: id,
        name: spec.name,
        parentFolderId: parentId,
        adopted: false,
      });
    }
  };

  // Parents before children: the plan lists a parent before its children,
  // so a parent's folders, settled together, come after the parent itself.
  const groups = new Map<string, DriveFolderSpec[]>();
  for (const spec of plan.folders) {
    const group = groups.get(spec.parent) ?? [];
    group.push(spec);
    groups.set(spec.parent, group);
  }
  for (const [parent, specs] of groups) await ensureGroup(parent, specs);

  // Retired folders, one per parent, made when first needed.
  const retiredFolders = new Map<string, Promise<string | null>>();
  const retiredFolder = (parentId: string): Promise<string | null> => {
    const slot = `${RETIRED_SLOT}${parentId}`;
    const known = (ourFolders.get(slot) ?? [])
      .filter((folder) => folder.parents.includes(parentId))
      .sort(byId)[0];
    if (known) return Promise.resolve(known.id);
    let made = retiredFolders.get(slot);
    if (!made) {
      made = createFolder(slot, RETIRED_FOLDER_NAME, parentId);
      retiredFolders.set(slot, made);
    }
    return made;
  };

  // Files ----------------------------------------------------------------------
  const wanted = new Set<string>();
  for (const spec of plan.files) {
    // Wanted even when its folder waits (deferred): never retired meanwhile.
    wanted.add(spec.slot);
    const folderId = folderIds.get(spec.folder);
    if (!folderId) continue;
    summary.files += 1;
    // Two copies of one slot (an upload retried after a lost answer): the
    // one in place stays, whatever order Drive lists them in; the others
    // go with the retired ones below.
    const mark = contentMark(spec.key);
    const copies = [...(ourFiles.get(spec.slot) ?? [])].sort(
      (a, b) =>
        Number(isRetiredFolder(a.parents[0])) -
          Number(isRetiredFolder(b.parents[0])) ||
        Number(!a.parents.includes(folderId)) -
          Number(!b.parents.includes(folderId)) ||
        Number(a.appProperties[PROPERTY_KEY] !== mark) -
          Number(b.appProperties[PROPERTY_KEY] !== mark) ||
        Number(!inTree(a.parents[0])) - Number(!inTree(b.parents[0])) ||
        byId(a, b),
    );
    const [existing, ...extra] = copies;
    if (extra.length > 0) ourFiles.set(spec.slot, [existing!]);
    for (const duplicate of extra) {
      ourFiles.set(`${spec.slot}#${duplicate.id}`, [duplicate]);
    }
    const fileMarks = { ...marks(spec.slot), [PROPERTY_KEY]: mark };

    // A person's file of the same name in the folder stands for the slot,
    // whether or not the platform has a copy elsewhere (a folder bound
    // before, «Retirados»): that copy stays where it is.
    if (!existing || !existing.parents.includes(folderId)) {
      const human = (await childrenOf(folderId)).find(
        (file) =>
          !isFolder(file) &&
          !file.appProperties[PROPERTY_ASSEMBLY] &&
          file.name.trim().toLowerCase() === spec.name.toLowerCase(),
      );
      if (human) {
        operations.push({ kind: "covered", slot: spec.slot, name: spec.name });
        summary.covered += 1;
        // The platform's copy no longer stands for the slot: in a folder in
        // use it is retired below; elsewhere (a folder bound before,
        // «Retirados») it stays where it is.
        if (existing) {
          ourFiles.delete(spec.slot);
          ourFiles.set(`${spec.slot}#${existing.id}`, [existing]);
        }
        continue;
      }
    }

    if (!existing) {
      if (defer("file", spec.slot)) continue;
      const body = await input.readPiece(spec);
      if (!body) {
        operations.push({ kind: "missing", slot: spec.slot, name: spec.name });
        continue;
      }
      operations.push({ kind: "upload", slot: spec.slot, name: spec.name });
      summary.created += 1;
      if (!dryRun) {
        await guard();
        await intend("file", spec.slot);
        let uploaded: DriveFile;
        try {
          uploaded = await api.uploadFile({
            name: spec.name,
            parentId: folderId,
            mimeType: spec.mimeType,
            appProperties: fileMarks,
            body,
          });
        } catch (error) {
          if (!maybeWritten(error)) await settle("file", spec.slot);
          throw error;
        }
        await touch(uploaded.id, spec.slot);
        await settle("file", spec.slot);
      }
      continue;
    }

    if (existing.appProperties[PROPERTY_KEY] !== mark) {
      const body = await input.readPiece(spec);
      if (body) {
        operations.push({ kind: "update", slot: spec.slot, name: spec.name });
        summary.updated += 1;
        if (!dryRun) {
          await guard();
          await api.updateContent(existing.id, {
            mimeType: spec.mimeType,
            body,
            appProperties: fileMarks,
          });
          await touch(existing.id, spec.slot);
        }
      } else {
        operations.push({ kind: "missing", slot: spec.slot, name: spec.name });
      }
    }
    const renamed = existing.name !== spec.name;
    // A folder still to make (a dry run) never holds it: a move too.
    const moved = !existing.parents.includes(folderId);
    if (renamed || moved) {
      operations.push({
        kind: moved ? "move" : "rename",
        slot: spec.slot,
        name: spec.name,
      });
      if (moved) summary.moved += 1;
      else summary.renamed += 1;
      if (!dryRun) {
        await guard();
        await api.updateMetadata(existing.id, {
          name: spec.name,
          ...(moved
            ? { addParents: [folderId], removeParents: existing.parents }
            : {}),
        });
        await touch(existing.id, spec.slot);
      }
    }
  }

  // Retired files ------------------------------------------------------------------
  const used = new Set(folderIds.values());
  // A person's folder whose item left the plan, still where it was found.
  const staleHere = new Map<string, Promise<boolean>>();
  const isStaleAdopted = (folderId: string): Promise<boolean> => {
    const parent = staleAdopted.get(folderId);
    if (!parent || used.has(folderId) || !inTree(folderId)) {
      return Promise.resolve(false);
    }
    let known = staleHere.get(folderId);
    if (!known) {
      known = childrenOf(parent).then((files) =>
        files.some((file) => file.id === folderId && isFolder(file)),
      );
      staleHere.set(folderId, known);
    }
    return known;
  };
  /**
   * A folder no binding knows, holding something of the platform's: a
   * person's folder in the bound tree whose binding is gone (an unbind
   * deletes drive_folders, so the same folder bound again starts without
   * them, and a database restored from before it lost them). Read by id up
   * to a folder known to be in the tree, and then treated as a person's
   * folder whose item left (staleAdopted): never moved, its platform
   * content retired inside it.
   */
  const unknownFolders = new Map<string, Promise<boolean>>();
  const personFolderInTree = (
    folderId: string,
    depth = 0,
  ): Promise<boolean> => {
    if (
      depth >= MAX_DEPTH ||
      folderId === input.sharedDriveId ||
      roots.has(folderId) ||
      used.has(folderId) ||
      ourFoldersById.has(folderId) ||
      adoptedParents.has(folderId) ||
      staleAdopted.has(folderId)
    ) {
      return Promise.resolve(false);
    }
    let known = unknownFolders.get(folderId);
    if (!known) {
      known = (async () => {
        const folder = await api.getFile(folderId);
        const parent = folder?.parents[0];
        if (
          !folder ||
          !parent ||
          folder.trashed ||
          !isFolder(folder) ||
          folder.driveId !== input.sharedDriveId ||
          folder.appProperties[PROPERTY_ASSEMBLY]
        ) {
          return false;
        }
        if (!inTree(parent) && !(await personFolderInTree(parent, depth + 1))) {
          return false;
        }
        staleAdopted.set(folderId, parent);
        return true;
      })();
      unknownFolders.set(folderId, known);
    }
    return known;
  };
  /** A folder whose platform content is retired one by one. */
  const retiresInside = async (folderId: string): Promise<boolean> => {
    if (used.has(folderId) && inTree(folderId)) return true;
    await personFolderInTree(folderId);
    return isStaleAdopted(folderId);
  };
  for (const [slot, files] of ourFiles) {
    const baseSlot = slot.split("#")[0]!;
    if (slot === baseSlot && wanted.has(slot)) continue;
    for (const file of files) {
      const parent = file.parents[0];
      // Only what sits in a folder of the bound tree still in use, or in a
      // person's folder whose item left; a folder the platform made and no
      // longer needs is retired whole below.
      if (!parent || !(await retiresInside(parent))) continue;
      const target = await retiredFolder(parent);
      if (target === null) continue;
      operations.push({ kind: "retire", slot: baseSlot, name: file.name });
      summary.retired += 1;
      if (!dryRun) {
        await guard();
        await api.updateMetadata(file.id, {
          addParents: [target],
          removeParents: file.parents,
        });
        await touch(file.id, baseSlot);
      }
    }
  }

  // Retired folders ------------------------------------------------------------------
  // A folder the platform made that no item uses any more (an item gone, a
  // second copy of one), right under a folder in use: into «Retirados»,
  // under a name that shows no title. What is inside it goes along.
  for (const [slot, folders] of ourFolders) {
    if (slot.startsWith(RETIRED_SLOT)) continue;
    // Planned but not settled this time (its folder, or one above, waits):
    // it stays where it is.
    if (planned.has(slot) && !folderIds.has(slot)) continue;
    for (const folder of folders) {
      if (used.has(folder.id)) continue;
      const parent = folder.parents[0];
      if (!parent || !(await retiresInside(parent))) continue;
      const target = await retiredFolder(parent);
      if (target === null) continue;
      operations.push({
        kind: "folder_retire",
        slot,
        name: RETIRED_ITEM_FOLDER_NAME,
      });
      summary.foldersRetired += 1;
      if (!dryRun) {
        await guard();
        await api.updateMetadata(folder.id, {
          name: RETIRED_ITEM_FOLDER_NAME,
          addParents: [target],
          removeParents: folder.parents,
        });
        await touch(folder.id, slot);
      }
    }
  }

  if (!dryRun) {
    for (const binding of pruned) await store.remove(binding.slot);
    // An intent whose item turned up; the others wait until they are old.
    // «01»/«02» are made by a bind, under a folder that may not be this
    // sync's (bound since, or about to be): theirs only age out.
    const settled = [...uncertain].filter((key) => {
      if (deferredKeys.has(key)) return false;
      const rest = key.slice(DRIVE_INTENT_PREFIX.length);
      const slot = rest.slice(rest.indexOf(":") + 1);
      if (slot === CONVOCATION_FOLDER || slot === DOCUMENTATION_FOLDER) {
        return false;
      }
      return rest.startsWith("folder:")
        ? ourFolders.has(slot)
        : ourFiles.has(slot);
    });
    if (settled.length > 0) await store.forgetItems(settled);
  }

  const deferred = [...deferredKeys].map((key) => {
    const rest = key.slice(DRIVE_INTENT_PREFIX.length);
    return rest.slice(rest.indexOf(":") + 1);
  });
  return { operations, summary, deferred };
}

/**
 * Checks that the folders an assembly is bound to are still there and in
 * the configured shared drive, before anything is written.
 */
export async function assertBoundFolders(
  api: DriveApi,
  sharedDriveId: string,
  folderIds: readonly string[],
): Promise<void> {
  for (const id of folderIds) {
    const folder = await api.getFile(id);
    if (!folder || folder.trashed || !isFolder(folder)) {
      throw new DriveError("folder_missing");
    }
    if (folder.driveId !== sharedDriveId) {
      throw new DriveError("outside_drive");
    }
  }
}
