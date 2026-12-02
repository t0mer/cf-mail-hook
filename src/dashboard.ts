import {
  SESSION_SECONDS,
  createSessionToken,
  readSessionToken,
  sameSecret,
  sessionCookie,
  verifySessionToken,
} from "./dashboard-session";
import { loadSummary } from "./dashboard-summary";

// HTTP side of the worker: a password-protected dashboard over the D1 log and
// the R2 attachment bucket. It is off unless DASHBOARD_USER and
// DASHBOARD_PASSWORD are both set; then every request gets a 404. The React app
// is served from the ASSETS binding. Its data comes from /api/* and needs a
// session, which is created by signing in at /api/login.

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const MAX_LOGIN_BYTES = 1024;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
};

// The app loads its own script and style files from the same origin. Inline
// scripts are not allowed. Inline styles are, because the charts set them.
const APP_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const text = (body: string, contentType: string, status = 200): Response =>
  new Response(body, {
    status,
    headers: { ...SECURITY_HEADERS, "Content-Type": contentType, "Cache-Control": "no-store" },
  });

const json = (body: unknown, status = 200): Response => text(JSON.stringify(body), "application/json", status);

const withHeaders = (response: Response, extra: Record<string, string>): Response => {
  for (const [name, value] of Object.entries(extra)) {
    response.headers.set(name, value);
  }
  return response;
};

const notFound = (): Response => json({ error: "not found" }, 404);

const isSignedIn = async (request: Request, env: DashboardEnv): Promise<boolean> => {
  const token = readSessionToken(request);
  return token !== null && verifySessionToken(token, env.DASHBOARD_USER!, env.DASHBOARD_PASSWORD!);
};

const login = async (request: Request, env: DashboardEnv): Promise<Response> => {
  if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) {
    return json({ error: "Send the credentials as JSON" }, 415);
  }
  const body = await request.text();
  if (body.length > MAX_LOGIN_BYTES) {
    return json({ error: "Request too large" }, 413);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return json({ error: "Invalid request" }, 400);
  }
  const fields = (parsed ?? {}) as { username?: unknown; password?: unknown };
  if (typeof fields.username !== "string" || typeof fields.password !== "string") {
    return json({ error: "Invalid request" }, 400);
  }

  // Both checks run even when the first one fails, so timing does not reveal which field was wrong.
  const userOk = await sameSecret(fields.username, env.DASHBOARD_USER!);
  const passwordOk = await sameSecret(fields.password, env.DASHBOARD_PASSWORD!);
  if (!(userOk && passwordOk)) {
    return json({ error: "Invalid username or password" }, 401);
  }

  const token = await createSessionToken(env.DASHBOARD_USER!, env.DASHBOARD_PASSWORD!);
  return withHeaders(json({ user: env.DASHBOARD_USER }), { "Set-Cookie": sessionCookie(token, SESSION_SECONDS) });
};

const logout = (): Response => withHeaders(json({ ok: true }), { "Set-Cookie": sessionCookie("", 0) });

// Serves one file of the React build. The worker adds its security headers on top.
const serveApp = async (request: Request, env: DashboardEnv): Promise<Response> => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  if (!env.ASSETS) {
    return notFound();
  }
  const asset = await env.ASSETS.fetch(request);
  const headers = new Headers(asset.headers);
  for (const [name, value] of Object.entries({ ...SECURITY_HEADERS, "Content-Security-Policy": APP_CSP })) {
    headers.set(name, value);
  }
  return new Response(asset.body, { status: asset.status, headers });
};

