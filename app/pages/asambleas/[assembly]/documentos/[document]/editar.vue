<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import type { AssemblyDto, DocumentDto } from "~~/shared/types/api";
import { isPastDeadline } from "~~/shared/utils/calendar";
import { presentationDeadlineExempt } from "~~/shared/utils/documentStateRules";
import type { MilestoneKey } from "~~/shared/constants/domain";
import {
  closesForMembers,
  lateAfterAt,
  presentationDeadlineAt,
} from "~~/shared/utils/documentDeadline";
import { errorStatus } from "~/composables/api/useApi";
import { documentPagePath } from "~/composables/document/documentLinks";
import {
  assemblyApi,
  documentApi as documentApiPath,
} from "~/composables/document/-apiPaths";
import {
  formatMemberList,
  isDocumentPresenter,
  presenterPartners,
} from "~/composables/document/documentPresenters";
import { formatDateTime } from "~/utils/format";
import {
  addAnotherPath,
  originOf,
  originPath,
} from "~/composables/document/agendaReturn";

/**
 * Authoring and management of a document (inside the assembly hub).
 *
 * Presenters use it while their draft is editable (`can.edit`), as a short
 * guided page in three numbered steps: 1) what it is (metadata), 2) the text
 * (upload a Word file, write it, or upload the PDF of a `file` document) and
 * 3) "Enviar a la Secretaría" ("Volver a enviar" after a correction). A banner
 * says where the draft stands: expected by a date, or sent back with the
 * Secretaría's correction note. Co-presenters edit the draft like the main
 * presenter; the page tells each of them who they prepare it with and who
 * answers the amendments. Sending saves the data of step 1 and the
 * text first, so the presenter never has to press "Guardar" before it; while
 * the text is still missing the send button stays secondary, so the Word
 * upload is the one main action.
 *
 * Secretaría (`can.manage`) keeps it at every stage: before publication it
 * validates and publishes a presented document or asks for a correction
 * (with a note, back to draft). Publishing is the header's main action only
 * when there is something to validate or publish again, or the Secretaría
 * prepares the text itself; a draft still in a member's hands keeps its
 * "Publicar ahora" in the "Más" menu. Once the text is frozen the editor is hidden
 * and the metadata form (advanced options folded; on the page under the
 * «Texto publicado» notice for a text, not in the drawer) and the status actions
 * (withdraw, postpone, publish again, delete before publication) remain.
 * Anyone else is sent to the document workspace, and so is the Secretaría
 * once the assembly is closed, but for an Admin (`AssemblyDto.can.write`).
 *
 * Opened right after adding the document on the home page or the agenda
 * (`?desde=inicio`, `?desde=orden-del-dia`), the header offers "Guardar y
 * añadir otro" (the way back is the breadcrumb row), the dialog offers "Publicar y añadir
 * otro" ("Enviar y presentar otro"), and publishing or deleting returns
 * there (the agenda organized, at the item); the success toast links to the
 * document instead. "… y añadir otro" comes back with the new-document
 * modal open on the next item.
 *
 * A failed refresh never unmounts the editor: useDocument keeps the last
 * document loaded and the page keeps the last assembly, and the failure is
 * shown inline. The error state is only for a document that never loaded.
 */

const route = useRoute();
const { t, locale } = useI18n();
const toast = useToast();
const { send, notifyError, isConflict } = useApi();
const { assembly: hubAssembly, sectionPath } = useCurrentAssembly();
const me = useMe();
const now = useAppNow();

// Last assembly loaded: a failed hub refresh must not unmount the editor.
const lastAssembly = shallowRef<AssemblyDto | null>(hubAssembly.value);
watch(hubAssembly, (value) => {
  if (value) lastAssembly.value = value;
});
const assembly = computed(() => hubAssembly.value ?? lastAssembly.value);

const assemblyParam = computed(() => String(route.params.assembly ?? ""));
const documentParam = computed(() => String(route.params.document ?? ""));

const { document, pending, error, stale, refresh } = await useDocument(
  assemblyParam,
  documentParam,
);

// Names the document in the breadcrumb row, from the DTO loaded above.
useDocumentBreadcrumb(document, error);

/**
 * Secretaría-level management (document:manage) at any stage, while the
 * assembly takes changes (a closed one only from an Admin).
 */
const manager = computed(
  () =>
    Boolean(document.value?.can.manage) && assembly.value?.can.write === true,
);
/** A presenter preparing their draft: the guided, numbered layout. */
const guided = computed(
  () => Boolean(document.value?.can.edit) && !manager.value,
);
/** The working text (or the draft's PDF) can still change. */
const textEditable = computed(() => Boolean(document.value?.can.edit));
/** Who may stay on this page; undefined until the document loads. */
const canAccess = computed(() => {
  const capabilities = document.value?.can;
  if (!capabilities || !assembly.value) return undefined;
  return capabilities.edit || manager.value;
});

