<script setup lang="ts">
import type { FormError } from "@nuxt/ui";
import { toZoned } from "@internationalized/date";
import type { CalendarDateTime } from "@internationalized/date";
import { ALL_ASSEMBLY_TYPES } from "~~/shared/constants/assemblyTypes";
import type { AssemblyType } from "~~/shared/constants/assemblyTypes";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import { ASSEMBLY_NUMBER_TAKEN_REASON } from "~~/shared/constants/errorReasons";
import { errorPayload } from "~/composables/api/useApi";
import type {
  AssemblyCreateBody,
  AssemblyDto,
  AssemblyListDto,
  AssemblySummaryDto,
  DriveStatusDto,
} from "~~/shared/types/api";
import { isDriveAssemblyFolderName } from "~~/shared/utils/driveFolderName";
import { ASSEMBLY_LOCATION_MAX_LENGTH } from "~~/shared/constants/assembly";
import type { DriveFolderMode } from "./DriveFolderChoice.vue";
import { assemblyPath } from "~/components/shell/Navigation.vue";
import { intlLocale } from "~/utils/format";

/**
 * Creates an assembly (`assembly:create`). The type is chosen from cards
 * that are all in view, not a dropdown. Dates are typed as Madrid wall
 * time, whatever the device's time zone, and sent as ISO instants. With
 * the server's Drive account, and for whoever also manages assemblies, it
 * offers the assembly's folder in the shared drive: made by the platform,
 * a pasted link, or not now; asked for once the assembly exists, so a
 * refusal there leaves the assembly made and says where to finish. On
 * success it emits `created` and, unless `navigate` is false, opens it.
 */
const props = withDefaults(defineProps<{ navigate?: boolean }>(), {
  navigate: true,
});

const open = defineModel<boolean>("open", { default: false });

const emit = defineEmits<{ created: [assembly: AssemblyDto] }>();

const { t, locale } = useI18n();

const assemblyLabel = useAssemblyLabel();
const localePath = useLocalePath();
const toast = useToast();
const api = useApi();
const { can } = useMe();
const driveRequests = useDriveFolderRequests();

interface FormState {
  type: AssemblyType;
  number: number | null;
  location: string;
  applyDefaultCalendar: boolean;
}

const state = reactive<FormState>({
  type: "AGO",
  number: null,
  location: "",
  applyDefaultCalendar: true,
});

// Date objects of @internationalized/date use private class fields, which
// break behind a reactive proxy: keep them in shallow refs.
const start = shallowRef<CalendarDateTime>();
const end = shallowRef<CalendarDateTime>();

// The folder in Drive: offered when the server has the account and the
// user may bind it (`assembly:manage`, the Drive endpoints' permission).
const driveConfigured = ref(false);
const driveMode = ref<DriveFolderMode>("create");
const driveName = ref("");
const driveLink = ref("");
const driveOffered = computed(
  () => driveConfigured.value && can(PERMISSION_KEYS.ASSEMBLY_MANAGE),
);

async function loadDriveStatus(): Promise<void> {
  if (!can(PERMISSION_KEYS.ASSEMBLY_MANAGE)) return;
  try {
    driveConfigured.value = (
      await api.get<DriveStatusDto>("/api/drive")
    ).configured;
  } catch {
    // Not offered: the folder can be set later in the assembly's settings.
    driveConfigured.value = false;
  }
}

const driveAssembly = computed(() => ({
  type: state.type,
  number: state.number,
  startDate: start.value ? new Date(toIso(start.value)) : null,
  location: state.location,
}));

const formRef = useTemplateRef("createForm");

// The folder's fields change without a form event (the suggested name
// follows the dates): an error shown on them is checked again.
const DRIVE_FIELDS = ["driveName", "driveLink"];
watch([driveName, driveLink, driveMode], () => {
  const form = formRef.value;
  if (
    !form?.getErrors().some((error) => DRIVE_FIELDS.includes(error.name ?? ""))
  ) {
    return;
  }
  void form.validate({ name: DRIVE_FIELDS, silent: true });
});
const saving = ref(false);
const numberTouched = ref(false);
const suggesting = ref(false);
let suggestionToken = 0;

// The types as cards, all in view: the acronym and what it stands for.
const typeItems = computed(() =>
  ALL_ASSEMBLY_TYPES.map((type) => ({
    label: type,
    description: t(`assemblies.types.${type}`),
    value: type,
  })),
);
const typeCardsUi = { fieldset: "grid gap-2 sm:grid-cols-3" };

function reset(): void {
  Object.assign(state, {
    type: "AGO",
    number: null,
    location: "",
    applyDefaultCalendar: true,
  } satisfies FormState);
  start.value = undefined;
  end.value = undefined;
  numberTouched.value = false;
  driveMode.value = "create";
  driveName.value = "";
  driveLink.value = "";
}

