import { error } from '@sveltejs/kit';
import { getCached } from '$lib/server/cache';
import { remoteMovieDetails } from '$lib/server/scraperClient';
import type { PageServerLoad } from './$types';

const DETAIL_CACHE_TTL = 600;

export const load: PageServerLoad = async ({ params, url, setHeaders, locals }) => {
	const sourceId = params.source;
	const idParts = Array.isArray(params.id) ? params.id : [params.id];
	const movieId = `/${idParts.filter(Boolean).join('/')}`;
	if (!sourceId || movieId === '/') throw error(400, 'Invalid movie path');

	let movie;
	try {
		movie = await getCached(
			`movie:${sourceId}:${movieId}`,
			() => remoteMovieDetails(sourceId, movieId),
			DETAIL_CACHE_TTL,
			locals.kv
		);
	} catch (err) {
		console.error(`[Movie Detail] ${sourceId}${movieId} failed:`, err);
		throw error(502, 'Unable to load this movie from its source.');
	}

	if (!movie?.title) throw error(404, 'Movie not found');

	setHeaders({
		'Cache-Control': 'public, s-maxage=120, stale-while-revalidate=300'
	});

	const rawEpisodes = movie.episodes ?? [];
	const episodes =
		rawEpisodes.length > 0
			? rawEpisodes.map((episode, index) => ({
					id: episode.id,
					title: episode.title || `Episode ${episode.number ?? index + 1}`,
					number: episode.number ?? index + 1,
					lang: movie.lang || 'id',
					thumbnail: movie.cover,
					date: undefined
				}))
			: [
					{
						id: movie.id,
						title: movie.title,
						number: 1,
						lang: movie.lang || 'id',
						thumbnail: movie.cover,
						date: undefined
					}
				];
	const anime = {
		...movie,
		type: movie.contentType === 'series' ? 'Series' : 'Movie',
		description: movie.description || '',
		genres: [...new Set(movie.genres || [])],
		duration: movie.duration ? `${movie.duration} min` : undefined,
		totalEpisodes: String(movie.totalEpisodes || episodes.length || 1),
		score: movie.rating ? String(movie.rating) : undefined,
		latestEpisode: episodes[episodes.length - 1]?.number ?? 1,
		updatedAt: undefined,
		japaneseTitle: undefined,
		englishTitle: undefined,
		synonyms: [],
		released: undefined,
		season: undefined,
		studios: [],
		producers: [],
		sourceMaterial: undefined,
		episodes
	};

	return {
		movie,
		anime,
		movieMode: true,
		source: sourceId,
		movieId,
		canonicalUrl: url.href
	};
};
