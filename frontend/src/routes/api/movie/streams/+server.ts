import { json, type RequestHandler } from '@sveltejs/kit';
import { remoteMovieStreams } from '$lib/server/scraperClient';

export const GET: RequestHandler = async ({ url }) => {
	const source = url.searchParams.get('source')?.trim();
	const id = url.searchParams.get('id')?.trim();
	if (!source || !id) return json({ error: 'source and id are required' }, { status: 400 });

	try {
		const streams = await remoteMovieStreams(source, id);
		return json({
			streams: streams.map((stream) => {
				const isDownload = /^dl-/i.test(stream.serverId || '');

				return {
					label: `${stream.serverName}${stream.quality ? ` · ${stream.quality}` : ''}`,
					url: stream.embedUrl || stream.url,
					type: isDownload ? 'download' : stream.embedUrl ? 'embed' : 'mp4',
					headers: stream.headers
				};
			})
		});
	} catch (error) {
		console.error('[Movie Streams API] failed:', error);
		return json({ error: 'Unable to load movie streams.' }, { status: 502 });
	}
};
