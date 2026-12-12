<script setup lang="ts">
import type { HeadcountDto, HeadcountExpectedDto } from "~~/shared/types/api";
import { quorumRequired, tallyHeadcount } from "~~/shared/utils/headcount";
import { HEADCOUNT_NOTE_MAX_LENGTH } from "~~/shared/constants/headcount";
import { majorityThreshold } from "~~/shared/utils/votes";
import {
  delegateOptions,
  delegationsReceived,
  guestFormFrom,
  guestIdsOf,
  headcountEntriesOf,
  headcountFormFrom,
  headcountFormGuests,
  headcountFormMembers,
  rebaseHeadcountForm,
  setHeadcountDelegate,
  setHeadcountPresent,
  type FormGuest,
  type FormMember,
  type GuestForm,
  type HeadcountDraft,
  type HeadcountForm,
  type HeadcountFormState,
} from "~/composables/session/headcountForm";
import { useApi } from "~/composables/api/useApi";
import { intlLocale } from "~/utils/format";
import { useSessionConsoleContext } from "~/composables/session/useSessionConsole";

/**
 * Headcounts of the members with a vote (the active asociados): the Mesa
 * takes one at the start of each day, after a break or whenever it decides.
 * The latest one is the base of majorities on the members present, and it
 * says whether there is quorum under the threshold of the assembly type
 * (the call a session opens in). The sectorials and the guests (accounts
 * with the role Invitado) in the room are written down too, for the
 * record: they never vote, delegate nor count.
 *
 * The form is built for speed and follows the roll call (asociados,
 * sectorials, guests): a wide dialog lays everyone out as a grid of tiles
 * (SessionMemberTile: avatar, acronym, a council's university or any other
 * member's name), so the Mesa sees the whole room at once and clicks who
 * came and who left; a new count starts from the previous one. A
 * delegation, less frequent, is a quiet searchable menu under the tile of
 * a member that is not in the room; it counts only while its receiver is
 * in the room, and stays on the form otherwise. Whoever has somebody
 * registered for the assembly in the Intranet carries the mark «Inscrito»
 * (GET .../headcounts/expected, read each time the form opens), so the
 * Mesa sees who is expected in the room (user's decision of 2026-11-18).
 * Until it is saved, the form is kept as a
 * draft on this device, so closing it by mistake (or reloading) loses
 * nothing.
 */
const session = useSessionConsoleContext();
const headcounts = session.headcounts;
const { t, locale } = useI18n();

const dto = computed(() => headcounts.data.value);
const latest = computed(() => headcounts.latest.value);
const earlier = computed(() => (dto.value?.headcounts ?? []).slice(1));
const rules = computed(() => dto.value?.quorum ?? null);
/** Counts are taken, and corrected, only while the session is open. */
const writable = computed(() => session.inSession.value);

const now = useAppNow();

/**
 * When a count was taken: "18:45" today, "ayer, 18:45" or "16 nov 2026,
 * 18:45" before (Europe/Madrid), since a session may last several days and
 * the votes take the latest count whatever its day.
 */
function moment(headcount: HeadcountDto) {
  return formatMoment(headcount.takenAt, {
    locale: locale.value,
    now: now.value,
  });
}

function when(headcount: HeadcountDto): string {
  return moment(headcount).text;
}

/** "Quórum: 23 · Recuento de las 18:45", or with its day. */
function requiredLine(headcount: HeadcountDto): string {
  const { text, today } = moment(headcount);
  return today
    ? t("session.headcount.required", {
        required: headcount.required,
        time: text,
      })
    : t("session.headcount.requiredDay", {
        required: headcount.required,
        moment: text,
      });
}

/**
 * The votes each majority needs on the latest count (user's decision of
 * 2026-11-19), when majorities are counted on the members present; on the
 * valid votes they depend on each vote, so none is given.
 */
const majorities = computed(() => {
  const count = latest.value;
  if (!count || session.settings.value.denominator !== "present") return null;
  return t("session.headcount.majorities", {
    absolute: majorityThreshold("absolute", count.present),
    twoThirds: majorityThreshold("two_thirds", count.present),
  });
});

/**
 * "Corregido a las 11:02", or with its day: the Mesa's discreet mark of a
 * count a correction changed (the live view and the projection never show
 * it); «Ver cambios» next to it opens SessionHeadcountHistory.
 */
function correctedLine(headcount: HeadcountDto): string | null {
  if (!headcount.correctedAt) return null;
  const { text, today } = formatMoment(headcount.correctedAt, {
    locale: locale.value,
    now: now.value,
  });
  return today
    ? t("session.headcount.history.corrected", { time: text })
    : t("session.headcount.history.correctedDay", { moment: text });
}

