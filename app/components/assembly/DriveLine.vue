<script setup lang="ts">
import type { AssemblyStatus } from "~~/shared/constants/domain";
import type { AssemblyDriveDto } from "~~/shared/types/api";
import { formatRelative } from "~/utils/format";
import { driveLineMoment, driveLineState } from "~/composables/assembly/-drive";

/**
 * One line on how the copy in Google Drive stands: «Copia en Drive
 * actualizada hace 3 min», «La copia en Drive falló hace 5 min» (only once
 * the failure lasts, driveFailureLasts: a passing one keeps the line calm)… With
 * `to`, the line leads there (the overview, to the settings' panel).
 * Nothing without the server's Drive account.
 */

const props = defineProps<{
  drive: AssemblyDriveDto;
  status: AssemblyStatus;
  to?: string;
}>();

const { t, locale } = useI18n();
const now = useAppNow();

// The clock turns a passing failure into one worth telling once it lasts.
const state = computed(() =>
  driveLineState(props.drive, props.status, now.value),
);

const text = computed(() => {
  if (!state.value) return "";
  const moment = driveLineMoment(props.drive, state.value);
  const when = moment
    ? formatRelative(moment, { locale: locale.value, now: now.value })
    : "";
  return t(`assembly.drive.line.${state.value}`, { when });
});

const icon = computed(() => {
  switch (state.value) {
    case "failing":
      return "i-lucide-cloud-alert";
    case "synced":
      return "i-lucide-cloud-check";
    case "unbound":
      return "i-lucide-cloud-off";
    case "draftRetired":
      return "i-lucide-archive";
    default:
      return "i-lucide-cloud";
  }
});
</script>

<template>
  <p
    v-if="state"
    class="flex items-start gap-2 text-sm"
    :class="state === 'failing' ? 'text-error' : 'text-muted'"
    data-testid="assembly-drive-line"
  >
    <UIcon :name="icon" class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
    <ULink
      v-if="to"
      :to="to"
      class="hover:text-primary underline underline-offset-2"
      :class="state === 'failing' ? 'text-error' : 'text-default'"
    >
      {{ text }}
    </ULink>
    <span v-else>{{ text }}</span>
  </p>
</template>
