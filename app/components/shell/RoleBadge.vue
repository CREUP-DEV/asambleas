<script lang="ts">
import { SYSTEM_ROLES } from "~~/shared/constants/roles";
import { roleLabelKey } from "~/utils/roleLabels";

/**
 * Transitional (ARQ-6): `roleLabelKey` lives in `~/utils/roleLabels`; this
 * re-export stays only for branches written before the move.
 */
export { roleLabelKey };
</script>

<script setup lang="ts">
/** A platform role as a badge, translated for system roles. */
const props = withDefaults(
  defineProps<{
    role: string | null | undefined;
    size?: "xs" | "sm" | "md" | "lg" | "xl";
  }>(),
  { size: "md" },
);

const { t } = useI18n();

const label = computed(() => {
  const key = roleLabelKey(props.role);
  if (key) return t(key);
  return props.role || t("shell.roles.none");
});

/** The Mesa's roles (Secretaría, Presidencia, Moderador) share a colour. */
const MESA_ROLES: ReadonlySet<string> = new Set([
  SYSTEM_ROLES.SECRETARIA,
  SYSTEM_ROLES.PRESIDENCIA,
  SYSTEM_ROLES.MODERADOR,
]);

const color = computed(() =>
  props.role === SYSTEM_ROLES.ADMIN
    ? "primary"
    : props.role && MESA_ROLES.has(props.role)
      ? "secondary"
      : "neutral",
);
</script>

<template>
  <UBadge :color="color" variant="subtle" :size="size" :label="label" />
</template>
