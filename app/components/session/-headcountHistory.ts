import type {
  HeadcountHistoryDto,
  HeadcountMemberDto,
  HeadcountVersionDto,
  UserRef,
} from "~~/shared/types/api";
import {
  headcountChanges,
  type HeadcountChanges,
  type HeadcountVersionState,
} from "~~/shared/utils/headcount";

/**
 * The pure part of SessionHeadcountHistory: what each correction of a count
 * changed, read from the versions GET .../headcounts/[headcount]/history
 * gives (headcountChanges between each version and the one before).
 */

/** One correction: who made it, when, and what it changed. */
export interface HeadcountCorrection extends HeadcountChanges {
  at: string;
  byName: string | null;
  impersonatedBy: UserRef | null;
  /** The figures before and after, when they differ. */
  figures: {
    from: Pick<HeadcountVersionDto, "present" | "delegated">;
    to: Pick<HeadcountVersionDto, "present" | "delegated">;
  } | null;
}

function versionState(version: HeadcountVersionDto): HeadcountVersionState {
  return {
    entries: version.entries.map((entry) => ({
      memberId: entry.member.id,
      mark: entry.mark,
      delegateMemberId: entry.delegate?.id ?? null,
    })),
    guests: version.guests,
    note: version.note,
  };
}

/** The corrections of a count, newest first. */
export function headcountCorrections(
  history: Pick<HeadcountHistoryDto, "versions">,
): HeadcountCorrection[] {
  const corrections: HeadcountCorrection[] = [];
  for (let index = 1; index < history.versions.length; index += 1) {
    const before = history.versions[index - 1]!;
    const after = history.versions[index]!;
    const sameFigures =
      before.present === after.present && before.delegated === after.delegated;
    corrections.push({
      ...headcountChanges(versionState(before), versionState(after)),
      at: after.from,
      byName: after.byName,
      impersonatedBy: after.impersonatedBy ?? null,
      figures: sameFigures
        ? null
        : {
            from: { present: before.present, delegated: before.delegated },
            to: { present: after.present, delegated: after.delegated },
          },
    });
  }
  return corrections.reverse();
}

/** Every member any version names, by id, to write its acronym. */
export function historyMembers(
  history: Pick<HeadcountHistoryDto, "versions">,
): Map<string, HeadcountMemberDto> {
  const byId = new Map<string, HeadcountMemberDto>();
  for (const version of history.versions) {
    for (const entry of version.entries) {
      byId.set(entry.member.id, entry.member);
      if (entry.delegate) byId.set(entry.delegate.id, entry.delegate);
    }
  }
  return byId;
}
