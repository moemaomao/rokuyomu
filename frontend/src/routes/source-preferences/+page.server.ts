import { filterEnabledSources, getAvailableSourceList } from '$lib/server/sourceCatalog';
import { getDisabledSourceIds } from '$lib/server/sourceConfig';
import { remoteAnimeSourceList, remoteMovieSourceList } from '$lib/server/scraperClient';

export const load = async ({ locals }: { locals: App.Locals }) => {
	const disabledIds = await getDisabledSourceIds(locals.kv);
	const sources = filterEnabledSources(await getAvailableSourceList(), disabledIds);
	let animeSources: Array<{ id: string; name: string }> = [];
	let animeSourcesError: string | null = null;
	let movieSources: Array<{ id: string; name: string }> = [];
	let movieSourcesError: string | null = null;
	try {
		animeSources = filterEnabledSources(await remoteAnimeSourceList(), disabledIds);
	} catch (error) {
		console.error('[Source Preferences] anime sources failed:', error);
		animeSourcesError = 'Anime sources could not be loaded. Please try again later.';
	}
	try {
		movieSources = filterEnabledSources(await remoteMovieSourceList(), disabledIds);
	} catch (error) {
		console.error('[Source Preferences] movie sources failed:', error);
		movieSourcesError = 'Movie sources could not be loaded. Please try again later.';
	}
	return { sources, animeSources, animeSourcesError, movieSources, movieSourcesError };
};
