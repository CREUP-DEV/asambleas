<script setup lang="ts">
import { LIVE_MESSAGE_MAX_LENGTH } from "~~/shared/constants/assembly";
import { useSessionConsoleContext } from "~/composables/session/useSessionConsole";
import { formatTime } from "~/utils/format";
import { recessTimeOf, recessUntilFromTime } from "~/utils/recess";
import { projectionPath } from "~/composables/assembly/-sections";
import { focusLost } from "~/composables/session/decisionFocus";
import { isConsoleStale } from "~/composables/session/sessionModel";
import type { ComponentPublicInstance } from "vue";

/**
 * Top bar of the Mesa console: assembly status, live connection, the
 * projection link, the message shown on the projection, a recess (with
 * the time it resumes, optional) and the keyboard shortcuts. What is under
 * debate leads the console itself (NowPanel). It also says which console
 * controls the projection (user's decision of 2026-11-19): this one, or
 * another one, with «Tomar el control» at any time, a console that opened
 * later included.
 */
const session = useSessionConsoleContext();
const { t, locale } = useI18n();

const assembly = computed(() => session.assembly.value);
const live = computed(() => session.liveState.value);

const projectionLink = computed(() =>
  assembly.value ? projectionPath(assembly.value.slug) : undefined,
);

const CONNECTION = {
  live: { color: "success", icon: "i-lucide-wifi" },
  // As Directo and the projection say it, in their colour (SES-10).
  stale: { color: "warning", icon: "i-lucide-cloud-off" },
  staleOffline: { color: "error", icon: "i-lucide-wifi-off" },
  polling: { color: "warning", icon: "i-lucide-refresh-cw" },
  connecting: { color: "neutral", icon: "i-lucide-loader-circle" },
  offline: { color: "error", icon: "i-lucide-wifi-off" },
} as const;

/**
 * The live badge: "Conectando…" until the first connection is ready, and
 * amber while the stream is up but a read of the console failed and has
 * not recovered (SES-10, user's decision of 2026-12-09): «Conectado ·
 * Mostrando los últimos datos recibidos» when what failed keeps data
 * received earlier, «Conectado · No se han podido cargar los datos» when
 * it never arrived, as Directo says it. While the stream is down and the
 * polls fail too, «Sin conexión · …» instead of «Se actualiza cada pocos
 * segundos», which would be false then. It goes back by itself once every
 * read did. It is the console's only notice of it (no toast).
 * The badge is the live region: its text changes only with the state, so
 * the retries in between say nothing.
 */
const connection = computed(() => {
  const state = session.connection.value;
  const behind = session.readsStale.value
    ? "projection.stale"
    : "projection.loadFailed";
  const label =
    state === "stale"
      ? `${t("session.toolbar.live")} · ${t(behind)}`
      : state === "staleOffline"
        ? `${t("session.toolbar.offline")} · ${t(behind)}`
        : t(`session.toolbar.${state}`);
  return { state, stale: isConsoleStale(state), label, ...CONNECTION[state] };
});

const connectionBadge =
  useTemplateRef<ComponentPublicInstance>("connectionBadge");
const retryButton = useTemplateRef<ComponentPublicInstance>("retryButton");

function focusComponent(component: ComponentPublicInstance | null): void {
  (component?.$el as HTMLElement | undefined)?.focus();
}

/**
 * «Reintentar», beside the amber badge: reads again at once what failed.
 * The button is disabled while it loads, so the focus it held may be lost:
 * it goes back to the button while something still fails, and to the
 * badge, which says the new state, once that mends it and the button goes.
 */
async function retryReads(): Promise<void> {
  await session.retryReads();
  await nextTick();
  if (!focusLost(document.activeElement, document.body)) return;
  focusComponent(
    connection.value.stale ? retryButton.value : connectionBadge.value,
  );
}

// The backoff may mend it on its own while the button has the focus: the
// button goes, and the focus with it, to the badge.
const retryFocused = ref(false);
watch(
  () => connection.value.stale,
  async (stale, previous) => {
    if (!previous || stale || !retryFocused.value) return;
    retryFocused.value = false;
    await nextTick();
    if (!focusLost(document.activeElement, document.body)) return;
    focusComponent(connectionBadge.value);
  },
);

const messageOpen = ref(false);
const message = ref("");
watch(messageOpen, (isOpen) => {
  if (isOpen) message.value = live.value?.message ?? "";
});

async function saveMessage(value: string | null): Promise<void> {
  const ok = await session.setMessage(value);
  if (ok) messageOpen.value = false;
}