/**
 * The accessible name of a count's «Ver cambios»: the visible label (so a
 * voice command by it still works) and the dialog's title («Cambios del
 * recuento de las 10:30»), so a screen reader tells the buttons of several
 * corrected counts apart; the visible label stays short.
 */
function historyLabel(headcount: HeadcountDto): string {
  const { text, today } = moment(headcount);
  const title = today
    ? t("session.headcount.history.title", { time: text })
    : t("session.headcount.history.titleDay", { moment: text });
  return `${t("session.headcount.history.open")} · ${title}`;
}

const historyApiBase = computed(() =>
  session.assembly.value
    ? `/api/assemblies/${encodeURIComponent(session.assembly.value.id)}`
    : "",
);
/** The count whose changes are shown, by id: it follows the live list. */
const historyId = ref<string | null>(null);
const historyOpen = ref(false);
const historyCount = computed(
  () =>
    (dto.value?.headcounts ?? []).find(
      (headcount) => headcount.id === historyId.value,
    ) ?? null,
);
function openHistory(headcount: HeadcountDto): void {
  historyId.value = headcount.id;
  historyOpen.value = true;
}

/** The title of the form that corrects a count. */
function correctTitle(headcount: HeadcountDto): string {
  const { text, today } = moment(headcount);
  return today
    ? t("session.headcount.correctTitle", { time: text })
    : t("session.headcount.correctTitleDay", { moment: text });
}

function figures(headcount: {
  present: number;
  eligible: number;
  delegated: number;
}): string {
  return t(
    "session.headcount.figures",
    {
      present: headcount.present,
      eligible: headcount.eligible,
      delegated: headcount.delegated,
    },
    headcount.delegated,
  );
}

// Draft (this device only) ---------------------------------------------------

const draftKey = computed(() =>
  session.assembly.value
    ? `session-headcount-draft-${session.assembly.value.id}`
    : null,
);
/** The draft on this device, read when the panel mounts and on each change. */
const draft = ref<HeadcountDraft | null>(null);

function readDraft(): HeadcountDraft | null {
  if (!import.meta.client || !draftKey.value) return null;
  try {
    const raw = localStorage.getItem(draftKey.value);
    return raw ? (JSON.parse(raw) as HeadcountDraft) : null;
  } catch {
    return null;
  }
}

function writeDraft(value: HeadcountDraft | null): void {
  draft.value = value;
  if (!import.meta.client || !draftKey.value) return;
  try {
    if (value) localStorage.setItem(draftKey.value, JSON.stringify(value));
    else localStorage.removeItem(draftKey.value);
  } catch {
    // Storage blocked: the draft lives only while the page stays open.
  }
}

onMounted(() => {
  draft.value = readDraft();
});
watch(draftKey, () => {
  draft.value = readDraft();
});

/** A draft of a new count, or of a correction of the latest one. */
const draftOfNew = computed(() => draft.value?.targetId === null);
const draftOfLatest = computed(
  () =>
    draft.value !== null &&
    draft.value.targetId !== null &&
    draft.value.targetId === latest.value?.id,
);

// The form ---------------------------------------------------------------------

// Kept in the console so anyDialogOpen pauses the page shortcuts while the
// form is open.
const open = computed({
  get: () => session.headcountDialog.open,
  set: (value: boolean) => {
    session.headcountDialog.open = value;
  },
});
// The panel moves between the wide and the narrow layout: the form the
// other copy would open has no state (the draft is kept and offered again).
onBeforeUnmount(() => {
  session.headcountDialog.open = false;
});
/** The count being corrected; null for a new one. */
const editing = ref<HeadcountDto | null>(null);

// Who is expected: registered in the Intranet ---------------------------------

const api = useApi();
const expected = ref<HeadcountExpectedDto | null>(null);
const expectedMembers = computed(() => new Set(expected.value?.memberIds));
const expectedGuests = computed(() => new Set(expected.value?.guestIds));

/** Asked again each time the form opens; the server keeps it a minute. */
async function loadExpected(): Promise<void> {
  const id = session.assembly.value?.id;
  if (!id) return;
  try {
    expected.value = await api.get<HeadcountExpectedDto>(
      `/api/assemblies/${encodeURIComponent(id)}/headcounts/expected`,
    );
  } catch {
    expected.value = null;
  }
}
watch(open, (isOpen) => {
  if (isOpen) void loadExpected();
});

/**
 * Only the members and guests with somebody registered (user's decision of
 * 2026-11-19), offered while the Intranet said who is: «Marcar presentes»
 * then marks only the registered asociados.
 */
const onlyExpected = ref(false);
const canFilterExpected = computed(
  () =>
    expected.value?.status === "ok" &&
    expected.value.memberIds.length + expected.value.guestIds.length > 0,
);
const filteringExpected = computed(
  () => onlyExpected.value && canFilterExpected.value,
);

