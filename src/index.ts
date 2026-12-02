import PostalMime, { type Attachment } from "postal-mime";
import { convert } from "html-to-text";
import { handleDashboardRequest } from "./dashboard";

// Largest raw message accepted. Attachments are base64-encoded into one JSON
// body, so this bounds worker memory and the size of the API request.
const MAX_MESSAGE_BYTES = 10 * 1024 * 1024;

// Attachment metadata comes from the sender, so it is treated as untrusted.
const MIME_TYPE_PATTERN = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i;

const sanitizeFilename = (name?: string | null): string => {
  // Keep only the last path segment, drop control characters, cap the length.
  const base = (name ?? "").split(/[\\/]/).pop() ?? "";
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 255);
  return cleaned || "unnamed_attachment";
};

const sanitizeMimeType = (mimeType?: string): string =>
  mimeType && MIME_TYPE_PATTERN.test(mimeType) ? mimeType.toLowerCase() : "application/octet-stream";

const sha256Hex = async (data: BufferSource): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
};

const sha256Prefixed = async (data: ArrayBuffer): Promise<string> => `sha256:${await sha256Hex(data)}`;

// Attachment content is base64 text when parsed with attachmentEncoding; the
// other forms are raw bytes.
const toBytes = (content: ArrayBuffer | Uint8Array | string): Uint8Array =>
  typeof content === "string"
    ? Uint8Array.from(atob(content), (char) => char.charCodeAt(0))
    : new Uint8Array(content);

// R2 key for each attachment: <hash of raw message>/<index>-<filename>.
// The key comes from the message bytes, not from the sender-chosen Message-ID,
// so a sender cannot overwrite another message's attachments. A retry of the
// same mail has identical bytes and overwrites its own copies.
const attachmentKeys = (rawHash: string, attachments: Attachment[]): string[] =>
  attachments.map((attachment, index) => `${rawHash}/${index}-${sanitizeFilename(attachment.filename)}`);

const storeAttachments = async (
  bucket: R2Bucket,
  keys: string[],
  attachments: Attachment[],
  bytes: Uint8Array[],
): Promise<void> => {
  await Promise.all(
    attachments.map((attachment, index) =>
      bucket.put(keys[index]!, bytes[index]!, {
        httpMetadata: { contentType: sanitizeMimeType(attachment.mimeType) },
      }),
    ),
  );
};

// Remove attachments of mail that was not forwarded. Best-effort: a failed
// delete is logged, and the sender's outcome is unchanged.
const deleteAttachments = async (bucket: R2Bucket, keys: string[]): Promise<void> => {
  await Promise.all(
    keys.map((key) =>
      bucket.delete(key).catch((error) => console.error(`Failed to delete attachment ${key}:`, error)),
    ),
  );
};

type EmailLogEntry = {
  id: string;
  receivedAt: Date;
  senderName: string;
  senderEmail: string;
  subject: string | null;
  messageId: string;
  attachments: { filename: string; mimeType: string; sizeBytes: number; storedKey: string | null }[];
};

// Record a forwarded email and its attachments in D1. Best-effort: a failure
// is logged but never changes the outcome for the sender. Times are UTC.
const logEmail = async (db: D1Database, entry: EmailLogEntry): Promise<void> => {
  const iso = entry.receivedAt.toISOString();
  const statements = [
    db
      .prepare(
        "INSERT INTO emails (id, received_date, received_time, sender_name, sender_email, subject, message_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        entry.id,
        iso.slice(0, 10),
        iso.slice(11, 19),
        entry.senderName,
        entry.senderEmail,
        entry.subject,
        entry.messageId,
      ),
    ...entry.attachments.map((attachment, position) =>
      db
        .prepare(
          "INSERT INTO email_attachments (email_id, position, filename, mime_type, size_bytes, stored_key) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(
          entry.id,
          position,
          attachment.filename,
          attachment.mimeType,
          attachment.sizeBytes,
          attachment.storedKey,
        ),
    ),
  ];

  try {
    await db.batch(statements);
  } catch (error) {
    console.error("Failed to log email to D1:", error);
  }
};

