<script setup lang="ts">
/**
 * One discreet line on a closed assembly's overview and settings, for
 * whoever could otherwise change it (it manages the assembly or is the
 * Mesa) and no longer may (useAssemblyWritable: an Admin still may): what
 * a closed assembly still takes, and that the rest asks to reopen it
 * (owner's decision of 2026-12-16).
 */
const { t } = useI18n();
const { assembly } = useCurrentAssembly();

const shown = computed(() => {
  const value = assembly.value;
  return (
    !!value &&
    value.status === "closed" &&
    !value.can.write &&
    (value.can.manage || value.can.moderate)
  );
});
</script>

<template>
  <p v-if="shown" class="text-muted flex items-start gap-1.5 text-sm">
    <UIcon
      name="i-lucide-lock"
      class="mt-0.5 size-4 shrink-0"
      aria-hidden="true"
    />
    <span>{{ t("assembly.closedNotice") }}</span>
  </p>
</template>