const documentApi = computed(() =>
  documentApiPath(
    assemblyApi(assembly.value?.id ?? assemblyParam.value),
    document.value?.id ?? documentParam.value,
  ),
);

const workspacePath = computed(() =>
  documentPagePath(sectionPath(), document.value?.slug ?? documentParam.value),
);
const documentsPath = computed(() => sectionPath("documentos"));

/**
 * Opened right after adding it on the home page or the agenda: the way
 * back is there, and "… y añadir otro" returns with the new-document modal
 * open on the next item.
 */
const origin = computed(() => originOf(route.query));
const fromOrigin = computed(() => origin.value !== null);
const originReturnPath = computed(() =>
  originPath(
    origin.value ?? "agenda",
    sectionPath(),
    document.value?.agendaItemId ?? "",
  ),
);
const addAnotherTarget = computed(() =>
  addAnotherPath(
    origin.value ?? "agenda",
    sectionPath(),
    document.value?.agendaItemId ?? "",
  ),
);
/** i18n keys of the state shown while going back there. */
const originLabels = computed(() =>
  origin.value === "home"
    ? { returning: "document.authoring.returningToHome" }
    : { returning: "document.authoring.returningToAgenda" },
);

useHead({
  title: () =>
    document.value
      ? `${t("document.authoring.pageTitle")}: ${document.value.title}`
      : t("document.authoring.pageTitle"),
});

// Leaving -------------------------------------------------------------------

/**
 * Set when this page navigates away on purpose: no unsaved-changes prompt, and
 * the template shows the redirecting state rather than the document (which a
 * live refresh may already report as gone, e.g. a 404 right after a delete).
 */
const leaving = ref(false);
/** Accessible label of the redirecting state (where the page is going). */
const leavingLabel = ref("document.authoring.redirecting");

async function leaveTo(
  path: string,
  labelKey = "document.authoring.redirecting",
): Promise<void> {
  leavingLabel.value = labelKey;
  leaving.value = true;
  const failure = await navigateTo(path, { replace: true });
  // A blocked or superseded navigation leaves the user here: show the page.
  if (import.meta.client && failure) leaving.value = false;
}

if (canAccess.value === false) {
  await leaveTo(workspacePath.value);
}

// The text froze (published) or the draft left the presenter's hands
// (submitted, withdrawn). Managers stay to edit metadata and status.
watch(
  [() => document.value?.can.edit, canAccess],
  ([editable, allowed], [before]) => {
    if (leaving.value) return;
    if (editable === false && before === true) {
      toast.add({
        id: "document-not-editable",
        title:
          allowed === false
            ? t("document.authoring.noLongerEditable")
            : t("document.authoring.frozen.notice"),
        color: "info",
        icon: "i-lucide-lock",
      });
    }
    if (allowed === false) void leaveTo(workspacePath.value);
  },
);

// Child state ---------------------------------------------------------------

interface DraftEditorHandle {
  save: () => Promise<boolean>;
  flush: () => void;
  dirty: boolean;
}
const draftEditor = useTemplateRef<DraftEditorHandle>("draftEditor");

interface MetadataFormHandle {
  check: () => Promise<boolean>;
  save: () => Promise<boolean>;
}
const metadataForm = useTemplateRef<MetadataFormHandle>("metadataForm");

const textDirty = ref(false);
const metadataDirty = ref(false);

/**
 * The Secretaría's data drawer: the editor keeps the full width, and the
 * data open over it when needed. The form stays mounted while closed
 * (publishing saves it), and the drawer opens itself when the form has
 * something to show.
 */
const dataPanel = ref(false);

const pdfExport = useTemplateRef<{ start: () => Promise<void> }>("pdfExport");
/** A draft is previewed; a published text is exported as it stands. */
const pdfExportLabel = computed(() =>
  textEditable.value
    ? t("document.authoring.pdfPreview")
    : t("export.exportPdf"),
);

/** First in the Secretaría's "Más acciones": seeing and printing it. */
const menuItems = computed<DropdownMenuItem[]>(() => [
  {
    label: t("document.authoring.backToWorkspace"),
    icon: "i-lucide-file-text",
    to: workspacePath.value,
  },
  ...(isStructured.value
    ? [
        {
          label: pdfExportLabel.value,
          icon: "i-lucide-printer",
          onSelect: () => void pdfExport.value?.start(),
        },
      ]
    : []),
]);

/** Opens the data panel so the form can show what is wrong. */
async function showData(): Promise<void> {
  if (dataInline.value || dataPanel.value) return;
  dataPanel.value = true;
  await nextTick();
}
const draftBlockCount = ref(0);

const isStructured = computed(() => document.value?.format === "structured");
/**
 * A published text is frozen: the data are the page's only task, so the form
 * sits on the page under the notice instead of in the drawer, with no toggle
 * (E-106). Mounted once either way: publishing uses its ref.
 */
