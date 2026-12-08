/**
 * The limits of a layout (docs/seating-plan.md, section 4), which the
 * seating schemas (`shared/utils/schemas/seating.ts`) enforce; apart from
 * them so the room's page reads them without loading zod.
 */
export const SEATING_LIMITS = {
  tables: 200,
  /** Tables' seats and loose chairs together. */
  seats: 600,
  fixtures: 60,
  /** ±100 m. */
  coordinate: 10_000,
  /** The longest side of a table or a landmark. */
  size: 5_000,
  label: 60,
  seatIndex: 99,
  /** Seat changes in one batch. */
  ops: 600,
  acronym: 20,
  groupName: 200,
  firstName: 100,
  surname: 150,
  position: 9_999,
  /** Rows of each list the Intranet sends. */
  intranetRows: 5_000,
} as const;
