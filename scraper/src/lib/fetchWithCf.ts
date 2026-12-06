/**
 * Fetch with Cloudflare / StackProtect awareness.
 *
 * Order:
 *  1) Reuse in-memory cf cookie jar (from prior success / env seed)
 *  2) Seed static cookies from env (no Byparr needed):
 *       CF_COOKIE_<host>   e.g. CF_COOKIE_aniwaves.tv=cf_clearance=...; __cf_bm=...
 *       CF_UA_<host>       matching User-Agent (must match browser that got clearance)
 *       or CF_COOKIE / CF_CLEARANCE + CF_HOSTS=aniwaves.tv,other.com
 *  3) Plain fetch
 *  4) If challenge → Byparr only if BYPARR_URL set
 *  5) Else throw with clear message how to set CF_COOKIE_*
 */

import {
	getCfSession,
	setCfSession,
	clearCfSession,
	applyCfSessionHeaders
} from './cfCookieJar';
import { isByparrEnabled, solveWithByparr } from './byparr';

const DEFAULT_UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const envSeeded = new Set<string>();

export function isCloudflareChallenge(status: number, html: string): boolean {
	const head = html.slice(0, 15000);
	const lower = head.toLowerCase();

	if (
		lower.includes('just a moment...') ||
		lower.includes('cf-browser-verification') ||
		lower.includes('checking your browser') ||
		lower.includes('enable javascript and cookies to continue') ||
		(lower.includes('attention required') && lower.includes('cloudflare'))
	) {
		return true;
	}

	if (
		lower.includes('challenge-platform') &&
		(lower.includes('just a moment') ||
			lower.includes('_cf_chl') ||
			(lower.includes('turnstile') && lower.includes('cf-challenge')))
	) {
		return true;
	}

	if ((status === 403 || status === 503) && /cf-ray|cloudflare/i.test(head.slice(0, 5000))) {
		if (lower.includes('challenge') || lower.includes('captcha')) return true;
	}

	if (
		lower.includes('stackprotect') ||
		lower.includes('/.stackprotect/') ||
		lower.includes('verification could not be completed') ||
		(lower.includes('please refresh the page to try again') &&
			(status === 401 || status === 403 || status === 503))
	) {
		return true;
	}

	if (status === 401 || status === 403 || status === 503) {
		if (
			lower.includes('captcha') ||
			lower.includes('bot detection') ||
			lower.includes('access denied') ||
			lower.includes('ray id') ||
			(lower.includes('verification') && lower.includes('refresh'))
		) {
			return true;
		}

		if (html.trim().length > 0 && html.trim().length < 2500) {
			if (
				lower.includes('javascript') ||
				lower.includes('enable cookies') ||
				lower.includes('browser') ||
				lower.includes('security check')
			) {
				return true;
			}
		}
	}

	return false;
}

function hostOf(url: string): string {
	try {
		return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
	} catch {
		return '';
	}
}

function seedEnvCookiesForHost(url: string): boolean {
	const host = hostOf(url);
	if (!host || envSeeded.has(host)) {
		if (getCfSession(url)) return true;
	}

	const env = typeof process !== 'undefined' ? process.env : ({} as NodeJS.ProcessEnv);

	const hostKeys = [
		`CF_COOKIE_${host}`,
		`CF_COOKIE_${host.replace(/\./g, '_')}`,
		host.includes('aniwaves') ? 'ANIWAVES_COOKIE' : ''
	].filter(Boolean);

	let cookie = '';
	for (const k of hostKeys) {
		const v = (env[k] || '').trim();
		if (v) {
			cookie = v;
			break;
		}
	}

	if (!cookie) {
		const globalCookie = (env.CF_COOKIE || '').trim();
		const clearanceOnly = (env.CF_CLEARANCE || '').trim();
		const hosts = (env.CF_HOSTS || env.CF_COOKIE_HOSTS || '')
			.split(/[,;\s]+/)
			.map((h) => h.trim().toLowerCase().replace(/^www\./, ''))
			.filter(Boolean);

		if (globalCookie && (hosts.length === 0 || hosts.includes(host))) {
			cookie = globalCookie;
		} else if (clearanceOnly && (hosts.length === 0 || hosts.includes(host))) {
			cookie = clearanceOnly.includes('=')
				? clearanceOnly
				: `cf_clearance=${clearanceOnly}`;
		}
	}

	if (!cookie) return false;

	const uaKeys = [
		`CF_UA_${host}`,
		`CF_UA_${host.replace(/\./g, '_')}`,
		host.includes('aniwaves') ? 'ANIWAVES_UA' : '',
		'CF_UA',
		'CF_USER_AGENT'
	].filter(Boolean);

	let ua = DEFAULT_UA;
	for (const k of uaKeys) {
		const v = (env[k] || '').trim();
		if (v) {
			ua = v;
			break;
		}
	}

	const ttl =
		Number(env.CF_COOKIE_TTL_MS) ||
		Number(env.CF_MANUAL_COOKIE_TTL_MS) ||
		4 * 60 * 60 * 1000;

	setCfSession(url, cookie, ua, ttl);
	envSeeded.add(host);
	console.log(`[cf] seeded env cookies host=${host} ttlMs=${ttl}`);
	return true;
}

