import type {
  SeatingGroupDto,
  SeatingPersonCreateBody,
  SeatingPersonDto,
  SeatingPlanDto,
} from "~~/shared/types/api";
import type { SeatingPersonDraft, SeatingPick, trayGroups } from "./-placing";
import type { useSeatingPlacing } from "./useSeatingPlacing";
import type { SeatingSelection } from "./useSeatingSelection";
import type { useSeatingWords } from "./useSeatingWords";

/**
 * The people and groups of Sala's tray: adding a person (to a group, or to
 * a new one) or a placeholder, editing a person or a group, «No necesita
 * asiento», unseating from the tray, and deleting what was made by hand
 * after asking. Each write goes through useSeatingPlacing.
 */
export function useSeatingTray(options: {
  plan: Readonly<Ref<SeatingPlanDto | undefined>>;
  tray: Readonly<Ref<ReturnType<typeof trayGroups>>>;
  meId: Readonly<Ref<string | null>>;
  placing: ReturnType<typeof useSeatingPlacing>;
  words: ReturnType<typeof useSeatingWords>;
  unseat: (value: SeatingPick) => Promise<void>;
  selection: SeatingSelection;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const { plan, tray, meId, placing, words, unseat } = options;
  const { announce } = options.selection;

  const personModalOpen = ref(false);
  const personEditing = shallowRef<SeatingPersonDto | null>(null);
  const personGroupId = ref<string | null>(null);
  const orderedGroups = computed(() => tray.value.map((entry) => entry.group));

  function onAddPerson(groupId: string | null): void {
    personEditing.value = null;
    personGroupId.value = groupId;
    personModalOpen.value = true;
  }

  function onEditPerson(person: SeatingPersonDto): void {
    personEditing.value = person;
    personModalOpen.value = true;
  }

  async function onPersonAdd(draft: SeatingPersonDraft): Promise<void> {
    const body = (groupId: string): SeatingPersonCreateBody => ({
      source: "manual",
      groupId,
      firstName: draft.firstName,
      surname: draft.surname,
      label: draft.label,
      needsSeat: draft.needsSeat,
      ...(draft.linkMe && meId.value ? { userId: meId.value } : {}),
    });
    const group = draft.group;
    const person =
      "id" in group
        ? await placing.createPerson(body(group.id))
        : await placing.createGroupWithPerson(
            { acronym: group.acronym, name: group.name, kind: group.kind },
            body,
          );
    if (!person) return;
    personModalOpen.value = false;
    toast.add({
      title: t("seating.people.added", { name: words.personLabel(person) }),
      color: "success",
      icon: "i-lucide-user-plus",
    });
  }

  async function onPersonEdit(
    changes: Parameters<typeof placing.updatePerson>[1],
  ): Promise<void> {
    const person = personEditing.value;
    if (!person) return;
    if (Object.keys(changes).length === 0) {
      personModalOpen.value = false;
      return;
    }
    const saved = await placing.updatePerson(person, changes, {
      // Someone saved it first: the dialog keeps what was typed, now over
      // the row as it is, so the next «Guardar» is not refused again.
      stale: (current) => {
        if (personEditing.value?.id === current.id) {
          personEditing.value = current;
        }
      },
      gone: () => {
        personModalOpen.value = false;
      },
    });
    if (saved) {
      personModalOpen.value = false;
      toast.add({
        title: t("seating.people.saved"),
        color: "success",
        icon: "i-lucide-check",
      });
    }
  }

  async function onAddPlaceholder(group: SeatingGroupDto): Promise<void> {
    const person = await placing.createPerson({
      source: "placeholder",
      groupId: group.id,
    });
    if (person) {
      toast.add({
        title: t("seating.people.placeholderAdded", {
          acronym: group.acronym,
        }),
        color: "success",
        icon: "i-lucide-user-round-plus",
      });
    }
  }

  async function setNeedsSeat(
    person: SeatingPersonDto,
    value: boolean,
  ): Promise<void> {
    const result = await placing.updatePerson(person, { needsSeat: value });
    if (!result) return;
    const name = words.personLabel(person);
    announce(
      value
        ? t("seating.people.needsSeatAgain", { name })
        : result.released.length > 0
          ? t("seating.people.noSeatReleased", { name })
          : t("seating.people.noSeatDone", { name }),
    );
  }

  function onUnseatPeople(personIds: string[]): void {
    const current = plan.value;
    if (!current || personIds.length === 0) return;
    const groupId =
      current.people.find((person) => person.id === personIds[0])?.groupId ??
      "";
    void unseat({ groupId, personIds, swap: false });
  }

  const groupModalOpen = ref(false);
  const groupEditing = shallowRef<SeatingGroupDto | null>(null);

  function onEditGroup(group: SeatingGroupDto): void {
    groupEditing.value = group;
    groupModalOpen.value = true;
  }

  async function onGroupSave(
    changes: Parameters<typeof placing.updateGroup>[1],
  ): Promise<void> {
    const group = groupEditing.value;
    if (!group) return;
    if (Object.keys(changes).length === 0) {
      groupModalOpen.value = false;
      return;
    }
    const saved = await placing.updateGroup(group, changes, {
      stale: (current) => {
        if (groupEditing.value?.id === current.id) {
          groupEditing.value = current;
        }
      },
      gone: () => {
        groupModalOpen.value = false;
      },
    });
    if (saved) {
      groupModalOpen.value = false;
      toast.add({
        title: t("seating.groups.saved"),
        color: "success",
        icon: "i-lucide-check",
      });
    }
  }

  /** A person or a group made by hand, until the deletion is confirmed. */
  const removal = shallowRef<
    | { kind: "person"; person: SeatingPersonDto }
    | { kind: "group"; group: SeatingGroupDto; people: number }
    | null
  >(null);
  const removalOpen = computed({
    get: () => removal.value !== null,
    set: (open) => {
      if (!open) removal.value = null;
    },
  });

  function onDeleteGroup(group: SeatingGroupDto): void {
    removal.value = {
      kind: "group",
      group,
      people: (plan.value?.people ?? []).filter(
        (person) => person.groupId === group.id,
      ).length,
    };
  }

  async function confirmRemoval(): Promise<void> {
    const value = removal.value;
    if (!value) return;
    // Already gone: the question closes, and the room shows as it is.
    const refused = {
      gone: () => {
        removal.value = null;
      },
    };
    const done =
      value.kind === "person"
        ? await placing.deletePerson(value.person, refused)
        : await placing.deleteGroup(value.group, refused);
    if (!done) return;
    removal.value = null;
    toast.add({
      title:
        value.kind === "person"
          ? t("seating.people.deleted")
          : t("seating.groups.deleted"),
      color: "success",
      icon: "i-lucide-trash-2",
    });
  }

  return {
    personModalOpen,
    personEditing,
    personGroupId,
    orderedGroups,
    onAddPerson,
    onEditPerson,
    onPersonAdd,
    onPersonEdit,
    onAddPlaceholder,
    setNeedsSeat,
    onUnseatPeople,
    groupModalOpen,
    groupEditing,
    onEditGroup,
    onGroupSave,
    removal,
    removalOpen,
    onDeleteGroup,
    confirmRemoval,
  };
}
