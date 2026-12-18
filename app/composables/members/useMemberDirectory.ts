import { useMembers } from "./useMembers";

/**
 * Every member the account may read (GET /api/members?all=1, with the
 * offices collapsed into the generic "CEA" for whoever may not see them),
 * by id, for the cards an acronym opens on hover (CommonMemberCard): a
 * council's university, who holds a CEA office. The `all` list of
 * `useMembers`, under its shared key (ARQ-23): read the first time a card,
 * or a council's badge that can be pointed at, focused or named
 * (CommonMemberBadge on mount), asks for it, unless another reader of the
 * page (the control sheet, the activity filters) already has it.
 */
export function useMemberDirectory() {
  const { data, status, load } = useMembers("all", { immediate: false });

  const byId = computed(
    () => new Map((data.value ?? []).map((member) => [member.id, member])),
  );
  /**
   * Still to be read and not failed: what a council's university waits for
   * (LiveViewSpeakerName holds a placeholder meanwhile, E-073). A list read
   * before (the last good one) is shown while it is read again.
   */
  const waiting = computed(
    () =>
      (status.value === "idle" || status.value === "pending") &&
      !data.value?.length,
  );

  return { byId, waiting, load };
}
