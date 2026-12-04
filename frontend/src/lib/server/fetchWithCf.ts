import {
	clearCfSession,
	getCfSession,
	storeCfResponseCookies
} from './cfCookieJar';

type CloudflareFetchInit = RequestInit & {
	cf?: Record<string, unknown>;
};

export async function fetchWithCf(
	url: string,
	init?: CloudflareFetchInit
): Promise<string> {
	const headers = new Headers(init?.headers);
	const session = getCfSession(url);
	if (session) {
		if (!headers.has('cookie')) headers.set('Cookie', session.cookieHeader);
		if (!headers.has('user-agent') && session.userAgent) {
			headers.set('User-Agent', session.userAgent);
		}
	}

	const res = await fetch(url, {
		...init,
		headers,
		cf: { cacheTtl: 0, cacheEverything: false, ...(init?.cf ?? {}) }
	} as RequestInit & { cf?: Record<string, unknown> });
	storeCfResponseCookies(url, res.headers, headers.get('user-agent') || '');

	const text = await res.text();

	if (isCloudflareChallenge(res, text)) {
		clearCfSession(url);
		throw new Error(
			`Cloudflare challenge detected on ${url} (status ${res.status})`
		);
	}

	if (!res.ok) {
		throw new Error(`fetchWithCf failed ${res.status}: ${url}`);
	}

	return text;
}

function isCloudflareChallenge(res: Response, body: string): boolean {
	const lower = body.slice(0, 8000).toLowerCase();

	if (
		lower.includes('just a moment') ||
		lower.includes('cf-browser-verification') ||
		lower.includes('challenge-platform') ||
		lower.includes('cf-challenge') ||
		lower.includes('checking your browser') ||
		lower.includes('_cf_chl_opt') ||
		lower.includes('turnstile') ||
		(lower.includes('cloudflare') && lower.includes('ray id'))
	) {
		return true;
	}

	if ((res.status === 403 || res.status === 503) && res.headers.get('cf-ray')) {
		if (lower.includes('challenge') || lower.includes('captcha')) {
			return true;
		}
	}

	return false;
}
