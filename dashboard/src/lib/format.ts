// Formatting and period helpers. Dates in the log are UTC, so all date maths
// here is UTC too.

const DAY_MS = 86_400_000;

export const formatNumber = (value: number): string => value.toLocaleString("en-US");

export const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${formatNumber(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
};

// Short label for a YYYY-MM-DD date, such as "Mar 3".
export const shortDate = (iso: string): string =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export type Trend =
  | { direction: "up" | "down"; percent: number }
  | { direction: "flat" }
  | { direction: "new" };

// Compares a value with the previous period. Going from zero counts as "new"
// rather than an infinite percentage.
export const trendOf = (current: number, previous: number): Trend => {
  if (previous === 0) return current === 0 ? { direction: "flat" } : { direction: "new" };
  const change = Math.round(((current - previous) / previous) * 100);
  if (change === 0) return { direction: "flat" };
  return change > 0 ? { direction: "up", percent: change } : { direction: "down", percent: Math.abs(change) };
};

// The inclusive range of the last `days` UTC days, ending today.
export const lastDays = (days: number, now: Date = new Date()): { from: string; to: string } => {
  const today = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`);
  return {
    from: new Date(today - (days - 1) * DAY_MS).toISOString().slice(0, 10),
    to: new Date(today).toISOString().slice(0, 10),
  };
};
