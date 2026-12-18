import type { AssemblyType } from "~~/shared/constants/assemblyTypes";
import type { AssemblyListDto, AssemblySummaryDto } from "~~/shared/types/api";

/**
 * Where «Copiar de otra asamblea» (UXS-16) takes the agenda from: the rule
 * that proposes the source, shared by the agenda's copy dialog
 * (`AgendaCopyModal`) and the creation dialog (`AssemblyCreateModal`), and
 * the list both choose from.
 */

/** GET /api/assemblies pages by 20: a few pages reach years back. */
export const COPY_SOURCE_MAX_PAGES = 5;

/** The assembly the agenda goes to: the one open, or the one being made. */
export interface CopyTarget {
  /** Null while it is being created. */
  id: string | null;
  type: AssemblyType;
  /** Null while the dates are not filled in. */
  startDate: string | null;
}

/**
 * The latest assembly of the same type before this one: an AGO repeats the
 * previous AGO's skeleton. Else (no earlier one, or no date yet) the latest
 * of the same type; else none.
 */
export function proposedCopySource(
  list: readonly AssemblySummaryDto[],
  target: CopyTarget,
): string | undefined {
  const sameType = list
    .filter((entry) => entry.id !== target.id && entry.type === target.type)
    .sort((a, b) => Date.parse(b.startDate) - Date.parse(a.startDate));
  const start = target.startDate ? Date.parse(target.startDate) : Number.NaN;
  return (
    (Number.isNaN(start)
      ? undefined
      : sameType.find((entry) => Date.parse(entry.startDate) < start)) ??
    sameType[0]
  )?.id;
}

/**
 * The assemblies the reader sees, page after page up to
 * COPY_SOURCE_MAX_PAGES: what the source is chosen from.
 */
export async function loadCopySources(
  getPage: (page: number) => Promise<AssemblyListDto>,
): Promise<AssemblySummaryDto[]> {
  const list: AssemblySummaryDto[] = [];
  for (let page = 1; page <= COPY_SOURCE_MAX_PAGES; page += 1) {
    const result = await getPage(page);
    list.push(...result.items);
    if (result.items.length === 0 || page * result.pageSize >= result.total) {
      break;
    }
  }
  return list;
}
