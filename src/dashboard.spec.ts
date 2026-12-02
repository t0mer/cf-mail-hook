import { describe, it, expect, vi, beforeAll } from 'vitest';
import worker from './index';
import { createSessionToken, SESSION_COOKIE } from './dashboard-session';
import type { DateRange, Summary } from './dashboard-summary';

const USER = 'admin';
const PASSWORD = 'secret-pass';
const dashboardEnv = { TICKET_API_URL: 'https://example.com/api', DASHBOARD_USER: USER, DASHBOARD_PASSWORD: PASSWORD };

let COOKIE: string;
beforeAll(async () => {
  COOKIE = `${SESSION_COOKIE}=${await createSessionToken(USER, PASSWORD)}`;
});

const get = (path: string, init: RequestInit = {}) => new Request(`https://mail.example.com${path}`, init);
const send = (request: Request, env: unknown): Promise<Response> =>
  (worker.fetch as unknown as (r: Request, e: unknown) => Promise<Response>)(request, env);
const authed = (path: string, init: RequestInit = {}) => get(path, { ...init, headers: { Cookie: COOKIE } });
const login = (body: unknown, contentType = 'application/json') =>
  get('/api/login', { method: 'POST', headers: { 'Content-Type': contentType }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const assetStub = (body = '<!doctype html>') => ({
  fetch: vi.fn(async () => new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })),
});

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

describe('dashboard access', () => {
  it('should return 404 for every path when DASHBOARD_PASSWORD is not set', async () => {
    const { db } = d1Mock();
    const assets = assetStub();
    const response = await send(get('/'), { ...dashboardEnv, DASHBOARD_PASSWORD: undefined, LOG_DB: db, ASSETS: assets } as unknown as Env);
    expect(response.status).toBe(404);
    expect(assets.fetch).not.toHaveBeenCalled();
  });

  it('should return 401 JSON for API calls without a session', async () => {
    const { db } = d1Mock();
    const response = await send(get('/api/emails'), { ...dashboardEnv, LOG_DB: db } as unknown as Env);
    expect(response.status).toBe(401);
    expect(response.headers.get('WWW-Authenticate')).toBeNull();
    expect(await response.json()).toEqual({ error: 'Sign in to continue' });
  });

  it('should reject a forged or tampered session cookie', async () => {
    const { db } = d1Mock();
    const token = await createSessionToken(USER, PASSWORD);
    const [expires, signature] = token.split('.');
    const tampered = `${expires}.${signature!.slice(0, -2)}AA`;
    const env = { ...dashboardEnv, LOG_DB: db } as unknown as Env;

    expect((await send(get('/api/session', { headers: { Cookie: `${SESSION_COOKIE}=${tampered}` } }), env)).status).toBe(401);
    expect((await send(get('/api/session', { headers: { Cookie: `${SESSION_COOKIE}=${expires}.` } }), env)).status).toBe(401);
    expect((await send(get('/api/session', { headers: { Cookie: `${SESSION_COOKIE}=garbage` } }), env)).status).toBe(401);
  });

  it('should reject an expired session', async () => {
    const { db } = d1Mock();
    const twoDaysAgo = Date.now() - 2 * 24 * 60 * 60 * 1000;
    const expired = await createSessionToken(USER, PASSWORD, twoDaysAgo);
    const response = await send(get('/api/session', { headers: { Cookie: `${SESSION_COOKIE}=${expired}` } }), { ...dashboardEnv, LOG_DB: db } as unknown as Env);
    expect(response.status).toBe(401);
  });

  it('should invalidate sessions when the password changes', async () => {
    const { db } = d1Mock();
    const env = { ...dashboardEnv, DASHBOARD_PASSWORD: 'new-password', LOG_DB: db } as unknown as Env;
    const response = await send(get('/api/session', { headers: { Cookie: COOKIE } }), env);
    expect(response.status).toBe(401);
  });
});