// Escape LIKE wildcards so the search text is matched literally.
const likePattern = (value: string): string => `%${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;

const pageParams = (url: URL): { limit: number; offset: number } => {
  const limit = Math.min(Math.max(Number.parseInt(url.searchParams.get("limit") ?? "", 10) || DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE);
  const offset = Math.max(Number.parseInt(url.searchParams.get("offset") ?? "", 10) || 0, 0);
  return { limit, offset };
};

// Optional date bounds, as YYYY-MM-DD. Anything else is ignored.
const dateParam = (url: URL, name: string): string | null => {
  const value = url.searchParams.get(name) ?? "";
  return DATE_PATTERN.test(value) ? value : null;
};

const listEmails = async (db: D1Database, url: URL): Promise<Response> => {
  const { limit, offset } = pageParams(url);
  const where: string[] = [];
  const args: unknown[] = [];

  const query = (url.searchParams.get("q") ?? "").trim().slice(0, 200);
  if (query) {
    where.push("(sender_email LIKE ? ESCAPE '\\' OR subject LIKE ? ESCAPE '\\' OR sender_name LIKE ? ESCAPE '\\')");
    const pattern = likePattern(query);
    args.push(pattern, pattern, pattern);
  }
  const from = dateParam(url, "from");
  if (from) {
    where.push("received_date >= ?");
    args.push(from);
  }
  const to = dateParam(url, "to");
  if (to) {
    where.push("received_date <= ?");
    args.push(to);
  }

  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const emails = await db
    .prepare(
      `SELECT id, received_date, received_time, sender_name, sender_email, subject, message_id
       FROM emails ${clause} ORDER BY received_date DESC, received_time DESC LIMIT ? OFFSET ?`,
    )
    .bind(...args, limit, offset)
    .all<{ id: string; received_date: string; received_time: string; sender_name: string; sender_email: string; subject: string | null; message_id: string }>();

  const ids = emails.results.map((row) => row.id);
  const attachments = ids.length
    ? await db
        .prepare(
          `SELECT email_id, position, filename, mime_type, size_bytes, stored_key
           FROM email_attachments WHERE email_id IN (${ids.map(() => "?").join(", ")}) ORDER BY email_id, position`,
        )
        .bind(...ids)
        .all<{ email_id: string; position: number; filename: string; mime_type: string; size_bytes: number; stored_key: string | null }>()
    : { results: [] };

  const byEmail = new Map<string, unknown[]>();
  for (const row of attachments.results) {
    const list = byEmail.get(row.email_id) ?? [];
    list.push({
      position: row.position,
      filename: row.filename,
      mimeType: row.mime_type,
      sizeBytes: row.size_bytes,
      downloadable: row.stored_key !== null,
    });
    byEmail.set(row.email_id, list);
  }

  return json({
    limit,
    offset,
    items: emails.results.map((row) => ({
      id: row.id,
      date: row.received_date,
      time: row.received_time,
      senderName: row.sender_name,
      senderEmail: row.sender_email,
      subject: row.subject,
      messageId: row.message_id,
      attachments: byEmail.get(row.id) ?? [],
    })),
  });
};

const listRejected = async (db: D1Database, url: URL): Promise<Response> => {
  const { limit, offset } = pageParams(url);
  const where: string[] = [];
  const args: unknown[] = [];

  const query = (url.searchParams.get("q") ?? "").trim().slice(0, 200);
  if (query) {
    where.push("(sender_email LIKE ? ESCAPE '\\' OR subject LIKE ? ESCAPE '\\')");
    const pattern = likePattern(query);
    args.push(pattern, pattern);
  }
  const reason = (url.searchParams.get("reason") ?? "").trim();
  if (/^[a-z_]{1,40}$/.test(reason)) {
    where.push("reason = ?");
    args.push(reason);
  }
  const from = dateParam(url, "from");
  if (from) {
    where.push("received_date >= ?");
    args.push(from);
  }
  const to = dateParam(url, "to");
  if (to) {
    where.push("received_date <= ?");
    args.push(to);
  }

  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const rows = await db
    .prepare(
      `SELECT id, received_date, received_time, sender_email, subject, message_id, reason, api_status
       FROM rejected_emails ${clause} ORDER BY received_date DESC, received_time DESC LIMIT ? OFFSET ?`,
    )
    .bind(...args, limit, offset)
    .all<{ id: string; received_date: string; received_time: string; sender_email: string | null; subject: string | null; message_id: string | null; reason: string; api_status: number | null }>();

  return json({
    limit,
    offset,
    items: rows.results.map((row) => ({
      id: row.id,
      date: row.received_date,
      time: row.received_time,
      senderEmail: row.sender_email,
      subject: row.subject,
      messageId: row.message_id,
      reason: row.reason,
      apiStatus: row.api_status,
    })),
  });
};

// Streams one stored attachment. Always sent as a download, never rendered, so
// an attached HTML or SVG file cannot run script on the dashboard's origin.
const downloadAttachment = async (env: DashboardEnv, emailId: string, position: number): Promise<Response> => {
  if (!env.LOG_DB || !env.ATTACHMENTS_BUCKET) {
    return json({ error: "not found" }, 404);
  }
  const row = await env.LOG_DB.prepare(
    "SELECT filename, mime_type, stored_key FROM email_attachments WHERE email_id = ? AND position = ?",
  )
    .bind(emailId, position)
    .first<{ filename: string; mime_type: string; stored_key: string | null }>();
  if (!row || !row.stored_key) {
    return json({ error: "not found" }, 404);
  }

  const object = await env.ATTACHMENTS_BUCKET.get(row.stored_key);
  if (!object) {
    return json({ error: "not found" }, 404);
  }

  const filename = row.filename || "attachment";
  const asciiFallback = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return new Response(object.body, {
    headers: {
      ...SECURITY_HEADERS,
      "Content-Type": "application/octet-stream",
      "Content-Disposition": `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      "Content-Length": String(object.size),
      "Cache-Control": "private, no-store",
      "Content-Security-Policy": "default-src 'none'",
    },
  });
};


type DashboardEnv = Pick<Env, "LOG_DB" | "ATTACHMENTS_BUCKET" | "ASSETS" | "DASHBOARD_USER" | "DASHBOARD_PASSWORD">;

export const handleDashboardRequest = async (request: Request, env: DashboardEnv): Promise<Response> => {
  if (!env.DASHBOARD_USER || !env.DASHBOARD_PASSWORD) {
    return notFound();
  }

  const url = new URL(request.url);
  const path = url.pathname;
  if (!path.startsWith("/api/")) {
    return serveApp(request, env);
  }

  if (path === "/api/login" || path === "/api/logout") {
    if (request.method !== "POST") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "POST" } });
    }
    return path === "/api/login" ? login(request, env) : logout();
  }

  if (!(await isSignedIn(request, env))) {
    return json({ error: "Sign in to continue" }, 401);
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  if (path === "/api/session") {
    return json({ user: env.DASHBOARD_USER });
  }

  if (!env.LOG_DB) {
    return json({ error: "the email log is not configured" }, 503);
  }

  if (path === "/api/emails") {
    return listEmails(env.LOG_DB, url);
  }
  if (path === "/api/rejected") {
    return listRejected(env.LOG_DB, url);
  }
  if (path === "/api/summary") {
    const summary = await loadSummary(env.LOG_DB, url);
    return summary ? json(summary) : json({ error: "from and to must be YYYY-MM-DD, at most 366 days apart" }, 400);
  }

  const attachment = /^\/api\/emails\/([^/]+)\/attachments\/(\d{1,3})$/.exec(path);
  if (attachment) {
    const [, emailId, position] = attachment;
    if (!UUID_PATTERN.test(emailId!)) {
      return notFound();
    }
    return downloadAttachment(env, emailId!, Number(position));
  }

  return notFound();
};
