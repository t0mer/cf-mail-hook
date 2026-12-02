// Totals, trends and chart data for the dashboard's overview. A range is
// inclusive and uses the UTC dates stored in the log. Totals are also computed
// for the period of the same length just before it, so the UI can show a trend.

const DAY_MS = 86_400_000;
const DEFAULT_RANGE_DAYS = 30;
const MAX_RANGE_DAYS = 366;
const TOP_SENDERS = 5;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export interface DateRange {
  from: string;
  to: string;
  days: number;
}

export interface Totals {
  forwarded: number;
  rejected: number;
  attachments: number;
  attachmentBytes: number;
}

export interface Summary {
  range: DateRange;
  previous: { from: string; to: string };
  totals: Totals;
  previousTotals: Totals;
  daily: { date: string; forwarded: number; rejected: number }[];
  rejectedReasons: { reason: string; count: number }[];
  topSenders: { senderEmail: string; count: number }[];
}

const isoDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

// Parses YYYY-MM-DD and rejects dates that do not exist, such as 2026-02-30.
const parseDate = (value: string): number | null => {
  if (!DATE_PATTERN.test(value)) return null;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isNaN(ms) || isoDate(ms) !== value ? null : ms;
};

const resolveRange = (url: URL, now: number): DateRange | null => {
  const today = Date.parse(`${isoDate(now)}T00:00:00Z`);
  const toParam = url.searchParams.get("to");
  const toMs = toParam === null ? today : parseDate(toParam);
  if (toMs === null) return null;

  const fromParam = url.searchParams.get("from");
  const fromMs = fromParam === null ? toMs - (DEFAULT_RANGE_DAYS - 1) * DAY_MS : parseDate(fromParam);
  if (fromMs === null) return null;

  const days = Math.round((toMs - fromMs) / DAY_MS) + 1;
  if (days < 1 || days > MAX_RANGE_DAYS) return null;
  return { from: isoDate(fromMs), to: isoDate(toMs), days };
};

const previousRange = (range: DateRange): { from: string; to: string } => {
  const toMs = Date.parse(`${range.to}T00:00:00Z`);
  const fromMs = Date.parse(`${range.from}T00:00:00Z`);
  const previousTo = fromMs - DAY_MS;
  return { from: isoDate(previousTo - (range.days - 1) * DAY_MS), to: isoDate(previousTo) };
};

const count = async (db: D1Database, sql: string, args: unknown[]): Promise<number> => {
  const row = await db.prepare(sql).bind(...args).first<{ n: number }>();
  return row?.n ?? 0;
};

const totalsFor = async (db: D1Database, from: string, to: string): Promise<Totals> => {
  const [forwarded, rejected, attachments] = await Promise.all([
    count(db, "SELECT COUNT(*) AS n FROM emails WHERE received_date BETWEEN ? AND ?", [from, to]),
    count(db, "SELECT COUNT(*) AS n FROM rejected_emails WHERE received_date BETWEEN ? AND ?", [from, to]),
    db
      .prepare(
        `SELECT COUNT(*) AS n, COALESCE(SUM(a.size_bytes), 0) AS bytes
         FROM email_attachments a JOIN emails e ON e.id = a.email_id
         WHERE e.received_date BETWEEN ? AND ?`,
      )
      .bind(from, to)
      .first<{ n: number; bytes: number }>(),
  ]);
  return { forwarded, rejected, attachments: attachments?.n ?? 0, attachmentBytes: attachments?.bytes ?? 0 };
};

// Returns null when the requested range is malformed or longer than a year.
export const loadSummary = async (db: D1Database, url: URL, now = Date.now()): Promise<Summary | null> => {
  const range = resolveRange(url, now);
  if (!range) return null;
  const previous = previousRange(range);

  const [totals, previousTotals, forwardedByDay, rejectedByDay, rejectedReasons, topSenders] = await Promise.all([
    totalsFor(db, range.from, range.to),
    totalsFor(db, previous.from, previous.to),
    db
      .prepare("SELECT received_date AS date, COUNT(*) AS n FROM emails WHERE received_date BETWEEN ? AND ? GROUP BY received_date")
      .bind(range.from, range.to)
      .all<{ date: string; n: number }>(),
    db
      .prepare("SELECT received_date AS date, COUNT(*) AS n FROM rejected_emails WHERE received_date BETWEEN ? AND ? GROUP BY received_date")
      .bind(range.from, range.to)
      .all<{ date: string; n: number }>(),
    db
      .prepare("SELECT reason, COUNT(*) AS n FROM rejected_emails WHERE received_date BETWEEN ? AND ? GROUP BY reason ORDER BY n DESC, reason")
      .bind(range.from, range.to)
      .all<{ reason: string; n: number }>(),
    db
      .prepare(
        "SELECT sender_email, COUNT(*) AS n FROM emails WHERE received_date BETWEEN ? AND ? GROUP BY sender_email ORDER BY n DESC, sender_email LIMIT ?",
      )
      .bind(range.from, range.to, TOP_SENDERS)
      .all<{ sender_email: string; n: number }>(),
  ]);

  const forwardedMap = new Map(forwardedByDay.results.map((row) => [row.date, row.n]));
  const rejectedMap = new Map(rejectedByDay.results.map((row) => [row.date, row.n]));
  const daily: Summary["daily"] = [];
  const start = Date.parse(`${range.from}T00:00:00Z`);
  for (let i = 0; i < range.days; i++) {
    const date = isoDate(start + i * DAY_MS);
    daily.push({ date, forwarded: forwardedMap.get(date) ?? 0, rejected: rejectedMap.get(date) ?? 0 });
  }

  return {
    range,
    previous,
    totals,
    previousTotals,
    daily,
    rejectedReasons: rejectedReasons.results.map((row) => ({ reason: row.reason, count: row.n })),
    topSenders: topSenders.results.map((row) => ({ senderEmail: row.sender_email, count: row.n })),
  };
};
