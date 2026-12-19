/** Longest Keep for a Performer can set. Hours are the leftover after whole days. */
export const KEEP_DAYS_MAX = 365;
export const KEEP_HOURS_MAX = 23;

const GIG_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function isGigDate(value: string): boolean {
  if (!GIG_DATE_PATTERN.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

/** Local calendar day as YYYY-MM-DD, for the date input default. */
export function todayGigDate(now = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function formatGigDate(gigDate: string): string {
  if (!isGigDate(gigDate)) return gigDate;
  const [year, month, day] = gigDate.split("-").map(Number);
  return new Date(year, month - 1, day).toLocaleDateString("en-GB", { dateStyle: "medium" });
}

export function hasKeepFor(keepDays: number | null, keepHours: number | null): boolean {
  return keepDays != null && keepHours != null;
}

/** Keep for is counted from 00:00 UTC on the Gig date. */
export function expiresAt(gigDate: string, keepDays: number, keepHours: number): Date {
  const start = Date.parse(`${gigDate}T00:00:00.000Z`);
  return new Date(start + (keepDays * 24 + keepHours) * 60 * 60 * 1000);
}

export function isContentExpired(
  gigDate: string,
  keepDays: number | null,
  keepHours: number | null,
  contentExpiredAt: string | null,
  now = new Date(),
): boolean {
  if (contentExpiredAt) return true;
  if (!hasKeepFor(keepDays, keepHours) || keepDays == null || keepHours == null) return false;
  return now.getTime() >= expiresAt(gigDate, keepDays, keepHours).getTime();
}

export function remainingMs(
  gigDate: string,
  keepDays: number | null,
  keepHours: number | null,
  contentExpiredAt: string | null,
  now = new Date(),
): number | null {
  if (!hasKeepFor(keepDays, keepHours) || keepDays == null || keepHours == null) return null;
  if (contentExpiredAt) return 0;
  return Math.max(0, expiresAt(gigDate, keepDays, keepHours).getTime() - now.getTime());
}

/** Host-facing remaining time. Null Keep for is Infinite. */
export function formatRemainingAccess(
  gigDate: string,
  keepDays: number | null,
  keepHours: number | null,
  contentExpiredAt: string | null,
  now = new Date(),
): string {
  const remaining = remainingMs(gigDate, keepDays, keepHours, contentExpiredAt, now);
  if (remaining == null) return "Infinite";
  if (remaining <= 0) return "Expired";

  const totalHours = Math.floor(remaining / (60 * 60 * 1000));
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  if (days === 0 && hours === 0) return "Less than 1 hour left";
  const dayPart = days === 0 ? "" : `${days} day${days === 1 ? "" : "s"}`;
  const hourPart = hours === 0 ? "" : `${hours} hour${hours === 1 ? "" : "s"}`;
  return `${[dayPart, hourPart].filter(Boolean).join(" ")} left`;
}

export function formatExpiryMoment(gigDate: string, keepDays: number, keepHours: number): string {
  return expiresAt(gigDate, keepDays, keepHours).toLocaleString("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  });
}
