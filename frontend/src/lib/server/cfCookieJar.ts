export type CfSession = {
  cookieHeader: string;
  userAgent: string;
  expiresAt: number;
  updatedAt: number;
  cookies: Record<string, string>;
};

export const DEFAULT_CF_TTL_MS = 20 * 60 * 1000;

const jar = new Map<string, CfSession>();

function domainKey(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return String(url).toLowerCase();
  }
}

function parseCookieHeader(header: string): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator <= 0) continue;
    const name = part.slice(0, separator).trim();
    if (name) cookies[name] = part.slice(separator + 1).trim();
  }
  return cookies;
}

function toCookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
}

function getSetCookieHeaders(headers: Headers): string[] {
  const combined = headers.get("set-cookie");
  if (!combined) return [];
  return combined
    .split(/,(?=\s*[^;,=\s]+=[^;,]*)/)
    .map((cookie) => cookie.trim())
    .filter(Boolean);
}

export function getCfSession(url: string): CfSession | null {
  const key = domainKey(url);
  const session = jar.get(key);
  if (!session) return null;
  if (Date.now() >= session.expiresAt) {
    jar.delete(key);
    return null;
  }
  return session;
}

export function setCfSession(
  url: string,
  cookieHeader: string,
  userAgent: string,
  ttlMs = DEFAULT_CF_TTL_MS,
  merge = true,
): void {
  const key = domainKey(url);
  const previous = getCfSession(url);
  const cookies = merge && previous ? { ...previous.cookies } : {};

  Object.assign(cookies, parseCookieHeader(cookieHeader));
  if (Object.keys(cookies).length === 0) return;

  const now = Date.now();
  jar.set(key, {
    cookieHeader: toCookieHeader(cookies),
    userAgent: userAgent.trim() || previous?.userAgent || "",
    expiresAt: now + Math.max(60_000, ttlMs),
    updatedAt: now,
    cookies,
  });
}

export function storeCfResponseCookies(
  url: string,
  headers: Headers,
  userAgent: string,
): void {
  const setCookies = getSetCookieHeaders(headers);
  if (setCookies.length === 0) return;

  const session = getCfSession(url);
  const cookies = { ...(session?.cookies ?? {}) };
  let changed = false;

  for (const setCookie of setCookies) {
    const [pair, ...attributes] = setCookie.split(";");
    const separator = pair.indexOf("=");
    if (separator <= 0) continue;

    const name = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1).trim();
    const maxAge = attributes
      .map((attribute) => attribute.trim())
      .find((attribute) => /^max-age=/i.test(attribute));
    const expires = attributes
      .map((attribute) => attribute.trim())
      .find((attribute) => /^expires=/i.test(attribute));
    const isExpired =
      (maxAge && Number(maxAge.slice(maxAge.indexOf("=") + 1)) <= 0) ||
      (expires &&
        Date.parse(expires.slice(expires.indexOf("=") + 1)) <= Date.now());

    if (isExpired) delete cookies[name];
    else cookies[name] = value;
    changed = true;
  }

  if (!changed) return;
  if (Object.keys(cookies).length === 0) {
    clearCfSession(url);
    return;
  }

  setCfSession(
    url,
    toCookieHeader(cookies),
    userAgent,
    DEFAULT_CF_TTL_MS,
    false,
  );
}

export function clearCfSession(url: string): void {
  jar.delete(domainKey(url));
}

export function pruneCfJar(): number {
  const now = Date.now();
  let removed = 0;
  for (const [key, session] of jar) {
    if (session.expiresAt <= now) {
      jar.delete(key);
      removed++;
    }
  }
  return removed;
}

export function clearAllCfSessions(): void {
  jar.clear();
}

export function cfJarStats(): {
  size: number;
  alive: number;
  hosts: Array<{ host: string; expiresInSec: number; hasClearance: boolean }>;
} {
  const now = Date.now();
  const hosts = [...jar.entries()].map(([host, session]) => ({
    host,
    expiresInSec: Math.max(0, Math.floor((session.expiresAt - now) / 1000)),
    hasClearance: Boolean(session.cookies.cf_clearance),
  }));
  return {
    size: jar.size,
    alive: hosts.filter((host) => host.expiresInSec > 0).length,
    hosts,
  };
}

export function applyCfSessionHeaders(
  url: string,
  base: Record<string, string> = {},
): Record<string, string> {
  const headers = { ...base };
  const session = getCfSession(url);
  if (!session) return headers;

  const cookieKey = Object.keys(headers).find(
    (key) => key.toLowerCase() === "cookie",
  );
  if (!cookieKey || !headers[cookieKey].trim()) {
    if (cookieKey) delete headers[cookieKey];
    headers.Cookie = session.cookieHeader;
  }
  const userAgentKey = Object.keys(headers).find(
    (key) => key.toLowerCase() === "user-agent",
  );
  if ((!userAgentKey || !headers[userAgentKey].trim()) && session.userAgent) {
    if (userAgentKey) delete headers[userAgentKey];
    headers["User-Agent"] = session.userAgent;
  }
  return headers;
}
