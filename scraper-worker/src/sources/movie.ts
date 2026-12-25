import type { IMovieSource } from './types-movie';

export const WORKER_MOVIE_SOURCE_IDS = new Set<string>([
	'cineby',
	'cinebymovie',
	'movieffm',
	'rumahfilm'
]);

const instanceCache = new Map<string, IMovieSource>();
const loaders: Record<string, () => Promise<IMovieSource>> = {
	cineby: async () => new (await import('./impl/movie/Cineby')).CinebySource(),
	cinebymovie: async () => new (await import('./impl/movie/CinebyMovie')).CinebyMovieSource(),
	movieffm: async () => new (await import('./impl/movie/Movieffm')).MovieffmMovieSource(),
	rumahfilm: async () => new (await import('./impl/movie/RumahFilm')).RumahFilmMovieSource(),
};

export function isWorkerMovieSource(sourceId: string): boolean {
	return WORKER_MOVIE_SOURCE_IDS.has(sourceId.toLowerCase());
}

export function hasMovieSource(sourceId: string): boolean {
	return isWorkerMovieSource(sourceId);
}

export async function getWorkerMovieSource(sourceId: string): Promise<IMovieSource> {
	const id = sourceId.toLowerCase();
	const cached = instanceCache.get(id);
	if (cached) return cached;

	const loader = loaders[id];
	if (!loader) {
		throw new Error(`Worker movie source "${sourceId}" not registered`);
	}

	const source = await loader();
	instanceCache.set(id, source);
	return source;
}

export async function getWorkerMovieSourceList(): Promise<Array<{ id: string; name: string }>> {
	return Promise.all(
		[...WORKER_MOVIE_SOURCE_IDS].map(async (id) => {
			const source = await getWorkerMovieSource(id);
			return { id: source.id, name: source.name };
		})
	);
}
