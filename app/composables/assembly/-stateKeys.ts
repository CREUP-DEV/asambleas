/**
 * `useState` key holding the current assembly for the layout and others: the
 * hub writes it (useCurrentAssembly), the sidebar and the breadcrumbs read
 * it. A module of its own so they name it without loading useCurrentAssembly
 * (ARQ-23).
 */
export const CURRENT_ASSEMBLY_STATE_KEY = "current-assembly";
