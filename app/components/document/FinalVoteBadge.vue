<script setup lang="ts">
import type { DocumentSummaryDto } from "~~/shared/types/api";
import { finalVoteBadge } from "~/composables/document/finalVoteBadge";

/**
 * The result of a document's final vote (DOC-4), in place of «Texto final»:
 * «Aprobado» and «Rechazado» take their colours from STATUS_COLORS.vote
 * (CommonStatusBadge, kind "vote", with the adjective as its label: the
 * vote's own labels are verb forms, «Se aprueba»). An approved text that is
 * not final yet (passages pending conciliation, approved amendments it
 * could not apply) reads «Aprobado · pendiente de conciliar», never as the
 * final text. Nothing without a final vote.
 */
const props = defineProps<{
  document: Pick<DocumentSummaryDto, "finalVoteResult" | "pendingConciliation">;
}>();

const { t } = useI18n();

const badge = computed(() => finalVoteBadge(props.document));
</script>

<template>
  <UBadge
    v-if="badge === 'approvedPending'"
    color="warning"
    variant="outline"
    size="md"
    icon="i-lucide-git-merge"
    :label="t('document.pendingConciliation.status')"
  />
  <CommonStatusBadge
    v-else-if="badge"
    kind="vote"
    :value="badge"
    variant="outline"
    :icon="badge === 'approved' ? 'i-lucide-badge-check' : 'i-lucide-circle-x'"
    :label="t(`document.finalVoteBadge.${badge}`)"
  />
</template>
