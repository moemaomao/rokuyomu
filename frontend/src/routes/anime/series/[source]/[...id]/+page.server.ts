import { error, redirect } from '@sveltejs/kit';
import { getCached } from '$lib/server/cache';
import { remoteAnimeDetails } from '$lib/server/scraperClient';
import type { AnimeDetails } from '$lib/server/sources/types-anime';
import type { PageServerLoad } from './$types';

const LOAD_TIMEOUT_MS = 12_000;
const DETAIL_CACHE_TTL = 600;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	return new Promise((resolve, reject) => {
		const timeout = setTimeout(() => reject(new Error('load_timeout')), ms);
		promise
			.then((value) => {
				clearTimeout(timeout);
				resolve(value);
			})
			.catch((err) => {
				clearTimeout(timeout);
				reject(err);
			});
	});
}

export const load: PageServerLoad = async ({ params, url, setHeaders, locals }) => {
	const sourceId = params.source;
	const idParts = Array.isArray(params.id) ? params.id : [params.id];
	const animeId = `/${idParts.filter(Boolean).join('/')}`;
	if (!sourceId || animeId === '/') throw error(400, 'Invalid anime path');
	if (sourceId === 'anisail') {
		const lastIdPart = idParts[idParts.length - 1] || '';
		const slug = lastIdPart
			.replace(/-(?:episode|ep|eps?)-?\d+(?:\.\d+)?(?:-sub-indo)?$/i, '')
			.replace(/-\d+(?:\.\d+)?(?:-sub-indo)?$/i, '');
		if (slug && (idParts.length !== 1 || slug !== lastIdPart)) {
			throw redirect(
				308,
				`/anime/series/${encodeURIComponent(sourceId)}/${encodeURIComponent(slug)}${url.search}`
			);
		}
	}

	const cacheKey = `anime:${sourceId}:${animeId}`;
	let anime: AnimeDetails;
	try {
		anime = await getCached(
			cacheKey,
			() => withTimeout(remoteAnimeDetails(sourceId, animeId), LOAD_TIMEOUT_MS),
			DETAIL_CACHE_TTL,
			locals.kv
		);
	} catch (err) {
		console.error(`[Anime Detail] ${sourceId}${animeId} failed:`, err);
		throw error(502, 'Unable to load this anime from its source.');
	}

	if (!anime?.title) throw error(404, 'Anime not found');

	setHeaders({
		'Cache-Control': 'public, s-maxage=120, stale-while-revalidate=300'
	});

	return {
		anime,
		source: sourceId,
		animeId,
		canonicalUrl: url.href
	};
};
