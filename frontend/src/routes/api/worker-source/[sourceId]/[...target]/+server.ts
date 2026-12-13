import type { RequestHandler } from './$types';
import { env } from '$env/dynamic/private';
import {
	WORKER_ANIME_SOURCE_IDS,
	WORKER_SOURCE_IDS
} from '$lib/server/workerSources';

function workerBaseUrl(): string {
	const u =
		env.SCRAPER_URL ||
		(typeof process !== 'undefined' ? process.env?.SCRAPER_URL : '') ||
		env.SCRAPER_BASE_URL ||
		(typeof process !== 'undefined' ? process.env?.SCRAPER_BASE_URL : '') ||
		'http://localhost:3000';
	return String(u).replace(/\/+$/, '');
}

export const GET: RequestHandler = async ({ params, url }) => {
	const sourceId = String(params.sourceId || '').toLowerCase();
	const targetParts = Array.isArray(params.target) ? params.target : [params.target];
	const target = targetParts.filter(Boolean).join('/');

	if (
		!WORKER_SOURCE_IDS.has(sourceId) &&
		!WORKER_ANIME_SOURCE_IDS.has(sourceId)
	) {
		return new Response(JSON.stringify({ error: 'Not a worker source' }), {
			status: 404,
			headers: { 'content-type': 'application/json' }
		});
	}
	if (!target) {
		return new Response(JSON.stringify({ error: 'Missing target path' }), {
			status: 400,
			headers: { 'content-type': 'application/json' }
		});
	}

	const upstream = new URL(`${workerBaseUrl()}/${target}`);
	url.searchParams.forEach((value, key) => upstream.searchParams.append(key, value));

	const headers: Record<string, string> = { Accept: 'application/json' };
	const apiKey =
		env.SCRAPER_API_KEY ||
		(typeof process !== 'undefined' ? process.env?.SCRAPER_API_KEY : '');
	if (apiKey) headers['x-api-key'] = apiKey;

	try {
		const res = await fetch(upstream, { headers, redirect: 'follow' });
		const body = await res.text();
		return new Response(body, {
			status: res.status,
			headers: {
				'content-type': res.headers.get('content-type') || 'application/json',
				'cache-control': 'private, no-store'
			}
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return new Response(JSON.stringify({ error: 'Worker scraper unavailable', detail: message }), {
			status: 502,
			headers: { 'content-type': 'application/json' }
		});
	}
};
