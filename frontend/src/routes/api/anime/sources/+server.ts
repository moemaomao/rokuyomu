import { json, type RequestHandler } from '@sveltejs/kit';
import { remoteAnimeSourceList } from '$lib/server/scraperClient';

export const GET: RequestHandler = async () => {
	try {
		return json(await remoteAnimeSourceList(), {
			headers: { 'Cache-Control': 'no-store' }
		});
	} catch (error) {
		console.error('[Anime Sources API] failed:', error);
		return json({ error: 'Unable to load anime sources.' }, { status: 502 });
	}
};
