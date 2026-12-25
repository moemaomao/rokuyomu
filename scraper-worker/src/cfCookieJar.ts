export type CfSession = {
	cookieHeader: string;
	userAgent: string;
	expiresAt: number;
	updatedAt: number;
	cookies: Record<string, string>;
};

const jar = new Map<string, CfSession>();
const TTL_MS = 20 * 60 * 1000;

function domainKey(url: string): string {
	try {
		return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
	} catch {
		return url.toLowerCase();
	}
}

export function getCfSession(url: string): CfSession | null {
	const session = jar.get(domainKey(url));
	if (!session) return null;
	if (Date.now() >= session.expiresAt) {
		jar.delete(domainKey(url));
		return null;
	}
	return session;
}

export function setCfSession(url: string, cookieHeader: string, userAgent: string): void {
	const cookies: Record<string, string> = {};
	for (const part of cookieHeader.split(';')) {
		const separator = part.indexOf('=');
		if (separator > 0) {
			cookies[part.slice(0, separator).trim()] = part.slice(separator + 1).trim();
		}
	}
	if (!Object.keys(cookies).length) return;
	const now = Date.now();
	jar.set(domainKey(url), {
		cookieHeader: Object.entries(cookies).map(([key, value]) => `${key}=${value}`).join('; '),
		userAgent,
		expiresAt: now + TTL_MS,
		updatedAt: now,
		cookies
	});
}

export function clearCfSession(url: string): void {
	jar.delete(domainKey(url));
}

export function applyCfSessionHeaders(url: string, base: Record<string, string> = {}): Record<string, string> {
	const headers = { ...base };
	const session = getCfSession(url);
	if (!session) return headers;
	headers.Cookie = session.cookieHeader;
	if (!headers['User-Agent']) headers['User-Agent'] = session.userAgent;
	return headers;
}