// Recess: a short break, projected with when the session resumes. Leaving
// the session for another day is «Levantar la sesión».
const recess = computed(() => live.value?.recess ?? null);
const recessOpen = ref(false);
const recessTime = ref("");
watch(recessOpen, (isOpen) => {
  if (isOpen) recessTime.value = recessTimeOf(recess.value?.until);
});
const recessBusy = computed(() => Boolean(session.busy.value.recess));
const recessLabel = computed(() =>
  recess.value
    ? recess.value.until
      ? t("session.recess.activeUntil", {
          time: formatTime(recess.value.until, { locale: locale.value }),
        })
      : t("session.recess.active")
    : t("session.recess.button"),
);

async function startRecess(): Promise<void> {
  const ok = await session.setRecess({
    until: recessUntilFromTime(recessTime.value),
  });
  if (ok) recessOpen.value = false;
}

async function endRecess(): Promise<void> {
  const ok = await session.setRecess(null);
  if (ok) recessOpen.value = false;
}

// Control of the projection ----------------------------------------------------

const control = computed(() => session.control.state.value);
const holderLabel = computed(() =>
  session.control.holderSameAccount.value
    ? t("session.control.heldBySameAccount")
    : t("session.control.heldBy", {
        name: session.control.holderName.value ?? "",
      }),
);

async function takeControl(): Promise<void> {
  const confirmed = await session.confirm({
    title: t("session.control.takeTitle"),
    description: t("session.control.takeDescription", {
      holder: holderLabel.value,
    }),
    confirmLabel: t("session.control.take"),
    confirmIcon: "i-lucide-monitor-check",
  });
  if (confirmed) await session.takeControl();
}

/** Single-key shortcuts may be off in this browser (WCAG 2.1.4). */
const { enabled: shortcutsEnabled } = useSingleKeyShortcuts();

// j and k only move the selection: the debate moves with "Siguiente".
const SHORTCUTS = [
  { keys: ["j"], key: "selectNext" },
  { keys: ["k"], key: "selectPrevious" },
  { keys: ["a"], key: "assent" },
  { keys: ["v"], key: "vote" },
  { keys: ["t"], key: "transact" },
  { keys: ["l"], key: "lapse" },
] as const;
</script>

