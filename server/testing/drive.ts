// A shared drive in memory and an assembly's package source, shared by the
// copy's tests: the unit tests of the sync (server/utils/drive/drive.test.ts)
// and the run against a real database (server/utils/drive/drive.db.test.ts).
// Kept out of server/utils so that Nitro never scans it.
import {
  DRIVE_FOLDER_MIME,
  DriveError,
  type DriveApi,
  type DriveFile,
  type DriveUpload,
} from "../utils/drive/client";
import { PDF_MIME } from "../utils/drive/plan";
import { PROPERTY_SLOT } from "../utils/drive/sync";
import type {
  PackageAmendment,
  PackageDocument,
  PackageSource,
} from "../utils/export/package/plan";

// Package source -----------------------------------------------------------------

export function amendment(
  overrides: Partial<PackageAmendment> = {},
): PackageAmendment {
  return {
    id: "am1",
    number: 1,
    code: "UGR1",
    kind: "partial",
    status: "submitted",
    approvalMethod: null,
    updatedAt: new Date("2026-11-10T10:00:00Z"),
    authors: ["UGR"],
    authorIds: ["m-ugr"],
    sourceCodes: [],
    transactedInto: [],
    ...overrides,
  };
}

export function document(
  overrides: Partial<PackageDocument> = {},
): PackageDocument {
  return {
    id: "doc1",
    agendaItemId: "item-1-1",
    title: "Resolución sobre becas",
    reference: "RES 4",
    kind: "resolution",
    format: "structured",
    amendable: true,
    proponent: "UGR",
    finalVote: null,
    baseVersionId: "v-base",
    consolidatedVersionId: null,
    fileUrl: null,
    storedFile: null,
    amendments: [amendment()],
    ...overrides,
  };
}

export function source(overrides: Partial<PackageSource> = {}): PackageSource {
  return {
    assembly: {
      id: "assembly1",
      label: "80.ª AGO",
      number: 80,
      type: "AGO",
      startDate: new Date("2026-11-18T09:00:00Z"),
      endDate: new Date("2026-11-22T14:00:00Z"),
      location: "Universidad de León",
      agendaFinal: true,
      convocationIntro: null,
      convocationFileUrl: null,
      convocationStoredFile: null,
      milestones: [],
    },
    items: [
      {
        id: "item-1",
        parentId: null,
        numbering: "1",
        title: "Aprobación de Resoluciones",
        depth: 0,
        automaticFor: null,
        documents: [],
      },
      {
        id: "item-1-1",
        parentId: "item-1",
        numbering: "1.1",
        title: "Resolución sobre becas",
        depth: 1,
        automaticFor: "doc1",
        documents: [{ title: "Resolución sobre becas", reference: "RES 4" }],
      },
      {
        id: "item-2",
        parentId: null,
        numbering: "2",
        title: "Ruegos y preguntas",
        depth: 0,
        automaticFor: null,
        documents: [],
      },
    ],
    documents: [document()],
    ...overrides,
  };
}

// Drive ---------------------------------------------------------------------------

/** The shared drive the copy writes into, in these tests. */
export const DRIVE = "shared-drive";

/** Drive refuses an appProperty whose key and value pass 124 bytes. */
function checkMarks(marks: Record<string, string> | undefined) {
  for (const [key, value] of Object.entries(marks ?? {})) {
    if (Buffer.byteLength(key + value, "utf8") > 124) {
      throw new DriveError("invalid", 400);
    }
  }
}

/** A shared drive in memory, with the calls made to it. */
export class FakeDrive implements DriveApi {
  files = new Map<string, DriveFile>();
  contents = new Map<string, string>();
  calls: string[] = [];
  /** Lists newest first, as Drive may: no order is promised. */
  reversed = false;
  /** The next folder is made but its answer lost (a 503 after the commit). */
  loseNextFolderAnswer = false;
  /** The next upload is made but its answer lost. */
  loseNextUploadAnswer = false;
  /** The upload of this slot is made but its answer lost. */
  loseUploadOfSlot: string | null = null;
  /** The next folder is refused (a 403: certainly not made). */
  refuseNextFolder = false;
  /** The next upload is refused. */
  refuseNextUpload = false;
  /**
   * Search as Drive's index had it when frozen: listings answer that, while
   * a read by id answers what is there now.
   */
  private indexed: Map<string, DriveFile> | null = null;
  private next = 1;

  /**
   * `idPrefix` starts every id it makes, for drives that must not share
   * ids (the database test binds each scenario's folders, and a folder
   * serves one assembly only).
   */
  constructor(private readonly idPrefix = "f") {}

  private ordered(files: DriveFile[]) {
    return this.reversed ? files.reverse() : files;
  }