const dataInline = computed(() => isStructured.value && !textEditable.value);

// The editor unmounts once the text is frozen; its unsaved state goes too.
watch(textEditable, (editable) => {
  if (!editable) textDirty.value = false;
});

function storeDocument(updated: DocumentDto): void {
  document.value = updated;
}

async function refetch(): Promise<void> {
  await refresh();
}

const refreshing = ref(false);

async function retryRefresh(): Promise<void> {
  if (refreshing.value) return;
  refreshing.value = true;
  try {
    await refresh();
  } finally {
    refreshing.value = false;
  }
}

useLeaveGuard(
  () => !leaving.value && (textDirty.value || metadataDirty.value),
  () => t("document.authoring.leaveConfirm"),
);

// Submit and publish ----------------------------------------------------------

const canSubmit = computed(
  () =>
    document.value?.status === "draft" &&
    document.value.can.edit &&
    !document.value.can.publish,
);
const canPublish = computed(() => Boolean(document.value?.can.publish));
/** Publishing again a withdrawn or postponed document. */
const republish = computed(() => document.value?.publishedAt != null);

/** Publishing a document a presenter sent: the Secretaría validates it. */
const validating = computed(
  () => document.value?.status === "submitted" && !republish.value,
);
const canAskCorrection = computed(
  () => manager.value && document.value?.status === "submitted",
);

/**
 * Publishing as the header's primary action: validating what a presenter
 * sent, publishing again, a text with no presenter (or the manager's own
 * member), or one the Secretaría opened from the agenda to supply the text
 * itself ("Crear y subir el texto"). Otherwise the draft is still with a
 * member, and "Publicar ahora" is a secondary button (DocumentManageActions).
 */
const publishPrimary = computed(() => {
  const current = document.value;
  if (!current || !canPublish.value) return false;
  if (validating.value || republish.value || fromOrigin.value) return true;
  return (
    current.proponent === null ||
    isDocumentPresenter(current, me.member.value?.id)
  );
});

/**
 * A presenter sharing the document with other members: who they are and
 * who the main presenter is (null when presenting it alone).
 */
const partners = computed(() =>
  document.value
    ? presenterPartners(document.value, me.member.value?.id)
    : null,
);
const partnerList = computed(() =>
  formatMemberList(
    partners.value?.others.map((member) => member.acronym) ?? [],
    locale.value,
  ),
);
const partnersAnswer = computed(() => {
  const current = partners.value;
  if (!current?.main) return "";
  return current.mainIsMine
    ? t("document.presenters.mainIsYours", { member: current.main.acronym })
    : t("document.presenters.mainIsOther", { member: current.main.acronym });
});

/** The Secretaría asked for a correction: sending again. */
const resending = computed(() =>
  Boolean(document.value?.correctionRequestedAt),
);

/** Step 2 is still empty: no text (structured) or no PDF (file). */
const contentMissing = computed(() =>
  isStructured.value ? draftBlockCount.value === 0 : !document.value?.fileUrl,
);

const dialogMode = ref<"submit" | "publish">("publish");
const dialogOpen = ref(false);
const acting = ref(false);
/** A status change or a deletion from the manage menu is running. */
const managing = ref(false);
const busy = computed(() => acting.value || managing.value);
const actionStatus = ref("");

/**
 * i18n namespace of the dialog action ("submit", "publish", "validate",
 * "republish").
 */
function actionKey(mode: "submit" | "publish"): string {
  if (mode === "submit") return mode;
  if (republish.value) return "republish";
  return validating.value ? "validate" : "publish";
}

async function openDialog(mode: "submit" | "publish"): Promise<void> {
  draftEditor.value?.flush();
  // Invalid data: point at the field instead of opening the dialog (they
  // are saved on confirm, and a modal would keep the focus away from it).
  const form = metadataForm.value;
  if (metadataDirty.value && form && !(await form.check())) {
    // Hidden, the field it points at cannot take the focus: show it.
    if (!dataPanel.value) {
      await showData();
      await form.check();
    }
    return;
  }
  dialogMode.value = mode;
  dialogOpen.value = true;
}

/**
 * Saves the data and the text before leaving: true when everything on screen
 * is stored (otherwise the form or the editor says why).
 */
async function saveEverything(): Promise<boolean> {
  draftEditor.value?.flush();
  if (metadataDirty.value && metadataForm.value) {
    if (!(await metadataForm.value.save())) {
      await showData();
      return false;
    }
    await nextTick();
  }
  if (isStructured.value && textEditable.value && draftEditor.value) {
    const saved = await draftEditor.value.save();
    if (!saved || draftEditor.value?.dirty) return false;
  }
  return true;
}