<template>
  <UDashboardToolbar :ui="{ root: 'flex-wrap gap-y-2 py-2 min-h-0' }">
    <template #left>
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <CommonStatusBadge
          v-if="assembly"
          kind="assembly"
          :value="assembly.status"
        />
        <UBadge
          ref="connectionBadge"
          :color="connection.color"
          variant="subtle"
          :icon="connection.icon"
          :label="connection.label"
          :ui="{
            leadingIcon:
              connection.state === 'connecting'
                ? 'motion-safe:animate-spin'
                : '',
          }"
          :data-state="connection.state"
          role="status"
          tabindex="-1"
        />
        <!-- In place of the shared toast (SES-10): what failed is retried
             with backoff on its own; this only hurries it. -->
        <UButton
          v-if="connection.stale"
          ref="retryButton"
          size="sm"
          color="neutral"
          variant="outline"
          icon="i-lucide-refresh-ccw"
          :label="t('common.staleData.retry')"
          :loading="session.retryingReads.value"
          @click="retryReads"
          @focus="retryFocused = true"
          @blur="retryFocused = false"
        />
        <!-- Which console decides what is on screen. -->
        <template v-if="control?.holder">
          <UBadge
            v-if="session.inControl.value"
            color="success"
            variant="subtle"
            icon="i-lucide-monitor-check"
            :label="t('session.control.yours')"
            role="status"
          />
          <template v-else>
            <UBadge
              color="warning"
              variant="subtle"
              icon="i-lucide-monitor-x"
              :label="holderLabel"
              role="status"
            />
            <UButton
              size="sm"
              color="neutral"
              variant="outline"
              icon="i-lucide-monitor-check"
              :label="t('session.control.take')"
              :loading="session.control.taking.value"
              @click="takeControl"
            />
          </template>
        </template>
      </div>
    </template>
    <template #right>
      <div class="flex flex-wrap items-center gap-1.5">
        <UPopover v-model:open="messageOpen">
          <UButton
            color="neutral"
            :variant="live?.message ? 'soft' : 'ghost'"
            icon="i-lucide-megaphone"
            :label="t('session.toolbar.message')"
            size="sm"
          />
          <template #content>
            <form
              class="w-80 max-w-[calc(100vw-2rem)] space-y-3 p-3"
              @submit.prevent="saveMessage(message)"
            >
              <UFormField
                :label="t('session.toolbar.messageLabel')"
                :hint="t('session.toolbar.messageHint')"
                name="session-message"
              >
                <UTextarea
                  v-model="message"
                  :rows="2"
                  autoresize
                  :maxlength="LIVE_MESSAGE_MAX_LENGTH"
                  class="w-full"
                />
              </UFormField>
              <div class="flex justify-end gap-2">
                <UButton
                  v-if="live?.message"
                  color="neutral"
                  variant="ghost"
                  size="sm"
                  :label="t('session.toolbar.messageClear')"
                  @click="saveMessage(null)"
                />
                <UButton
                  type="submit"
                  size="sm"
                  :label="t('session.toolbar.messageSave')"
                  :loading="Boolean(session.busy.value.live)"
                />
              </div>
            </form>
          </template>
        </UPopover>

        <UPopover v-model:open="recessOpen">
          <UButton
            :color="recess ? 'warning' : 'neutral'"
            :variant="recess ? 'soft' : 'ghost'"
            icon="i-lucide-coffee"
            :label="recessLabel"
            size="sm"
            :disabled="!recess && !session.inSession.value"
          />
          <template #content>
            <form
              class="w-80 max-w-[calc(100vw-2rem)] space-y-3 p-3"
              @submit.prevent="startRecess"
            >
              <p class="text-default text-sm">
                {{
                  recess
                    ? t("session.recess.activeHint")
                    : t("session.recess.hint")
                }}
              </p>
              <UFormField
                :label="t('session.recess.until')"
                :hint="t('session.vote.optional')"
                name="session-recess-until"
              >
                <UInput v-model="recessTime" type="time" class="w-full" />
              </UFormField>
              <div class="flex flex-wrap justify-end gap-2">
                <UButton
                  v-if="recess"
                  color="neutral"
                  variant="outline"
                  size="sm"
                  icon="i-lucide-play"
                  :label="t('session.recess.end')"
                  :loading="recessBusy"
                  @click="endRecess"
                />
                <UButton
                  type="submit"
                  size="sm"
                  :label="
                    recess
                      ? t('session.recess.change')
                      : t('session.recess.start')
                  "
                  :loading="recessBusy"
                />
              </div>
            </form>
          </template>
        </UPopover>

        <UPopover>
          <!-- Keyboard shortcuts mean nothing on a touch screen (M-079);
               the switch stays in the shell's preferences. -->
          <UButton
            color="neutral"
            variant="ghost"
            icon="i-lucide-keyboard"
            size="sm"
            class="pointer-coarse:hidden"
            :label="t('session.toolbar.shortcuts')"
          />
          <template #content>
            <div class="w-72 space-y-2 p-3">
              <p class="text-highlighted text-sm font-medium">
                {{ t("session.shortcuts.title") }}
              </p>
              <USwitch
                v-model="shortcutsEnabled"
                size="sm"
                :label="t('shell.preferences.singleKeyShortcuts')"
              />
              <dl v-if="shortcutsEnabled" class="space-y-1.5 text-sm">
                <div
                  v-for="shortcut in SHORTCUTS"
                  :key="shortcut.key"
                  class="flex items-center justify-between gap-3"
                >
                  <dt class="text-default">
                    {{ t(`session.shortcuts.${shortcut.key}`) }}
                  </dt>
                  <dd class="flex gap-1">
                    <UKbd
                      v-for="key in shortcut.keys"
                      :key="key"
                      :value="key"
                    />
                  </dd>
                </div>
              </dl>
              <p class="text-muted text-xs">
                {{
                  shortcutsEnabled
                    ? t("session.shortcuts.hint")
                    : t("shell.preferences.singleKeyShortcutsOff")
                }}
              </p>
            </div>
          </template>
        </UPopover>

        <!-- Opening, suspending, closing or reopening the session -->
        <AssemblyStatusActions
          :only="[
            'convened_in_session',
            'in_session_convened',
            'in_session_closed',
            'closed_in_session',
          ]"
          size="sm"
        />

        <UButton
          v-if="projectionLink"
          :to="projectionLink"
          target="_blank"
          color="neutral"
          variant="outline"
          icon="i-lucide-presentation"
          trailing-icon="i-lucide-external-link"
          size="sm"
          :label="t('session.toolbar.projection')"
          :aria-label="t('session.toolbar.projectionNewTab')"
          :ui="{ label: 'max-lg:hidden', trailingIcon: 'max-lg:hidden' }"
        />
      </div>
    </template>
  </UDashboardToolbar>
</template>
