import type { ComputedRef, Ref } from "vue";
import type {
  AssemblyDto,
  ControlSheetDto,
  LiveStateDto,
} from "~~/shared/types/api";
import {
  rememberProjectedAmendments,
  sheetProjectedAmendmentIds,
} from "./-model";

/**
 * The amendments seen on screen in session that the sheet's last read does
 * not hold yet (HOJ-9): a first projection only sends `live_changed`, which
 * never reads the sheet again (affectsControlSheet), so the rows take them
 * from the live state. Synchronous, so no move of the Mesa is skipped; a
 * read drops only what it holds (rememberProjectedAmendments), and another
 * assembly starts afresh. Returns what the rows read as projected: the last
 * read, then what was seen.
 */
export function useControlSheetProjected(options: {
  assembly: Readonly<Ref<AssemblyDto | null | undefined>>;
  live: Readonly<Ref<LiveStateDto | null>>;
  sheet: Readonly<Ref<ControlSheetDto | null | undefined>>;
}): ComputedRef<ReturnType<typeof sheetProjectedAmendmentIds>> {
  const { assembly, live, sheet } = options;
  const seenProjected = shallowRef<ReadonlySet<string>>(new Set());
  watch(
    () => assembly.value?.id,
    () => {
      seenProjected.value = new Set();
    },
    { flush: "sync" },
  );
  watch(
    [
      live,
      () => sheet.value?.projectedAmendmentIds,
      () => assembly.value?.status,
    ],
    ([state, read, status]) => {
      seenProjected.value = rememberProjectedAmendments(
        seenProjected.value,
        read ?? [],
        state,
        status,
      );
    },
    { immediate: true, flush: "sync" },
  );
  return computed(() =>
    sheetProjectedAmendmentIds(
      sheet.value?.projectedAmendmentIds ?? [],
      seenProjected.value,
      live.value,
      assembly.value?.status,
    ),
  );
}
