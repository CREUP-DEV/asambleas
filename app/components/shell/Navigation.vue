<script lang="ts">
import { CALENDAR_RULES_PERMISSION } from "~~/shared/constants/calendarRules";
import type { NavigationMenuItem } from "@nuxt/ui";
import { PERMISSION_KEYS } from "~~/shared/constants/permissions";
import type { AssemblyDto } from "~~/shared/types/api";
import { CURRENT_ASSEMBLY_STATE_KEY } from "~/composables/assembly/-stateKeys";
import { namedWhenCollapsed } from "./-navigation";

/**
 * Transitional (ARQ-24): the routes of the assembly sections live in
 * `~/composables/assembly/-sections`, where every module imports them from.
 * This re-export stays only for branches written before the move; import
 * from `-sections` and never from here.
 */
export {
  ASSEMBLY_SECTION_SEGMENTS,
  assemblyPath,
  projectionPath,
  type AssemblySection,
} from "~/composables/assembly/-sections";
</script>

<script setup lang="ts">
/**
 * Sidebar navigation: main sections, the contextual block of the assembly
 * being viewed (useAssemblySections) and the administration group, each
 * gated by permissions.
 *
 * "En directo" (the attendees' live view) is listed for everyone at any
 * time, right after the overview: the page itself says when the session
 * has not started or is over, so shared links keep working and the menu
 * does not shift when the session starts. While it is in session the item
 * carries a "now" mark.
 *
 * Folded, the theme hides every label, so each link takes it as its
 * accessible name (namedWhenCollapsed); unfolded, the "now" mark never
 * squeezes the label it follows.
 *
 * «Avisos», right after Inicio, is the one entry that is no page: it opens
 * the notices' panel (ShellNotices) wherever the user is.
 */
const props = defineProps<{ collapsed?: boolean }>();

const { t } = useI18n();

const assemblyLabel = useAssemblyLabel();
const localePath = useLocalePath();
const route = useRoute();
const { can, isAdmin } = useMe();
const { unread: noticesUnread, open: noticesOpen, openPanel } = useNotices();

const currentAssembly = useState<AssemblyDto | null>(
  CURRENT_ASSEMBLY_STATE_KEY,
  () => null,
);

