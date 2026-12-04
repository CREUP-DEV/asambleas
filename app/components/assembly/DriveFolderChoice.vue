<script setup lang="ts">
import type { AssemblyType } from "~~/shared/constants/assemblyTypes";
import {
  DRIVE_ASSEMBLY_FOLDER_NAME_MAX_LENGTH,
  DRIVE_TYPE_FOLDER_NAMES,
  driveAssemblyFolderName,
  isDriveAssemblyFolderName,
} from "~~/shared/utils/driveFolderName";
import {
  driveHostFromLocation,
  driveHostOptions,
} from "~/composables/assembly/-drive";
import { labelledSearch, selectMenuLabel } from "~/utils/selectMenu";

/**
 * How an assembly gets its folder in the shared drive «Asamblea General»:
 * the platform makes it («Crear la carpeta», named «20261119 80 AGO ULE»
 * after the first day, the number, the type and the host university's
 * acronym, inside «01. AGO»; one of the assembly's there already is used),
 * or a person pastes the link of one, or, when creating the assembly, not
 * now. The host is guessed from the location; the name follows the form
 * until it is typed over, and again once the number or the type no longer
 * fit what was typed.
 */

export type DriveFolderMode = "create" | "link" | "skip";

const props = defineProps<{
  assembly: {
    type: AssemblyType;
    number: number | null;
    startDate: Date | null;
    location: string;
  };
  /** Offers «Ahora no» (the assembly's creation). */
  allowSkip?: boolean;
  disabled?: boolean;
}>();

const mode = defineModel<DriveFolderMode>("mode", { required: true });
const name = defineModel<string>("name", { required: true });
const link = defineModel<string>("link", { required: true });

const { t } = useI18n();
const directory = useMemberDirectory();
onMounted(() => void directory.load());

const hosts = computed(() =>
  driveHostOptions([...directory.byId.value.values()]),
);
/** The member id of the host, "" for none (an AGET online, «Madrid»). */
const host = ref("");
const hostTouched = ref(false);
const nameTouched = ref(false);

const hostItems = computed(() => [
  { label: t("assembly.drive.choice.noHost"), value: "", acronym: null },
  ...hosts.value.map((option) => ({
    ...option,
    description: option.acronym ?? t("assembly.drive.choice.noAcronym"),
  })),
]);

// The location names the host, until a person picks one; an AGET has none.
watch(
  [() => props.assembly.location, () => props.assembly.type, hosts],
  ([location, type]) => {
    if (hostTouched.value) return;
    host.value =
      type === "AGET"
        ? ""
        : (driveHostFromLocation(hosts.value, location) ?? "");
  },
  { immediate: true },
);

function pickHost(value: string): void {
  hostTouched.value = true;
  host.value = value;
}

const acronym = computed(
  () =>
    hosts.value.find((option) => option.value === host.value)?.acronym ?? "",
);

const suggestion = computed(() =>
  props.assembly.startDate && props.assembly.number
    ? driveAssemblyFolderName(
        {
          startDate: props.assembly.startDate,
          number: props.assembly.number,
          type: props.assembly.type,
        },
        acronym.value,
      )
    : "",
);

watch(
  suggestion,
  (value) => {
    if (!nameTouched.value) name.value = value;
  },
  { immediate: true },
);

// A typed name made for another number or type follows the form again.
watch(
  () => [props.assembly.number, props.assembly.type] as const,
  ([number, type]) => {
    if (!nameTouched.value || !number) return;
    if (!isDriveAssemblyFolderName(name.value, { number, type })) {
      useSuggestion();
    }
  },
);

function typeName(value: string): void {
  nameTouched.value = true;
  name.value = value;
}

function useSuggestion(): void {
  nameTouched.value = false;
  name.value = suggestion.value;
}

const nameError = computed(() => {
  if (mode.value !== "create" || !props.assembly.number) return undefined;
  const value = name.value.trim();
  if (!value) return undefined;
  return isDriveAssemblyFolderName(value, {
    number: props.assembly.number,
    type: props.assembly.type,
  })
    ? undefined
    : t("assembly.drive.choice.nameInvalid", {
        start: `${String(props.assembly.number).padStart(2, "0")} ${props.assembly.type}`,
      });
});

const modeItems = computed(() => [
  {
    label: t("assembly.drive.choice.create"),
    description: t("assembly.drive.choice.createHelp", {
      folder: DRIVE_TYPE_FOLDER_NAMES[props.assembly.type],
    }),
    value: "create",
  },
  {
    label: t("assembly.drive.choice.link"),
    description: t("assembly.drive.choice.linkHelp"),
    value: "link",
  },
  ...(props.allowSkip
    ? [
        {
          label: t("assembly.drive.choice.skip"),
          description: t("assembly.drive.choice.skipHelp"),
          value: "skip",
        },
      ]
    : []),
]);
</script>

<template>
  <div class="space-y-4" data-testid="assembly-drive-choice">
    <URadioGroup
      v-model="mode"
      :legend="t('assembly.drive.choice.legend')"
      :items="modeItems"
      value-key="value"
      :disabled="disabled"
    />

    <div v-if="mode === 'create'" class="space-y-4">
      <UFormField
        :label="t('assembly.drive.choice.host')"
        :help="t('assembly.drive.choice.hostHelp')"
        name="driveHost"
      >
        <USelectMenu
          :model-value="host"
          :items="hostItems"
          value-key="value"
          :disabled="disabled"
          :aria-label="
            selectMenuLabel(t('assembly.drive.choice.host'), hostItems, host)
          "
          :search-input="labelledSearch(t('assembly.drive.choice.hostSearch'))"
          :filter-fields="['label', 'description']"
          :ui="{
            itemLabel: 'whitespace-normal break-words',
            itemDescription: 'whitespace-normal break-words text-muted',
          }"
          class="w-full"
          @update:model-value="pickHost($event as string)"
        />
      </UFormField>

      <div class="space-y-1">
        <UFormField
          :label="t('assembly.drive.choice.name')"
          :help="t('assembly.drive.choice.nameHelp')"
          :error="nameError"
          name="driveName"
        >
          <UInput
            :model-value="name"
            :maxlength="DRIVE_ASSEMBLY_FOLDER_NAME_MAX_LENGTH"
            autocomplete="off"
            :disabled="disabled"
            class="w-full"
            @update:model-value="typeName(String($event ?? ''))"
          />
        </UFormField>
        <!-- Outside the field: its help hides while the name is refused. -->
        <UButton
          v-if="nameTouched && suggestion && name !== suggestion"
          variant="link"
          size="xs"
          icon="i-lucide-undo-2"
          class="p-0"
          :label="
            t('assembly.drive.choice.useSuggestion', { name: suggestion })
          "
          :disabled="disabled"
          @click="useSuggestion"
        />
      </div>
    </div>

    <UFormField
      v-else-if="mode === 'link'"
      :label="t('assembly.drive.form.label')"
      :help="t('assembly.drive.form.help')"
      name="driveLink"
    >
      <UInput
        v-model="link"
        type="text"
        inputmode="url"
        autocomplete="off"
        :placeholder="t('assembly.drive.form.placeholder')"
        :disabled="disabled"
        class="w-full"
      />
    </UFormField>
  </div>
</template>
