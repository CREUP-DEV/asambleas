<script setup lang="ts">
import type { MemberDto } from "~~/shared/types/api";
import type { SheetSpeaker } from "~~/shared/utils/controlSheet";

/**
 * «Intervinientes» of a row: who spoke, each member (or person) once, in
 * the order they first spoke, never how many times (user's decision of
 * 2026-11-19). A member shows as its coloured tag with its card, as
 * everywhere in the sheet (ControlSheetMemberTag), the names written down
 * for it under the card; the tag is a tab stop and opens on a tap too,
 * never only on hover. A person noted without a member shows as a plain
 * badge with the name.
 */
const props = defineProps<{
  speakers: SheetSpeaker[];
  /** Every member by id, for the tags and their cards. */
  members?: ReadonlyMap<string, MemberDto>;
}>();

const { t } = useI18n();

/** The member of a speaker, when the members are known. */
function memberOf(speaker: SheetSpeaker): MemberDto | null {
  return speaker.memberId
    ? (props.members?.get(speaker.memberId) ?? null)
    : null;
}
</script>

<template>
  <span v-if="speakers.length === 0" class="text-dimmed text-sm">{{
    t("controlSheet.speakers.none")
  }}</span>
  <ul
    v-else
    class="flex flex-wrap gap-1"
    :aria-label="t('controlSheet.columns.speakers')"
  >
    <li v-for="speaker in speakers" :key="speaker.memberId ?? speaker.label">
      <ControlSheetMemberTag
        v-if="members && memberOf(speaker)"
        :member="memberOf(speaker)!"
        :members="members"
        :names="speaker.names"
      />
      <UPopover v-else-if="speaker.names.length > 0">
        <UButton
          color="neutral"
          variant="soft"
          size="xs"
          :label="speaker.label"
          :aria-label="
            t('controlSheet.speakers.names', { label: speaker.label })
          "
        />
        <template #content>
          <ul class="space-y-1 p-3 text-sm">
            <li v-for="name in speaker.names" :key="name">{{ name }}</li>
          </ul>
        </template>
      </UPopover>
      <UBadge
        v-else
        color="neutral"
        variant="soft"
        size="md"
        :label="speaker.label"
      />
    </li>
  </ul>
</template>
