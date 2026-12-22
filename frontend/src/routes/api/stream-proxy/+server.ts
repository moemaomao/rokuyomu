/**
 * Stream proxy for MP4 / HLS + special handling for Pixeldrain & blocked hosts
 */

import type { RequestHandler } from './$types';
import { env } from '$env/dynamic/private';
import { applyCfSessionHeaders, getCfSession } from '$lib/server/cfCookieJar';
import { fetchWithCf } from '$lib/server/fetchWithCf';

const USER_AGENT =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_REDIRECTS = 5;

const BLOCKED_ON_WORKERS = [
	'anilist.co',
	's4.anilist.co',
	'pixeldrain.com',
	'pixeldra.in'
];

const PIXELDRAIN_BYPASS = [
	'https://pd.cybar.xyz/',
	'https://cdn.pixeldrain.eu.cc/',
	'https://pixeldrain-bypass.gamedrive.org/'
];

function isBlockedOnWorkers(hostname: string): boolean {
	const host = hostname.toLowerCase();
	return BLOCKED_ON_WORKERS.some((h) => host === h || host.endsWith('.' + h));
}

function isPrivateOrLocal(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
	if (
		host === 'localhost' ||
		host.endsWith('.localhost') ||
		host.endsWith('.local') ||
		host.endsWith('.internal')
	) {
		return true;
	}

	if (host.includes(':')) {
		return (
			host === '::' ||
			host === '::1' ||
			/^f[cd]/.test(host) ||
			/^fe[89ab]/.test(host) ||
			/^::ffff:(?:0*:)?(?:127\.|10\.|192\.168\.|169\.254\.)/.test(host)
		);
	}

	const octets = host.split('.');
	if (octets.length !== 4 || octets.some((part) => !/^\d{1,3}$/.test(part))) {
		return false;
	}

	const [first, second] = octets.map(Number);
	return (
		octets.some((part) => Number(part) > 255) ||
		first === 0 ||
		first === 10 ||
		first === 127 ||
		(first === 169 && second === 254) ||
		(first === 172 && second >= 16 && second <= 31) ||
		(first === 192 && second === 168) ||
		(first === 100 && second >= 64 && second <= 127) ||
		(first === 198 && (second === 18 || second === 19)) ||
		first >= 224
	);
}

function isHttpUrl(value: URL): boolean {
	return (
		(value.protocol === 'http:' || value.protocol === 'https:') &&
		!value.username &&
		!value.password
	);
}

function isPixeldrain(url: URL): boolean {
	const host = url.hostname.toLowerCase();
	return (
		host === 'pixeldrain.com' ||
		host === 'pixeldra.in' ||
		host.endsWith('.pixeldrain.com') ||
		host.endsWith('.pixeldra.in')
	);
}

function extractPixeldrainId(url: URL): string | null {
	const match = url.pathname.match(/\/(?:u|api\/file)\/([a-zA-Z0-9_-]+)/i);
	return match ? match[1] : null;
}

function decodeProxyHeaders(encoded: string | null): Record<string, string> {
	if (!encoded) return {};
	try {
		const b64 = encoded.replace(/-/g, '+').replace(/_/g, '/');
		const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
		const json =
			typeof atob === 'function'
				? atob(b64 + pad)
				: Buffer.from(b64 + pad, 'base64').toString('utf8');
		const obj = JSON.parse(json) as Record<string, unknown>;
		const out: Record<string, string> = {};
		for (const [k, v] of Object.entries(obj)) {
			if (typeof v === 'string' && v) out[k] = v;
		}
		return out;
	} catch {
		return {};
	}
}

function proxyUrl(
	uri: string,
	baseUrl: string,
	referer: string,
	extraHeadersEncoded: string
): string {
	try {
		const target = new URL(uri, baseUrl);
		if (!isHttpUrl(target)) return uri;

		const params = new URLSearchParams({ url: target.toString() });
		if (referer) params.set('referer', referer);
		if (extraHeadersEncoded) params.set('headers', extraHeadersEncoded);
		return `/api/stream-proxy?${params.toString()}`;
	} catch {
		return uri;
	}
}

function rewritePlaylist(
	playlist: string,
	baseUrl: string,
	referer: string,
	extraHeadersEncoded: string
): string {
	return playlist
		.split(/\r?\n/)
		.map((line) => {
			const trimmed = line.trim();
			if (!trimmed) return line;

			if (trimmed.startsWith('#')) {
				return line.replace(
					/URI=(?:"([^"]+)"|'([^']+)'|([^,\s]+))/g,
					(_match, double, single, bare) => {
						const uri = double ?? single ?? bare;
						return `URI="${proxyUrl(uri, baseUrl, referer, extraHeadersEncoded)}"`;
					}
				);
			}

			const leading = line.match(/^\s*/)?.[0] || '';
			const trailing = line.match(/\s*$/)?.[0] || '';
			return `${leading}${proxyUrl(trimmed, baseUrl, referer, extraHeadersEncoded)}${trailing}`;
		})
		.join('\n');
}

