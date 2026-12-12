// What the suites on a real database (`*.db.test.ts`) share (ARQ-46). Kept
// out of server/utils so that Nitro never scans it. Each suite keeps its own
// switch (`<NAME>_DB_TEST=1`, read in its header) and its own data; the ones
// that write make and delete their own rows and refuse any database that
// isScratchDatabase does not accept.

/** The database's name in DATABASE_URL, or null when it has none. */
export function databaseName(
  url: string | undefined = process.env.DATABASE_URL,
): string | null {
  if (!url) return null;
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, "")) || null;
  } catch {
    return null;
  }
}

/**
 * Whether a database's name says it is for tests: a whole segment of it is
 * `scratch` or `test` (`drive_scratch`, `creup_test`), never a word that only
 * contains it (`creup_latest`).
 */
export function isScratchDatabase(name: string | null): name is string {
  return name !== null && /(^|[_-])(scratch|test)([_-]|$)/i.test(name);
}
