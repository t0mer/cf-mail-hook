// Session cookies for the dashboard. A session is `<expires>.<signature>`, where
// the signature is HMAC-SHA256 over the username and the expiry time. The HMAC
// key is derived from DASHBOARD_PASSWORD, so changing the password signs every
// session out. The cookie is HttpOnly, so page scripts cannot read it.

export const SESSION_COOKIE = "mailhook_session";
export const SESSION_SECONDS = 12 * 60 * 60;

const encoder = new TextEncoder();

const sha256 = async (value: string): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));

// Hashing both sides first gives equal lengths, so the comparison leaks neither
// the content nor the length of the secret.
export const sameSecret = async (given: string, expected: string): Promise<boolean> => {
  const left = await sha256(given);
  const right = await sha256(expected);
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i]! ^ right[i]!;
  return diff === 0;
};

const toBase64Url = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const fromBase64Url = (value: string): Uint8Array => {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
};

const signingKey = async (password: string): Promise<CryptoKey> =>
  crypto.subtle.importKey(
    "raw",
    await sha256(`mailhook-dashboard-session:${password}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );

const signedMessage = (user: string, expires: number): Uint8Array => encoder.encode(`${user}\n${expires}`);

export const createSessionToken = async (user: string, password: string, now = Date.now()): Promise<string> => {
  const expires = Math.floor(now / 1000) + SESSION_SECONDS;
  const signature = await crypto.subtle.sign("HMAC", await signingKey(password), signedMessage(user, expires));
  return `${expires}.${toBase64Url(new Uint8Array(signature))}`;
};

export const verifySessionToken = async (token: string, user: string, password: string, now = Date.now()): Promise<boolean> => {
  const [expiresText, signature, extra] = token.split(".");
  if (!expiresText || !signature || extra !== undefined || !/^\d+$/.test(expiresText)) return false;
  const expires = Number(expiresText);
  if (expires * 1000 <= now) return false;
  let bytes: Uint8Array;
  try {
    bytes = fromBase64Url(signature);
  } catch {
    return false;
  }
  return crypto.subtle.verify("HMAC", await signingKey(password), bytes, signedMessage(user, expires));
};

export const readSessionToken = (request: Request): string | null => {
  const header = request.headers.get("Cookie") ?? "";
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === SESSION_COOKIE) return part.slice(separator + 1).trim();
  }
  return null;
};

export const sessionCookie = (value: string, maxAge: number): string =>
  `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