/** "Guardar y añadir otro": keep the draft as it is and go on. */
async function saveAndAddAnother(): Promise<void> {
  if (acting.value) return;
  acting.value = true;
  try {
    if (!(await saveEverything())) return;
    toast.add({
      title: t("document.authoring.savedForLater"),
      color: "success",
      icon: "i-lucide-check",
    });
    await leaveTo(addAnotherTarget.value, originLabels.value.returning);
  } finally {
    acting.value = false;
  }
}

async function confirmAction(addAnother = false): Promise<void> {
  const current = document.value;
  if (!current || acting.value) return;
  const mode = dialogMode.value;
  const key = actionKey(mode);
  acting.value = true;
  actionStatus.value = t(`document.${key}.working`);
  try {
    // The data first: its PUT locks on updatedAt, the text on its hash.
    if (metadataDirty.value && metadataForm.value) {
      const saved = await metadataForm.value.save();
      if (!saved) {
        // The form shows why (field errors or a conflict notice).
        actionStatus.value = "";
        dialogOpen.value = false;
        await showData();
        return;
      }
      await nextTick();
    }
    if (isStructured.value && draftEditor.value) {
      const saved = await draftEditor.value.save();
      // Never freeze or submit an older copy than the one on screen.
      if (!saved || draftEditor.value?.dirty) {
        // The editor explains why (conflict panel or toast); show it.
        actionStatus.value = "";
        dialogOpen.value = false;
        return;
      }
    }
    const updated = await send<DocumentDto>(`${documentApi.value}/${mode}`, {
      body: { updatedAt: document.value?.updatedAt ?? current.updatedAt },
    });
    const next = addAnother && fromOrigin.value;
    const stays = mode === "submit" && updated.can.edit && !next;
    // Published from the home page or the agenda: back there, or on to the
    // next document with "… y añadir otro".
    const toOrigin =
      !stays && (next || (mode === "publish" && fromOrigin.value));
    const destination = next
      ? addAnotherTarget.value
      : toOrigin
        ? originReturnPath.value
        : workspacePath.value;
    const published = workspacePath.value;
    if (!stays) leaving.value = true;
    storeDocument(updated);
    dialogOpen.value = false;
    // The toast says it: the live region would read it twice.
    actionStatus.value = "";
    toast.add({
      title: t(`document.${key}.success`),
      description:
        mode === "publish" && updated.reference
          ? t("document.publish.successReference", {
              reference: updated.reference,
            })
          : undefined,
      color: "success",
      icon: "i-lucide-check",
      actions: toOrigin
        ? [
            {
              label: t("document.authoring.backToWorkspace"),
              color: "neutral",
              variant: "outline",
              onClick: () => {
                void navigateTo(published);
              },
            },
          ]
        : undefined,
    });
    if (!stays) {
      await leaveTo(
        destination,
        toOrigin
          ? originLabels.value.returning
          : "document.authoring.redirecting",
      );
    }
  } catch (failure) {
    actionStatus.value = "";
    notifyError(failure, `document.${mode}.error`);
    if (isConflict(failure)) await refetch();
  } finally {
    acting.value = false;
  }
}

// Correction --------------------------------------------------------------

const correctionOpen = ref(false);

// Deadlines for presenters ----------------------------------------------------

// Shared with the hub's agenda pages and the metadata form (same key).
const { data: agenda } = useAssemblyAgenda();

/**
 * Not bound by the calendar's deadline for presenting documents (the
 * server's rule, presentationDeadlineExempt in
 * shared/utils/documentStateRules.ts): a document the Secretaría expects,
 * because it set an internal deadline (`dueAt`, which governs instead) or
 * put it under an item that takes no submissions, and a draft sent back for
 * a correction, which reopens the presentation. The automatic sub-item of a
 * document presented under an item that takes them never exempts it.
 */
const deadlineExempt = computed(() => {
  const current = document.value;
  if (!current) return false;
  return presentationDeadlineExempt(
    current,
    agenda.value?.items.find(
      (candidate) => candidate.id === current.agendaItemId,
    ),
  );
});

/**
 * A report never closes for members (closesForMembers): its deadline only
 * says when it starts to read late, and step 3 names it so.
 */
const lateOnly = computed(() =>
  document.value ? !closesForMembers(document.value.kind) : false,
);

/**
 * The calendar's deadline for this document, when it applies: the one that
 * closes its presentation (presentationDeadlineAt: its kind's own, or
 * `documents_close` when the assembly lacks it, as the server reads it), or
 * for a report the one after which it reads late (lateAfterAt).
 */
const calendarDeadline = computed(() => {
  const current = document.value;
  if (deadlineExempt.value || !current) return null;
  const milestones = assembly.value?.milestones ?? [];
  const at = (key: MilestoneKey) =>
    milestones.find((m) => m.key === key)?.at ?? null;
  return lateOnly.value
    ? lateAfterAt(current.kind, at)
    : presentationDeadlineAt(current.kind, at);
});

