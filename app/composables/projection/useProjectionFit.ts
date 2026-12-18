import type { Ref } from "vue";
import type { AmendmentDto, LiveTally } from "~~/shared/types/api";
import { AMENDMENT_CHANGE_SELECTOR } from "~/utils/amendmentChange";
import type {
  LiveBlocEntry,
  liveTallyRows,
} from "~/components/live-view/-model";
import type { ProjectionMode } from "./useProjectionOnScreen";

/** Text scales tried, from the full size down; the CSS floor stops it. */
const FIT_MIN = 0.4;
const FIT_STEPS = 7;

/** What an amendment changes, in the order of the text. */
const CHANGE_SELECTOR = `${AMENDMENT_CHANGE_SELECTOR}, .cx-fmt-label`;

function overflows(box: HTMLElement): boolean {
  return box.scrollHeight > box.clientHeight + 1;
}

/** The largest text scale that fits the box, by bisection. */
function fitDiff(box: HTMLElement): void {
  box.style.setProperty("--projection-fit", "1");
  if (!overflows(box)) return;
  let fits = FIT_MIN;
  let tooBig = 1;
  for (let step = 0; step < FIT_STEPS; step++) {
    const middle = (fits + tooBig) / 2;
    box.style.setProperty("--projection-fit", String(middle));
    if (overflows(box)) tooBig = middle;
    else fits = middle;
  }
  box.style.setProperty("--projection-fit", String(fits));
}

/**
 * Scrolls the box to the first change: to the start of its block when the
 * change shows with it, else to the change itself, a line and a half
 * below the top. Format-only changes count (their mark or their note).
 */
function scrollToFirstChange(box: HTMLElement): void {
  if (!overflows(box)) {
    box.scrollTop = 0;
    return;
  }
  const change =
    box.querySelector<HTMLElement>(CHANGE_SELECTOR) ??
    box.querySelector<HTMLElement>("[data-block-id]");
  if (!change) return;
  const block = change.closest<HTMLElement>("[data-block-id]") ?? change;
  const anchor = change.classList.contains("cx-fmt-label") ? block : change;
  const boxTop = box.getBoundingClientRect().top - box.scrollTop;
  const style = getComputedStyle(box);
  const padding = Number.parseFloat(style.paddingTop) || 0;
  const line =
    Number.parseFloat(getComputedStyle(anchor).lineHeight) ||
    Number.parseFloat(getComputedStyle(anchor).fontSize) * 1.5 ||
    0;
  const blockTop = block.getBoundingClientRect().top - boxTop - padding;
  const anchorTop = anchor.getBoundingClientRect().top - boxTop;
  const top =
    anchorTop + line * 2 - blockTop <= box.clientHeight
      ? blockTop
      : anchorTop - line * 1.5;
  box.scrollTo({
    top: Math.max(0, top),
    behavior: motionScrollBehavior(),
  });
}

/**
 * The amendment on the projection, and what else must fit the screen.
 *
 * Nobody scrolls a projector. The diff shows only the blocks the amendment
 * changes, in a box (`diffBox`) that fills what the vote, the message and
 * the speakers leave: its text shrinks until it fits (down to a readable
 * minimum, set in the styles), and whenever the amendment, its text or the
 * room left for it changes, the box scrolls to the first change, so the
 * room always sees what is debated even when it does not fit whole.
 *
 * A bloc's chips (`blocBox`) and a count on screen (`tallyBox`) shrink the
 * same way.
 */
export function useProjectionFit(options: {
  debated: Readonly<Ref<AmendmentDto | null>>;
  /** The blocks the amendment applies to. */
  base: Readonly<Ref<unknown>>;
  blocEntries: Readonly<Ref<LiveBlocEntry[]>>;
  tally: Readonly<Ref<LiveTally | null>>;
  tallyRows: Readonly<Ref<ReturnType<typeof liveTallyRows>>>;
  tallySubject: Readonly<Ref<string | null>>;
  tallyQuestion: Readonly<Ref<string | null>>;
  message: Readonly<Ref<string | null>>;
  mode: Readonly<Ref<ProjectionMode>>;
}) {
  const {
    debated,
    base,
    blocEntries,
    tally,
    tallyRows,
    tallySubject,
    tallyQuestion,
    message,
    mode,
  } = options;

  /** The amendment's diff (template ref). */
  const diffBox = ref<HTMLElement | null>(null);

  let layoutFrame = 0;
  function layoutDiff(): void {
    if (!import.meta.client || layoutFrame) return;
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = 0;
      const box = diffBox.value;
      if (!box) return;
      fitDiff(box);
      scrollToFirstChange(box);
    });
  }

  // The amendment, its text or the base it applies to changed: the DOM is
  // up to date once a post-flush watcher runs.
  watch(
    () => [debated.value?.id, debated.value?.ops, base.value, diffBox.value],
    layoutDiff,
    { flush: "post" },
  );
  // The room left for it changed: a vote, the message or the speakers came
  // or went, or the window was resized.
  useResizeObserver(diffBox, layoutDiff);

  /**
   * A bloc's chips shrink together until every one fits (user's decision of
   * 2026-11-20), as the amendment's text does (fitDiff, same floor).
   */
  const blocBox = ref<HTMLElement | null>(null);
  let blocFrame = 0;
  function layoutBloc(): void {
    if (!import.meta.client || blocFrame) return;
    blocFrame = requestAnimationFrame(() => {
      blocFrame = 0;
      if (blocBox.value) fitDiff(blocBox.value);
    });
  }
  watch(
    () => [
      blocEntries.value.map((entry) => `${entry.id}:${entry.outcome}`).join(),
      blocBox.value,
    ],
    layoutBloc,
    { flush: "post" },
  );
  useResizeObserver(blocBox, layoutBloc);

  /**
   * A count on screen fits it too (E-122): its sizes shrink together
   * (fitDiff on its box, `.projection-tally-*`) down to a floor the back of
   * the room still reads. An election's count takes the screen alone, and
   * the speakers' band leaves while it lasts: nobody speaks during a count.
   */
  const electionCounting = computed(
    () => Boolean(tally.value?.election) && mode.value !== "recess",
  );
  const tallyBox = ref<HTMLElement | null>(null);
  let tallyFrame = 0;
  function layoutTally(): void {
    if (!import.meta.client || tallyFrame) return;
    tallyFrame = requestAnimationFrame(() => {
      tallyFrame = 0;
      if (tallyBox.value) fitDiff(tallyBox.value);
    });
  }
  // What takes room changed (the rows, the names, the question, the message
  // above), not each vote: a count's digits never change its height.
  watch(
    () => [
      tallyRows.value.map((row) => `${row.key}:${row.name ?? ""}`).join(),
      tallySubject.value,
      tallyQuestion.value,
      Boolean(tally.value?.counts),
      message.value,
      tallyBox.value,
    ],
    layoutTally,
    { flush: "post" },
  );
  useResizeObserver(tallyBox, layoutTally);
  // The content font (Raleway or the reader's preference) may land after the
  // first layout and change the height of the text.
  onMounted(() => {
    void window.document.fonts?.ready.then(() => {
      layoutDiff();
      layoutBloc();
      layoutTally();
    });
  });
  onBeforeUnmount(() => {
    if (layoutFrame) cancelAnimationFrame(layoutFrame);
    if (tallyFrame) cancelAnimationFrame(tallyFrame);
  });

  return { diffBox, blocBox, tallyBox, electionCounting };
}
