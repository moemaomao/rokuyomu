import type { RequestHandler } from './$types';

const UPSTREAM = 'https://api.mangadex.org';
const TIMEOUT_MS = 20000;

const UA =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const GET: RequestHandler = async ({ params, url }) => {
	const path = (params.path || '').replace(/^\/+/, '');
	if (!path) {
		return new Response(JSON.stringify({ error: 'missing path' }), {
			status: 400,
			headers: { 'content-type': 'application/json' }
		});
	}

	if (path.includes('..') || path.startsWith('http')) {
		return new Response(JSON.stringify({ error: 'invalid path' }), {
			status: 400,
			headers: { 'content-type': 'application/json' }
		});
	}

	const target = new URL(`${UPSTREAM}/${path}`);
	url.searchParams.forEach((v, k) => {
		target.searchParams.append(k, v);
	});

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

	try {
		const res = await fetch(target.toString(), {
			method: 'GET',
			redirect: 'follow',
			signal: controller.signal,
			headers: {
				Accept: 'application/json, text/plain, */*',
				'Accept-Language': 'en-US,en;q=0.9',
				'User-Agent': UA,
				Origin: 'https://mangadex.org',
				Referer: 'https://mangadex.org/',
				'Cache-Control': 'no-cache'
			}
		});

		const text = await res.text();
		const contentType = res.headers.get('content-type') || 'application/json';

		return new Response(text, {
			status: res.status,
			headers: {
				'content-type': contentType,
				'cache-control': res.ok
					? 'public, max-age=60, s-maxage=60'
					: 'no-store',
				'access-control-allow-origin': '*'
			}
		});
	} catch (e: any) {
		const msg = e?.name === 'AbortError' ? 'upstream timeout' : String(e?.message || e);
		console.error('[api/mangadex proxy]', path, msg);
		return new Response(JSON.stringify({ error: 'proxy failed', detail: msg }), {
			status: 502,
			headers: { 'content-type': 'application/json' }
		});
	} finally {
		clearTimeout(timer);
	}
};

export const OPTIONS: RequestHandler = async () => {
	return new Response(null, {
		status: 204,
		headers: {
			'access-control-allow-origin': '*',
			'access-control-allow-methods': 'GET, OPTIONS',
			'access-control-allow-headers': 'accept, content-type',
			'access-control-max-age': '86400'
		}
	});
};
