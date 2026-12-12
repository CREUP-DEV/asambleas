<script setup lang="ts">
import type {
  MemberDto,
  SpeakerNoteBody,
  SpeakerNotesDto,
  SpeakingTurnDto,
} from "~~/shared/types/api";
import { SPEAKER_NAME_MAX_LENGTH } from "~~/shared/constants/speakers";
import { orderMembers } from "~~/shared/utils/memberOrder";

/**
 * Who spoke on one agenda item or one amendment, and noting the rest (user's
 * decision of 2026-11-19), for the Mesa and whoever holds
 * session:record_speakers, in the live view and the control sheet's row
 * panel. Each member (or person by name) shows once, never how many times:
 * those given the floor from the session carry a microphone and stay; those
 * noted by hand can be taken back. Noting one already there changes nothing.
 *
 * The turns come from the caller (GET .../speakers/notes, or the sheet's
 * own); after a write the answer's turns go back through `updated`.
 */
const props = defineProps<{
  /** The item spoken on; for an amendment, null takes its own item. */
  agendaItemId: string | null;
  /** The amendment spoken on; null for the item itself. */
  amendmentId: string | null;
  /** Every turn of the assembly that spoke (SpeakingTurnDto.amendmentId). */
  turns: readonly SpeakingTurnDto[];
  /** Notes are refused once the assembly is closed or before it is convened. */
  writable: boolean;
  /**
   * Every member, as the caller already has them (the control sheet's
   * panel): the editor then never reads them itself (HOJ-8). Without them,
   * or while they are empty, it reads them once when it first shows.
   */
  members?: readonly MemberDto[];
}>();

const emit = defineEmits<{ updated: [turns: SpeakingTurnDto[]] }>();

const { t } = useI18n();
const api = useApi();
const { apiBase } = useCurrentAssembly();

interface SpokenEntry {
  key: string;
  label: string;
  /** The member's whole name, in the chip's popover. */
  title: string;
  names: string[];
  /** Given the floor from the session at least once: it stays. */
  fromQueue: boolean;
  /** Its notes by hand, which «Quitar» takes back. */
  notedIds: string[];
}

/** The turns of this item or amendment, each member or name once. */
const entries = computed<SpokenEntry[]>(() => {
  const byKey = new Map<string, SpokenEntry>();
  for (const turn of props.turns) {
    if (turn.status !== "speaking" && turn.status !== "done") continue;
    const onSubject = props.amendmentId
      ? turn.amendmentId === props.amendmentId
      : !turn.amendmentId && turn.agendaItemId === props.agendaItemId;
    if (!onSubject) continue;
    const name = turn.speaker?.trim() || null;
    const key = turn.member
      ? `m:${turn.member.id}`
      : name
        ? `n:${name.toLocaleLowerCase()}`
        : null;
    if (!key) continue;
    const entry = byKey.get(key) ?? {
      key,
      label: turn.member?.acronym ?? name!,
      title: turn.member?.name ?? name!,
      names: [],
      fromQueue: false,
      notedIds: [],
    };
    if (turn.noted) entry.notedIds.push(turn.id);
    else entry.fromQueue = true;
    if (turn.member && name && !entry.names.includes(name)) {
      entry.names.push(name);
    }
    byKey.set(key, entry);
  }
  return [...byKey.values()];
});

// Members to pick from: the caller's, else read once, when the editor
// first shows.
const fetchedMembers = ref<MemberDto[]>([]);
onMounted(async () => {
  if (props.members?.length) return;
  try {
    fetchedMembers.value = await api.get<MemberDto[]>("/api/members");
  } catch {
    // The name field still works; the next time it opens reads them again.
  }
});
const members = computed<readonly MemberDto[]>(() =>
  props.members?.length ? props.members : fetchedMembers.value,
);
const memberItems = computed(() =>
  orderMembers(members.value.filter((member) => member.active)).map(
    memberMenuItem,
  ),
);

// Where the focus goes after a note (E-138): the button that had it goes
// disabled or away, so the member's field (what is used next) or the chip
// that took the removed one's place.
const list = ref<HTMLElement | null>(null);
const memberSelect = ref<{ triggerRef?: HTMLElement | null } | null>(null);

function focusMember(): void {
  memberSelect.value?.triggerRef?.focus();
}

function focusAfterRemove(index: number): void {
  const chips = list.value?.querySelectorAll<HTMLElement>(":scope > li");
  const chip = chips?.[index] ?? chips?.[index - 1];
  const button = chip?.querySelector<HTMLElement>("button");
  if (button) button.focus();
  else focusMember();
}

const memberId = ref<string | undefined>(undefined);
const speaker = ref("");
const busy = ref(false);

// A member chosen for one subject is never noted on the next (E-137): the
// live view moves agendaItemId/amendmentId under the same editor.
watch([() => props.agendaItemId, () => props.amendmentId], () => {
  memberId.value = undefined;
  speaker.value = "";
});

const canAdd = computed(
  () =>
    props.writable &&
    !busy.value &&
    (Boolean(memberId.value) || speaker.value.trim() !== ""),
);