function normalize(path: string): string {
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

const currentPath = computed(() => normalize(route.path));

function isWithin(path: string): boolean {
  const target = normalize(path);
  return (
    currentPath.value === target || currentPath.value.startsWith(`${target}/`)
  );
}

/** The stored assembly, only while the route is inside that assembly. */
const assembly = computed<AssemblyDto | null>(() => {
  const stored = currentAssembly.value;
  const param = route.params.assembly;
  const routeAssembly = typeof param === "string" ? param : null;
  if (!stored || !routeAssembly) return null;
  return routeAssembly === stored.slug || routeAssembly === stored.id
    ? stored
    : null;
});

/**
 * «Avisos»: opens the notices' panel over the page (ShellNotices), never a
 * route. Its number shows only while there are new ones, primary and soft:
 * solid yellow stays «Validación»'s; folded, where the theme hides the
 * badge, a primary dot on its icon and its tooltip say it instead. Its
 * accessible name says how many («Avisos, 3 nuevos»), folded or not. The
 * count is read on the client
 * only (useNotices), so the server and the first client render show none.
 */
const noticesItem = computed<NavigationMenuItem>(() => {
  const count = noticesUnread.value ?? 0;
  const item: NavigationMenuItem = {
    label: t("shell.nav.notices"),
    icon: "i-lucide-bell",
    active: noticesOpen.value,
    onSelect: () => {
      void openPanel();
    },
  };
  if (count > 0) {
    item.badge = {
      label: String(count),
      color: "primary",
      variant: "soft",
      size: "md",
    };
    item["aria-label"] = t("shell.nav.noticesNew", { count }, count);
    if (props.collapsed) {
      // Folded, the theme hides the badge: a dot on the bell says it (the
      // phone's menu button carries the same one), and the tooltip the
      // number.
      item.chip = { color: "primary" };
      item.tooltip = { text: t("shell.nav.noticesNew", { count }, count) };
    }
  }
  return item;
});

const mainItems = computed<NavigationMenuItem[]>(() => {
  const home = localePath("/");
  const assemblies = localePath("/asambleas");
  return [
    {
      label: t("shell.nav.home"),
      icon: "i-lucide-house",
      to: home,
      active: currentPath.value === normalize(home),
    },
    noticesItem.value,
    {
      label: t("shell.nav.assemblies"),
      icon: "i-lucide-landmark",
      to: assemblies,
      active: isWithin(assemblies),
    },
  ];
});

/**
 * The assembly's sections, from the list the phone toolbar of the hub uses
 * too. Whoever has a section of the Secretaría or the Mesa sees them under
 * three small titles; everyone else gets one list.
 */
const { groups: sectionGroups } = useAssemblySections(assembly);

const assemblyItems = computed<NavigationMenuItem[]>(() => {
  const current = assembly.value;
  if (!current) return [];
  const items: NavigationMenuItem[] = [
    { type: "label", label: assemblyLabel(current), class: "text-highlighted" },
  ];
  for (const group of sectionGroups.value) {
    if (group.label) items.push({ type: "label", label: group.label });
    items.push(...group.items);
  }
  return items;
});

/**
 * Each admin page by the permission that opens it (an Admin sees all), plus
 * the activity log, which only an Admin opens.
 */
const adminItems = computed<NavigationMenuItem[]>(() => {
  const items: NavigationMenuItem[] = [];
  if (can(PERMISSION_KEYS.USER_MANAGE_ROLES)) {
    const users = localePath("/admin/usuarios");
    items.push({
      label: t("shell.nav.users"),
      icon: "i-lucide-users",
      to: users,
      active: isWithin(users),
    });
  }
  if (can(PERMISSION_KEYS.ROLE_MANAGE_PERMISSIONS)) {
    const roles = localePath("/admin/roles");
    items.push({
      label: t("shell.nav.roles"),
      icon: "i-lucide-shield-check",
      to: roles,
      active: isWithin(roles),
    });
  }
  if (can(PERMISSION_KEYS.MEMBER_MANAGE)) {
    const members = localePath("/admin/miembros");
    items.push({
      label: t("shell.nav.members"),
      icon: "i-lucide-building-2",
      to: members,
      active: isWithin(members),
    });
  }
  if (can(CALENDAR_RULES_PERMISSION)) {
    const calendarRules = localePath("/admin/calendario");
    items.push({
      label: t("shell.nav.calendarRules"),
      icon: "i-lucide-calendar-cog",
      to: calendarRules,
      active: isWithin(calendarRules),
    });
  }
  if (can(PERMISSION_KEYS.STATS_VIEW)) {
    const stats = localePath("/admin/estadisticas");
    items.push({
      label: t("shell.nav.stats"),
      icon: "i-lucide-chart-column",
      to: stats,
      active: isWithin(stats),
    });
  }
  if (can(PERMISSION_KEYS.NOTIFICATION_MANAGE)) {
    const notifications = localePath("/admin/notificaciones");
    items.push({
      label: t("shell.nav.notifications"),
      icon: "i-lucide-mail",
      to: notifications,
      active: isWithin(notifications),
    });
  }
  // The whole activity log: Admins only, by their real role. Secretaría
  // and Presidencia hold every permission key, so no key opens it; while
  // an Admin acts as another account, `isAdmin` is that account's.
  if (isAdmin.value) {
    const activity = localePath("/admin/actividad");
    items.push({
      label: t("shell.nav.activity"),
      icon: "i-lucide-scroll-text",
      to: activity,
      active: isWithin(activity),
    });
  }
  return items.length > 0
    ? [{ type: "label", label: t("shell.nav.admin") }, ...items]
    : [];
});

const mainMenu = computed(() =>
  namedWhenCollapsed(mainItems.value, props.collapsed),
);
const assemblyMenu = computed(() =>
  namedWhenCollapsed(assemblyItems.value, props.collapsed),
);
const adminMenu = computed(() =>
  namedWhenCollapsed(adminItems.value, props.collapsed),
);

// Drawer rows reach 44 px below lg, where they are tapped (M-004).
const menuUi = {
  link: "min-h-11 lg:min-h-9",
  linkLeadingIcon: "size-5",
  linkTrailing: "shrink-0",
  label: "pt-3 text-xs uppercase tracking-wide text-dimmed truncate",
};
</script>

<template>
  <div class="flex flex-col gap-2">
    <UNavigationMenu
      :items="mainMenu"
      orientation="vertical"
      :collapsed="props.collapsed"
      tooltip
      :ui="menuUi"
      :aria-label="t('shell.nav.mainLabel')"
    />

    <!--
      On the server the hub's route middleware stores the assembly before the
      layout renders, so this block is in the first HTML.
    -->
    <template v-if="assemblyItems.length > 0">
      <USeparator v-if="props.collapsed" class="px-2" />
      <UNavigationMenu
        :items="assemblyMenu"
        orientation="vertical"
        :collapsed="props.collapsed"
        tooltip
        :ui="menuUi"
        :aria-label="
          t('shell.assembly.navLabel', { assembly: assemblyLabel(assembly) })
        "
      />
    </template>

    <template v-if="adminItems.length > 0">
      <USeparator v-if="props.collapsed" class="px-2" />
      <UNavigationMenu
        :items="adminMenu"
        orientation="vertical"
        :collapsed="props.collapsed"
        tooltip
        :ui="menuUi"
        :aria-label="t('shell.nav.admin')"
      />
    </template>
  </div>
</template>
