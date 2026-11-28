/**
 * Revision days are the weekdays on which the user revises their werd.
 * They use JavaScript's `Date#getDay()` numbering: 0 = Sunday ... 6 = Saturday.
 *
 * They only decide WHICH days the user revises. They never change how many
 * pages each werd contains (that is `dailyCapacity`, pages per revision day).
 */
export const ALL_REVISION_DAYS: readonly number[] = [0, 1, 2, 3, 4, 5, 6];

export const isValidWeekday = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 6;

/**
 * Validates a client-supplied revisionDays value and returns it sorted and
 * de-duplicated. Throws when it is not a non-empty array of weekdays 0..6.
 */
export const parseRevisionDays = (input: unknown): number[] => {
  if (!Array.isArray(input) || input.length === 0) {
    throw new Error("revisionDays must be a non-empty array of weekdays (0-6)");
  }
  if (!input.every(isValidWeekday)) {
    throw new Error("revisionDays must contain only integers from 0 (Sunday) to 6 (Saturday)");
  }
  return Array.from(new Set(input as number[])).sort((a, b) => a - b);
};

/**
 * Reads revisionDays from a stored plan. Plans created before this feature
 * have no (or an empty) revisionDays: they revise every day.
 */
export const normalizeStoredRevisionDays = (stored: unknown): number[] => {
  if (!Array.isArray(stored)) return [...ALL_REVISION_DAYS];
  const valid = Array.from(new Set(stored.filter(isValidWeekday))).sort(
    (a, b) => a - b
  );
  return valid.length > 0 ? valid : [...ALL_REVISION_DAYS];
};