/** One quiet line on what the marks say, or why there are none. */
const expectedLine = computed(() => {
  const value = expected.value;
  if (!value) return null;
  if (value.status === "ok") {
    const count = value.memberIds.length + value.guestIds.length;
    return t("session.headcount.expectedLine", { count }, count);
  }
  if (value.status === "not_found") {
    return t("session.headcount.expectedNotLinked");
  }
  if (value.status === "failed") return t("session.headcount.expectedFailed");
  return null;
});
const form = ref<HeadcountForm>({});
const guestForm = ref<GuestForm>({});
const note = ref("");
const filter = ref("");
/** The form came back from a draft (the Mesa may start over). */
const restored = ref(false);
/** The form as it starts, without a draft: no draft is kept while equal. */
const baseline = ref<string | null>(null);
/**
 * The count as the form started from it (the one being corrected, or the
 * latest for a new one): what this device changed is the difference, which
 * goes over someone else's correction saved meanwhile (rebaseHeadcountForm).
 */
const opening = ref<HeadcountFormState | null>(null);
/**
 * Someone else corrected the count while this device had changes in it
 * (on saving, a conflict; on restoring a draft, a newer copy): the form
 * holds their correction with this device's changes over it, and the
 * members and guests both changed, by name (empty when none).
 */
const rebased = ref<string[] | null>(null);

/** The line that names who both changed, in the form's language. */
const rebasedClashes = computed(() =>
  rebased.value && rebased.value.length > 0
    ? t("session.headcount.rebasedClashes", {
        members: new Intl.ListFormat(intlLocale(locale.value), {
          type: "conjunction",
        }).format(rebased.value),
      })
    : undefined,
);

function snapshot(): string {
  return JSON.stringify(current());
}

function current(): HeadcountFormState {
  return { form: form.value, guests: guestForm.value, note: note.value };
}

/** The form a count gives, before anyone changes it. */
function formOf(target: HeadcountDto | null): HeadcountFormState {
  const from = target ?? latest.value;
  return {
    form: headcountFormFrom(formMembers.value, from),
    guests: guestFormFrom(formGuests.value, from),
    note: target?.note ?? "",
  };
}

/** Members (by acronym) and guests (by name) of the form, for one line. */
function namesOf(ids: readonly string[]): string[] {
  return ids.map(
    (id) =>
      acronym(id) ||
      formGuests.value.find((guest) => guest.userId === id)?.name ||
      id,
  );
}

/**
 * Puts this device's changes (`mine`, made over `base`) over `target` as
 * it stands now, which becomes the count being corrected and the form's
 * new start, and says so in the form.
 */
function rebaseOnto(
  target: HeadcountDto,
  base: HeadcountFormState,
  mine: HeadcountFormState,
): void {
  editing.value = target;
  const theirs = formOf(target);
  const merged = rebaseHeadcountForm(base, mine, theirs);
  form.value = merged.form;
  guestForm.value = merged.guests;
  note.value = merged.note;
  opening.value = theirs;
  baseline.value = JSON.stringify(theirs);
  rebased.value = namesOf(merged.clashes);
}

const formMembers = computed<FormMember[]>(() =>
  headcountFormMembers(dto.value?.members ?? [], editing.value),
);
/** The members with a vote, in the order of the form. */
const voterOrder = computed(() =>
  formMembers.value
    .filter((member) => member.voting)
    .map((member) => member.id),
);
const voters = computed(() => new Set(voterOrder.value));
const attendees = computed(
  () =>
    new Set(
      formMembers.value
        .filter((member) => !member.voting)
        .map((member) => member.id),
    ),
);
const byId = computed(
  () => new Map(formMembers.value.map((member) => [member.id, member])),
);
const formGuests = computed<FormGuest[]>(() =>
  headcountFormGuests(dto.value?.guests ?? [], editing.value),
);

function freshForm(target: HeadcountDto | null): void {
  const start = formOf(target);
  form.value = start.form;
  guestForm.value = start.guests;
  note.value = start.note;
  opening.value = start;
  restored.value = false;
  rebased.value = null;
  baseline.value = snapshot();
}

/**
 * The latest count when the form for a new one opened (CON-8): null for
 * none; undefined for a correction, or while the list was not read (then
 * nothing is checked). Sent as `expectedLatestId`: another count saved
 * since, heard live or refused by the server, shows one notice and keeps
 * «Guardar» off; «Guardar este también» takes it as seen and saves.
 */
