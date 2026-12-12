<script setup lang="ts">
import type { TableColumn } from "@nuxt/ui";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import type {
  AttendanceDto,
  AttendanceGuestDto,
  HeadcountMemberDto,
} from "~~/shared/types/api";
import {
  attendanceCells,
  attendanceFileName,
  attendanceRows,
  type AttendanceRow,
  attendanceTsv,
  attendanceWorkbook,
} from "~/components/attendance/-export";
import { affectsHeadcounts } from "~/components/live-view/-attendance";
import { formatDate, formatTime } from "~/utils/format";

/**
 * Who attended the assembly (document:manage; user's decision of
 * 2026-12-04): every member the Mesa's headcounts counted at least once,
 * in the room or represented through a delegation, with its kind, acronym,
 * denomination and university, and then every guest one marked in the
 * room, to read, copy into a spreadsheet or export to Excel. The Mesa may
 * open it too (it reads every count already).
 */

const { t, locale } = useI18n();

const assemblyLabel = useAssemblyLabel();
const { can } = useMe();
const api = useApi();
const toast = useToast();
const { copy } = useClipboard({ legacy: true });
const current = useCurrentAssembly();
const { assembly, apiBase, onLive } = current;

useHead({
  title: () =>
    [t("attendance.title"), assemblyLabel(assembly.value)]
      .filter(Boolean)
      .join(" · "),
});

const allowed = computed(
  () =>
    can(PERMISSION_KEYS.DOCUMENT_MANAGE) ||
    assembly.value?.can.moderate === true,
);

const { data, pending, error, refresh } = await useReadFetch<AttendanceDto>(
  () => `${apiBase.value}/attendance`,
  {
    key: computed(() => `attendance-${assembly.value?.id ?? "none"}`),
    immediate: allowed.value,
    dedupe: "defer",
  },
);

// A new or corrected headcount changes who attended. Never joining a read
// already on its way, which may have left before the count (REC-8).
const stopLive = onLive((events) => {
  if (!allowed.value || !affectsHeadcounts(events)) return;
  void current.liveRefresh(`attendance-${assembly.value?.id ?? "none"}`, () =>
    refresh({ dedupe: "cancel" }),
  );
});
onScopeDispose(stopLive);

const labels = {
  kind: (kind: HeadcountMemberDto["kind"]) => t(`shell.memberKinds.${kind}`),
  guest: (role: AttendanceGuestDto["role"]) => t(`shell.roles.${role}`),
};

/** The members, then the guests, as the table, the copy and Excel read. */
const rows = computed<AttendanceRow[]>(() =>
  data.value ? attendanceRows(data.value, labels) : [],
);

const headers = computed(() => [
  t("attendance.columns.kind"),
  t("attendance.columns.acronym"),
  t("attendance.columns.name"),
  t("attendance.columns.university"),
]);

const columns = computed<TableColumn<AttendanceRow>[]>(() => [
  { accessorKey: "kind", header: headers.value[0] },
  { accessorKey: "acronym", header: headers.value[1] },
  { accessorKey: "name", header: headers.value[2] },
  { accessorKey: "university", header: headers.value[3] },
]);

const summary = computed(() =>
  data.value
    ? t(
        "attendance.summary",
        {
          count: rows.value.length,
          headcounts: t(
            "attendance.headcounts",
            { count: data.value.headcounts },
            data.value.headcounts,
          ),
        },
        rows.value.length,
      )
    : "",
);

async function copyList(): Promise<void> {
  try {
    await copy(attendanceTsv(headers.value, attendanceCells(rows.value)));
    toast.add({
      title: t("attendance.copied"),
      color: "success",
      icon: "i-lucide-clipboard-check",
    });
  } catch {
    toast.add({
      title: t("attendance.copyFailed"),
      color: "error",
      icon: "i-lucide-circle-alert",
    });
  }
}

const exporting = ref(false);

async function exportList(): Promise<void> {
  if (!assembly.value || exporting.value) return;
  exporting.value = true;
  try {
    const at = new Date();
    const title = t("attendance.export.title", {
      assembly: assemblyLabel(assembly.value),
    });
    await downloadXlsx(
      attendanceWorkbook({
        title,
        // When it was exported, as the control sheet's Excel says it (ASI-1).
        lines: [
          summary.value,
          t("controlSheet.export.exportedAt", {
            date: formatDate(at, { locale: locale.value }),
            time: formatTime(at, { locale: locale.value }),
          }),
        ],
        sheetName: t("attendance.title"),
        headers: headers.value,
        rows: attendanceCells(rows.value),
        at,
      }),
      attendanceFileName(
        t("attendance.export.filePrefix"),
        assembly.value.slug,
        at,
      ),
    );
  } catch (cause) {
    api.notifyError(cause, "attendance.export.failed");
  } finally {
    exporting.value = false;
  }
}
</script>

<template>
  <div v-if="assembly" class="space-y-6">
    <CommonEmptyState
      v-if="!allowed"
      icon="i-lucide-shield-x"
      :title="t('attendance.forbiddenTitle')"
      :description="t('attendance.forbiddenDescription')"
      variant="outline"
    />

    <template v-else>
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0 space-y-1">
          <h2 class="text-highlighted text-xl font-semibold">
            {{ t("attendance.title") }}
          </h2>
          <p class="text-muted max-w-3xl text-sm">
            {{ t("attendance.intro") }}
          </p>
        </div>
        <div v-if="rows.length > 0" class="flex flex-wrap gap-2">
          <UButton
            color="neutral"
            variant="outline"
            icon="i-lucide-clipboard-copy"
            :label="t('attendance.copy')"
            @click="copyList"
          />
          <UButton
            icon="i-lucide-file-spreadsheet"
            :label="t('attendance.export.action')"
            :loading="exporting"
            @click="exportList"
          />
        </div>
      </div>

      <div v-if="pending && !data" class="space-y-3" role="status">
        <span class="sr-only">{{ t("attendance.loading") }}</span>
        <USkeleton
          v-for="n in 4"
          :key="n"
          aria-hidden="true"
          class="h-10 w-full"
        />
      </div>

      <UAlert
        v-else-if="error && !data"
        color="error"
        variant="subtle"
        icon="i-lucide-circle-alert"
        :title="t('attendance.loadError')"
        :actions="[
          {
            label: t('review.retry'),
            color: 'error',
            variant: 'outline',
            onClick: () => {
              void refresh();
            },
          },
        ]"
        role="alert"
      />

      <CommonEmptyState
        v-else-if="rows.length === 0"
        icon="i-lucide-user-check"
        :title="t('attendance.emptyTitle')"
        :description="t('attendance.emptyDescription')"
        variant="outline"
      />

      <template v-else>
        <p class="text-muted text-sm">{{ summary }}</p>
        <UTable
          :data="rows"
          :columns="columns"
          :aria-label="t('attendance.title')"
          class="border-default rounded-lg border"
          :ui="{ thead: 'bg-default', td: 'align-middle whitespace-normal' }"
        >
          <template #acronym-cell="{ row }">
            <span class="text-highlighted font-semibold tracking-wide">
              {{ row.original.acronym }}
            </span>
          </template>
        </UTable>
      </template>
    </template>
  </div>
</template>