describe('login and logout', () => {
  it('should refuse a login with the wrong password or user, with the same message', async () => {
    const { db } = d1Mock();
    const env = { ...dashboardEnv, LOG_DB: db } as unknown as Env;

    const wrongPassword = await send(login({ username: USER, password: 'wrong' }), env);
    const wrongUser = await send(login({ username: 'root', password: PASSWORD }), env);
    expect(wrongPassword.status).toBe(401);
    expect(wrongUser.status).toBe(401);
    expect(await wrongPassword.json()).toEqual(await wrongUser.json());
    expect(wrongPassword.headers.get('Set-Cookie')).toBeNull();
  });

  it('should issue an HttpOnly, Secure, SameSite=Strict session cookie on a good login', async () => {
    const { db } = d1Mock();
    const env = { ...dashboardEnv, LOG_DB: db } as unknown as Env;
    const response = await send(login({ username: USER, password: PASSWORD }), env);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ user: USER });
    const cookie = response.headers.get('Set-Cookie')!;
    expect(cookie).toMatch(new RegExp(`^${SESSION_COOKIE}=[^;]+;`));
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain('Path=/');

    const value = cookie.slice(`${SESSION_COOKIE}=`.length, cookie.indexOf(';'));
    const session = await send(get('/api/session', { headers: { Cookie: `${SESSION_COOKIE}=${value}` } }), env);
    expect(session.status).toBe(200);
  });

  it('should require a JSON body, a size limit and well-formed fields', async () => {
    const { db } = d1Mock();
    const env = { ...dashboardEnv, LOG_DB: db } as unknown as Env;

    expect((await send(login({ username: USER, password: PASSWORD }, 'text/plain'), env)).status).toBe(415);
    expect((await send(login('{not json'), env)).status).toBe(400);
    expect((await send(login({ username: USER }), env)).status).toBe(400);
    expect((await send(login({ username: USER, password: 42 }), env)).status).toBe(400);
    expect((await send(login('null'), env)).status).toBe(400);
    expect((await send(login({ username: 'x', password: 'y'.repeat(2000) }), env)).status).toBe(413);
  });

  it('should only accept POST on the login and logout endpoints', async () => {
    const { db } = d1Mock();
    const env = { ...dashboardEnv, LOG_DB: db } as unknown as Env;
    expect((await send(get('/api/login'), env)).status).toBe(405);
    expect((await send(get('/api/logout'), env)).status).toBe(405);
  });

  it('should clear the session cookie on logout', async () => {
    const { db } = d1Mock();
    const response = await send(get('/api/logout', { method: 'POST' }), { ...dashboardEnv, LOG_DB: db } as unknown as Env);
    expect(response.status).toBe(200);
    expect(response.headers.get('Set-Cookie')).toContain('Max-Age=0');
  });
});

describe('app shell', () => {
  it('should serve the React build from the assets binding with a strict Content-Security-Policy', async () => {
    const assets = assetStub('<div id="root"></div>');
    const response = await send(get('/'), { ...dashboardEnv, ASSETS: assets } as unknown as Env);

    expect(assets.fetch).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(200);
    const csp = response.headers.get('Content-Security-Policy')!;
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(await response.text()).toBe('<div id="root"></div>');
  });

  it('should not serve the app shell to other methods', async () => {
    const assets = assetStub();
    const response = await send(get('/', { method: 'POST' }), { ...dashboardEnv, ASSETS: assets } as unknown as Env);
    expect(response.status).toBe(405);
    expect(assets.fetch).not.toHaveBeenCalled();
  });

  it('should reject methods other than GET and HEAD on the data API', async () => {
    const { db } = d1Mock();
    const response = await send(authed('/api/emails', { method: 'POST' }), { ...dashboardEnv, LOG_DB: db } as unknown as Env);
    expect(response.status).toBe(405);
  });
});

