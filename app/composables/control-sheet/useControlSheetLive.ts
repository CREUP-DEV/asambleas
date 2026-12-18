import type { Ref } from "vue";
import type { ControlSheetDto, LiveEventDto } from "~~/shared/types/api";
import type { CurrentAssemblyContext } from "~/composables/assembly/useCurrentAssembly";
import { trailingRefresh } from "~/composables/fetch/trailingRefresh";
import {
  affectsControlSheet,
  affectsLiveDebate,
  affectsSheetAmendments,
  affectsSheetPreview,
} from "./-model";
import type { SheetRefreshable } from "./-sheetView";

/**
 * The control sheet's live handler, registered through `registerLive`
 * (holdEarlyLive, taken before the page's first await) with any batch that
 * came while the page loaded: the sheet, the chosen document's amendments,
 * an open preview and the live state read again when a batch may change
 * them, never joining a read already on its way. Returns `refreshSheet`, the
 * same refresh for the reader asking.
 */
export function useControlSheetLive(options: {
  registerLive: (handler: (events: LiveEventDto[]) => void) => () => void;
  liveStream: CurrentAssemblyContext["live"];
  sheet: Readonly<Ref<ControlSheetDto | null | undefined>>;
  sheetFetch: SheetRefreshable;
  liveFetch: SheetRefreshable;
  amendmentsUrl: Readonly<Ref<string | null>>;
  amendmentsFetch: SheetRefreshable;
  selectedDocument: Readonly<Ref<{ id: string } | null>>;
  previewFetchId: Readonly<Ref<string | null>>;
  previewFetch: SheetRefreshable;
  headcounts: { onLive: (events: LiveEventDto[]) => void };
}) {
  const {
    sheetFetch,
    amendmentsUrl,
    amendmentsFetch,
    previewFetchId,
    previewFetch,
  } = options;

  /**
   * A live event: the sheet again. A fetch already on its way may have read
   * before the change the event announces, so it is never joined: one this
   * refresh started is waited for and run once more (trailingRefresh),
   * however many events come meanwhile, and any other (a write's) is
   * replaced (`dedupe: "cancel"`, which cannot starve: the runs follow one
   * another).
   */
  const refreshSheetTrailing = trailingRefresh(() =>
    sheetFetch.refresh({ dedupe: "cancel" }),
  );
  const refreshAmendmentsTrailing = trailingRefresh(() =>
    amendmentsUrl.value
      ? amendmentsFetch.refresh({ dedupe: "cancel" })
      : Promise.resolve(),
  );
  const refreshPreviewTrailing = trailingRefresh(() =>
    previewFetchId.value
      ? previewFetch.refresh({ dedupe: "cancel" })
      : Promise.resolve(),
  );
  /**
   * The sheet again, after `events` (none: a write of the page, or the
   * reader asking): the chosen document's amendments too, the same way, when
   * the events may change them (affectsSheetAmendments: never the speakers,
   * the seating, the sheet's notes nor another document); an open preview
   * reads its document again too (its text, its amendments' answers), only
   * while one is open and when the events may change it (affectsSheetPreview).
   */
  function refreshSheet(events?: readonly LiveEventDto[]): void {
    void refreshSheetTrailing();
    if (
      amendmentsUrl.value &&
      (!events ||
        affectsSheetAmendments(events, options.selectedDocument.value?.id))
    ) {
      void refreshAmendmentsTrailing();
    }
    if (
      previewFetchId.value &&
      (!events || affectsSheetPreview(events, previewFetchId.value))
    ) {
      void refreshPreviewTrailing();
    }
  }

  /** The live state again, the same way as the sheet (never joined). */
  const refreshLiveTrailing = trailingRefresh(() =>
    options.liveFetch.refresh({ dedupe: "cancel" }),
  );

  // With any batch that came while the page loaded (registerLive).
  options.registerLive((events) => {
    options.headcounts.onLive(events);
    if (
      affectsControlSheet(events, options.sheet.value?.can.internal ?? true)
    ) {
      refreshSheet(events);
    }
    // A move of the Mesa came pushed (onLiveState) unless no push covered it.
    if (
      affectsLiveDebate(events) &&
      (events.some((event) => event.type === "poll") ||
        !options.liveStream.statePushed())
    ) {
      void refreshLiveTrailing();
    }
  });

  return { refreshSheet };
}