// Why a message was rejected. Fixed codes only, so no mail content is stored.
type RejectReason =
  | "config_missing"
  | "too_large"
  | "sender_not_verified"
  | "no_from"
  | "bucket_missing"
  | "api_rejected"
  | "processing_error";

type RejectionLogEntry = {
  receivedAt: Date;
  senderEmail: string | null;
  subject: string | null;
  messageId: string | null;
  reason: RejectReason;
  apiStatus: number | null;
};

// Record a rejected email in D1. Best-effort, like logEmail: a failure is logged
// and never changes the outcome for the sender. Times are UTC.
const logRejection = async (db: D1Database, entry: RejectionLogEntry): Promise<void> => {
  const iso = entry.receivedAt.toISOString();
  try {
    await db.batch([
      db
        .prepare(
          "INSERT INTO rejected_emails (id, received_date, received_time, sender_email, subject, message_id, reason, api_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(
          crypto.randomUUID(),
          iso.slice(0, 10),
          iso.slice(11, 19),
          entry.senderEmail,
          entry.subject,
          entry.messageId,
          entry.reason,
          entry.apiStatus,
        ),
    ]);
  } catch (error) {
    console.error("Failed to log rejected email to D1:", error);
  }
};

// Waits before each retry of a transient failure; total attempts = length + 1.
const RETRY_DELAYS_MS = [500, 1500];

const isTransientStatus = (status: number): boolean => status === 429 || status >= 500;

// POST the ticket, retrying network errors, 429 and 5xx. Other 4xx responses
// are returned immediately. Each attempt has its own 10 s timeout.
const postTicket = async (url: string, headers: Record<string, string>, body: string): Promise<Response> => {
  for (let attempt = 0; ; attempt++) {
    const canRetry = attempt < RETRY_DELAYS_MS.length;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers,
        body,
        signal: AbortSignal.timeout(10_000),
      });
      if (!isTransientStatus(response.status) || !canRetry) {
        return response;
      }
      console.warn(`API returned ${response.status}; retrying (attempt ${attempt + 1}).`);
    } catch (error) {
      if (!canRetry) {
        throw error;
      }
      console.warn(`API request failed; retrying (attempt ${attempt + 1}).`, error);
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
  }
};

// The receiving MTA prepends its Authentication-Results header (RFC 8601), so
// only the first one is its own; any header below it came from the sender.
// That first header must come from the trusted MTA, report dmarc=pass, and
// name the sender's own domain.
const isSenderVerified = (
  headers: { key: string; value: string }[],
  trustedAuthservId: string,
  senderDomain: string,
): boolean => {
  const first = headers.find(({ key }) => key.toLowerCase() === "authentication-results");
  if (!first) {
    return false;
  }
  // RFC 8601: authserv-id [CFWS version] *(";" resinfo). Comments are removed,
  // then the authserv-id is the first token before the first ";".
  const result = first.value.toLowerCase().replace(/\([^)]*\)/g, " ").trim();
  const authservId = result.split(";")[0]!.trim().split(/\s+/)[0];
  if (authservId !== trustedAuthservId.toLowerCase()) {
    return false;
  }
  const fromDomain = result.match(/header\.from=([^\s;]+)/)?.[1];
  return /\bdmarc=pass\b/.test(result) && fromDomain === senderDomain && senderDomain !== "";
};

// Upper bound on HTML converted to text, so hostile markup cannot burn CPU.
const MAX_HTML_CHARS = 1_000_000;

const parseContent = (text?: string, html?: string): string => {
  // Extract body (prefer plain text, fallback to HTML conversion).
  // Always returns a string so the API gets "" rather than null.
  // A whitespace-only text part counts as empty, so the HTML part is used.
  let body = (text ?? "").trim();
  if (!body && html) {
    body = convert(html.slice(0, MAX_HTML_CHARS)).trim();
  }

  return body;
};

