<script setup lang="ts">
import type { AmendmentSheetRow } from "~/composables/control-sheet/-model";

/**
 * «Respuesta del proponente» of an amendment in the control sheet, for the
 * table and the cards alike (ARQ-26): «Pendiente de tu respuesta» on one
 * waiting for the reader's answer as its document's presenter, the answer
 * given, or «Sin responder» (the one name the sheet gives an answer still
 * to come, E-095).
 */
defineProps<{
  row: Pick<AmendmentSheetRow, "awaitsAnswer" | "position">;
}>();

const { t } = useI18n();
</script>

<template>
  <UBadge
    v-if="row.awaitsAnswer"
    color="warning"
    variant="subtle"
    size="md"
    :label="t('controlSheet.answer.pending')"
  />
  <CommonStatusBadge
    v-else-if="row.position"
    kind="position"
    :value="row.position.position"
  />
  <span v-else class="text-dimmed text-sm">{{
    t("controlSheet.positionNone")
  }}</span>
</template>
