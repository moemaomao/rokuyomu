import { json, type RequestHandler } from '@sveltejs/kit';
import { remoteEpisodeStreams } from '$lib/server/scraperClient';

export const GET: RequestHandler = async ({ url }) => {
	const sourceId = (url.searchParams.get('source') || '').trim().toLowerCase();
	const episodeId = (url.searchParams.get('id') || '').trim();
	if (!sourceId || !episodeId) {
		return json({ error: 'Anime source and episode are required.' }, { status: 400 });
	}

	try {
		const streams = await remoteEpisodeStreams(sourceId, episodeId, {
			resolveEmbeds: url.searchParams.get('resolveEmbeds') === '1'
		});
		return json({ streams }, { headers: { 'Cache-Control': 'private, no-store' } });
	} catch (error) {
		console.error(`[Anime Episode API] ${sourceId}${episodeId} failed:`, error);
		return json(
			{
				error: error instanceof Error ? error.message : 'Unable to load episode streams.'
			},
			{ status: 502 }
		);
	}
};
