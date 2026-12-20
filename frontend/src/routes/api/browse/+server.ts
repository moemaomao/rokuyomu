import { json, type RequestHandler } from '@sveltejs/kit';
import { dedupeSourceList, fetchSourceList } from '$lib/server/browseList';
import { getDisabledSourceIds } from '$lib/server/sourceConfig';
import { filterEnabledSources, getAvailableSourceList } from '$lib/server/sourceCatalog';

const MAX_MANGAS = 24;

export const GET: RequestHandler = async ({ url, locals }) => {
	const requestedSource = (url.searchParams.get('source') || '').trim().toLowerCase();
	const disabledIds = await getDisabledSourceIds(locals.kv);
	const source = filterEnabledSources(await getAvailableSourceList(), disabledIds).find(
		(item) => item.id.toLowerCase() === requestedSource
	);

	if (!source) {
		return json({ error: 'Unknown or disabled source.' }, { status: 404 });
	}

	const page = Math.max(1, Number.parseInt(url.searchParams.get('page') || '1', 10) || 1);
	const query = (url.searchParams.get('q') || '').trim();
	const lang = (url.searchParams.get('lang') || 'all').toLowerCase();
	const type = (url.searchParams.get('type') || 'all').toLowerCase();
	let mangas: Awaited<ReturnType<typeof fetchSourceList>>;
	try {
		mangas = await fetchSourceList(
			source.id,
			page,
			query,
			lang,
			type,
			locals.kv,
			MAX_MANGAS,
			true
		);
	} catch (error) {
		console.error(`[Browse API] ${source.id} failed:`, error);
		return json({ error: 'Unable to load source list.' }, { status: 502 });
	}

	return json(
		{ mangas: dedupeSourceList(mangas) },
		{ headers: { 'Cache-Control': 'private, no-store' } }
	);
};