function isRedirect(status: number): boolean {
	return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

function jsonError(status: number, message: string, extra?: Record<string, unknown>) {
	return new Response(JSON.stringify({ ok: false, error: message, ...extra }, null, 0), {
		status,
		headers: {
			'Content-Type': 'application/json; charset=utf-8',
			'Access-Control-Allow-Origin': '*'
		}
	});
}

function getScraperBase(): string {
	return (
		env.SCRAPER_BASE_URL ||
		env.SCRAPER_URL ||
		'https://rokuyomu-scraper.vercel.app'
	).replace(/\/$/, '');
}

async function fetchWithRedirects(
	startUrl: URL,
	headers: Record<string, string>
): Promise<{ response: Response; finalUrl: URL }> {
	let finalUrl = startUrl;
	let upstream: Response | undefined;

	for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
		if (isPrivateOrLocal(finalUrl.hostname)) {
			throw new Error('Private/local addresses are not allowed after redirect');
		}

		upstream = await fetch(finalUrl.toString(), {
			method: 'GET',
			headers,
			redirect: 'manual'
		});

		if (!isRedirect(upstream.status)) break;

		const location = upstream.headers.get('location');
		if (!location || redirects === MAX_REDIRECTS) {
			throw new Error(`Upstream redirect limit exceeded (${upstream.status})`);
		}

		finalUrl = new URL(location, finalUrl);
		if (!isHttpUrl(finalUrl)) {
			throw new Error('Upstream redirected to an unsupported URL');
		}
	}

	if (!upstream) throw new Error('Upstream fetch failed');
	return { response: upstream, finalUrl };
}

