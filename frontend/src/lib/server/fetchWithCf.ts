import {
	clearCfSession,
	getCfSession,
	setCfSession,
	storeCfResponseCookies
} from './cfCookieJar';

type CloudflareFetchInit = RequestInit & {
	cf?: Record<string, unknown>;
};

type WorkerEnv = {
	BYPARR_URL?: string;
	CF_COOKIE?: string;
	CF_UA?: string;
	CF_CLEARANCE?: string;
	[key: string]: unknown;
};

let workerEnv: WorkerEnv = {};

export function configureWorkerFetchEnv(env: WorkerEnv | null | undefined): void {
	workerEnv = env ?? {};
}

function hostKey(url: string): string {
	try {
		return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
	} catch {
		return '';
	}
}

function envCookieForHost(url: string): string {
	const host = hostKey(url);
	if (!host) return '';
	const underscoreHost = host.replace(/\./g, '_').toUpperCase();
	const byHost =
		(typeof workerEnv[`CF_COOKIE_${underscoreHost}`] === 'string'
			? String(workerEnv[`CF_COOKIE_${underscoreHost}`])
			: '') ||
		(typeof workerEnv[`CF_COOKIE_${host}`] === 'string'
			? String(workerEnv[`CF_COOKIE_${host}`])
			: '');
	const globalCookie =
		typeof workerEnv.CF_COOKIE === 'string'
			? workerEnv.CF_COOKIE.trim()
			: '';
	const clearance =
		typeof workerEnv.CF_CLEARANCE === 'string'
			? workerEnv.CF_CLEARANCE.trim()
			: '';
	return (byHost || globalCookie || (clearance ? `cf_clearance=${clearance}` : '')).trim();
}

function envUaForHost(url: string): string {
	const host = hostKey(url);
	const underscoreHost = host.replace(/\./g, '_').toUpperCase();
	return (
		(typeof workerEnv[`CF_UA_${underscoreHost}`] === 'string'
			? String(workerEnv[`CF_UA_${underscoreHost}`])
			: '') ||
		(typeof workerEnv[`CF_UA_${host}`] === 'string'
			? String(workerEnv[`CF_UA_${host}`])
			: '') ||
		(typeof workerEnv.CF_UA === 'string' ? workerEnv.CF_UA : '')
	).trim();
}

export async function fetchWithCf(
	url: string,
	init?: CloudflareFetchInit
): Promise<string> {
	const headers = new Headers(init?.headers);
	let session = getCfSession(url);

	if (!session) {
		const envCookie = envCookieForHost(url);
		if (envCookie) {
			const ua =
				envUaForHost(url) ||
				'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
			setCfSession(url, envCookie, ua);
			session = getCfSession(url);
		}
	}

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

		const byparrUrl =
			(typeof workerEnv.BYPARR_URL === 'string'
				? workerEnv.BYPARR_URL
				: '')
				.trim()
				.replace(/\/+$/, '');

		if (byparrUrl) {
			try {
				const solver = await fetch(`${byparrUrl}/v1`, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ cmd: 'request.get', url, maxTimeout: 60000 })
				});
				if (solver.ok) {
					const data = await solver.json() as {
						status?: string;
						message?: string;
						solution?: {
							response?: string;
							cookies?: Array<{ name: string; value: string }>;
							userAgent?: string;
						};
					};
					const cookieHeader = (data.solution?.cookies || [])
						.map((cookie) => `${cookie.name}=${cookie.value}`)
						.join('; ');
					const userAgent =
						data.solution?.userAgent ||
						headers.get('user-agent') ||
						'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
					if (data.status === 'ok' && data.solution) {
						if (cookieHeader) setCfSession(url, cookieHeader, userAgent);
						const solvedBody = data.solution.response || '';
						if (solvedBody && !isCloudflareChallenge(
							new Response(solvedBody, { status: 200 }),
							solvedBody
						)) {
							return solvedBody;
						}
					}
				}
			} catch (error) {
				console.error('[cf] Byparr solve failed', error);
			}
		}

		throw new Error(
			`Cloudflare challenge detected on ${url} (status ${res.status}). Set CF_COOKIE_SORARAW_COM and CF_UA_SORARAW_COM, or BYPARR_URL.`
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
