import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { remoteAnimeSourceList, remoteMovieSourceList } from '$lib/server/scraperClient';
import { isNovelSource } from '$lib/utils/sourceKinds';

export const GET: RequestHandler = async ({ url }) => {
	const sourceId = String(url.searchParams.get('source') || '').trim().toLowerCase();
	if (!sourceId) return json({ kind: 'comic' });

	try {
		const [animeSources, movieSources] = await Promise.all([
			remoteAnimeSourceList().catch(() => []),
			remoteMovieSourceList().catch(() => [])
		]);
		const normalized = sourceId.toLowerCase();
		if (movieSources.some((source) => source.id.toLowerCase() === normalized)) {
			return json({ kind: 'movie' });
		}
		if (animeSources.some((source) => source.id.toLowerCase() === normalized)) {
			return json({ kind: 'anime' });
		}
		if (isNovelSource(normalized)) return json({ kind: 'novel' });
		return json({ kind: 'comic' });
	} catch {
		return json({ kind: 'comic' });
	}
};
