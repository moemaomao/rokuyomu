import { json, type RequestHandler } from '@sveltejs/kit';
import {
	remoteAnimeSourceList,
	remoteLatestAnime,
	remoteSearchAnime
} from '$lib/server/scraperClient';
import { getDisabledSourceIds } from '$lib/server/sourceConfig';

export const GET: RequestHandler = async ({ url, locals }) => {
	const maxResults = 24;
	const sourceId = (url.searchParams.get('source') || '').trim().toLowerCase();
	if (!sourceId) return json({ error: 'Anime source is required.' }, { status: 400 });

	const page = Math.max(1, Number.parseInt(url.searchParams.get('page') || '1', 10) || 1);
	const type = (url.searchParams.get('type') || 'all').toLowerCase();
	const query = (url.searchParams.get('q') || '').trim();

	try {
		const disabledIds = await getDisabledSourceIds(locals.kv);
		if (disabledIds.includes(sourceId)) {
			return json({ error: 'Anime source is disabled.' }, { status: 404 });
		}
		const sources = await remoteAnimeSourceList();
		if (!sources.some((source) => source.id.toLowerCase() === sourceId)) {
			return json({ error: 'Unknown anime source.' }, { status: 404 });
		}

		const anime = query
			? await remoteSearchAnime(sourceId, query, { page, type })
			: await remoteLatestAnime(sourceId, page, { type });

		return json(
			{
				mangas: anime.slice(0, maxResults).map((item) => ({
					...item,
					latestChapter: item.latestEpisode
				}))
			},
			{ headers: { 'Cache-Control': 'private, no-store' } }
		);
	} catch (error) {
		console.error(`[Anime Browse API] ${sourceId} failed:`, error);
		const message = error instanceof Error ? error.message : '';
		const challengeBlocked =
			/Cloudflare(?:\/StackProtect)? challenge|challenge detected|Still blocked after Byparr/i.test(
				message
			);
		return json(
			{
				error: challengeBlocked
					? 'Cloudflare is blocking this source. Configure a reachable BYPARR_URL on the scraper service, then retry.'
					: 'Unable to load anime list.'
			},
			{ status: 502 }
		);
	}
};