export type FetchWithCfOptions = {
	headers?: Record<string, string>;
	preferSolverBody?: boolean;
};

export async function fetchWithCf(
	url: string,
	opts: FetchWithCfOptions = {}
): Promise<string> {
	seedEnvCookiesForHost(url);

	const baseHeaders: Record<string, string> = {
		Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
		'Accept-Language': 'en-US,en;q=0.9',
		'Cache-Control': 'no-cache',
		Pragma: 'no-cache',
		'Upgrade-Insecure-Requests': '1',
		'User-Agent': DEFAULT_UA,
		...opts.headers
	};

	const headers = applyCfSessionHeaders(url, baseHeaders);
	const reused = Boolean(getCfSession(url));
	if (reused) {
		console.log(`[cf] reuse cookie ${safeHost(url)}`);
	}

	const res = await fetch(url, { headers, redirect: 'follow' });
	const html = await res.text();

	if (!isCloudflareChallenge(res.status, html)) {
		if (!res.ok) {
			throw new Error(`Failed to fetch ${url}: ${res.status} ${res.statusText}`);
		}
		return html;
	}

	console.warn(`[cf] challenge detected: ${url}`);

	clearCfSession(url);
	envSeeded.delete(hostOf(url));
	if (seedEnvCookiesForHost(url)) {
		const retryHeaders = applyCfSessionHeaders(url, baseHeaders);
		const retry = await fetch(url, { headers: retryHeaders, redirect: 'follow' });
		const retryHtml = await retry.text();
		if (!isCloudflareChallenge(retry.status, retryHtml) && retry.ok) {
			console.log(`[cf] ok with env cookies ${safeHost(url)}`);
			return retryHtml;
		}
	}

	if (!isByparrEnabled()) {
		const host = hostOf(url);
		throw new Error(
			`Cloudflare/StackProtect challenge on ${url}. ` +
				`Set static cookies (no Byparr needed): ` +
				`CF_COOKIE_${host}=cf_clearance=...; __cf_bm=... ` +
				`and CF_UA_${host}=<same User-Agent as the browser that obtained clearance>. ` +
				`Export cookies from DevTools → Application → Cookies while logged past the challenge.`
		);
	}

	console.warn(`[cf] trying Byparr: ${url}`);
	const solved = await solveWithByparr(url);
	if (!solved.cookieHeader) {
		throw new Error(`Byparr returned no cookies for ${url}`);
	}

	setCfSession(url, solved.cookieHeader, solved.userAgent);

	if (
		opts.preferSolverBody !== false &&
		solved.html &&
		!isCloudflareChallenge(200, solved.html)
	) {
		console.log(`[cf] using solver body ${safeHost(url)} len=${solved.html.length}`);
		return solved.html;
	}

	const retryHeaders = applyCfSessionHeaders(url, {
		...baseHeaders,
		Cookie: solved.cookieHeader,
		'User-Agent': solved.userAgent
	});

	const retry = await fetch(url, { headers: retryHeaders, redirect: 'follow' });
	const retryHtml = await retry.text();

	if (isCloudflareChallenge(retry.status, retryHtml)) {
		clearCfSession(url);
		throw new Error(`Still blocked after Byparr for ${url}`);
	}
	if (!retry.ok) {
		throw new Error(`Failed to fetch ${url} after solve: ${retry.status}`);
	}

	console.log(`[cf] ok after solve ${safeHost(url)} status=${retry.status}`);
	return retryHtml;
}

function safeHost(url: string): string {
	try {
		return new URL(url).hostname;
	} catch {
		return url;
	}
}