export const GET: RequestHandler = async ({ url, request }) => {
	const target = url.searchParams.get('url');
	if (!target) return jsonError(400, 'Missing url parameter');

	let parsed: URL;
	try {
		parsed = new URL(target.startsWith('//') ? `https:${target}` : target);
	} catch {
		return jsonError(400, 'Invalid url', { target: target.slice(0, 200) });
	}

	if (!isHttpUrl(parsed)) {
		return jsonError(400, 'Only public http/https URLs are allowed');
	}
	if (isPrivateOrLocal(parsed.hostname)) {
		return jsonError(403, 'Private/local addresses are not allowed');
	}

	const refererParam = url.searchParams.get('referer') || '';
	let referer = `${parsed.origin}/`;
	if (refererParam) {
		try {
			const parsedReferer = new URL(refererParam);
			if (!isHttpUrl(parsedReferer)) throw new Error('Invalid referer');
			referer = parsedReferer.toString();
		} catch {
			return jsonError(400, 'Invalid referer', { referer: refererParam.slice(0, 120) });
		}
	}

	if (isPixeldrain(parsed)) {
		referer = 'https://pixeldrain.com/';
	}

	const extraHeadersEncoded = url.searchParams.get('headers') || '';
	const extraHeaders = decodeProxyHeaders(extraHeadersEncoded);

	// Forward blocked hosts to scraper
	if (isBlockedOnWorkers(parsed.hostname)) {
		try {
			const scraperBase = getScraperBase();
			const forwardUrl = new URL('/proxy', scraperBase);
			forwardUrl.searchParams.set('url', target);
			if (refererParam) forwardUrl.searchParams.set('referer', refererParam);

			const res = await fetch(forwardUrl.toString(), {
				headers: {
					'User-Agent': USER_AGENT,
					Accept: '*/*'
				}
			});

			const responseHeaders = new Headers({
				'Access-Control-Allow-Origin': '*',
				'Cache-Control': 'no-store'
			});

			const contentType = res.headers.get('content-type');
			if (contentType) responseHeaders.set('Content-Type', contentType);

			return new Response(res.body, {
				status: res.status,
				headers: responseHeaders
			});
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			return jsonError(502, `Failed to forward to scraper: ${message}`);
		}
	}

	const headers: Record<string, string> = {
		'User-Agent': USER_AGENT,
		Accept: '*/*',
		'Accept-Encoding': 'identity',
		Referer: referer,
		Origin: (() => {
			try {
				return new URL(referer).origin;
			} catch {
				return parsed.origin;
			}
		})(),
		...extraHeaders
	};

	const mediaHost = parsed.hostname.toLowerCase();
	if (mediaHost === 'muchohentai.com' || mediaHost.endsWith('.muchohentai.com')) {
		if (
			mediaHost === 'muchohentai.com' &&
			/key\.bin$/i.test(parsed.pathname) &&
			!getCfSession(parsed.toString())
		) {
			try {
				await fetchWithCf('https://muchohentai.com/', {
					headers: {
						'User-Agent': USER_AGENT,
						Referer: 'https://muchohentai.com/'
					}
				});
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return jsonError(502, `Unable to establish MuchoHentai media session: ${message}`);
			}
		}
		Object.assign(headers, applyCfSessionHeaders(parsed.toString()));
	}
	if (mediaHost === 'tmncdn.io' || mediaHost.endsWith('.tmncdn.io')) {
		delete headers['Origin'];
		delete headers['origin'];
	}

	if (isPixeldrain(parsed)) {
		headers['Accept'] =
			'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8';
		headers['Accept-Language'] = 'en-US,en;q=0.9,id;q=0.8';
		headers['Sec-Fetch-Dest'] = 'document';
		headers['Sec-Fetch-Mode'] = 'navigate';
		headers['Sec-Fetch-Site'] = 'none';
		headers['Sec-Fetch-User'] = '?1';
		headers['Upgrade-Insecure-Requests'] = '1';
	}

	delete headers['Host'];
	delete headers['host'];

	const range = request.headers.get('Range');
	if (range) headers.Range = range;

	let upstream: Response | undefined;
	let finalUrl = parsed;

	try {
		if (isPixeldrain(parsed)) {
			const fileId = extractPixeldrainId(parsed);
			const candidates: URL[] = [];

			if (fileId) {
				candidates.push(new URL(`https://pixeldrain.com/api/file/${fileId}?download`));
				candidates.push(new URL(`https://pixeldrain.com/api/file/${fileId}`));
				candidates.push(new URL(`https://pixeldrain.com/u/${fileId}`));
			}
			candidates.push(parsed);

			let success = false;

			for (const candidate of candidates) {
				try {
					const result = await fetchWithRedirects(candidate, headers);
					if (result.response.ok || result.response.status === 206) {
						upstream = result.response;
						finalUrl = result.finalUrl;
						success = true;
						break;
					}
					if (result.response.status !== 403) {
						upstream = result.response;
						finalUrl = result.finalUrl;
						success = true;
						break;
					}
				} catch {
					// continue
				}
			}

			if (!success && fileId) {
				for (const base of PIXELDRAIN_BYPASS) {
					try {
						const bypassUrl = new URL(base + fileId);
						const result = await fetchWithRedirects(bypassUrl, {
							...headers,
							Referer: 'https://pixeldrain.com/',
							Origin: 'https://pixeldrain.com'
						});
						if (result.response.ok || result.response.status === 206) {
							upstream = result.response;
							finalUrl = result.finalUrl;
							success = true;
							break;
						}
					} catch {
						// continue
					}
				}
			}

			if (!success || !upstream) {
				return jsonError(403, 'Pixeldrain blocked the request (hotlink / rate-limit / captcha)', {
					url: parsed.toString().slice(0, 200),
					hint: 'Try Animeverse source or download manually from pixeldrain.com'
				});
			}
		} else {
			const result = await fetchWithRedirects(parsed, headers);
			upstream = result.response;
			finalUrl = result.finalUrl;
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error('[stream-proxy] upstream fetch failed', finalUrl.toString(), message);
		return jsonError(502, `Upstream fetch failed: ${message}`, {
			url: finalUrl.toString().slice(0, 200)
		});
	}

	if (!upstream) {
		return jsonError(502, 'Upstream fetch failed (no response)');
	}

	if (!upstream.ok && upstream.status !== 206) {
		const text = await upstream.text().catch(() => '');
		return jsonError(
			upstream.status === 401 || upstream.status === 403 ? 403 : 502,
			`Upstream returned ${upstream.status}`,
			{
				upstreamStatus: upstream.status,
				body: text.slice(0, 300),
				url: finalUrl.toString().slice(0, 200)
			}
		);
	}

	const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
	const isPlaylist =
		/\.m3u8$/i.test(finalUrl.pathname) ||
		/\/m3u8(?:\/|$|\?)/i.test(finalUrl.pathname + finalUrl.search) ||
		/mpegurl|m3u8/i.test(contentType);

	const responseHeaders = new Headers({
		'Content-Type': isPlaylist
			? 'application/vnd.apple.mpegurl; charset=utf-8'
			: contentType,
		'Access-Control-Allow-Origin': '*',
		'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
		'Cache-Control': 'no-store',
		'Content-Disposition': 'inline'
	});

	const contentRange = upstream.headers.get('content-range');
	if (contentRange) responseHeaders.set('Content-Range', contentRange);

	const acceptRanges = upstream.headers.get('accept-ranges');
	responseHeaders.set('Accept-Ranges', acceptRanges || 'bytes');

	if (isPlaylist) {
		try {
			const playlist = await upstream.text();
			if (!playlist || !playlist.trim()) {
				return jsonError(502, 'Empty playlist from upstream');
			}
			const rewritten = rewritePlaylist(
				playlist,
				finalUrl.toString(),
				referer,
				extraHeadersEncoded
			);
			return new Response(rewritten, {
				status: upstream.status,
				headers: responseHeaders
			});
		} catch (e) {
			const message = e instanceof Error ? e.message : String(e);
			return jsonError(500, `Playlist rewrite failed: ${message}`);
		}
	}

	const contentLength = upstream.headers.get('content-length');
	if (contentLength) responseHeaders.set('Content-Length', contentLength);

	return new Response(upstream.body, {
		status: upstream.status,
		headers: responseHeaders
	});
};

export const OPTIONS: RequestHandler = async () =>
	new Response(null, {
		status: 204,
		headers: {
			'Access-Control-Allow-Origin': '*',
			'Access-Control-Allow-Methods': 'GET, OPTIONS',
			'Access-Control-Allow-Headers': 'Range, Content-Type',
			'Access-Control-Max-Age': '86400'
		}
	});