import { json, type RequestHandler } from '@sveltejs/kit';
import { remoteMovieSourceList } from '$lib/server/scraperClient';
import { getDisabledSourceIds } from '$lib/server/sourceConfig';

export const GET: RequestHandler = async ({ locals }) => {
	try {
		const disabledIds = await getDisabledSourceIds(locals.kv);
		const disabledSet = new Set(disabledIds.map((id) => id.toLowerCase()));
		const sources = await remoteMovieSourceList();
		return json(
			sources.filter((source) => !disabledSet.has(source.id.toLowerCase())),
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	} catch (error) {
		console.error('[Movie Sources API] failed:', error);
		return json({ error: 'Unable to load movie sources.' }, { status: 502 });
	}
};
