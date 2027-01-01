/**
 * Fetch with Cloudflare / StackProtect awareness + optional wreq-js TLS impersonation.
 *
 * Order:
 *  1) Reuse in-memory cf cookie jar (from prior success / env seed)
 *  2) Seed static cookies from env (CF_COOKIE_<host> / CF_UA_<host>)
 *  3) Fetch via wreq-js (browser TLS fingerprint) bila tersedia, else native fetch
 *  4) If challenge → Byparr only if BYPARR_URL set
 *  5) Else throw with clear message how to set CF_COOKIE_*
 *
 * Env:
 *   USE_WREQ=1|true          → paksa coba wreq-js (default: auto jika package ada)
 *   WREQ_BROWSER=chrome_142  → profile browser (default chrome_142 / chrome)
 *   WREQ_OS=windows          → os emulation
 */

import {
	getCfSession,
	setCfSession,
	clearCfSession,
	applyCfSessionHeaders
} from './cfCookieJar';
import { isByparrEnabled, solveWithByparr } from './byparr';

const DEFAULT_UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

const envSeeded = new Set<string>();

// --- wreq-js (lazy, optional) ---
type WreqFetch = (
	input: string | URL,
	init?: Record<string, unknown>
) => Promise<Response>;

let wreqFetch: WreqFetch | null = null;
let wreqTried = false;

function getWreqFetch(): WreqFetch | null {
	if (wreqTried) return wreqFetch;
	wreqTried = true;

	const env = typeof process !== 'undefined' ? process.env : ({} as NodeJS.ProcessEnv);
	const forceOff = /^(0|false|no|off)$/i.test(String(env.USE_WREQ || ''));
	if (forceOff) {
		console.log('[cf] wreq-js disabled via USE_WREQ');
		return null;
	}

	try {
		// eslint-disable-next-line @typescript-eslint/no-require-imports
		const mod = require('wreq-js') as { fetch?: WreqFetch };
		if (typeof mod.fetch === 'function') {
			wreqFetch = mod.fetch;
			console.log('[cf] wreq-js loaded (TLS impersonation enabled)');
		}
	} catch (e) {
		console.warn('[cf] wreq-js not available, using native fetch:', (e as Error)?.message || e);
		wreqFetch = null;
	}
	return wreqFetch;
}

function wreqOpts(): { browser: string; os: string } {
	const env = typeof process !== 'undefined' ? process.env : ({} as NodeJS.ProcessEnv);
	return {
		browser: (env.WREQ_BROWSER || 'chrome_142').trim(),
		os: (env.WREQ_OS || 'windows').trim()
	};
}

async function doFetch(
	url: string,
	headers: Record<string, string>,
	request: { method?: string; body?: string } = {},
	useWreq = true
): Promise<{ status: number; statusText: string; ok: boolean; html: string }> {
	const wfetch = useWreq ? getWreqFetch() : null;
	const initBase = {
		headers,
		redirect: 'follow' as const,
		...(request.method ? { method: request.method } : {}),
		...(request.body !== undefined ? { body: request.body } : {})
	};

	if (wfetch) {
		const { browser, os } = wreqOpts();
		const res = await wfetch(url, {
			...initBase,
			browser,
			os
		});
		const html = await res.text();
		return {
			status: res.status,
			statusText: res.statusText,
			ok: res.ok,
			html
		};
	}

	const res = await fetch(url, initBase);
	const html = await res.text();
	return {
		status: res.status,
		statusText: res.statusText,
		ok: res.ok,
		html
	};
}

// --- challenge detection (unchanged) ---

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
		`CF_COOKIE_${host.replace(/\./g, '_').toUpperCase()}`,
		`CF_COOKIE_${host.toUpperCase()}`,
		host.includes('aniwaves') ? 'ANIWAVES_COOKIE' : ''
	].filter(Boolean);

	let cookie = '';
	let cookieSource = '';
	for (const k of hostKeys) {
		const v = (env[k] || '').trim();
		if (v) {
			cookie = v;
			cookieSource = k;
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
			cookieSource = 'CF_COOKIE';
		} else if (clearanceOnly && (hosts.length === 0 || hosts.includes(host))) {
			cookie = clearanceOnly.includes('=')
				? clearanceOnly
				: `cf_clearance=${clearanceOnly}`;
			cookieSource = 'CF_CLEARANCE';
		}
	}

	if (!cookie) {
		console.warn(`[cf] no env cookies configured for host=${host}`);
		return false;
	}

	const uaKeys = [
		`CF_UA_${host}`,
		`CF_UA_${host.replace(/\./g, '_')}`,
		`CF_UA_${host.replace(/\./g, '_').toUpperCase()}`,
		`CF_UA_${host.toUpperCase()}`,
		host.includes('aniwaves') ? 'ANIWAVES_UA' : '',
		'CF_UA',
		'CF_USER_AGENT'
	].filter(Boolean);

	let ua = DEFAULT_UA;
	let uaSource = 'default';
	for (const k of uaKeys) {
		const v = (env[k] || '').trim();
		if (v) {
			ua = v;
			uaSource = k;
			break;
		}
	}

	const ttl =
		Number(env.CF_COOKIE_TTL_MS) ||
		Number(env.CF_MANUAL_COOKIE_TTL_MS) ||
		4 * 60 * 60 * 1000;

	setCfSession(url, cookie, ua, ttl);
	envSeeded.add(host);
	const cookieNames = cookie
		.split(';')
		.map((part) => part.trim().match(/^([^=]+)/)?.[1]?.trim())
		.filter(Boolean)
		.join(',');
	console.log(
		`[cf] seeded env cookies host=${host} source=${cookieSource} names=${cookieNames || 'unknown'} uaSource=${uaSource} ttlMs=${ttl}`
	);
	return true;
}

export type FetchWithCfOptions = {
	headers?: Record<string, string>;
	method?: string;
	body?: string;
	preferSolverBody?: boolean;
	useWreq?: boolean;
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
	const request = { method: opts.method, body: opts.body };
	const useWreq = opts.useWreq !== false;
	const reused = Boolean(getCfSession(url));
	if (reused) {
		console.log(`[cf] reuse cookie ${safeHost(url)}`);
	}

	const res = await doFetch(url, headers, request, useWreq);

	if (!isCloudflareChallenge(res.status, res.html)) {
		if (!res.ok) {
			throw new Error(`Failed to fetch ${url}: ${res.status} ${res.statusText}`);
		}
		return res.html;
	}

	console.warn(`[cf] challenge detected: ${url}`);

	clearCfSession(url);
	envSeeded.delete(hostOf(url));
	if (seedEnvCookiesForHost(url)) {
		const retryHeaders = applyCfSessionHeaders(url, baseHeaders);
		const retry = await doFetch(url, retryHeaders, request, useWreq);
		if (!isCloudflareChallenge(retry.status, retry.html) && retry.ok) {
			console.log(`[cf] ok with env cookies ${safeHost(url)}`);
			return retry.html;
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
		(opts.method || 'GET').toUpperCase() === 'GET' &&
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

	const retry = await doFetch(url, retryHeaders, request, useWreq);

	if (isCloudflareChallenge(retry.status, retry.html)) {
		clearCfSession(url);
		throw new Error(`Still blocked after Byparr for ${url}`);
	}
	if (!retry.ok) {
		throw new Error(`Failed to fetch ${url} after solve: ${retry.status}`);
	}

	console.log(`[cf] ok after solve ${safeHost(url)} status=${retry.status}`);
	return retry.html;
}

function safeHost(url: string): string {
	try {
		return new URL(url).hostname;
	} catch {
		return url;
	}
}