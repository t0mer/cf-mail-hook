import { describe, it, expect, vi, beforeEach } from 'vitest';
import worker from './index';

const env = { API_KEY: 'mock_api_key', TICKET_API_URL: 'https://example.com/api/tickets' };
const ctx = {
  waitUntil: vi.fn(),
  passThroughOnException: vi.fn(),
  props: {},
  exports: {},
  abort: vi.fn()
} as unknown as ExecutionContext;

function messageMock(content: string, rawSize = content.length): ForwardableEmailMessage {
  const message: ForwardableEmailMessage = {
    from: 'john@example.com',
    to: 'support@example.com',
    raw: new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(content));
        controller.close();
      }
    }),
    headers: new Headers(),
    rawSize,
    setReject: vi.fn(),
    forward: vi.fn(),
    reply: vi.fn(),
  };

  return message;
}

const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
  ok: true,
  status: 200,
  statusText: 'OK',
  headers: new Headers(),
  clone: () => ({} as Response),
  text: () => Promise.resolve('Success'),
} as Response);

const fetchArgs = {
  method: 'POST',
  headers: {
    'Accept': 'application/json',
    'Content-Type': 'application/json',
    'Authorization': `Basic ${env.API_KEY}`
  },
  body: expect.any(String),
  signal: expect.any(AbortSignal)
}

