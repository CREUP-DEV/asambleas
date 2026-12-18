import type { MaybeRefOrGetter } from "vue";
import type {
  HeadcountBody,
  HeadcountDto,
  HeadcountsDto,
  LiveEventDto,
} from "~~/shared/types/api";
import { HEADCOUNT_TAKEN_REASON } from "~~/shared/constants/errorReasons";
import { HEADCOUNTS_FOR_LIVE } from "~~/shared/constants/headcount";
import { errorPayload, useApi } from "../api/useApi";
import { keepLastGoodData } from "../fetch/lastGoodData";
import { headcountMovedOn, isHeadcountEvent } from "./headcountForm";

export interface HeadcountsOptions {
  /** The assembly's API base, e.g. `/api/assemblies/{id}`. */
  baseUrl: MaybeRefOrGetter<string>;
  /** Fetch key of the assembly (its route param). */
  key: MaybeRefOrGetter<string>;
  /** Only those who read headcounts fetch them. */
  enabled: MaybeRefOrGetter<boolean>;
  /** An in-flight tracker (busy keys); the console passes its own. */
  track?: <T>(key: string, run: () => Promise<T>) => Promise<T>;
  /**
   * Reads the room's shape (`?for=live`, HEADCOUNTS_FOR_LIVE): the latest
   * count whole and the earlier ones as figures, without what a new count
   * lists. For a reader that only needs the latest (the control sheet's
   * votes); never for the console, which corrects any count.
   */
  live?: boolean;
}

/**
 * The Mesa's headcounts (GET .../headcounts): the latest one is the base of
 * majorities on the members present, which the vote forms fill in. Every
 * change answers with the whole list; a conflict (another Mesa device
 * corrected the same count) reloads it. Live `headcount` events from other
 * devices reload it too.
 *
 * Busy keys: `headcount-add` while a count is stored, `headcount-{id}`
 * while one is corrected.
 */
export function useHeadcounts(options: HeadcountsOptions) {
  const api = useApi();
  const toast = useToast();
  const { t } = useI18n();
  const track =
    options.track ?? (<T>(_key: string, run: () => Promise<T>) => run());

  const url = computed(() => `${toValue(options.baseUrl)}/headcounts`);

  // Its own key: the two shapes never share a cached copy.
  const fetch = useAsyncData(
    () => `headcounts-${options.live ? "live-" : ""}${toValue(options.key)}`,
    () =>
      toValue(options.enabled)
        ? api.get<HeadcountsDto>(
            url.value,
            options.live ? { for: HEADCOUNTS_FOR_LIVE } : undefined,
          )
        : Promise.resolve(null),
    { server: false, watch: [() => toValue(options.enabled)] },
  );
  const { data, stale, failed } = keepLastGoodData(fetch, {
    resetOn: () => toValue(options.key),
  });

  const latest = computed<HeadcountDto | null>(
    () => data.value?.latest ?? null,
  );
  const loading = computed(
    () =>
      !data.value &&
      (fetch.status.value === "pending" || fetch.status.value === "idle"),
  );
  const unavailable = computed(
    () => !data.value && fetch.status.value === "error",
  );

  function refresh(): Promise<void> {
    return fetch.refresh();
  }

  /**
   * Stores a new count; true once it is on the list. When another count was
   * saved since the form opened (409 `headcount_taken`, CON-8) it reads the
   * list again and answers `"taken"`, with no toast: the form says so in
   * place and keeps what was marked.
   */
  async function add(body: HeadcountBody): Promise<boolean | "taken"> {
    try {
      data.value = await track("headcount-add", () =>
        api.send<HeadcountsDto>(url.value, { body }),
      );
      return true;
    } catch (error) {
      if (errorPayload(error).reason === HEADCOUNT_TAKEN_REASON) {
        await refresh();
        return "taken";
      }
      api.notifyError(error, "session.headcount.errors.save");
      return false;
    }
  }

  /**
   * Corrects a count: true once saved. A conflict reloads the list; when
   * someone else corrected the count first (headcountMovedOn), it says so
   * calmly and answers `"conflict"` once the list is fresh, so the form can
   * take the new copy as its start (HeadcountPanel puts its changes over
   * it) instead of sending the old token again and again. Any other 409
   * (the session is not open) is reported as an error and answers false.
   */
  async function correct(
    headcount: HeadcountDto,
    body: Omit<HeadcountBody, "expectedLatestId">,
  ): Promise<boolean | "conflict"> {
    try {
      data.value = await track(`headcount-${headcount.id}`, () =>
        api.send<HeadcountsDto>(
          `${url.value}/${encodeURIComponent(headcount.id)}`,
          { method: "PUT", body: { ...body, updatedAt: headcount.updatedAt } },
        ),
      );
      return true;
    } catch (error) {
      if (api.isConflict(error)) {
        await refresh();
        // A 409 on a count nobody else has saved since (the session is not
        // open, say) is reported as the error it is, not as a correction.
        if (headcountMovedOn(data.value?.headcounts, headcount)) {
          toast.add({
            id: "session-headcount-changed",
            title: t("session.headcount.changedElsewhere"),
            color: "info",
            icon: "i-lucide-refresh-ccw",
          });
          return "conflict";
        }
        api.notifyError(error, "session.headcount.errors.save");
      } else {
        api.notifyError(error, "session.headcount.errors.save");
      }
      return false;
    }
  }

  function onLive(events: LiveEventDto[]): void {
    if (events.some(isHeadcountEvent)) void refresh();
  }

  return {
    data,
    latest,
    loading,
    unavailable,
    stale,
    failed,
    /** The read's status, for useRetryFailed. */
    status: fetch.status,
    refresh,
    add,
    correct,
    onLive,
  };
}

export type HeadcountsState = ReturnType<typeof useHeadcounts>;
