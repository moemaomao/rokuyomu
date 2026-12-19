import type { IMovieSource } from '../types-movie';
import type { MovieTitle } from '../types-movie';
import { nontongoSource } from '../impl/movie/nontongo';
import { lk21Source } from '../impl/movie/Lk21';

function asMovieTitle(item: any): MovieTitle {
	return { ...item, kind: 'movie' } as MovieTitle;
}

const nontongoMovieSource: IMovieSource = {
	id: nontongoSource.id,
	name: nontongoSource.name,
	kind: 'movie',
	supportsSearch: nontongoSource.supportsSearch,
	supportsLatest: nontongoSource.supportsLatest,
	supportsDownload: nontongoSource.supportsDownload,
	async latest(page = 1) {
		return (await nontongoSource.latest(page, 'movie')).map(asMovieTitle);
	},
	async search(query, page = 1) {
		return (await nontongoSource.search(query, page, 'movie')).map(asMovieTitle);
	},
	async detail(id) {
		return asMovieTitle(await nontongoSource.detail(id));
	},
	async streams(id) {
		return nontongoSource.streams?.(id) || [];
	}
};

const lk21MovieSource: IMovieSource = {
	id: lk21Source.id,
	name: lk21Source.name,
	kind: 'movie',
	supportsSearch: lk21Source.supportsSearch,
	supportsLatest: lk21Source.supportsLatest,
	supportsDownload: lk21Source.supportsDownload,
	async latest(page = 1) {
		return (await lk21Source.latest(page)).map(asMovieTitle);
	},
	async search(query, page = 1) {
		return (await lk21Source.search(query, page)).map(asMovieTitle);
	},
	async detail(id) {
		return asMovieTitle(await lk21Source.detail(id));
	},
	async streams(id) {
		return lk21Source.streams?.(id) || [];
	}
};

const movieSources: Record<string, IMovieSource> = {
	nontongo: nontongoMovieSource,
	lk21: lk21MovieSource
};

export const MOVIE_SOURCE_IDS = new Set(Object.keys(movieSources));

export function getMovieSource(sourceId: string): IMovieSource {
	const source = movieSources[sourceId.toLowerCase()];
	if (!source) throw new Error(`Movie source "${sourceId}" not found.`);
	return source;
}

export function hasMovieSource(sourceId: string): boolean {
	return MOVIE_SOURCE_IDS.has(sourceId.toLowerCase());
}

export function getAllMovieSources(): IMovieSource[] {
	return Object.values(movieSources);
}

export function getMovieSourceList(): Array<{ id: string; name: string }> {
	return getAllMovieSources().map(({ id, name }) => ({ id, name }));
}