describe('email worker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should process email and send to API', async () => {
    const emailContent = 'From: John Doe <john@example.com>\r\nTo: support@example.com\r\nSubject: Test Email\r\n\r\nThis is a test email message.\r\n';
    const message = messageMock(emailContent);

    await worker.email(message, env, ctx);

    expect(fetchMock).toHaveBeenCalledWith(env.TICKET_API_URL, fetchArgs);

    const lastCall = fetchMock.mock.lastCall;
    expect(lastCall).toBeDefined();
    const payload = JSON.parse(lastCall![1]!.body as string);
    expect(payload).toMatchObject({
      subject: 'Test Email',
      name: 'John Doe',
      email: 'john@example.com',
      reply_to: 'john@example.com',
      message: 'This is a test email message.'
    });

    expect(message.setReject).not.toHaveBeenCalled();
  });

  it('should handle email with attachment', async () => {
    const emailContent = `From: John Doe <john@example.com>
To: support@example.com
Subject: Email with Attachment
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="boundary123"

--boundary123
Content-Type: text/plain

This is the email body.

--
Regards
Test User

--boundary123
Content-Type: text/plain; name="attachment.txt"
Content-Transfer-Encoding: base64
Content-Disposition: attachment; filename="attachment.txt"

VGhpcyBpcyBhbiBhdHRhY2htZW50Lg==

--boundary123--
    `;
    const message = messageMock(emailContent);

    await worker.email(message, env, ctx);

    const lastCall = fetchMock.mock.lastCall;
    expect(fetchMock).toHaveBeenCalledWith(env.TICKET_API_URL, fetchArgs);

    expect(lastCall).toBeDefined();
    const payload = JSON.parse(lastCall![1]!.body as string);
    expect(payload).toMatchObject({
      subject: 'Email with Attachment',
      name: 'John Doe',
      email: 'john@example.com',
      message: 'This is the email body.\n\n--\nRegards\nTest User',
      attachments: [
        {
          filename: 'attachment.txt',
          mimeType: 'text/plain',
          content: 'VGhpcyBpcyBhbiBhdHRhY2htZW50Lg=='
        }
      ]
    });

    expect(message.setReject).not.toHaveBeenCalled();
  });

  it('should use the Reply-To address as reply_to', async () => {
    const emailContent = 'From: John Doe <john@example.com>\r\nReply-To: help@example.com\r\nTo: support@example.com\r\nSubject: Test Email\r\n\r\nThis is a test email message.\r\n';
    const message = messageMock(emailContent);

    await worker.email(message, env, ctx);

    const lastCall = fetchMock.mock.lastCall;
    expect(lastCall).toBeDefined();
    expect(JSON.parse(lastCall![1]!.body as string)).toMatchObject({
      reply_to: 'help@example.com'
    });
  });

  it('should handle API call failure', async () => {
    const emailContent = 'From: John Doe <john@example.com>\r\nTo: support@example.com\r\nSubject: Test Email\r\n\r\nThis is a test email message.\r\n';
    const message = messageMock(emailContent);
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 400,
      statusText: 'OK',
      headers: new Headers(),
      clone: () => ({} as Response),
      text: () => Promise.resolve('Error'),
    } as Response);

    await worker.email(message, env, ctx);

    expect(message.setReject).toHaveBeenCalledWith('Failed to process email.');
  });

  it('should send no Authorization header when API_KEY is unset', async () => {
    const emailContent = 'From: John Doe <john@example.com>\r\nTo: support@example.com\r\nSubject: Test Email\r\n\r\nThis is a test email message.\r\n';
    const message = messageMock(emailContent);

    await worker.email(message, { TICKET_API_URL: env.TICKET_API_URL }, ctx);

    const headers = fetchMock.mock.lastCall![1]!.headers as Record<string, string>;
    expect(headers).not.toHaveProperty('Authorization');
    expect(headers['Content-Type']).toBe('application/json');
    expect(message.setReject).not.toHaveBeenCalled();
  });

  it('should allow Authorization from TICKET_API_HEADERS when API_KEY is unset', async () => {
    const emailContent = 'From: John Doe <john@example.com>\r\nTo: support@example.com\r\nSubject: Test Email\r\n\r\nThis is a test email message.\r\n';
    const message = messageMock(emailContent);
    const extra = JSON.stringify({ Authorization: 'Bearer token123', 'CF-Access-Client-Id': 'id.access' });

    await worker.email(message, { TICKET_API_URL: env.TICKET_API_URL, TICKET_API_HEADERS: extra }, ctx);

    const headers = fetchMock.mock.lastCall![1]!.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer token123');
    expect(headers['CF-Access-Client-Id']).toBe('id.access');
    expect(message.setReject).not.toHaveBeenCalled();
  });

  it('should reject without calling the API when TICKET_API_URL is missing', async () => {
    const emailContent = 'From: John Doe <john@example.com>\r\nTo: support@example.com\r\nSubject: Test Email\r\n\r\nThis is a test email message.\r\n';
    const message = messageMock(emailContent);

    await worker.email(message, { ...env, TICKET_API_URL: '' }, ctx);

    expect(message.setReject).toHaveBeenCalledWith('Failed to process email.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('should not log the API error response body', async () => {
    const emailContent = 'From: John Doe <john@example.com>\r\nTo: support@example.com\r\nSubject: Test Email\r\n\r\nThis is a test email message.\r\n';
    const message = messageMock(emailContent);
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 400,
      statusText: 'Bad Request',
      headers: new Headers(),
      clone: () => ({} as Response),
      text: () => Promise.resolve('echoed-customer-data'),
    } as Response);

    await worker.email(message, env, ctx);

    const logged = consoleSpy.mock.calls.flat().map(String).join(' ');
    expect(logged).toContain('400');
    expect(logged).not.toContain('echoed-customer-data');
    consoleSpy.mockRestore();
  });

  it('should send TICKET_API_HEADERS and keep the fixed headers', async () => {
    const emailContent = 'From: John Doe <john@example.com>\r\nTo: support@example.com\r\nSubject: Test Email\r\n\r\nThis is a test email message.\r\n';
    const message = messageMock(emailContent);
    const extra = JSON.stringify({ 'X-Api-Key': 'abc123', Authorization: 'Bearer should-not-win' });

    await worker.email(message, { ...env, TICKET_API_HEADERS: extra }, ctx);

    expect(fetchMock).toHaveBeenCalledWith(env.TICKET_API_URL, expect.objectContaining({
      headers: {
        'X-Api-Key': 'abc123',
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Authorization': `Basic ${env.API_KEY}`
      }
    }));
    expect(message.setReject).not.toHaveBeenCalled();
  });

  it('should reject without calling the API when TICKET_API_HEADERS is invalid JSON', async () => {
    const emailContent = 'From: John Doe <john@example.com>\r\nTo: support@example.com\r\nSubject: Test Email\r\n\r\nThis is a test email message.\r\n';
    const message = messageMock(emailContent);
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await worker.email(message, { ...env, TICKET_API_HEADERS: '{"X-Api-Key": "supersecret"' }, ctx);

    expect(message.setReject).toHaveBeenCalledWith('Failed to process email.');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(consoleSpy.mock.calls.flat().map(String).join(' ')).not.toContain('supersecret');
    consoleSpy.mockRestore();
  });

  it('should reject when a TICKET_API_HEADERS value is not a string', async () => {
    const emailContent = 'From: John Doe <john@example.com>\r\nTo: support@example.com\r\nSubject: Test Email\r\n\r\nThis is a test email message.\r\n';
    const message = messageMock(emailContent);

    await worker.email(message, { ...env, TICKET_API_HEADERS: '{"X-Count": 3}' }, ctx);

    expect(message.setReject).toHaveBeenCalledWith('Failed to process email.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('should reject without calling the API when the From header is missing', async () => {
    const emailContent = 'To: support@example.com\r\nSubject: No sender\r\n\r\nThis is a test email message.\r\n';
    const message = messageMock(emailContent);

    await worker.email(message, env, ctx);

    expect(message.setReject).toHaveBeenCalledWith('Failed to process email.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('should send an empty string, not null, for an attachment-only email', async () => {
    const emailContent = `From: John Doe <john@example.com>
To: support@example.com
Subject: Only attachment
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="b1"

--b1
Content-Type: text/plain; name="a.txt"
Content-Transfer-Encoding: base64
Content-Disposition: attachment; filename="a.txt"

VGhpcyBpcyBhbiBhdHRhY2htZW50Lg==

--b1--
`;
    const message = messageMock(emailContent);

    await worker.email(message, env, ctx);

    const payload = JSON.parse(fetchMock.mock.lastCall![1]!.body as string);
    expect(payload.message).toBe('');
    expect(message.setReject).not.toHaveBeenCalled();
  });

  it('should use the HTML part when the plain-text part is only whitespace', async () => {
    const emailContent = [
      'From: John Doe <john@example.com>',
      'To: support@example.com',
      'Subject: Blank text part',
      'MIME-Version: 1.0',
      'Content-Type: multipart/alternative; boundary="ws"',
      '',
      '--ws',
      'Content-Type: text/plain; charset=utf-8',
      '',
      '   ',
      '--ws',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>Hello from HTML</p>',
      '--ws--',
      '',
    ].join('\r\n');
    const message = messageMock(emailContent);

    await worker.email(message, env, ctx);

    const payload = JSON.parse(fetchMock.mock.lastCall![1]!.body as string);
    expect(payload.message).toBe('Hello from HTML');
  });

  it('should convert at most the first 1,000,000 characters of HTML', async () => {
    const emailContent = [
      'From: John Doe <john@example.com>',
      'To: support@example.com',
      'Subject: Big HTML',
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>start</p>' + 'x '.repeat(600_000) + '<p>ENDMARKER</p>',
      '',
    ].join('\r\n');
    const message = messageMock(emailContent);

    await worker.email(message, env, ctx);

    const payload = JSON.parse(fetchMock.mock.lastCall![1]!.body as string);
    expect(payload.message).toContain('start');
    expect(payload.message).not.toContain('ENDMARKER');
    expect(message.setReject).not.toHaveBeenCalled();
  });

  it('should strip path components and control characters from attachment names', async () => {
    const emailContent = `From: John Doe <john@example.com>
To: support@example.com
Subject: Evil name
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="b2"

--b2
Content-Type: text/plain

Body.

--b2
Content-Type: application/octet-stream; name="x"
Content-Transfer-Encoding: base64
Content-Disposition: attachment; filename="..\\\\..\\\\evil.exe"

VGhpcyBpcyBhbiBhdHRhY2htZW50Lg==

--b2--
`;
    const message = messageMock(emailContent);

    await worker.email(message, env, ctx);

    const payload = JSON.parse(fetchMock.mock.lastCall![1]!.body as string);
    expect(payload.attachments).toHaveLength(1);
    expect(payload.attachments[0].filename).toBe('evil.exe');
    expect(message.setReject).not.toHaveBeenCalled();
  });

  it('should reject messages over the size limit without calling the API', async () => {
    const emailContent = 'From: John Doe <john@example.com>\r\nTo: support@example.com\r\nSubject: Big\r\n\r\nHello.\r\n';
    const message = messageMock(emailContent, 10 * 1024 * 1024 + 1);

    await worker.email(message, env, ctx);

    expect(message.setReject).toHaveBeenCalledWith('Message is too large.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('should send a content hash as message_id when Message-ID is missing', async () => {
    const emailContent = 'From: John Doe <john@example.com>\r\nTo: support@example.com\r\nSubject: No id\r\n\r\nSame body.\r\n';

    await worker.email(messageMock(emailContent), env, ctx);
    await worker.email(messageMock(emailContent), env, ctx);

    const first = JSON.parse(fetchMock.mock.calls[0]![1]!.body as string);
    const second = JSON.parse(fetchMock.mock.calls[1]![1]!.body as string);
    expect(first.message_id).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(second.message_id).toBe(first.message_id);
  });

  it('should send the Message-ID header as message_id when present', async () => {
    const emailContent = 'From: John Doe <john@example.com>\r\nMessage-ID: <abc123@example.com>\r\nTo: support@example.com\r\nSubject: Has id\r\n\r\nBody.\r\n';

    await worker.email(messageMock(emailContent), env, ctx);

    const payload = JSON.parse(fetchMock.mock.lastCall![1]!.body as string);
    expect(payload.message_id).toBe('<abc123@example.com>');
  });

  describe('sender DMARC verification', () => {
    const gated = { ...env, TRUSTED_AUTHSERV_ID: 'mx.example.net' };
    const mail = (from: string, authResults?: string) =>
      `From: ${from}\r\n${authResults ? `Authentication-Results: ${authResults}\r\n` : ''}To: support@example.com\r\nSubject: Check\r\n\r\nHello.\r\n`;

    it('should forward mail with a DMARC pass from the trusted MTA', async () => {
      const message = messageMock(mail('John Doe <john@example.com>', 'mx.example.net; dmarc=pass header.from=example.com'));

      await worker.email(message, gated, ctx);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(message.setReject).not.toHaveBeenCalled();
    });

    it('should reject a DMARC fail from the trusted MTA without calling the API', async () => {
      const message = messageMock(mail('Ceo <ceo@example.com>', 'mx.example.net; dmarc=fail header.from=example.com'));

      await worker.email(message, gated, ctx);

      expect(message.setReject).toHaveBeenCalledWith('Failed to process email.');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('should ignore a forged pass header added by the sender', async () => {
      const message = messageMock(mail('Ceo <ceo@example.com>', 'evil.example; dmarc=pass header.from=example.com'));

      await worker.email(message, gated, ctx);

      expect(message.setReject).toHaveBeenCalledWith('Failed to process email.');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('should ignore a forged pass header placed below a genuine fail', async () => {
      const content = 'From: Ceo <ceo@example.com>\r\nAuthentication-Results: mx.example.net; dmarc=fail header.from=example.com\r\nAuthentication-Results: mx.example.net; dmarc=pass header.from=example.com\r\nTo: support@example.com\r\nSubject: Check\r\n\r\nHello.\r\n';
      const message = messageMock(content);

      await worker.email(message, gated, ctx);

      expect(message.setReject).toHaveBeenCalledWith('Failed to process email.');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('should use the trusted MTA header on top even if the sender added a fail below', async () => {
      const content = 'From: John Doe <john@example.com>\r\nAuthentication-Results: mx.example.net; dmarc=pass header.from=example.com\r\nAuthentication-Results: evil.example; dmarc=fail header.from=example.com\r\nTo: support@example.com\r\nSubject: Check\r\n\r\nHello.\r\n';
      const message = messageMock(content);

      await worker.email(message, gated, ctx);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(message.setReject).not.toHaveBeenCalled();
    });

    it('should reject when the verified domain does not match the sender', async () => {
      const message = messageMock(mail('Ceo <ceo@example.com>', 'mx.example.net; dmarc=pass header.from=other.org'));

      await worker.email(message, gated, ctx);

      expect(message.setReject).toHaveBeenCalledWith('Failed to process email.');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('should reject when the trusted MTA added no result', async () => {
      const message = messageMock(mail('John Doe <john@example.com>'));

      await worker.email(message, gated, ctx);

      expect(message.setReject).toHaveBeenCalledWith('Failed to process email.');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('should accept an Authentication-Results header with a version token', async () => {
      const message = messageMock(mail('John Doe <john@example.com>', 'mx.example.net 1; dmarc=pass header.from=example.com'));

      await worker.email(message, gated, ctx);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(message.setReject).not.toHaveBeenCalled();
    });

    it('should accept an Authentication-Results header with a comment after the authserv-id', async () => {
      const message = messageMock(mail('John Doe <john@example.com>', 'mx.example.net (edge) ; dmarc=pass header.from=example.com'));

      await worker.email(message, gated, ctx);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(message.setReject).not.toHaveBeenCalled();
    });

    it('should reject an authserv-id that only starts with the trusted one', async () => {
      const message = messageMock(mail('John Doe <john@example.com>', 'mx.example.net.evil; dmarc=pass header.from=example.com'));

      await worker.email(message, gated, ctx);

      expect(fetchMock).not.toHaveBeenCalled();
      expect(message.setReject).toHaveBeenCalledWith('Failed to process email.');
    });

    it('should not check DMARC when TRUSTED_AUTHSERV_ID is unset', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const message = messageMock(mail('John Doe <john@example.com>'));

      await worker.email(message, env, ctx);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalled();
      warnSpy.mockRestore();
    });
  });

  it('should retry 503 responses and forward when a retry succeeds', async () => {
    const emailContent = 'From: John Doe <john@example.com>\r\nTo: support@example.com\r\nSubject: Retry\r\n\r\nBody.\r\n';
    const message = messageMock(emailContent);
    const unavailable = { ok: false, status: 503, statusText: 'Unavailable', headers: new Headers(), clone: () => ({} as Response), text: () => Promise.resolve('') } as Response;
    fetchMock.mockResolvedValueOnce(unavailable).mockResolvedValueOnce(unavailable);

    await worker.email(message, env, ctx);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(message.setReject).not.toHaveBeenCalled();
  });

  it('should retry network errors and reject after the last attempt', async () => {
    const emailContent = 'From: John Doe <john@example.com>\r\nTo: support@example.com\r\nSubject: Down\r\n\r\nBody.\r\n';
    const message = messageMock(emailContent);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchMock
      .mockRejectedValueOnce(new TypeError('network down'))
      .mockRejectedValueOnce(new TypeError('network down'))
      .mockRejectedValueOnce(new TypeError('network down'));

    await worker.email(message, env, ctx);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(message.setReject).toHaveBeenCalledWith('Failed to process email.');
    warnSpy.mockRestore();
  });

  it('should not retry a 4xx response', async () => {
    const emailContent = 'From: John Doe <john@example.com>\r\nTo: support@example.com\r\nSubject: Bad\r\n\r\nBody.\r\n';
    const message = messageMock(emailContent);
    fetchMock.mockResolvedValueOnce({ ok: false, status: 400, statusText: 'Bad Request', headers: new Headers(), clone: () => ({} as Response), text: () => Promise.resolve('') } as Response);

    await worker.email(message, env, ctx);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(message.setReject).toHaveBeenCalledWith('Failed to process email.');
  });

  describe('SAVE_ATTACHMENTS', () => {
    const attachmentEmail = `From: John Doe <john@example.com>
Message-ID: <att1@example.com>
To: support@example.com
Subject: With attachment
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="ba"

--ba
Content-Type: text/plain

Body.

--ba
Content-Type: text/plain; name="attachment.txt"
Content-Transfer-Encoding: base64
Content-Disposition: attachment; filename="attachment.txt"

VGhpcyBpcyBhbiBhdHRhY2htZW50Lg==

--ba--
`;

    it('should store attachments in R2 when SAVE_ATTACHMENTS is "true"', async () => {
      const bucket = { put: vi.fn().mockResolvedValue(undefined) };
      const message = messageMock(attachmentEmail);

      await worker.email(message, { ...env, SAVE_ATTACHMENTS: 'true', ATTACHMENTS_BUCKET: bucket as unknown as R2Bucket }, ctx);

      expect(bucket.put).toHaveBeenCalledTimes(1);
      const [key, data, options] = bucket.put.mock.calls[0]!;
      expect(key).toMatch(/^[0-9a-f]{64}\/0-attachment\.txt$/);
      expect(new TextDecoder().decode(data as Uint8Array)).toBe('This is an attachment.');
      expect(options).toEqual({ httpMetadata: { contentType: 'text/plain' } });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(message.setReject).not.toHaveBeenCalled();
    });

    it('should not let a reused Message-ID overwrite another message\'s attachments', async () => {
      const bucket = { put: vi.fn().mockResolvedValue(undefined) };
      const other = attachmentEmail.replace('Body.', 'A different body.');
      const saveEnv = { ...env, SAVE_ATTACHMENTS: 'true', ATTACHMENTS_BUCKET: bucket as unknown as R2Bucket };

      await worker.email(messageMock(attachmentEmail), saveEnv, ctx);
      await worker.email(messageMock(other), saveEnv, ctx);

      const [firstKey] = bucket.put.mock.calls[0]!;
      const [secondKey] = bucket.put.mock.calls[1]!;
      expect(secondKey).not.toBe(firstKey);
    });

    it('should not store attachments when SAVE_ATTACHMENTS is unset or not "true"', async () => {
      const bucket = { put: vi.fn().mockResolvedValue(undefined) };

      await worker.email(messageMock(attachmentEmail), { ...env, ATTACHMENTS_BUCKET: bucket as unknown as R2Bucket }, ctx);
      await worker.email(messageMock(attachmentEmail), { ...env, SAVE_ATTACHMENTS: 'false', ATTACHMENTS_BUCKET: bucket as unknown as R2Bucket }, ctx);

      expect(bucket.put).not.toHaveBeenCalled();
    });

    it('should delete stored attachments when the API rejects the mail', async () => {
      const bucket = { put: vi.fn().mockResolvedValue(undefined), delete: vi.fn().mockResolvedValue(undefined) };
      const message = messageMock(attachmentEmail);
      fetchMock.mockResolvedValueOnce({ ok: false, status: 400, statusText: 'Bad Request', headers: new Headers(), clone: () => ({} as Response), text: () => Promise.resolve('') } as Response);

      await worker.email(message, { ...env, SAVE_ATTACHMENTS: 'true', ATTACHMENTS_BUCKET: bucket as unknown as R2Bucket }, ctx);

      const [storedKey] = bucket.put.mock.calls[0]!;
      expect(bucket.delete).toHaveBeenCalledWith(storedKey);
      expect(message.setReject).toHaveBeenCalledWith('Failed to process email.');
    });

    it('should delete stored attachments when the API cannot be reached', async () => {
      const bucket = { put: vi.fn().mockResolvedValue(undefined), delete: vi.fn().mockResolvedValue(undefined) };
      const message = messageMock(attachmentEmail);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      fetchMock
        .mockRejectedValueOnce(new TypeError('network down'))
        .mockRejectedValueOnce(new TypeError('network down'))
        .mockRejectedValueOnce(new TypeError('network down'));

      await worker.email(message, { ...env, SAVE_ATTACHMENTS: 'true', ATTACHMENTS_BUCKET: bucket as unknown as R2Bucket }, ctx);

      const [storedKey] = bucket.put.mock.calls[0]!;
      expect(bucket.delete).toHaveBeenCalledWith(storedKey);
      expect(message.setReject).toHaveBeenCalledWith('Failed to process email.');
      warnSpy.mockRestore();
    });

    it('should keep stored attachments when the mail is forwarded', async () => {
      const bucket = { put: vi.fn().mockResolvedValue(undefined), delete: vi.fn().mockResolvedValue(undefined) };

      await worker.email(messageMock(attachmentEmail), { ...env, SAVE_ATTACHMENTS: 'true', ATTACHMENTS_BUCKET: bucket as unknown as R2Bucket }, ctx);

      expect(bucket.put).toHaveBeenCalledTimes(1);
      expect(bucket.delete).not.toHaveBeenCalled();
    });

    it('should reject without calling the API when the R2 binding is missing', async () => {
      const message = messageMock(attachmentEmail);

      await worker.email(message, { ...env, SAVE_ATTACHMENTS: 'true' }, ctx);

      expect(message.setReject).toHaveBeenCalledWith('Failed to process email.');
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('D1 email log', () => {
    const logEmailContent = `From: John Doe <john@example.com>
Message-ID: <log1@example.com>
To: support@example.com
Subject: Logged mail
MIME-Version: 1.0
Content-Type: multipart/mixed; boundary="bl"

--bl
Content-Type: text/plain

Body.

--bl
Content-Type: text/plain; name="attachment.txt"
Content-Transfer-Encoding: base64
Content-Disposition: attachment; filename="attachment.txt"

VGhpcyBpcyBhbiBhdHRhY2htZW50Lg==

--bl--
`;

    // Records each prepared statement and its bound values, so tests can
    // check exactly what would be written.
    const mockDb = () => {
      const db = {
        prepare: vi.fn((sql: string) => ({
          bind: (...args: unknown[]) => ({ sql, args }),
        })),
        batch: vi.fn().mockResolvedValue([]),
      };
      return db;
    };

    it('should log date, time, sender, subject and attachments of a forwarded email', async () => {
      const db = mockDb();
      const message = messageMock(logEmailContent);

      await worker.email(message, { ...env, LOG_DB: db as unknown as D1Database }, ctx);

      expect(db.batch).toHaveBeenCalledTimes(1);
      const [emailStmt, attachmentStmt] = db.batch.mock.calls[0]![0] as { sql: string; args: unknown[] }[];
      expect(emailStmt!.sql).toContain('INSERT INTO emails');
      const [id, date, time, senderName, senderEmail, subject, messageId] = emailStmt!.args;
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(time).toMatch(/^\d{2}:\d{2}:\d{2}$/);
      expect([senderName, senderEmail, subject, messageId]).toEqual([
        'John Doe', 'john@example.com', 'Logged mail', '<log1@example.com>',
      ]);
      expect(attachmentStmt!.sql).toContain('INSERT INTO email_attachments');
      expect(attachmentStmt!.args).toEqual([id, 0, 'attachment.txt', 'text/plain', 22, null]);
      expect(message.setReject).not.toHaveBeenCalled();
    });

    it('should record the R2 key of attachments when SAVE_ATTACHMENTS is true', async () => {
      const db = mockDb();
      const bucket = { put: vi.fn().mockResolvedValue(undefined) };

      await worker.email(messageMock(logEmailContent), {
        ...env,
        SAVE_ATTACHMENTS: 'true',
        ATTACHMENTS_BUCKET: bucket as unknown as R2Bucket,
        LOG_DB: db as unknown as D1Database,
      }, ctx);

      const [, attachmentStmt] = db.batch.mock.calls[0]![0] as { args: unknown[] }[];
      const storedKey = bucket.put.mock.calls[0]![0] as string;
      expect(attachmentStmt!.args[5]).toBe(storedKey);
    });

    // Argument order of the rejected_emails INSERT: id, date, time, sender,
    // subject, message ID, reason, API status.
    const rejectedRow = (db: ReturnType<typeof mockDb>) => {
      const [stmt] = db.batch.mock.calls[0]![0] as { sql: string; args: unknown[] }[];
      expect(stmt!.sql).toContain('INSERT INTO rejected_emails');
      const [, , , sender, subject, messageId, reason, apiStatus] = stmt!.args;
      return { sender, subject, messageId, reason, apiStatus };
    };

    it('should log an email the API rejected, with the API status and no body', async () => {
      const db = mockDb();
      const message = messageMock(logEmailContent);
      fetchMock.mockResolvedValueOnce({ ok: false, status: 400, statusText: 'Bad Request', headers: new Headers(), clone: () => ({} as Response), text: () => Promise.resolve('') } as Response);

      await worker.email(message, { ...env, LOG_DB: db as unknown as D1Database }, ctx);

      expect(message.setReject).toHaveBeenCalledWith('Failed to process email.');
      expect(rejectedRow(db)).toEqual({
        sender: 'john@example.com',
        subject: 'Logged mail',
        messageId: '<log1@example.com>',
        reason: 'api_rejected',
        apiStatus: 400,
      });
      expect(JSON.stringify(db.batch.mock.calls[0])).not.toContain('Body.');
    });

    it('should log a message that is too large, using the envelope sender', async () => {
      const db = mockDb();
      const message = messageMock(logEmailContent, 11 * 1024 * 1024);

      await worker.email(message, { ...env, LOG_DB: db as unknown as D1Database }, ctx);

      expect(message.setReject).toHaveBeenCalledWith('Message is too large.');
      expect(rejectedRow(db)).toEqual({ sender: 'john@example.com', subject: null, messageId: null, reason: 'too_large', apiStatus: null });
    });

    it('should log when TICKET_API_URL is missing', async () => {
      const db = mockDb();
      const message = messageMock(logEmailContent);
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      await worker.email(message, { ...env, TICKET_API_URL: '', LOG_DB: db as unknown as D1Database }, ctx);

      expect(rejectedRow(db).reason).toBe('config_missing');
      errorSpy.mockRestore();
    });

    it('should log mail that fails the sender DMARC check', async () => {
      const db = mockDb();
      const message = messageMock(logEmailContent);

      await worker.email(message, { ...env, TRUSTED_AUTHSERV_ID: 'mx.example.net', LOG_DB: db as unknown as D1Database }, ctx);

      expect(rejectedRow(db)).toEqual({ sender: 'john@example.com', subject: 'Logged mail', messageId: '<log1@example.com>', reason: 'sender_not_verified', apiStatus: null });
    });

    it('should log mail rejected because the R2 binding is missing', async () => {
      const db = mockDb();
      const message = messageMock(logEmailContent);
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      await worker.email(message, { ...env, SAVE_ATTACHMENTS: 'true', LOG_DB: db as unknown as D1Database }, ctx);

      expect(rejectedRow(db).reason).toBe('bucket_missing');
      errorSpy.mockRestore();
    });

    it('should still reject the mail when the D1 write for the rejection fails', async () => {
      const db = mockDb();
      db.batch.mockRejectedValueOnce(new Error('D1 unavailable'));
      const message = messageMock(logEmailContent, 11 * 1024 * 1024);
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      await worker.email(message, { ...env, LOG_DB: db as unknown as D1Database }, ctx);

      expect(message.setReject).toHaveBeenCalledWith('Message is too large.');
      expect(errorSpy).toHaveBeenCalledWith('Failed to log rejected email to D1:', expect.any(Error));
      errorSpy.mockRestore();
    });

    it('should not reject mail when the D1 write fails', async () => {
      const db = mockDb();
      db.batch.mockRejectedValueOnce(new Error('D1 unavailable'));
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const message = messageMock(logEmailContent);

      await worker.email(message, { ...env, LOG_DB: db as unknown as D1Database }, ctx);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(message.setReject).not.toHaveBeenCalled();
      expect(errorSpy).toHaveBeenCalledWith('Failed to log email to D1:', expect.any(Error));
      errorSpy.mockRestore();
    });

    it('should do nothing when LOG_DB is unset', async () => {
      const message = messageMock(logEmailContent);

      await worker.email(message, env, ctx);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(message.setReject).not.toHaveBeenCalled();
    });
  });

  it('should handle invalid email content', async () => {
    const emailContent = 'Invalid email content';
    const message = messageMock(emailContent);

    await worker.email(message, env, ctx);

    expect(message.setReject).toHaveBeenCalledWith('Failed to process email.');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});