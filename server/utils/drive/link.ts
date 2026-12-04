/** Links to Drive folders: pure, apart from the service for its tests. */

export function driveFolderUrl(folderId: string): string {
  return `https://drive.google.com/drive/folders/${encodeURIComponent(folderId)}`;
}

const DRIVE_ID_PATTERN = /^[A-Za-z0-9_-]{10,100}$/;

/**
 * The folder id in what a manager pasted: a folder's link (with or without
 * `/u/0/`, `?usp=…`, `open?id=…`) or the bare id. Null when it is neither.
 */
export function parseDriveFolderId(input: string): string | null {
  const value = input.trim();
  if (DRIVE_ID_PATTERN.test(value)) return value;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== "drive.google.com") {
    return null;
  }
  const fromPath = url.pathname.match(/\/folders\/([A-Za-z0-9_-]+)/)?.[1];
  const id = fromPath ?? url.searchParams.get("id");
  return id && DRIVE_ID_PATTERN.test(id) ? id : null;
}
