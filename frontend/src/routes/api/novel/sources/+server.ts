import { json } from '@sveltejs/kit';
import { remoteNovelSourceList } from '$lib/server/scraperClient';

export async function GET() {
	try {
		return json(await remoteNovelSourceList());
	} catch (error) {
		console.error('[Novel Sources API] failed:', error);
		return json({ error: 'Novel sources could not be loaded.' }, { status: 503 });
	}
}
