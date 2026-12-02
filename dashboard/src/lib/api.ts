// Client for the worker's /api routes. Requests carry the session cookie, which
// JavaScript cannot read. A 401 response tells the app to show the login page.

export const UNAUTHORIZED_EVENT = "mailhook:unauthorized";

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export interface Totals {
  forwarded: number;
  rejected: number;
  attachments: number;
  attachmentBytes: number;
}

export interface Summary {
  range: { from: string; to: string; days: number };
  previous: { from: string; to: string };
  totals: Totals;
  previousTotals: Totals;
  daily: { date: string; forwarded: number; rejected: number }[];
  rejectedReasons: { reason: string; count: number }[];
  topSenders: { senderEmail: string; count: number }[];
}

export interface Attachment {
  position: number;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  downloadable: boolean;
}

export interface EmailItem {
  id: string;
  date: string;
  time: string;
  senderName: string;
  senderEmail: string;
  subject: string | null;
  messageId: string;
  attachments: Attachment[];
}

export interface RejectedItem {
  id: string;
  date: string;
  time: string;
  senderEmail: string | null;
  subject: string | null;
  messageId: string | null;
  reason: string;
  apiStatus: number | null;
}

export interface Page<T> {
  limit: number;
  offset: number;
  items: T[];
}

export interface ListParams {
  q?: string;
  from?: string;
  to?: string;
  reason?: string;
  limit: number;
  offset: number;
}

const request = async <T>(path: string, init: RequestInit = {}): Promise<T> => {
  const { headers, ...rest } = init;
  const response = await fetch(path, {
    credentials: "same-origin",
    ...rest,
    headers: { Accept: "application/json", ...(headers as Record<string, string> | undefined) },
  });
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const body = (await response.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // Not JSON, so keep the generic message.
    }
    if (response.status === 401 && path !== "/api/login") {
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    }
    throw new ApiError(response.status, message);
  }
  return (await response.json()) as T;
};

const query = (params: Record<string, string | number | undefined>): string => {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(name, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : "";
};

export const api = {
  session: () => request<{ user: string }>("/api/session"),

  login: (username: string, password: string) =>
    request<{ user: string }>("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    }),

  logout: () => request<{ ok: boolean }>("/api/logout", { method: "POST" }),

  summary: (from: string, to: string) => request<Summary>(`/api/summary${query({ from, to })}`),

  emails: (params: ListParams) => request<Page<EmailItem>>(`/api/emails${query({ ...params })}`),

  rejected: (params: ListParams) => request<Page<RejectedItem>>(`/api/rejected${query({ ...params })}`),
};

export const attachmentUrl = (emailId: string, position: number): string =>
  `/api/emails/${encodeURIComponent(emailId)}/attachments/${position}`;