/** That deadline has passed (its own minute still on time). */
const calendarDeadlinePassed = computed(() =>
  Boolean(
    calendarDeadline.value && isPastDeadline(calendarDeadline.value, now.value),
  ),
);

/**
 * The calendar's deadline has passed for this presenter (presentationClosed
 * on the server, which would refuse the submission): step 3 says so instead
 * of offering «Enviar». Never for a report, which is only sent late. Only
 * once the agenda is loaded, since until then an item that takes no
 * submissions cannot exempt the document.
 */
const presentationClosed = computed(() =>
  Boolean(agenda.value && !lateOnly.value && calendarDeadlinePassed.value),
);

/** The internal deadline, unless a correction made a passed one moot. */
const shownDueAt = computed(() => {
  const due = document.value?.dueAt ?? null;
  if (!due || !resending.value) return due;
  return new Date(due).getTime() > now.value ? due : null;
});

const loadErrorStatus = computed(() => errorStatus(error.value));

/** The voted PDF of a `file` document can no longer be replaced. */
const fileReplaceable = computed(() => document.value?.finalVote == null);

// Manage actions ----------------------------------------------------------

async function onDeleted(): Promise<void> {
  // Unsaved edits die with the document; never prompt for them.
  if (fromOrigin.value) {
    await leaveTo(originReturnPath.value, originLabels.value.returning);
    return;
  }
  await leaveTo(documentsPath.value, "document.authoring.returningToDocuments");
}
</script>