const seenLatestId = ref<string | null | undefined>(undefined);
/** The server refused the new count: another was saved meanwhile. */
const serverTaken = ref(false);
const takenMeanwhile = computed(
  () =>
    !editing.value &&
    seenLatestId.value !== undefined &&
    (serverTaken.value || (latest.value?.id ?? null) !== seenLatestId.value),
);
/** The list is read again before «Guardar este también» saves. */
const checkingTaken = ref(false);
/**
 * «Guardar este también»: the Mesa has seen the other count and stores this
 * one too. Refused, and the list read after the refusal does not show the
 * other count (that read failed), it is read again first; if it still does
 * not, saving sends the same id and the server refuses again, so the form
 * is never stuck.
 */
async function acknowledgeTaken(): Promise<void> {
  if (checkingTaken.value || saving.value) return;
  if (serverTaken.value && (latest.value?.id ?? null) === seenLatestId.value) {
    checkingTaken.value = true;
    try {
      await headcounts.refresh();
    } finally {
      checkingTaken.value = false;
    }
  }
  seenLatestId.value = latest.value?.id ?? null;
  serverTaken.value = false;
  await save();
}

function start(target: HeadcountDto | null): void {
  editing.value = target;
  filter.value = "";
  onlyExpected.value = false;
  seenLatestId.value =
    target === null && dto.value ? (latest.value?.id ?? null) : undefined;
  serverTaken.value = false;
  freshForm(target);
  const saved = readDraft();
  if (saved && saved.targetId === (target?.id ?? null)) {
    // Members that left the roster drop out; new ones start out of the room.
    // Only a member with a vote delegates, and only to another one.
    const base = headcountFormFrom(formMembers.value, null);
    for (const id of Object.keys(base)) {
      const row = saved.form[id];
      if (row) {
        base[id] = {
          present: row.present,
          delegateId:
            row.delegateId &&
            voters.value.has(id) &&
            voters.value.has(row.delegateId)
              ? row.delegateId
              : null,
        };
      }
    }
    form.value = base;
    // Guests no longer listed drop out; new ones start out of the room.
    guestForm.value = Object.fromEntries(
      formGuests.value.map((guest) => [
        guest.userId,
        saved.guests?.[guest.userId] ?? false,
      ]),
    );
    note.value = saved.note ?? "";
    restored.value = true;
    // Someone else corrected the count after this draft was made: the
    // draft's changes go over their correction instead of overwriting it.
    if (target && saved.base && saved.base.updatedAt !== target.updatedAt) {
      rebaseOnto(target, saved.base, current());
    }
  }
  open.value = true;
}

function startOver(): void {
  writeDraft(null);
  freshForm(editing.value);
}

// Every change while the form is open is kept as the draft.
watch(
  [form, guestForm, note],
  () => {
    if (!open.value) return;
    if (snapshot() === baseline.value) {
      writeDraft(null);
      return;
    }
    writeDraft({
      targetId: editing.value?.id ?? null,
      form: form.value,
      guests: guestForm.value,
      note: note.value,
      savedAt: new Date().toISOString(),
      ...(editing.value && opening.value
        ? { base: { ...opening.value, updatedAt: editing.value.updatedAt } }
        : {}),
    });
  },
  { deep: true },
);

const tally = computed(() =>
  tallyHeadcount(headcountEntriesOf(form.value), voters.value, attendees.value),
);
/** Sectorials and guests in the room: written down, never counted. */
const attending = computed(
  () => tally.value.attending + guestIdsOf(guestForm.value).length,
);
const received = computed(() => delegationsReceived(form.value));
const eligible = computed(() =>
  editing.value ? editing.value.eligible : voters.value.size,
);
/** A correction keeps its threshold; a new count, the type's. */
const required = computed(() => {
  if (editing.value) return editing.value.required;
  return rules.value ? quorumRequired(eligible.value, rules.value) : 0;
});
const quorumMet = computed(() => tally.value.present >= required.value);

type RollCallGroup = "asociado" | "sectorial";

/** The group a member is called in: with a vote, or without. */
function groupOf(member: FormMember): RollCallGroup {
  return member.voting ? "asociado" : "sectorial";
}

const query = computed(() =>
  filter.value.trim().toLocaleLowerCase(locale.value),
);

const shown = computed(() => {
  const matching = formMembers.value.filter(
    (member) =>
      (!filteringExpected.value || expectedMembers.value.has(member.id)) &&
      (!query.value ||
        [member.acronym, member.name, member.university ?? ""].some((value) =>
          value.toLocaleLowerCase(locale.value).includes(query.value),
        )),
  );
  const groups: { key: RollCallGroup; members: FormMember[] }[] = [];
  for (const member of matching) {
    const key = groupOf(member);
    const group = groups.find((item) => item.key === key);
    if (group) group.members.push(member);
    else groups.push({ key, members: [member] });
  }
  return groups;
});

