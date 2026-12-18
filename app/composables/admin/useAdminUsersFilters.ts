import {
  ALL_ROLES,
  PAGE_SIZE,
  toAccessFilter,
  type AccessFilter,
} from "./-users";

/**
 * What «Usuarios» lists (app/pages/admin/usuarios.vue): the page, the access
 * filter (`?access=revoked`), the role filter (`?role=<id>`) and the search
 * (`?q=`), all but the page kept in the URL so the view can be linked, and
 * the query GET /api/admin/users takes from them. Call it before the page
 * awaits the list: its watchers are sync or on the debounced search.
 */
export function useAdminUsersFilters() {
  const { t } = useI18n();
  const route = useRoute();
  const router = useRouter();

  /**
   * The list pages by cursor (each page's `nextCursor` opens the next): the
   * cursors that opened the pages after the first, so «Anterior» goes back
   * one. The page on show is the one after the last; empty on the first.
   */
  const cursors = ref<string[]>([]);
  const page = computed(() => cursors.value.length + 1);

  function firstPage(): void {
    cursors.value = [];
  }

  /**
   * The access filter, kept in the URL (`?access=revoked`) so the view can be
   * linked. Anything else in the URL means every account.
   */
  const accessFilter = computed<AccessFilter>({
    get: () => {
      const raw = route.query.access;
      return toAccessFilter(Array.isArray(raw) ? raw[0] : raw);
    },
    set: (value) => {
      void router.replace({
        query: {
          ...route.query,
          access: value === "all" ? undefined : value,
        },
      });
    },
  });

  /**
   * The role filter, kept in the URL (`?role=<id>`) like the access filter.
   * A role the list does not know shows no account.
   */
  const roleFilter = computed<string>({
    get: () => {
      const raw = route.query.role;
      const value = Array.isArray(raw) ? raw[0] : raw;
      return typeof value === "string" && value ? value : ALL_ROLES;
    },
    set: (value) => {
      void router.replace({
        query: {
          ...route.query,
          role: value === ALL_ROLES ? undefined : value,
        },
      });
    },
  });

  // A new filter starts again from the first page. Sync, so the list is
  // fetched once with both changes.
  watch([accessFilter, roleFilter], firstPage, { flush: "sync" });

  /**
   * The search (`?q=`, also in the URL): part of the name, the email, the
   * intranet initials or the member the account acts for. Debounced, and a
   * new search starts again from the first page.
   */
  const search = ref(typeof route.query.q === "string" ? route.query.q : "");
  const searchQuery = refDebounced(search, 300);
  watch(searchQuery, (value) => {
    firstPage();
    void router.replace({
      query: { ...route.query, q: value.trim() || undefined },
    });
  });

  /** What the list is filtered by now, trimmed; empty with no search. */
  const activeSearch = computed(() => searchQuery.value.trim());

  function clearSearch(): void {
    search.value = "";
  }

  const accessFilterItems = computed(() => [
    { label: t("admin.users.access.all"), value: "all" },
    { label: t("admin.users.access.revokedOnly"), value: "revoked" },
    { label: t("admin.users.access.extraOnly"), value: "extra" },
  ]);

  /** The query of GET /api/admin/users. */
  const usersQuery = computed(() => ({
    cursor: cursors.value.at(-1),
    limit: PAGE_SIZE,
    access: accessFilter.value === "all" ? undefined : accessFilter.value,
    q: searchQuery.value.trim() || undefined,
    role: roleFilter.value === ALL_ROLES ? undefined : roleFilter.value,
  }));

  function selectAccessFilter(value: unknown): void {
    accessFilter.value = toAccessFilter(value);
  }

  function selectRoleFilter(value: unknown): void {
    roleFilter.value =
      typeof value === "string" && value !== "" ? value : ALL_ROLES;
  }

  function showAllRoles(): void {
    roleFilter.value = ALL_ROLES;
  }

  function showAllAccounts(): void {
    accessFilter.value = "all";
  }

  /** The page the list's `nextCursor` opens. */
  function nextPage(cursor: string | null | undefined): void {
    if (cursor) cursors.value = [...cursors.value, cursor];
  }

  function previousPage(): void {
    cursors.value = cursors.value.slice(0, -1);
  }

  return {
    page,
    accessFilter,
    roleFilter,
    search,
    activeSearch,
    clearSearch,
    accessFilterItems,
    usersQuery,
    selectAccessFilter,
    selectRoleFilter,
    showAllRoles,
    showAllAccounts,
    nextPage,
    previousPage,
  };
}

export type AdminUsersFilters = ReturnType<typeof useAdminUsersFilters>;
