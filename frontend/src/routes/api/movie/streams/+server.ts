import { json, type RequestHandler } from '@sveltejs/kit';
import { remoteMovieStreams } from '$lib/server/scraperClient';

export const GET: RequestHandler = async ({ url }) => {
	const source = url.searchParams.get('source')?.trim();
	const id = url.searchParams.get('id')?.trim();
	if (!source || !id) return json({ error: 'source and id are required' }, { status: 400 });

	try {
		const streams = await remoteMovieStreams(source, id);
		return json({
			streams: streams.map((stream) => ({
				label: `${stream.serverName}${stream.quality ? ` · ${stream.quality}` : ''}`,
				url: stream.embedUrl || stream.url,
				type: stream.embedUrl ? 'embed' : 'mp4'
			}))
		});
	} catch (error) {
		console.error('[Movie Streams API] failed:', error);
		return json({ error: 'Unable to load movie streams.' }, { status: 502 });
	}
};
