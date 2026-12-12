import type { MemberDto } from "~~/shared/types/api";

/**
 * Every member the account may read (GET /api/members?all=1, with the
 * offices collapsed into the generic "CEA" for whoever may not see them),
 * by id, for the cards an acronym opens on hover (CommonMemberCard): a
 * council's university and acronym, who holds a CEA office. Fetched once
 * per page load, the first time a card, or a council's badge that can be
 * pointed at, focused or named (CommonMemberBadge on mount), asks for it.
 */
export function useMemberDirectory() {
  const api = useApi();
  const members = useState<MemberDto[] | null>("member-directory", () => null);
  const loading = useState<boolean>("member-directory-loading", () => false);
  const failed = useState<boolean>("member-directory-failed", () => false);

  const byId = computed(
    () => new Map((members.value ?? []).map((member) => [member.id, member])),
  );
  /**
   * Still to be read and not failed: what a council's university waits for
   * (LiveViewSpeakerName holds a placeholder meanwhile, E-073).
   */
  const waiting = computed(() => members.value === null && !failed.value);

  async function load(): Promise<void> {
    if (members.value || loading.value) return;
    loading.value = true;
    failed.value = false;
    try {
      members.value = await api.get<MemberDto[]>("/api/members", { all: 1 });
    } catch {
      // The card shows what the acronym carries; the next card tries again.
      failed.value = true;
    } finally {
      loading.value = false;
    }
  }

  return { byId, waiting, load };
}
