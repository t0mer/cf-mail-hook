import { describe, it, expect, vi } from 'vitest';
import worker from './index';

const credentials = (user: string, password: string) => `Basic ${btoa(`${user}:${password}`)}`;
const AUTH = credentials('admin', 'secret-pass');
const dashboardEnv = { TICKET_API_URL: 'https://example.com/api', DASHBOARD_USER: 'admin', DASHBOARD_PASSWORD: 'secret-pass' };

const get = (path: string, init: RequestInit = {}) => new Request(`https://mail.example.com${path}`, init);
const send = (request: Request, env: unknown): Promise<Response> =>
  (worker.fetch as unknown as (r: Request, e: unknown) => Promise<Response>)(request, env);
const authed = (path: string, init: RequestInit = {}) => get(path, { ...init, headers: { Authorization: AUTH } });

// Records each prepared statement with its bound arguments. `rows` answers
// `all()` calls, and `first` answers `first()` calls.
const d1Mock = (options: { rows?: unknown[]; first?: unknown } = {}) => {
  const calls: { sql: string; args: unknown[] }[] = [];
  const db = {
    prepare: (sql: string) => ({
      bind: (...args: unknown[]) => {
        calls.push({ sql, args });
        return {
          all: async () => ({ results: options.rows ?? [] }),
          first: async () => options.first ?? null,
        };
      },
    }),
  };
  return { db: db as unknown as D1Database, calls };
};

