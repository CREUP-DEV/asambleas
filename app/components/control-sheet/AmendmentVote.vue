<script setup lang="ts">
import type { AmendmentDto } from "~~/shared/types/api";
import { amendmentNoVoteKey } from "~/composables/control-sheet/-model";

/**
 * «Votación» of an amendment in the control sheet, for the table and the
 * cards alike (ARQ-26): the vote that decided it, or, without one, «No
 * aplica» or how it was approved (amendmentNoVoteKey), else «Sin votación».
 */
const props = defineProps<{
  amendment: AmendmentDto;
}>();

const { t } = useI18n();

const withoutVote = computed(() => {
  const key = amendmentNoVoteKey(props.amendment);
  return key ? t(key) : null;
});
</script>

<template>
  <ControlSheetVoteLine
    v-if="amendment.outcomeVote"
    :vote="amendment.outcomeVote"
  />
  <span v-else-if="withoutVote" class="text-muted text-sm">{{
    withoutVote
  }}</span>
  <span v-else class="text-dimmed text-sm">{{ t("controlSheet.noVote") }}</span>
</template>
