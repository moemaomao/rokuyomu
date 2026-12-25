import { clearCfSession, getCfSession, setCfSession } from './cfCookieJar';

type Env = Record<string, unknown>;
let workerEnv: Env = {};

export function configureWorkerFetchEnv(env: Env | null | undefined): void {
	workerEnv = env ?? {};
}

export async function fetchWithCf(url: string, init?: RequestInit): Promise<string> {
	let session = getCfSession(url);
	if (!session) {
		try {
			const host = new URL(url).hostname.toLowerCase().replace(/\./g, '_').toUpperCase();
			const cookie = String(workerEnv[`CF_COOKIE_${host}`] || workerEnv.CF_COOKIE || '');
			const ua = String(workerEnv[`CF_UA_${host}`] || workerEnv.CF_UA || '');
			if (cookie) setCfSession(url, cookie, ua || 'Mozilla/5.0');
		} catch {}
		session = getCfSession(url);
	}

	const headers = new Headers(init?.headers);
	if (session) {
		if (!headers.has('cookie')) headers.set('Cookie', session.cookieHeader);
		if (!headers.has('user-agent')) headers.set('User-Agent', session.userAgent);
	}

	const response = await fetch(url, { ...init, headers });
	const body = await response.text();
	const lower = body.slice(0, 8000).toLowerCase();
	const challenged =
		lower.includes('cf-browser-verification') ||
		lower.includes('challenge-platform') ||
		lower.includes('just a moment') ||
		lower.includes('checking your browser');

	if (challenged) {
		clearCfSession(url);
		throw new Error(`Cloudflare challenge detected on ${url}`);
	}
	if (!response.ok) throw new Error(`fetchWithCf failed ${response.status}: ${url}`);
	return body;
}