const shownGuests = computed(() =>
  formGuests.value.filter(
    (guest) =>
      (!filteringExpected.value || expectedGuests.value.has(guest.userId)) &&
      (!query.value ||
        guest.name.toLocaleLowerCase(locale.value).includes(query.value)),
  ),
);

/** "12 de 48 en la sala" for a group's heading. */
function groupCount(members: FormMember[]): string {
  return t("session.headcount.groupCount", {
    present: members.filter((member) => form.value[member.id]?.present).length,
    total: members.length,
  });
}

function toggleGuest(userId: string, value: boolean | "indeterminate") {
  guestForm.value = { ...guestForm.value, [userId]: value === true };
}

/** What a member is called: its denomination and, if any, its university. */
function denomination(member: FormMember): string | undefined {
  const name = member.name !== member.acronym ? member.name : "";
  const full = [name, member.university].filter(Boolean).join(" · ");
  return full || undefined;
}

function acronym(id: string | null | undefined): string {
  return (id && byId.value.get(id)?.acronym) || "";
}

function togglePresent(memberId: string, value: boolean | "indeterminate") {
  form.value = setHeadcountPresent(form.value, memberId, value === true);
}

/** Who a member that may receive a delegation is, under its acronym. */
function delegateDescription(id: string): string | undefined {
  const delegate = byId.value.get(id);
  return delegate ? denomination(delegate) : undefined;
}

/** The menu item that clears a delegation (reka-ui refuses an empty value). */
const NO_DELEGATION = "none";

/** A delegate as a menu item: its acronym, «(fuera)» when not in the room. */
function delegateItem(id: string) {
  return {
    label: form.value[id]?.present
      ? acronym(id)
      : t("session.headcount.delegateOut", { member: acronym(id) }),
    value: id,
    description: delegateDescription(id),
  };
}

/** Items of a member's delegation menu: none, then those it may delegate to. */
function delegateItems(memberId: string) {
  return [
    { label: t("session.headcount.noDelegation"), value: NO_DELEGATION },
    ...delegateOptions(form.value, memberId, voterOrder.value).map(
      delegateItem,
    ),
  ];
}

/**
 * The delegation menu whose list is open. Only that one works out every
 * option; a closed one needs just its choice, to show it and to name it to
 * a screen reader. Each tick re-renders every absent voter's menu, and
 * working out all the options of each one cost tens of ms a click (SAL-10).
 */
const openDelegateMenu = ref<string | null>(null);
function setDelegateMenuOpen(memberId: string, open: boolean): void {
  if (open) openDelegateMenu.value = memberId;
  else if (openDelegateMenu.value === memberId) openDelegateMenu.value = null;
}
/** None, and the delegate chosen if any: what a closed menu needs. */
function chosenDelegateItems(memberId: string) {
  const chosen = form.value[memberId]?.delegateId;
  return [
    { label: t("session.headcount.noDelegation"), value: NO_DELEGATION },
    ...(chosen ? [delegateItem(chosen)] : []),
  ];
}
function shownDelegateItems(memberId: string) {
  return openDelegateMenu.value === memberId
    ? delegateItems(memberId)
    : chosenDelegateItems(memberId);
}

function chooseDelegate(memberId: string, value: unknown): void {
  form.value = setHeadcountDelegate(
    form.value,
    memberId,
    typeof value === "string" && value !== NO_DELEGATION ? value : null,
  );
}

/** Every asociado in the room; sectorials and guests are ticked one by one. */
function markAllPresent(): void {
  let next = form.value;
  for (const id of voterOrder.value) {
    if (filteringExpected.value && !expectedMembers.value.has(id)) continue;
    if (!next[id]?.present) next = setHeadcountPresent(next, id, true);
  }
  form.value = next;
}

const saving = computed(() =>
  Boolean(
    session.busy.value[
      editing.value ? `headcount-${editing.value.id}` : "headcount-add"
    ],
  ),
);
const canSave = computed(
  () =>
    !saving.value && tally.value.problems.size === 0 && !takenMeanwhile.value,
);

async function save(): Promise<void> {
  if (!canSave.value) return;
  const body = {
    entries: headcountEntriesOf(form.value),
    guests: guestIdsOf(guestForm.value),
    note: note.value.trim() || null,
  };
  const target = editing.value;
  const result = target
    ? await headcounts.correct(target, body)
    : await headcounts.add(
        seenLatestId.value === undefined
          ? body
          : { ...body, expectedLatestId: seenLatestId.value },
      );
  // Another count was saved meanwhile: the form keeps its marks and says
  // so (one notice); saving again, once seen, stores this one too.
  if (result === "taken") {
    serverTaken.value = true;
    return;
  }
  if (result === true) {
    open.value = false;
    writeDraft(null);
    return;
  }
  // Someone else corrected it first: their correction, read again, is the
  // new start and this device's changes go over it, so saving again
  // neither repeats the conflict nor undoes what they did.
  const fresh =
    result === "conflict" && target
      ? dto.value?.headcounts.find((count) => count.id === target.id)
      : undefined;
  if (
    fresh &&
    fresh.updatedAt !== target?.updatedAt &&
    opening.value &&
    editing.value?.id === fresh.id
  ) {
    rebaseOnto(fresh, opening.value, current());
  }
}
</script>