  /** From now on search lags: it shows the drive as it is at this moment. */
  freezeSearch() {
    this.indexed = new Map(
      [...this.files].map(([id, file]) => [
        id,
        {
          ...file,
          parents: [...file.parents],
          appProperties: { ...file.appProperties },
        },
      ]),
    );
  }

  /** Search catches up. */
  thawSearch() {
    this.indexed = null;
  }

  private searchable(): DriveFile[] {
    return [...(this.indexed ?? this.files).values()].map((file) => ({
      ...file,
      parents: [...file.parents],
      appProperties: { ...file.appProperties },
    }));
  }

  add(file: Partial<DriveFile> & { name: string; parents: string[] }) {
    const id =
      file.id ??
      `${this.idPrefix}${String(this.next++).padStart(33 - this.idPrefix.length, "0")}`;
    const full: DriveFile = {
      id,
      mimeType: PDF_MIME,
      trashed: false,
      driveId: DRIVE,
      appProperties: {},
      ...file,
    };
    this.files.set(id, full);
    return full;
  }

  folder(
    name: string,
    parent: string,
    appProperties: Record<string, string> = {},
  ) {
    return this.add({
      name,
      parents: [parent],
      mimeType: DRIVE_FOLDER_MIME,
      appProperties,
    });
  }

  async getFile(fileId: string) {
    this.calls.push(`get:${fileId}`);
    const file = this.files.get(fileId);
    return file
      ? {
          ...file,
          parents: [...file.parents],
          appProperties: { ...file.appProperties },
        }
      : null;
  }

  async listChildren(folderId: string) {
    this.calls.push(`list:${folderId}`);
    return this.ordered(
      this.searchable().filter(
        (file) => !file.trashed && file.parents.includes(folderId),
      ),
    );
  }

  async listByAppProperty(key: string, value: string) {
    return this.ordered(
      this.searchable().filter(
        (file) => !file.trashed && file.appProperties[key] === value,
      ),
    );
  }

  async createFolder(input: {
    name: string;
    parentId: string;
    appProperties: Record<string, string>;
  }) {
    this.calls.push(`mkdir:${input.name}`);
    checkMarks(input.appProperties);
    if (this.refuseNextFolder) {
      this.refuseNextFolder = false;
      throw new DriveError("forbidden", 403);
    }
    const made = this.folder(input.name, input.parentId, input.appProperties);
    if (this.loseNextFolderAnswer) {
      this.loseNextFolderAnswer = false;
      throw new DriveError("unavailable", 503);
    }
    return made;
  }

  async uploadFile(input: DriveUpload) {
    this.calls.push(`upload:${input.name}`);
    checkMarks(input.appProperties);
    if (this.refuseNextUpload) {
      this.refuseNextUpload = false;
      throw new DriveError("forbidden", 403);
    }
    const file = this.add({
      name: input.name,
      parents: [input.parentId],
      mimeType: input.mimeType,
      appProperties: input.appProperties,
    });
    this.contents.set(file.id, input.body.toString());
    if (
      this.loseNextUploadAnswer ||
      input.appProperties[PROPERTY_SLOT] === this.loseUploadOfSlot
    ) {
      this.loseNextUploadAnswer = false;
      this.loseUploadOfSlot = null;
      throw new DriveError("unavailable", 503);
    }
    return file;
  }

  async updateContent(
    fileId: string,
    input: {
      mimeType: string;
      body: Buffer;
      appProperties: Record<string, string>;
    },
  ) {
    const file = this.files.get(fileId)!;
    this.calls.push(`update:${file.name}`);
    checkMarks(input.appProperties);
    file.appProperties = { ...file.appProperties, ...input.appProperties };
    this.contents.set(fileId, input.body.toString());
    return file;
  }

  async updateMetadata(
    fileId: string,
    input: { name?: string; addParents?: string[]; removeParents?: string[] },
  ) {
    const file = this.files.get(fileId)!;
    this.calls.push(`meta:${file.name}->${input.name ?? file.name}`);
    if (input.name !== undefined) file.name = input.name;
    if (input.addParents || input.removeParents) {
      file.parents = [
        ...file.parents.filter((p) => !input.removeParents?.includes(p)),
        ...(input.addParents ?? []),
      ];
    }
    return file;
  }

  async getSharedDrive(driveId: string) {
    return driveId === DRIVE ? { id: DRIVE, name: "Asamblea General" } : null;
  }

  /** The tree under a folder, as names, for assertions. */
  tree(folderId: string, indent = ""): string[] {
    return [...this.files.values()]
      .filter((file) => !file.trashed && file.parents.includes(folderId))
      .sort((a, b) => a.name.localeCompare(b.name))
      .flatMap((file) =>
        file.mimeType === DRIVE_FOLDER_MIME
          ? [`${indent}${file.name}/`, ...this.tree(file.id, `${indent}  `)]
          : [`${indent}${file.name}`],
      );
  }
}