// Parse optional extra request headers from TICKET_API_HEADERS (a JSON object
// with string values). The error message never echoes the raw value, since
// the value may contain secrets.
const parseExtraHeaders = (raw?: string): Record<string, string> => {
  if (!raw) {
    return {};
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("TICKET_API_HEADERS is not valid JSON");
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("TICKET_API_HEADERS must be a JSON object");
  }

  for (const [name, value] of Object.entries(parsed)) {
    if (typeof value !== "string") {
      throw new Error(`TICKET_API_HEADERS value for "${name}" must be a string`);
    }
  }

  return parsed as Record<string, string>;
};

export default {
  async email(message, env, ctx) {
    const receivedAt = new Date();

    // Reject the message and record it in D1 when LOG_DB is bound. The sender
    // is the envelope sender unless the parsed From address is known.
    const rejectEmail = async (
      reason: RejectReason,
      details: { reply?: string; senderEmail?: string; subject?: string | null; messageId?: string | null; apiStatus?: number } = {},
    ): Promise<void> => {
      message.setReject(details.reply ?? "Failed to process email.");
      if (env.LOG_DB) {
        await logRejection(env.LOG_DB, {
          receivedAt,
          senderEmail: details.senderEmail ?? message.from ?? null,
          subject: details.subject ?? null,
          messageId: details.messageId ?? null,
          reason,
          apiStatus: details.apiStatus ?? null,
        });
      }
    };

    if (!env.TICKET_API_URL) {
      console.error("TICKET_API_URL is not configured; rejecting email.");
      await rejectEmail("config_missing");
      return;
    }

    if (message.rawSize > MAX_MESSAGE_BYTES) {
      console.error(`Rejecting email of ${message.rawSize} bytes; limit is ${MAX_MESSAGE_BYTES}.`);
      await rejectEmail("too_large", { reply: "Message is too large." });
      return;
    }

    // Attachments written to R2 for this message; removed if it is not forwarded.
    let saved: { bucket: R2Bucket; keys: string[] } | undefined;

    try {
      // Read the message once so it can be parsed and, if needed, hashed.
      const raw = await new Response(message.raw).arrayBuffer();

      // Parse email with base64 encoding for attachments
      const email = await PostalMime.parse(raw, {
        attachmentEncoding: "base64",
      });

      // Sender verification. Only when TRUSTED_AUTHSERV_ID is set: the mail must
      // carry a DMARC pass from that MTA for the sender's own domain. Without
      // it, the check is off and that is logged.
      if (env.TRUSTED_AUTHSERV_ID) {
        const senderDomain = email.from?.address?.split("@").pop()?.toLowerCase() ?? "";
        if (!isSenderVerified(email.headers, env.TRUSTED_AUTHSERV_ID, senderDomain)) {
          console.error("Rejecting email without a verified DMARC pass from the trusted MTA.");
          await rejectEmail("sender_not_verified", {
            senderEmail: email.from?.address,
            subject: email.subject ?? null,
            messageId: email.messageId ?? null,
          });
          return;
        }
      } else {
        console.warn("TRUSTED_AUTHSERV_ID is not set; sender DMARC is not verified.");
      }

      // A ticket needs a sender; reject mail that has no usable From address.
      if (!email.from?.address) {
        console.error("Rejecting email without a From address.");
        await rejectEmail("no_from", {
          subject: email.subject ?? null,
          messageId: email.messageId ?? null,
        });
        return;
      }

      let body = parseContent(email.text, email.html);

      // Without a Message-ID, a content hash lets the API deduplicate retries.
      const messageId = email.messageId ?? (await sha256Prefixed(raw));

      // Decode each attachment once; used for the R2 write and the size log.
      const attachmentBytes = email.attachments.map((attachment) => toBytes(attachment.content));
      let storedKeys: (string | null)[] = email.attachments.map(() => null);

      // Save attachments to R2 before forwarding, when SAVE_ATTACHMENTS is "true".
      if ((env.SAVE_ATTACHMENTS ?? "").trim().toLowerCase() === "true") {
        if (!env.ATTACHMENTS_BUCKET) {
          console.error("SAVE_ATTACHMENTS is true but no ATTACHMENTS_BUCKET R2 binding exists; rejecting email.");
          await rejectEmail("bucket_missing", {
            senderEmail: email.from?.address,
            subject: email.subject ?? null,
            messageId: email.messageId ?? null,
          });
          return;
        }
        const keys = attachmentKeys(await sha256Hex(raw), email.attachments);
        // Recorded before the writes so a partial failure is also cleaned up.
        saved = { bucket: env.ATTACHMENTS_BUCKET, keys };
        await storeAttachments(env.ATTACHMENTS_BUCKET, keys, email.attachments, attachmentBytes);
        storedKeys = keys;
      }

      // Prepare payload for the API
      const payload = JSON.stringify({
        subject: email.subject,
        name: email.from.name,
        email: email.from.address,
        message: body,
        source: "email",
        reply_to: email.replyTo?.[0]?.address ?? email.from?.address ?? message.from,
        message_id: messageId,
        attachments: email.attachments.map((attachment) => ({
          filename: sanitizeFilename(attachment.filename),
          mimeType: sanitizeMimeType(attachment.mimeType),
          content: attachment.content, // Already a base64 string due to attachmentEncoding
        })),
      });

      // Custom headers first, so the fixed headers below cannot be overridden.
      const extraHeaders = parseExtraHeaders(env.TICKET_API_HEADERS);

      // Basic auth is added only when API_KEY is set. Otherwise the API can be
      // authenticated through TICKET_API_HEADERS (e.g. Cloudflare Access tokens).
      const authHeaders: Record<string, string> = env.API_KEY
        ? { Authorization: `Basic ${env.API_KEY}` }
        : {};

      const apiResponse = await postTicket(env.TICKET_API_URL, {
        ...extraHeaders,
        Accept: "application/json",
        "Content-Type": "application/json",
        ...authHeaders,
      }, payload);

      // Check API response
      if (!apiResponse.ok) {
        // Log only the status: the response body can echo customer data.
        console.error("API Call Failed. Status:", apiResponse.status);
        if (saved) {
          await deleteAttachments(saved.bucket, saved.keys);
        }
        await rejectEmail("api_rejected", {
          senderEmail: email.from?.address,
          subject: email.subject ?? null,
          messageId,
          apiStatus: apiResponse.status,
        });
      } else {
        console.log("Email processed and forwarded to API.");

        if (env.LOG_DB) {
          await logEmail(env.LOG_DB, {
            id: crypto.randomUUID(),
            receivedAt,
            senderName: email.from.name,
            senderEmail: email.from.address,
            subject: email.subject ?? null,
            messageId,
            attachments: email.attachments.map((attachment, index) => ({
              filename: sanitizeFilename(attachment.filename),
              mimeType: sanitizeMimeType(attachment.mimeType),
              sizeBytes: attachmentBytes[index]!.byteLength,
              storedKey: storedKeys[index] ?? null,
            })),
          });
        }
      }
    } catch (error) {
      console.error("Failed to process email:", error);
      if (saved) {
        await deleteAttachments(saved.bucket, saved.keys);
      }
      await rejectEmail("processing_error");
    }
  },

  // Dashboard over the D1 log and R2 attachments. Disabled unless
  // DASHBOARD_USER and DASHBOARD_PASSWORD are set.
  async fetch(request, env) {
    return handleDashboardRequest(request, env);
  },
} satisfies ExportedHandler<Env>;