/** Proposes the next number of the type, unless the user typed one. */
async function suggestNumber(): Promise<void> {
  const token = ++suggestionToken;
  suggesting.value = true;
  try {
    const list = await api.get<AssemblyListDto>("/api/assemblies", {
      type: state.type,
      page: 1,
    });
    if (token !== suggestionToken || numberTouched.value) return;
    const highest = list.items.reduce(
      (max: number, item: AssemblySummaryDto) =>
        item.type === state.type ? Math.max(max, item.number) : max,
      0,
    );
    state.number = highest + 1;
  } catch {
    // The suggestion is a convenience; the user can type the number.
  } finally {
    if (token === suggestionToken) suggesting.value = false;
  }
}

watch(open, (isOpen) => {
  if (!isOpen) return;
  reset();
  void suggestNumber();
  void loadDriveStatus();
});

watch(
  () => state.type,
  () => {
    if (open.value && !numberTouched.value) void suggestNumber();
  },
);

function onNumberInput(value: number | null): void {
  numberTouched.value = true;
  state.number = value;
}

// The end usually falls on the same or a later day: start from the start.
watch(start, (value) => {
  if (value && !end.value) end.value = value;
});

function toIso(value: CalendarDateTime): string {
  return toZoned(value, APP_TIME_ZONE).toAbsoluteString();
}

function validate(value: Partial<FormState>): FormError[] {
  const errors: FormError[] = [];
  if (!value.type) {
    errors.push({
      name: "type",
      message: t("assemblies.create.errors.required"),
    });
  }
  const number = value.number;
  if (number === null || number === undefined) {
    errors.push({
      name: "number",
      message: t("assemblies.create.errors.required"),
    });
  } else if (!Number.isInteger(number) || number < 1 || number > 9999) {
    errors.push({
      name: "number",
      message: t("assemblies.create.errors.number"),
    });
  }
  if (!start.value) {
    errors.push({
      name: "start",
      message: t("assemblies.create.errors.required"),
    });
  }
  if (!end.value) {
    errors.push({
      name: "end",
      message: t("assemblies.create.errors.required"),
    });
  } else if (start.value && end.value.compare(start.value) < 0) {
    errors.push({
      name: "end",
      message: t("assemblies.create.errors.endBeforeStart"),
    });
  }
  const location = value.location?.trim() ?? "";
  if (!location) {
    errors.push({
      name: "location",
      message: t("assemblies.create.errors.required"),
    });
  } else if (location.length > ASSEMBLY_LOCATION_MAX_LENGTH) {
    errors.push({
      name: "location",
      message: t("assemblies.create.errors.tooLong"),
    });
  }
  if (driveOffered.value && driveMode.value === "create" && number) {
    const name = driveName.value.trim();
    if (!name) {
      errors.push({
        name: "driveName",
        message: t("assemblies.create.errors.required"),
      });
    } else if (
      !isDriveAssemblyFolderName(name, { number, type: value.type ?? "AGO" })
    ) {
      errors.push({
        name: "driveName",
        message: t("assembly.drive.choice.nameInvalid", {
          start: `${String(number).padStart(2, "0")} ${value.type ?? "AGO"}`,
        }),
      });
    }
  }
  if (
    driveOffered.value &&
    driveMode.value === "link" &&
    !driveLink.value.trim()
  ) {
    errors.push({
      name: "driveLink",
      message: t("assemblies.create.errors.required"),
    });
  }
  return errors;
}

/**
 * The new assembly's folder, as chosen. A refusal is toasted (the assembly
 * stays made) and says the folder can be set in its settings.
 */
async function setUpDrive(created: AssemblyDto): Promise<void> {
  if (!driveOffered.value || driveMode.value === "skip") return;
  const apiBase = `/api/assemblies/${encodeURIComponent(created.id)}`;
  if (driveMode.value === "create") {
    await driveRequests.createFolder(
      apiBase,
      driveName.value.trim(),
      null,
      "assemblies.create.driveFailed",
    );
  } else {
    await driveRequests.bindLink(
      apiBase,
      driveLink.value.trim(),
      null,
      "assemblies.create.driveFailed",
    );
  }
}