describe('dashboard data', () => {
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
    const { db } = d1Mock();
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

// Like d1Mock, but the answer depends on the SQL and the bound arguments.
const routedDb = (answer: (sql: string, args: unknown[]) => { rows?: unknown[]; first?: unknown }) => {
  const calls: { sql: string; args: unknown[] }[] = [];
  const db = {
    prepare: (sql: string) => ({
      bind: (...args: unknown[]) => {
        calls.push({ sql, args });
        const reply = answer(sql, args);
        return {
          all: async () => ({ results: reply.rows ?? [] }),
          first: async () => reply.first ?? null,
        };
      },
    }),
  };
  return { db: db as unknown as D1Database, calls };
};

describe('dashboard summary', () => {
  it('should return 400 for a malformed, reversed or over-long range', async () => {
    const { db } = d1Mock();
    const env = { ...dashboardEnv, LOG_DB: db } as unknown as Env;
    expect((await send(authed('/api/summary?from=2026-02-30&to=2026-03-01'), env)).status).toBe(400);
    expect((await send(authed('/api/summary?from=2026-03-05&to=2026-03-01'), env)).status).toBe(400);
    expect((await send(authed('/api/summary?from=2020-01-01&to=2026-03-01'), env)).status).toBe(400);
    expect((await send(authed('/api/summary?to=nope'), env)).status).toBe(400);
  });

  it('should compare the range with the period of the same length just before it', async () => {
    const { db, calls } = routedDb(() => ({}));
    await send(authed('/api/summary?from=2026-03-01&to=2026-03-03'), { ...dashboardEnv, LOG_DB: db } as unknown as Env);

    const emailCounts = calls.filter((c) => c.sql.includes('FROM emails WHERE received_date BETWEEN'));
    const bounds = emailCounts.map((c) => c.args);
    expect(bounds).toContainEqual(['2026-03-01', '2026-03-03']);
    expect(bounds).toContainEqual(['2026-02-26', '2026-02-28']);
  });

  it('should default to the last 30 days ending today', async () => {
    const { db, calls } = routedDb(() => ({}));
    const response = await send(authed('/api/summary'), { ...dashboardEnv, LOG_DB: db } as unknown as Env);
    const body = (await response.json()) as { range: DateRange; daily: unknown[] };

    expect(body.range.days).toBe(30);
    expect(body.daily).toHaveLength(30);
    const today = new Date().toISOString().slice(0, 10);
    expect(body.range.to).toBe(today);
    expect(calls.some((c) => c.args.includes(body.range.from))).toBe(true);
  });

  it('should return totals, zero-filled daily counts, reasons and top senders', async () => {
    const { db } = routedDb((sql, args) => {
      const current = args[0] === '2026-03-01';
      if (sql.includes('JOIN email_attachments') || sql.includes('JOIN emails')) {
        return { first: current ? { n: 3, bytes: 300 } : { n: 1, bytes: 10 } };
      }
      if (sql.includes('COUNT(*) AS n FROM emails WHERE') && !sql.includes('GROUP BY')) {
        return { first: { n: current ? 4 : 2 } };
      }
      if (sql.includes('COUNT(*) AS n FROM rejected_emails') && !sql.includes('GROUP BY')) {
        return { first: { n: current ? 1 : 5 } };
      }
      if (sql.includes('GROUP BY received_date') && sql.includes('FROM emails')) {
        return { rows: [{ date: '2026-03-02', n: 3 }] };
      }
      if (sql.includes('GROUP BY received_date') && sql.includes('rejected_emails')) {
        return { rows: [{ date: '2026-03-03', n: 1 }] };
      }
      if (sql.includes('GROUP BY reason')) {
        return { rows: [{ reason: 'api_rejected', n: 1 }] };
      }
      if (sql.includes('GROUP BY sender_email')) {
        return { rows: [{ sender_email: 'a@example.com', n: 3 }] };
      }
      return {};
    });

    const response = await send(authed('/api/summary?from=2026-03-01&to=2026-03-03'), { ...dashboardEnv, LOG_DB: db } as unknown as Env);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Summary;

    expect(body.range).toEqual({ from: '2026-03-01', to: '2026-03-03', days: 3 });
    expect(body.previous).toEqual({ from: '2026-02-26', to: '2026-02-28' });
    expect(body.totals).toEqual({ forwarded: 4, rejected: 1, attachments: 3, attachmentBytes: 300 });
    expect(body.previousTotals).toEqual({ forwarded: 2, rejected: 5, attachments: 1, attachmentBytes: 10 });
    expect(body.daily).toEqual([
      { date: '2026-03-01', forwarded: 0, rejected: 0 },
      { date: '2026-03-02', forwarded: 3, rejected: 0 },
      { date: '2026-03-03', forwarded: 0, rejected: 1 },
    ]);
    expect(body.rejectedReasons).toEqual([{ reason: 'api_rejected', count: 1 }]);
    expect(body.topSenders).toEqual([{ senderEmail: 'a@example.com', count: 3 }]);
  });

  it('should require a session', async () => {
    const { db } = d1Mock();
    const response = await send(get('/api/summary'), { ...dashboardEnv, LOG_DB: db } as unknown as Env);
    expect(response.status).toBe(401);
  });
});
