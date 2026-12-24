/**
 * Day-boundary helpers that are independent of the server's own timezone
 * (Render runs in UTC), so "today" follows the user's calendar day.
 */

export const FALLBACK_TIMEZONE = "Asia/Amman";

export const isValidTimeZone = (timeZone: unknown): timeZone is string => {
  if (typeof timeZone !== "string" || !timeZone.trim()) return false;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone });
    return true;
  } catch {
    return false;
  }
};

/** DEFAULT_TIMEZONE env var if valid, otherwise Asia/Amman. */
export const getDefaultTimeZone = (): string => {
  const configured = process.env.DEFAULT_TIMEZONE;
  return isValidTimeZone(configured) ? configured.trim() : FALLBACK_TIMEZONE;
};

/** Calendar date of `date` in `timeZone`, as "YYYY-MM-DD". */
export const dateKeyInTimeZone = (
  date: Date,
  timeZone: string = getDefaultTimeZone()
): string => {
  const zone = isValidTimeZone(timeZone) ? timeZone : FALLBACK_TIMEZONE;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
};

/** True when both instants fall on the same calendar day in `timeZone`. */
export const isSameDayInTimeZone = (
  a: Date,
  b: Date,
  timeZone: string = getDefaultTimeZone()
): boolean => dateKeyInTimeZone(a, timeZone) === dateKeyInTimeZone(b, timeZone);