async function submit(): Promise<void> {
  if (!start.value || !end.value || state.number === null) return;
  const body: AssemblyCreateBody = {
    type: state.type,
    number: state.number,
    startDate: toIso(start.value),
    endDate: toIso(end.value),
    location: state.location.trim(),
    applyDefaultCalendar: state.applyDefaultCalendar,
  };

  saving.value = true;
  try {
    const created = await api.send<AssemblyDto>("/api/assemblies", { body });
    toast.add({
      title: t("assemblies.create.created", {
        assembly: assemblyLabel(created),
      }),
      color: "success",
      icon: "i-lucide-check",
    });
    await setUpDrive(created);
    emit("created", created);
    open.value = false;
    if (props.navigate) {
      await navigateTo(localePath(assemblyPath(created.slug)));
    }
  } catch (error) {
    const refusal = errorPayload(error);
    // By its reason (ERR-3); a bare 409 is how the previous release says it
    // (never the identity-changed 409, which carries its messageKey).
    if (
      refusal.reason === ASSEMBLY_NUMBER_TAKEN_REASON ||
      (refusal.status === 409 && !refusal.reason && !refusal.messageKey)
    ) {
      formRef.value?.setErrors(
        [
          {
            name: "number",
            message: t("assemblies.create.errors.duplicate", {
              type: body.type,
              number: body.number,
            }),
          },
        ],
        "number",
      );
    } else {
      api.notifyError(error, "assemblies.create.errors.failed");
    }
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <UModal
    v-model:open="open"
    :title="t('assemblies.create.title')"
    :description="t('assemblies.create.description')"
    :dismissible="!saving"
    :ui="{ content: 'sm:max-w-xl' }"
  >
    <template #body>
      <UForm
        id="assembly-create-form"
        ref="createForm"
        :state="state"
        :validate="validate"
        :validate-on="['blur', 'change']"
        class="space-y-4"
        @submit="submit"
      >
        <!-- The group names itself (legend): a form field's label cannot
             point at a radio group. -->
        <UFormField name="type">
          <URadioGroup
            v-model="state.type"
            :legend="t('assemblies.create.type')"
            required
            :items="typeItems"
            value-key="value"
            variant="card"
            :ui="typeCardsUi"
            class="w-full"
          />
        </UFormField>

        <UFormField
          :label="t('assemblies.create.number')"
          name="number"
          required
          :help="suggesting ? t('assemblies.create.suggesting') : undefined"
        >
          <UInputNumber
            :model-value="state.number"
            :min="1"
            :max="9999"
            :format-options="{ useGrouping: false }"
            class="w-full sm:w-36"
            @update:model-value="onNumberInput"
          />
        </UFormField>

        <div class="grid gap-4 sm:grid-cols-2">
          <UFormField
            :label="t('assemblies.create.start')"
            name="start"
            required
          >
            <UInputDate
              v-model="start"
              :aria-label="t('assemblies.create.start')"
              :locale="intlLocale(locale)"
              granularity="minute"
              :hour-cycle="24"
              class="w-full"
            />
          </UFormField>

          <UFormField :label="t('assemblies.create.end')" name="end" required>
            <UInputDate
              v-model="end"
              :aria-label="t('assemblies.create.end')"
              :locale="intlLocale(locale)"
              granularity="minute"
              :hour-cycle="24"
              class="w-full"
            />
          </UFormField>
        </div>
        <p class="text-muted -mt-2 text-xs">
          {{ t("assemblies.create.timeZoneHelp") }}
        </p>

        <UFormField
          :label="t('assemblies.create.location')"
          name="location"
          required
        >
          <UInput
            v-model="state.location"
            :placeholder="t('assemblies.create.locationPlaceholder')"
            :maxlength="ASSEMBLY_LOCATION_MAX_LENGTH"
            autocomplete="off"
            class="w-full"
          />
        </UFormField>

        <UFormField name="applyDefaultCalendar">
          <USwitch
            v-model="state.applyDefaultCalendar"
            :label="t('assemblies.create.defaultCalendar')"
            :description="t('assemblies.create.defaultCalendarHelp')"
          />
        </UFormField>

        <section
          v-if="driveOffered"
          class="border-default space-y-3 border-t pt-4"
          aria-labelledby="assembly-create-drive-title"
        >
          <h3
            id="assembly-create-drive-title"
            class="text-highlighted text-sm font-semibold"
          >
            {{ t("assembly.drive.title") }}
          </h3>
          <AssemblyDriveFolderChoice
            v-model:mode="driveMode"
            v-model:name="driveName"
            v-model:link="driveLink"
            :assembly="driveAssembly"
            allow-skip
            :disabled="saving"
          />
        </section>
      </UForm>
    </template>

    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton
          color="neutral"
          variant="ghost"
          :disabled="saving"
          @click="open = false"
        >
          {{ t("assemblies.create.cancel") }}
        </UButton>
        <UButton
          type="submit"
          form="assembly-create-form"
          icon="i-lucide-plus"
          :loading="saving"
        >
          {{ t("assemblies.create.submit") }}
        </UButton>
      </div>
    </template>
  </UModal>
</template>