<template>
  <div class="space-y-6">
    <!--
      Leaving after a delete, publish or submit: a live refresh may already
      have dropped the document (404), so never flash the not-found state.
    -->
    <div v-if="leaving" class="space-y-3" role="status">
      <span class="sr-only">{{ t(leavingLabel) }}</span>
      <USkeleton aria-hidden="true" class="h-8 w-2/3" />
      <USkeleton aria-hidden="true" class="h-64 w-full" />
    </div>

    <div v-else-if="!document && pending" class="space-y-4" role="status">
      <!-- Loading -->
      <span class="sr-only">{{ t("document.authoring.loading") }}</span>
      <USkeleton aria-hidden="true" class="h-4 w-32" />
      <USkeleton aria-hidden="true" class="h-8 w-3/4 max-w-xl" />
      <div class="flex gap-2">
        <USkeleton aria-hidden="true" class="h-6 w-20" />
        <USkeleton aria-hidden="true" class="h-6 w-28" />
      </div>
      <div class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,22rem)]">
        <USkeleton aria-hidden="true" class="h-96 w-full" />
        <USkeleton aria-hidden="true" class="h-96 w-full" />
      </div>
    </div>

    <template v-else-if="!document">
      <!-- Error -->
      <CommonEmptyState
        :icon="
          loadErrorStatus === 404
            ? 'i-lucide-file-question'
            : 'i-lucide-cloud-off'
        "
        :title="
          loadErrorStatus === 404
            ? t('document.authoring.notFound')
            : t('document.authoring.loadError')
        "
        :description="
          loadErrorStatus === 404
            ? t('document.authoring.notFoundDescription')
            : t('document.authoring.loadErrorDescription')
        "
      >
        <!-- The way back is the breadcrumb row, above -->
        <template v-if="loadErrorStatus !== 404" #action>
          <UButton
            icon="i-lucide-refresh-ccw"
            :label="t('document.authoring.retry')"
            @click="refetch"
          />
        </template>
      </CommonEmptyState>
    </template>

    <div v-else-if="!canAccess || !assembly" class="space-y-3" role="status">
      <!-- Redirecting anyone who can neither edit nor manage -->
      <span class="sr-only">{{ t("document.authoring.redirecting") }}</span>
      <USkeleton aria-hidden="true" class="h-8 w-2/3" />
      <USkeleton aria-hidden="true" class="h-64 w-full" />
    </div>

    <template v-else>
      <!-- The way back is the breadcrumb row; the Secretaría finds
           "Ver documento" in its "Más acciones" menu -->
      <DocumentHeader
        :document="document"
        :assembly="assembly"
        :progress="false"
        :show-answerer="!(guided && partners)"
        :show-kind="false"
      >
        <UButton
          v-if="!manager"
          :to="workspacePath"
          color="neutral"
          variant="ghost"
          icon="i-lucide-file-text"
          :label="t('document.authoring.backToWorkspace')"
        />
        <!-- Adding several in a row: keep this one as it is and go on -->
        <UButton
          v-if="fromOrigin && textEditable"
          color="neutral"
          variant="outline"
          icon="i-lucide-file-plus"
          :label="t('document.authoring.saveAndAddAnother')"
          :disabled="busy"
          @click="saveAndAddAnother"
        />
        <!-- Presenters send from step 3; managers decide here -->
        <UButton
          v-if="publishPrimary"
          :icon="
            republish
              ? 'i-lucide-rotate-ccw'
              : validating
                ? 'i-lucide-badge-check'
                : 'i-lucide-megaphone'
          "
          :label="
            republish
              ? t('document.republish.button')
              : validating
                ? t('document.validate.button')
                : t('document.publish.button')
          "
          :disabled="busy"
          @click="openDialog('publish')"
        />
        <UButton
          v-if="canAskCorrection"
          color="warning"
          variant="outline"
          icon="i-lucide-undo-2"
          :label="t('document.correction.button')"
          :disabled="busy"
          @click="correctionOpen = true"
        />
        <!-- The data beside the text, or out of the way -->
        <DocumentDataToggle
          v-if="!guided && !dataInline"
          v-model:open="dataPanel"
          :dirty="metadataDirty"
        />
        <!-- Managers export the text to check how it prints: started from
             "Más acciones", it shows only while it runs and to download -->
        <ExportButton
          v-if="manager && isStructured"
          ref="pdfExport"
          hide-idle
          :assembly="assembly.id"
          :document="document.id"
          variant="clean"
          :label="pdfExportLabel"
          button-variant="outline"
        />
        <DocumentManageActions
          v-if="manager"
          v-model:busy="managing"
          :document="document"
          :document-api="documentApi"
          :disabled="acting"
          :publishable="canPublish && !publishPrimary"
          :leading-items="menuItems"
          @updated="storeDocument"
          @stale="refetch"
          @deleted="onDeleted"
          @publish="openDialog('publish')"
        />
      </DocumentHeader>

      <p class="sr-only" role="status" aria-live="polite">
        {{ actionStatus }}
      </p>

      <!-- A refresh failed: the last copy (and unsaved edits) stay on screen -->
      <UAlert
        v-if="stale"
        color="warning"
        variant="subtle"
        icon="i-lucide-cloud-off"
        :title="t('document.authoring.refreshError.title')"
        :description="t('document.authoring.refreshError.description')"
        :actions="[
          {
            label: t('document.authoring.retry'),
            color: 'warning',
            variant: 'outline',
            size: 'sm',
            icon: 'i-lucide-refresh-ccw',
            loading: refreshing,
            onClick: retryRefresh,
          },
        ]"
        role="alert"
      />

      <!-- Where it stands and what comes next (draft, sent, correction) -->
      <DocumentProgressBanner
        :document="document"
        :audience="guided ? 'presenter' : 'manager'"
        :text-on-screen="textEditable"
      />
      <UAlert
        v-if="
          document.status === 'withdrawn' || document.status === 'postponed'
        "
        color="neutral"
        variant="subtle"
        icon="i-lucide-archive"
        :title="t(`document.authoring.inactive.${document.status}`)"
        :description="
          canPublish ? t('document.republish.description') : undefined
        "
      />

      <!-- Co-presenters: who they prepare it with, who answers -->
      <p
        v-if="guided && partners"
        class="text-default flex max-w-4xl items-start gap-2 text-sm"
        data-testid="document-partners"
      >
        <UIcon
          name="i-lucide-users"
          class="text-muted mt-0.5 size-4 shrink-0"
          aria-hidden="true"
        />
        <span>
          {{ t("document.presenters.workingWith", { members: partnerList }) }}
          {{ partnersAnswer }}
        </span>
      </p>

      <!-- Presenters: three numbered steps -->
      <div v-if="guided" class="max-w-4xl space-y-8">
        <section class="space-y-3" aria-labelledby="document-step-what">
          <h3
            id="document-step-what"
            class="text-highlighted flex items-center gap-2 text-base font-semibold"
          >
            <span
              class="bg-primary text-inverted inline-flex size-6 items-center justify-center rounded-full text-xs tabular-nums"
              aria-hidden="true"
              >1</span
            >
            {{ t("document.authoring.steps.what") }}
          </h3>
          <UCard :ui="{ body: 'p-4 sm:p-5' }">
            <DocumentMetadataForm
              ref="metadataForm"
              v-model:dirty="metadataDirty"
              :document="document"
              :assembly="assembly"
              secondary-save
              @saved="storeDocument"
              @stale="refetch"
            />
          </UCard>
        </section>

        <section class="space-y-3" aria-labelledby="document-step-text">
          <h3
            id="document-step-text"
            class="text-highlighted flex items-center gap-2 text-base font-semibold"
          >
            <span
              class="bg-primary text-inverted inline-flex size-6 items-center justify-center rounded-full text-xs tabular-nums"
              aria-hidden="true"
              >2</span
            >
            {{
              isStructured
                ? t("document.authoring.steps.text")
                : t("document.authoring.steps.pdf")
            }}
          </h3>
          <!-- A PDF says so above it; a text offers the switch beside the
               editor's buttons -->
          <DocumentFormatSwitch
            v-if="textEditable && !isStructured"
            :document="document"
            :document-api="documentApi"
            :disabled="busy"
            :pending="textDirty || metadataDirty"
            @updated="storeDocument"
            @stale="refetch"
          />
          <DocumentDraftEditor
            v-if="isStructured"
            ref="draftEditor"
            v-model:dirty="textDirty"
            v-model:block-count="draftBlockCount"
            :document="document"
            :document-api="documentApi"
            :disabled="busy"
            labelledby="document-step-text"
            @saved="storeDocument"
            @stale="refetch"
          >
            <template #actions>
              <DocumentFormatSwitch
                compact
                :document="document"
                :document-api="documentApi"
                :disabled="busy"
                :pending="textDirty || metadataDirty"
                @updated="storeDocument"
                @stale="refetch"
              />
            </template>
          </DocumentDraftEditor>
          <DocumentFileUpload
            v-else
            :document="document"
            :document-api="documentApi"
            :disabled="busy"
            :replaceable="fileReplaceable"
            @uploaded="storeDocument"
            @stale="refetch"
          />
        </section>

        <section class="space-y-3" aria-labelledby="document-step-send">
          <h3
            id="document-step-send"
            class="text-highlighted flex items-center gap-2 text-base font-semibold"
          >
            <span
              class="bg-primary text-inverted inline-flex size-6 items-center justify-center rounded-full text-xs tabular-nums"
              aria-hidden="true"
              >3</span
            >
            {{ t("document.authoring.steps.send") }}
          </h3>
          <UCard :ui="{ body: 'p-4 sm:p-5 space-y-4' }">
            <p
              v-if="!(canSubmit && presentationClosed)"
              class="text-default text-sm"
            >
              {{ t("document.authoring.sendHelp") }}
            </p>
            <dl
              v-if="shownDueAt || calendarDeadline"
              class="grid gap-3 text-sm sm:grid-cols-2"
            >
              <div v-if="shownDueAt">
                <dt class="text-muted text-xs font-medium">
                  {{ t("document.authoring.dueAt") }}
                </dt>
                <dd class="text-highlighted font-medium">
                  {{ formatDateTime(shownDueAt, { style: "long", locale }) }}
                </dd>
                <dd>
                  <CommonCountdown
                    :to="shownDueAt"
                    :urgent-hours="48"
                    icon="i-lucide-hourglass"
                  />
                </dd>
              </div>
              <div v-if="calendarDeadline">
                <dt class="text-muted text-xs font-medium">
                  {{
                    lateOnly
                      ? t("document.submit.reportDeadline")
                      : t("document.submit.deadline")
                  }}
                </dt>
                <dd class="text-highlighted font-medium">
                  {{
                    formatDateTime(calendarDeadline, { style: "long", locale })
                  }}
                </dd>
                <dd
                  v-if="lateOnly && calendarDeadlinePassed"
                  class="text-muted"
                >
                  {{ t("document.submit.reportLate") }}
                </dd>
                <dd v-else>
                  <CommonCountdown
                    :to="calendarDeadline"
                    :urgent-hours="48"
                    icon="i-lucide-hourglass"
                  />
                </dd>
              </div>
            </dl>
            <p
              v-if="canSubmit && presentationClosed"
              class="text-muted flex items-start gap-2 text-sm"
            >
              <UIcon
                name="i-lucide-calendar-x"
                class="mt-0.5 size-4 shrink-0"
                aria-hidden="true"
              />
              {{ t("document.authoring.sendClosed") }}
            </p>
            <template v-else-if="canSubmit">
              <!-- Until step 2 has text, the Word upload is the main action -->
              <p
                v-if="contentMissing"
                id="document-send-hint"
                class="text-muted flex items-start gap-2 text-sm"
              >
                <UIcon
                  name="i-lucide-arrow-up"
                  class="mt-0.5 size-4 shrink-0"
                  aria-hidden="true"
                />
                {{
                  isStructured
                    ? t("document.authoring.sendNeedsText")
                    : t("document.authoring.sendNeedsPdf")
                }}
              </p>
              <UButton
                size="lg"
                icon="i-lucide-send"
                :color="contentMissing ? 'neutral' : 'primary'"
                :variant="contentMissing ? 'outline' : 'solid'"
                :label="
                  resending
                    ? t('document.submit.resend')
                    : t('document.submit.button')
                "
                :disabled="busy"
                :aria-describedby="
                  contentMissing ? 'document-send-hint' : undefined
                "
                @click="openDialog('submit')"
              />
            </template>
          </UCard>
        </section>
      </div>

      <div v-else>
        <!-- Secretaría: the text across the page, the data in a drawer -->
        <div class="min-w-0 space-y-4">
          <!-- A PDF says so above it; a text offers the switch beside the
               editor's buttons -->
          <DocumentFormatSwitch
            v-if="textEditable && !isStructured"
            :document="document"
            :document-api="documentApi"
            :disabled="busy"
            :pending="textDirty || metadataDirty"
            @updated="storeDocument"
            @stale="refetch"
          />
          <DocumentDraftEditor
            v-if="isStructured && textEditable"
            ref="draftEditor"
            v-model:dirty="textDirty"
            v-model:block-count="draftBlockCount"
            :document="document"
            :document-api="documentApi"
            :disabled="busy"
            @saved="storeDocument"
            @stale="refetch"
          >
            <template #actions>
              <DocumentFormatSwitch
                compact
                :document="document"
                :document-api="documentApi"
                :disabled="busy"
                :pending="textDirty || metadataDirty"
                @updated="storeDocument"
                @stale="refetch"
              />
            </template>
          </DocumentDraftEditor>
          <section
            v-else-if="isStructured"
            class="space-y-3"
            aria-labelledby="document-text-frozen"
          >
            <!-- Published text: frozen, changed only through amendments -->
            <div class="min-w-0">
              <h3
                id="document-text-frozen"
                class="text-highlighted text-base font-semibold"
              >
                {{ t("document.authoring.text") }}
              </h3>
              <DocumentContentStats
                v-if="document.baseVersion"
                :blocks="document.baseVersion.blocks"
              />
            </div>
            <!-- «Ver documento» is in «Más acciones» (E-106). -->
            <UAlert
              class="max-w-3xl"
              color="info"
              variant="subtle"
              icon="i-lucide-lock"
              :title="t('document.authoring.frozen.title')"
              :description="t('document.authoring.frozen.description')"
            />
          </section>
          <!-- Frozen text: the data on the page, the only task left (E-106) -->
          <section
            v-if="dataInline"
            class="max-w-3xl space-y-3"
            aria-labelledby="document-data-inline"
          >
            <h3
              id="document-data-inline"
              class="text-highlighted text-base font-semibold"
            >
              {{ t("document.metadata.heading") }}
            </h3>
            <UCard :ui="{ body: 'p-4 sm:p-5' }">
              <DocumentMetadataForm
                ref="metadataForm"
                v-model:dirty="metadataDirty"
                :document="document"
                :assembly="assembly"
                :secondary-save="publishPrimary"
                @saved="storeDocument"
                @stale="refetch"
              />
            </UCard>
          </section>
          <section v-else class="space-y-3" aria-labelledby="document-file">
            <h3
              id="document-file"
              class="text-highlighted text-base font-semibold"
            >
              {{ t("document.file.title") }}
            </h3>
            <UAlert
              v-if="!textEditable"
              color="info"
              variant="subtle"
              icon="i-lucide-lock"
              :title="t('document.authoring.frozen.fileTitle')"
              :description="
                fileReplaceable
                  ? t('document.authoring.frozen.fileDescription')
                  : t('document.authoring.frozen.fileVoted')
              "
            />
            <DocumentFileUpload
              :document="document"
              :document-api="documentApi"
              :disabled="busy"
              :replaceable="fileReplaceable"
              @uploaded="storeDocument"
              @stale="refetch"
            />
            <DocumentFileVersions
              v-if="manager"
              :document-api="documentApi"
              :file-url="document.fileUrl"
            />
          </section>
        </div>

        <!-- Kept mounted while closed: publishing saves and checks it, and
             what was typed in it survives closing the drawer. Not with the
             text frozen: the form is on the page then (dataInline). -->
        <USlideover
          v-if="!dataInline"
          v-model:open="dataPanel"
          :title="t('document.metadata.heading')"
          :unmount-on-hide="false"
        >
          <template #body>
            <div id="document-data-panel">
              <!-- Publishing saves the data first: then it is the main action -->
              <DocumentMetadataForm
                ref="metadataForm"
                v-model:dirty="metadataDirty"
                :document="document"
                :assembly="assembly"
                :secondary-save="publishPrimary"
                @saved="storeDocument"
                @stale="refetch"
              />
            </div>
          </template>
        </USlideover>
      </div>

      <DocumentPublishDialog
        v-model:open="dialogOpen"
        :mode="dialogMode"
        :document="document"
        :assembly="assembly"
        :block-count="draftBlockCount"
        :text-dirty="textDirty"
        :metadata-dirty="metadataDirty"
        :manager="manager"
        :deadline-exempt="deadlineExempt"
        :busy="acting"
        :add-another="fromOrigin"
        @confirm="confirmAction"
      />

      <DocumentCorrectionDialog
        v-if="manager"
        v-model:open="correctionOpen"
        :document="document"
        :document-api="documentApi"
        @corrected="storeDocument"
        @stale="refetch"
      />
    </template>
  </div>
</template>