<template>
  <div class="space-y-3">
    <p v-if="headcounts.loading.value" class="text-muted text-sm">
      {{ t("session.headcount.loading") }}
    </p>
    <UAlert
      v-else-if="headcounts.unavailable.value"
      color="error"
      variant="subtle"
      icon="i-lucide-circle-alert"
      :title="t('session.headcount.errors.load')"
      :actions="[
        {
          label: t('session.headcount.retry'),
          color: 'neutral',
          variant: 'outline',
          onClick: () => void headcounts.refresh(),
        },
      ]"
    />
    <template v-else>
      <div v-if="latest" class="space-y-1">
        <div class="flex flex-wrap items-center gap-2">
          <UBadge
            :color="latest.quorum ? 'success' : 'error'"
            variant="subtle"
            :icon="
              latest.quorum ? 'i-lucide-circle-check' : 'i-lucide-circle-x'
            "
            :label="
              latest.quorum
                ? t('session.headcount.quorum')
                : t('session.headcount.noQuorum')
            "
          />
          <span class="text-highlighted text-sm font-medium tabular-nums">
            {{ figures(latest) }}
          </span>
        </div>
        <p
          v-if="majorities"
          class="text-default text-sm font-medium tabular-nums"
        >
          {{ majorities }}
        </p>
        <p class="text-muted text-xs tabular-nums">
          {{ requiredLine(latest) }}
          <template v-if="latest.note"> · {{ latest.note }}</template>
          <template v-if="latest.correctedAt">
            · {{ correctedLine(latest) }} ·
            <UButton
              variant="link"
              size="xs"
              color="neutral"
              class="p-0 align-baseline"
              :label="t('session.headcount.history.open')"
              :aria-label="historyLabel(latest)"
              @click="openHistory(latest)"
            />
          </template>
        </p>
      </div>
      <p v-else class="text-muted text-sm">
        {{ t("session.headcount.none") }}
      </p>

      <div v-if="writable" class="flex flex-wrap gap-2">
        <UButton
          :icon="draftOfNew ? 'i-lucide-file-pen-line' : 'i-lucide-users-round'"
          size="sm"
          :label="
            draftOfNew
              ? t('session.headcount.resume')
              : t('session.headcount.new')
          "
          @click="start(null)"
        />
        <UButton
          v-if="latest"
          icon="i-lucide-pencil"
          size="sm"
          color="neutral"
          variant="outline"
          :label="
            draftOfLatest
              ? t('session.headcount.resumeCorrection')
              : t('session.headcount.correct')
          "
          @click="start(latest)"
        />
      </div>

      <details v-if="earlier.length > 0" class="text-sm">
        <summary class="text-muted cursor-pointer">
          {{
            t(
              "session.headcount.earlier",
              { count: earlier.length },
              earlier.length,
            )
          }}
        </summary>
        <ul class="mt-2 space-y-1">
          <li
            v-for="headcount in earlier"
            :key="headcount.id"
            class="text-default tabular-nums"
          >
            {{ when(headcount) }} · {{ figures(headcount) }} ·
            {{
              headcount.quorum
                ? t("session.headcount.quorum")
                : t("session.headcount.noQuorum")
            }}
            <template v-if="headcount.note"> · {{ headcount.note }}</template>
            <span v-if="headcount.correctedAt" class="text-muted text-xs">
              · {{ correctedLine(headcount) }} ·
              <UButton
                variant="link"
                size="xs"
                color="neutral"
                class="p-0 align-baseline"
                :label="t('session.headcount.history.open')"
                :aria-label="historyLabel(headcount)"
                @click="openHistory(headcount)"
              />
            </span>
          </li>
        </ul>
      </details>
    </template>

    <SessionHeadcountHistory
      v-model:open="historyOpen"
      :api-base="historyApiBase"
      :headcount="historyCount"
    />

    <UModal
      v-model:open="open"
      :title="editing ? correctTitle(editing) : t('session.headcount.newTitle')"
      :description="t('session.headcount.description')"
      :ui="{
        content: 'sm:max-w-[min(96vw,100rem)] sm:h-[calc(100dvh-4rem)]',
        header: 'shrink-0',
        description: 'sr-only',
        body: 'min-h-0',
        footer: 'shrink-0',
      }"
    >
      <template #body>
        <form
          id="session-headcount-form"
          class="space-y-4"
          @submit.prevent="save"
        >
          <!-- In the body, not the header: long, a header that shrank to fit
               a short window let it run over the «Nota» field. The header and
               the footer keep their height and the body scrolls between them,
               as in the other console dialogs (WordingDialog). -->
          <p class="text-muted text-sm">
            {{ t("session.headcount.description") }}
          </p>
          <UAlert
            v-if="restored"
            color="info"
            variant="subtle"
            icon="i-lucide-file-pen-line"
            :title="t('session.headcount.draftRestored')"
            :actions="[
              {
                label: t('session.headcount.startOver'),
                color: 'neutral',
                variant: 'outline',
                onClick: startOver,
              },
            ]"
          />
          <UAlert
            v-if="rebased"
            color="warning"
            variant="subtle"
            icon="i-lucide-users-round"
            :title="t('session.headcount.rebased')"
            :description="rebasedClashes"
          />
          <UAlert
            v-if="takenMeanwhile"
            role="alert"
            color="warning"
            variant="subtle"
            icon="i-lucide-copy"
            :title="t('session.headcount.taken.title')"
            :description="t('session.headcount.taken.description')"
            :actions="[
              {
                label: t('session.headcount.taken.acknowledge'),
                color: 'neutral',
                variant: 'outline',
                size: 'sm',
                loading: checkingTaken || saving,
                onClick: () => void acknowledgeTaken(),
              },
            ]"
          />

          <div class="flex flex-wrap items-end gap-2">
            <UFormField
              :label="t('session.headcount.note')"
              :hint="t('session.vote.optional')"
              name="headcount-note"
              class="min-w-60 flex-1"
            >
              <UInput
                v-model="note"
                :maxlength="HEADCOUNT_NOTE_MAX_LENGTH"
                :placeholder="t('session.headcount.notePlaceholder')"
                class="w-full"
              />
            </UFormField>
            <UFormField
              :label="t('session.headcount.filter')"
              name="headcount-filter"
              class="min-w-60 flex-1"
            >
              <UInput
                v-model="filter"
                icon="i-lucide-search"
                type="search"
                class="w-full"
              />
            </UFormField>
            <UButton
              color="neutral"
              variant="outline"
              icon="i-lucide-check-check"
              :label="
                filteringExpected
                  ? t('session.headcount.allExpectedPresent')
                  : t('session.headcount.allPresent')
              "
              @click="markAllPresent"
            />
          </div>

          <div
            v-if="expectedLine"
            class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2"
          >
            <p class="text-muted flex items-center gap-1.5 text-sm">
              <UIcon
                name="i-lucide-ticket-check"
                class="size-4 shrink-0"
                aria-hidden="true"
              />
              {{ expectedLine }}
            </p>
            <USwitch
              v-if="canFilterExpected"
              v-model="onlyExpected"
              :label="t('session.headcount.onlyExpected')"
            />
          </div>
          <p
            v-if="formMembers.length === 0 && formGuests.length === 0"
            class="text-muted text-sm"
          >
            {{ t("session.headcount.noMembers") }}
          </p>
          <p
            v-else-if="shown.length === 0 && shownGuests.length === 0"
            class="text-muted text-sm"
          >
            {{ t("session.headcount.noMatch") }}
          </p>
          <section
            v-for="group in shown"
            :key="group.key"
            class="space-y-2"
            :aria-labelledby="'headcount-group-' + group.key"
          >
            <h3
              :id="'headcount-group-' + group.key"
              class="text-highlighted text-sm font-semibold"
            >
              {{ t(`session.headcount.groups.${group.key}`) }}
              <span class="text-muted font-normal tabular-nums">
                · {{ groupCount(group.members) }}
              </span>
            </h3>
            <!-- Two columns on a phone: one was ten screens of tiles (M-083). -->
            <ul
              class="grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]"
            >
              <li v-for="member in group.members" :key="member.id">
                <SessionMemberTile
                  :member="member"
                  :expected="expectedMembers.has(member.id)"
                  :selected="form[member.id]?.present ?? false"
                  class="h-full"
                  @toggle="togglePresent(member.id, !form[member.id]?.present)"
                >
                  <template #extra>
                    <div
                      v-if="
                        (member.voting && !form[member.id]?.present) ||
                        tally.problems.has(member.id) ||
                        tally.uncounted.has(member.id) ||
                        (form[member.id]?.present && received.has(member.id))
                      "
                      class="space-y-1 px-2 pb-2"
                    >
                      <USelectMenu
                        v-if="member.voting && !form[member.id]?.present"
                        :model-value="form[member.id]?.delegateId ?? undefined"
                        :items="shownDelegateItems(member.id)"
                        value-key="value"
                        :ui="MEMBER_MENU_UI"
                        :filter-fields="MEMBER_MENU_FILTER_FIELDS"
                        :search-input="
                          labelledSearch(t('session.headcount.searchDelegate'))
                        "
                        :placeholder="t('session.headcount.delegate')"
                        :aria-label="
                          selectMenuLabel(
                            t('session.headcount.delegateOf', {
                              member: member.acronym,
                            }),
                            chosenDelegateItems(member.id),
                            form[member.id]?.delegateId || undefined,
                            t('session.headcount.noDelegation'),
                          )
                        "
                        :variant="
                          form[member.id]?.delegateId ? 'outline' : 'ghost'
                        "
                        size="xs"
                        icon="i-lucide-forward"
                        class="w-full"
                        @update:model-value="
                          (value) => chooseDelegate(member.id, value)
                        "
                        @update:open="
                          (open) => setDelegateMenuOpen(member.id, open)
                        "
                      />
                      <p
                        v-if="tally.problems.has(member.id)"
                        class="text-muted text-xs"
                      >
                        <UIcon
                          name="i-lucide-circle-alert"
                          class="text-error size-3.5 align-middle"
                          aria-hidden="true"
                        />
                        {{
                          t(
                            `session.headcount.problems.${tally.problems.get(member.id)}`,
                          )
                        }}
                      </p>
                      <p
                        v-else-if="tally.uncounted.has(member.id)"
                        class="text-muted text-xs"
                      >
                        <UIcon
                          name="i-lucide-triangle-alert"
                          class="text-warning size-3.5 align-middle"
                          aria-hidden="true"
                        />
                        {{
                          t("session.headcount.uncounted", {
                            member: acronym(form[member.id]?.delegateId),
                          })
                        }}
                      </p>
                      <p
                        v-else-if="
                          form[member.id]?.present && received.has(member.id)
                        "
                        class="text-muted text-xs"
                      >
                        {{
                          t("session.headcount.alsoVotesFor", {
                            member: acronym(received.get(member.id)),
                          })
                        }}
                      </p>
                    </div>
                  </template>
                </SessionMemberTile>
              </li>
            </ul>
          </section>
          <section
            v-if="shownGuests.length > 0"
            class="space-y-2"
            aria-labelledby="headcount-group-guest"
          >
            <h3
              id="headcount-group-guest"
              class="text-highlighted text-sm font-semibold"
            >
              {{ t("session.headcount.groups.guest") }}
            </h3>
            <ul
              class="grid grid-cols-2 gap-2 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]"
            >
              <li v-for="guest in shownGuests" :key="guest.userId">
                <SessionMemberTile
                  :guest="guest.name"
                  :expected="expectedGuests.has(guest.userId)"
                  :selected="guestForm[guest.userId] ?? false"
                  class="h-full"
                  @toggle="toggleGuest(guest.userId, !guestForm[guest.userId])"
                />
              </li>
            </ul>
          </section>
        </form>
      </template>
      <template #footer="{ close }">
        <div class="flex w-full flex-wrap items-center justify-end gap-2">
          <div
            class="border-default bg-elevated/40 me-auto min-w-0 flex-1 space-y-1 rounded-lg border px-3 py-2"
            aria-live="polite"
            aria-atomic="true"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="text-highlighted text-sm font-medium tabular-nums">
                {{
                  figures({
                    present: tally.present,
                    eligible,
                    delegated: tally.delegated,
                  })
                }}
              </span>
              <UBadge
                :color="quorumMet ? 'success' : 'error'"
                variant="subtle"
                :label="
                  quorumMet
                    ? t('session.headcount.quorum')
                    : t('session.headcount.noQuorum')
                "
              />
            </div>
            <p class="text-muted text-xs tabular-nums">
              {{ t("session.headcount.requiredOnly", { required }) }}
              <template v-if="attending > 0">
                ·
                {{
                  t(
                    "session.headcount.attending",
                    { count: attending },
                    attending,
                  )
                }}
              </template>
            </p>
            <p class="text-muted text-xs">
              {{ t("session.headcount.leadership") }}
            </p>
          </div>
          <p class="text-muted w-full text-xs sm:order-last">
            {{ t("session.headcount.draftHint") }}
          </p>
          <UButton
            color="neutral"
            variant="ghost"
            :label="t('session.headcount.later')"
            @click="close"
          />
          <UButton
            type="submit"
            form="session-headcount-form"
            icon="i-lucide-save"
            :label="t('session.headcount.save')"
            :loading="saving"
            :disabled="!canSave"
          />
        </div>
      </template>
    </UModal>
  </div>
</template>
