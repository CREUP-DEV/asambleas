import type { MemberDto } from "~~/shared/types/api";
import {
  MEMBERS_KEYS,
  membersKey,
  readMembers,
  type MembersVariant,
} from "./-members";

export interface UseMembersOptions {
  /**
   * False: nothing is read until `load()` (a dialog that opens, a card
   * pointed at). Otherwise the list is read now, unless another reader
   * already holds it.
   */
  immediate?: boolean;
}

/**
 * A list of members (`MEMBERS_QUERIES`) under its one cache key,
 * `membersKey(variant)` (ARQ-23): every reader of the list shares it, so
 * one read serves the page. Client only. `load()` reads it unless it is
 * already there, and joins a read on its way; awaiting the composable
 * waits for that first load (an admin page that renders with it).
 *
 * The list lives while a component holds it (Nuxt drops the entry when the
 * last one unmounts) and the next holder reads it again, showing the last
 * good list meanwhile (and after a failed read) rather than an empty one.
 * A change to the members refreshes every list with `refreshMembers()`.
 */
export function useMembers(
  variant: MembersVariant,
  options: UseMembersOptions = {},
) {
  const api = useApi();
  const key = membersKey(variant);
  const lastGood = useState<MemberDto[] | null>(`${key}:last`, () => null);
  const read = useAsyncData(
    key,
    async (_app, { signal }) => {
      const list = await readMembers(api, variant, { signal });
      lastGood.value = list;
      return list;
    },
    {
      server: false,
      lazy: true,
      immediate: false,
      default: () => lastGood.value ?? [],
    },
  );

  /** Reads the list unless it is there; joins a read already on its way. */
  function load(): Promise<void> {
    if (read.status.value === "success") return Promise.resolve();
    return read.execute({ dedupe: "defer" });
  }

  /** Reads it again, never joining a read that left before a change. */
  function refresh(): Promise<void> {
    return read.refresh({ dedupe: "cancel" });
  }

  const members = {
    data: read.data,
    status: read.status,
    error: read.error,
    load,
    refresh,
  };
  const loaded =
    options.immediate === false
      ? Promise.resolve(members)
      : load().then(() => members);
  return Object.assign(loaded, members);
}

/**
 * After a change to the members (the admin's «Miembros»): every list a
 * component holds reads again (`dedupe: "cancel"`, Nuxt's default for
 * `refreshNuxtData`); a list nobody holds is read by its next holder.
 */
export function refreshMembers(): Promise<void> {
  return refreshNuxtData([...MEMBERS_KEYS]);
}