async function add(): Promise<void> {
  if (!canAdd.value) return;
  busy.value = true;
  let added = false;
  try {
    const body: SpeakerNoteBody = {
      agendaItemId: props.amendmentId ? null : props.agendaItemId,
      amendmentId: props.amendmentId,
      memberId: memberId.value ?? null,
      speaker: speaker.value.trim() || null,
    };
    const answer = await api.send<SpeakerNotesDto>(
      `${apiBase.value}/speakers/notes`,
      { method: "POST", body },
    );
    emit("updated", answer.turns);
    memberId.value = undefined;
    speaker.value = "";
    added = true;
  } catch (error) {
    api.notifyError(error, "speakerNotes.errors.add");
  } finally {
    busy.value = false;
  }
  if (added) {
    await nextTick();
    focusMember();
  }
}

async function remove(entry: SpokenEntry): Promise<void> {
  if (!props.writable || busy.value) return;
  const index = entries.value.findIndex((item) => item.key === entry.key);
  busy.value = true;
  let removed = false;
  try {
    let answer: SpeakerNotesDto | null = null;
    for (const id of entry.notedIds) {
      answer = await api.send<SpeakerNotesDto>(
        `${apiBase.value}/speakers/notes/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      );
    }
    if (answer) {
      emit("updated", answer.turns);
      removed = true;
    }
  } catch (error) {
    api.notifyError(error, "speakerNotes.errors.remove");
  } finally {
    busy.value = false;
  }
  if (removed) {
    await nextTick();
    focusAfterRemove(index);
  }
}
</script>

<template>
  <div class="space-y-3">
    <p v-if="entries.length === 0" class="text-muted text-sm">
      {{ t("speakerNotes.none") }}
    </p>
    <ul
      v-else
      ref="list"
      class="flex flex-wrap gap-1.5"
      :aria-label="t('speakerNotes.list')"
    >
      <li
        v-for="entry in entries"
        :key="entry.key"
        class="border-default bg-elevated/50 flex items-center gap-1 rounded-md border py-0.5 ps-0.5 pe-0.5 text-sm"
      >
        <!-- The whole name, the names written and, for a turn given from
             the session, why it has no «x»: on a click or a tap, never only
             on hover, as ControlSheetSpeakers does (E-138). -->
        <UPopover>
          <UButton
            color="neutral"
            variant="ghost"
            size="xs"
            class="text-highlighted font-medium max-lg:min-h-8"
            :label="entry.label"
            :aria-label="t('speakerNotes.details', { label: entry.label })"
          />
          <template #content>
            <div class="max-w-xs space-y-1 p-3 text-sm">
              <p class="text-highlighted font-medium">{{ entry.title }}</p>
              <p v-if="entry.names.length > 0" class="text-muted">
                {{ entry.names.join(", ") }}
              </p>
              <p
                v-if="entry.fromQueue"
                class="text-muted flex items-center gap-1"
              >
                <UIcon
                  name="i-lucide-mic"
                  class="size-3.5"
                  aria-hidden="true"
                />
                {{ t("speakerNotes.fromQueue") }}
              </p>
            </div>
          </template>
        </UPopover>
        <span v-if="entry.names.length > 0" class="text-muted">
          {{ entry.names.join(", ") }}
        </span>
        <span v-if="entry.fromQueue" class="flex items-center px-1">
          <UIcon
            name="i-lucide-mic"
            class="text-muted size-3.5"
            aria-hidden="true"
          />
          <span class="sr-only">{{ t("speakerNotes.fromQueue") }}</span>
        </span>
        <UButton
          v-else
          color="neutral"
          variant="ghost"
          size="xs"
          icon="i-lucide-x"
          class="max-lg:min-h-8 max-lg:min-w-8 max-lg:justify-center"
          :disabled="!writable || busy"
          :aria-label="t('speakerNotes.remove', { label: entry.label })"
          @click="remove(entry)"
        />
      </li>
    </ul>

    <form
      v-if="writable"
      class="flex flex-wrap items-end gap-2"
      @submit.prevent="add"
    >
      <UFormField :label="t('speakerNotes.member')" class="min-w-44 flex-1">
        <USelectMenu
          ref="memberSelect"
          v-model="memberId"
          :items="memberItems"
          value-key="value"
          :ui="MEMBER_MENU_UI"
          :filter-fields="MEMBER_MENU_FILTER_FIELDS"
          :search-input="labelledSearch(t('speakerNotes.searchMember'))"
          :placeholder="t('speakerNotes.memberPlaceholder')"
          :aria-label="
            selectMenuLabel(
              t('speakerNotes.member'),
              memberItems,
              memberId,
              t('speakerNotes.memberPlaceholder'),
            )
          "
          class="w-full"
        />
      </UFormField>
      <UFormField :label="t('speakerNotes.name')" class="min-w-40 flex-1">
        <UInput
          v-model="speaker"
          :maxlength="SPEAKER_NAME_MAX_LENGTH"
          :placeholder="t('speakerNotes.namePlaceholder')"
          class="w-full"
        />
      </UFormField>
      <UButton
        type="submit"
        icon="i-lucide-plus"
        :loading="busy"
        :disabled="!canAdd"
        :label="t('speakerNotes.add')"
      />
    </form>
  </div>
</template>
