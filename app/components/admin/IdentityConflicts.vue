<script setup lang="ts">
import type { IdentityResolution } from "~~/shared/constants/identity";
import { useAdminIdentityConflicts } from "~/composables/admin/useAdminIdentityConflicts";

/**
 * Notices of «Usuarios» about an address that came with another Google
 * account (GET /api/admin/identity-conflicts): the platform lets nobody in
 * with it until someone says whether it is the same account, deleted and
 * created again in Google («Volver a vincular»), or somebody else («Es otra
 * persona»). When both accounts already are users here, «Liberar la dirección»
 * takes the place of the first. «Descartar» changes nothing else. Each answer
 * says what it does and is confirmed. Nothing shows while there is none.
 */
const props = defineProps<{
  /** Read-only: an Admin is acting as someone else. */
  disabled: boolean;
  /** Reloads the accounts, which change with an answer. */
  reload: () => Promise<void>;
}>();

const { t, locale } = useI18n();
const {
  conflicts,
  error,
  refresh,
  pending,
  saving,
  confirmOpen,
  ask,
  confirm,
} = useAdminIdentityConflicts(() => props.reload());

/** The dialog of each answer: its title, what it does and its button. */
const ANSWERS: Readonly<
  Record<
    IdentityResolution,
    { title: string; message: string; action: string; danger: boolean }
  >
> = {
  same_account: {
    title: "admin.users.identity.relink",
    message: "admin.users.identity.relinkConfirm",
    action: "admin.users.identity.relink",
    danger: false,
  },
  release_address: {
    title: "admin.users.identity.release",
    message: "admin.users.identity.releaseConfirm",
    action: "admin.users.identity.release",
    danger: false,
  },
  other_account: {
    title: "admin.users.identity.other",
    message: "admin.users.identity.otherConfirm",
    action: "admin.users.identity.otherAction",
    danger: true,
  },
  dismissed: {
    title: "admin.users.identity.dismiss",
    message: "admin.users.identity.dismissConfirm",
    action: "admin.users.identity.dismiss",
    danger: false,
  },
};
const answer = computed(
  () => ANSWERS[pending.value?.resolution ?? "same_account"],
);
</script>

<template>
  <UAlert
    v-if="error"
    color="error"
    variant="subtle"
    icon="i-lucide-circle-alert"
    class="shrink-0"
    :title="t('admin.users.identity.loadFailed')"
    :actions="[
      {
        label: t('admin.retry'),
        color: 'error',
        variant: 'outline',
        onClick: () => refresh(),
      },
    ]"
  />
  <UAlert
    v-for="conflict in conflicts"
    :key="conflict.id"
    color="warning"
    variant="subtle"
    icon="i-lucide-user-x"
    class="shrink-0"
    :title="t('admin.users.identity.title', { email: conflict.email })"
    data-testid="identity-conflict"
  >
    <template #description>
      <p>
        {{
          t("admin.users.identity.description", {
            user: conflict.user.name,
            date: formatDate(conflict.createdAt, { locale, style: "medium" }),
          })
        }}
      </p>
      <p v-if="!conflict.canRelink" class="mt-1">
        {{ t("admin.users.identity.cannotRelink") }}
      </p>
      <div class="mt-3 flex flex-wrap gap-2">
        <UButton
          v-if="conflict.canRelink"
          size="sm"
          color="neutral"
          variant="outline"
          icon="i-lucide-link"
          :label="t('admin.users.identity.relink')"
          :disabled="disabled || saving"
          @click="ask(conflict, 'same_account')"
        />
        <UButton
          v-else
          size="sm"
          color="neutral"
          variant="outline"
          icon="i-lucide-unlink"
          :label="t('admin.users.identity.release')"
          :disabled="disabled || saving"
          @click="ask(conflict, 'release_address')"
        />
        <UButton
          size="sm"
          color="neutral"
          variant="outline"
          icon="i-lucide-user-plus"
          :label="t('admin.users.identity.other')"
          :disabled="disabled || saving"
          @click="ask(conflict, 'other_account')"
        />
        <UButton
          size="sm"
          color="neutral"
          variant="ghost"
          :label="t('admin.users.identity.dismiss')"
          :disabled="disabled || saving"
          @click="ask(conflict, 'dismissed')"
        />
      </div>
    </template>
  </UAlert>

  <UModal v-model:open="confirmOpen" :title="t(answer.title)">
    <template #body>
      <p v-if="pending" class="text-sm">
        {{
          t(answer.message, {
            user: pending.conflict.user.name,
            email: pending.conflict.email,
          })
        }}
      </p>
    </template>
    <template #footer>
      <div class="flex w-full flex-wrap justify-end gap-2">
        <UButton
          color="neutral"
          variant="ghost"
          :disabled="saving"
          @click="confirmOpen = false"
        >
          {{ t("admin.cancel") }}
        </UButton>
        <UButton
          :color="answer.danger ? 'error' : 'primary'"
          :loading="saving"
          @click="confirm"
        >
          {{ t(answer.action) }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>
