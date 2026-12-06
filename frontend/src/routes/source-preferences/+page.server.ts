import { getSourceList, filterEnabledSources } from '$lib/server/sources';
import { getDisabledSourceIds } from '$lib/server/sourceConfig';
import { remoteAnimeSourceList } from '$lib/server/scraperClient';

export const load = async ({ locals }: { locals: App.Locals }) => {
	const disabledIds = await getDisabledSourceIds(locals.kv);
	const sources = filterEnabledSources(getSourceList(), disabledIds);
	let animeSources: Array<{ id: string; name: string }> = [];
	let animeSourcesError: string | null = null;
	try {
		animeSources = filterEnabledSources(await remoteAnimeSourceList(), disabledIds);
	} catch (error) {
		console.error('[Source Preferences] anime sources failed:', error);
		animeSourcesError = 'Anime sources could not be loaded. Please try again later.';
	}
	return { sources, animeSources, animeSourcesError };
};
