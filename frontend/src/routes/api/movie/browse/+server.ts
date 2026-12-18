import { json, type RequestHandler } from '@sveltejs/kit';
import {
	remoteMovieSourceList,
	remoteLatestMovies,
	remoteSearchMovies
} from '$lib/server/scraperClient';
import { getDisabledSourceIds } from '$lib/server/sourceConfig';

const MAX_RESULTS = 24;

export const GET: RequestHandler = async ({ url, locals }) => {
	const sourceId = (url.searchParams.get('source') || '').trim().toLowerCase();
	if (!sourceId) return json({ error: 'Movie source is required.' }, { status: 400 });

	const page = Math.max(1, Number.parseInt(url.searchParams.get('page') || '1', 10) || 1);
	const query = (url.searchParams.get('q') || '').trim();

	try {
		const disabledIds = await getDisabledSourceIds(locals.kv);
		if (disabledIds.some((id) => id.toLowerCase() === sourceId)) {
			return json({ error: 'Movie source is disabled.' }, { status: 404 });
		}
		const sources = await remoteMovieSourceList();
		if (!sources.some((source) => source.id.toLowerCase() === sourceId)) {
			return json({ error: 'Unknown movie source.' }, { status: 404 });
		}

		const movies = query
			? await remoteSearchMovies(sourceId, query, page)
			: await remoteLatestMovies(sourceId, page);

		return json(
			{
				mangas: movies.slice(0, MAX_RESULTS).map((item) => ({
					id: item.id,
					title: item.title,
					cover: item.cover || '',
					sourceId: item.sourceId || sourceId,
					type: 'movie',
					status: item.status,
					year: item.year
				}))
			},
			{ headers: { 'Cache-Control': 'private, no-store' } }
		);
	} catch (error) {
		console.error(`[Movie Browse API] ${sourceId} failed:`, error);
		return json({ error: 'Unable to load movie list.' }, { status: 502 });
	}
};