describe('dashboard', () => {
  it('should return 404 for every path when DASHBOARD_PASSWORD is not set', async () => {
    const { db } = d1Mock();
    const response = await send(get('/'), { ...dashboardEnv, DASHBOARD_PASSWORD: undefined, LOG_DB: db } as unknown as Env);
    expect(response.status).toBe(404);
  });

  it('should ask for credentials without a valid Authorization header', async () => {
    const { db } = d1Mock();
    const response = await send(get('/api/emails'), { ...dashboardEnv, LOG_DB: db } as unknown as Env);
    expect(response.status).toBe(401);
    expect(response.headers.get('WWW-Authenticate')).toContain('Basic');
  });

  it('should reject a wrong password and a wrong user', async () => {
    const { db } = d1Mock();
    const e = { ...dashboardEnv, LOG_DB: db } as unknown as Env;
    expect((await send(get('/', { headers: { Authorization: credentials('admin', 'wrong') } }), e)).status).toBe(401);
    expect((await send(get('/', { headers: { Authorization: credentials('root', 'secret-pass') } }), e)).status).toBe(401);
    expect((await send(get('/', { headers: { Authorization: 'Bearer secret-pass' } }), e)).status).toBe(401);
  });

  it('should serve the page with a strict Content-Security-Policy and no inline script', async () => {
    const { db } = d1Mock();
    const response = await send(authed('/'), { ...dashboardEnv, LOG_DB: db } as unknown as Env);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Security-Policy')).toContain("script-src 'self'");
    const html = await response.text();
    expect(html).toContain('<script src="/app.js"></script>');
    expect(html).not.toMatch(/<script>(?!\s*<\/script>)/);
  });

  it('should reject methods other than GET and HEAD', async () => {
    const { db } = d1Mock();
    const response = await send(authed('/api/emails', { method: 'POST' }), { ...dashboardEnv, LOG_DB: db } as unknown as Env);
    expect(response.status).toBe(405);
  });

  it('should match the search text literally, escaping LIKE wildcards', async () => {
    const { db, calls } = d1Mock();
    await send(authed('/api/emails?q=50%25_off'), { ...dashboardEnv, LOG_DB: db } as unknown as Env);

    const list = calls.find((call) => call.sql.includes('FROM emails'))!;
    expect(list.sql).toContain("LIKE ? ESCAPE '\\'");
    expect(list.args[0]).toBe('%50\\%\\_off%');
  });

  it('should apply date bounds only when they are YYYY-MM-DD', async () => {
    const { db, calls } = d1Mock();
    await send(authed('/api/emails?from=2026-01-01&to=2026-01-31;DROP'), { ...dashboardEnv, LOG_DB: db } as unknown as Env);

    const list = calls.find((call) => call.sql.includes('FROM emails'))!;
    expect(list.sql).toContain('received_date >= ?');
    expect(list.sql).not.toContain('received_date <= ?');
    expect(list.args).toContain('2026-01-01');
  });

  it('should clamp the page size', async () => {
    const { db, calls } = d1Mock();
    await send(authed('/api/emails?limit=100000&offset=-5'), { ...dashboardEnv, LOG_DB: db } as unknown as Env);

    const list = calls.find((call) => call.sql.includes('FROM emails'))!;
    expect(list.args.slice(-2)).toEqual([100, 0]);
  });

  it('should return emails with their attachments and whether each is downloadable', async () => {
    const id = '11111111-2222-3333-4444-555555555555';
    const { db } = d1Mock({
      rows: [],
    });
    // Separate answers for the two queries: emails first, then attachments.
    const answers = [
      [{ id, received_date: '2026-01-02', received_time: '10:00:00', sender_name: 'John', sender_email: 'john@example.com', subject: 'Hi', message_id: '<m@x>' }],
      [{ email_id: id, position: 0, filename: 'a.pdf', mime_type: 'application/pdf', size_bytes: 10, stored_key: 'k/0-a.pdf' }, { email_id: id, position: 1, filename: 'b.txt', mime_type: 'text/plain', size_bytes: 3, stored_key: null }],
    ];
    const prepare = db.prepare;
    (db as unknown as { prepare: unknown }).prepare = (sql: string) => {
      const statement = prepare(sql);
      return {
        bind: (...args: unknown[]) => {
          const bound = statement.bind(...args);
          return { all: async () => ({ results: answers.shift() ?? [] }), first: bound.first };
        },
      };
    };

    const response = await send(authed('/api/emails'), { ...dashboardEnv, LOG_DB: db } as unknown as Env);
    const body = (await response.json()) as { items: { id: string; attachments: { filename: string; downloadable: boolean }[] }[] };
    expect(body.items[0]!.id).toBe(id);
    expect(body.items[0]!.attachments.map((a) => [a.filename, a.downloadable])).toEqual([['a.pdf', true], ['b.txt', false]]);
  });

  it('should stream an attachment as a download that cannot be rendered', async () => {
    const id = '11111111-2222-3333-4444-555555555555';
    const { db } = d1Mock({ first: { filename: 'page.html', mime_type: 'text/html', stored_key: 'k/0-page.html' } });
    const bucket = {
      get: vi.fn(async () => ({ body: new Blob(['<script>x</script>']).stream(), size: 18 })),
    };

    const response = await send(authed(`/api/emails/${id}/attachments/0`), { ...dashboardEnv, LOG_DB: db, ATTACHMENTS_BUCKET: bucket } as unknown as Env);

    expect(bucket.get).toHaveBeenCalledWith('k/0-page.html');
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/octet-stream');
    expect(response.headers.get('Content-Disposition')).toContain('attachment;');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('should return 404 for an attachment that was not saved', async () => {
    const id = '11111111-2222-3333-4444-555555555555';
    const { db } = d1Mock({ first: { filename: 'b.txt', mime_type: 'text/plain', stored_key: null } });
    const bucket = { get: vi.fn() };

    const response = await send(authed(`/api/emails/${id}/attachments/1`), { ...dashboardEnv, LOG_DB: db, ATTACHMENTS_BUCKET: bucket } as unknown as Env);

    expect(response.status).toBe(404);
    expect(bucket.get).not.toHaveBeenCalled();
  });

  it('should reject an email id that is not a UUID', async () => {
    const { db } = d1Mock();
    const response = await send(authed('/api/emails/..%2Fsecret/attachments/0'), { ...dashboardEnv, LOG_DB: db, ATTACHMENTS_BUCKET: {} } as unknown as Env);
    expect(response.status).toBe(404);
  });

  it('should list rejected emails filtered by reason', async () => {
    const { db, calls } = d1Mock({ rows: [] });
    await send(authed('/api/rejected?reason=api_rejected'), { ...dashboardEnv, LOG_DB: db } as unknown as Env);

    const list = calls.find((call) => call.sql.includes('FROM rejected_emails'))!;
    expect(list.sql).toContain('reason = ?');
    expect(list.args).toContain('api_rejected');
  });
});
