import type { IMovieSource, MovieTitle } from '../types-movie';
import type { NontonGoTitle } from '../impl/movie/nontongo';
import { nontongoSource } from '../impl/movie/nontongo';
import { lk21Source } from '../impl/movie/Lk21';
import { zonafilmSource } from '../impl/movie/ZonaFilm';

function asMovieTitle(item: NontonGoTitle): MovieTitle {
	const { episodes, ...movie } = item;
	return {
		...movie,
		kind: 'movie',
		contentType: item.mediaType === 'movie' ? 'movie' : 'series',
		totalEpisodes: episodes,
		episodeBadge: episodes == null ? undefined : String(episodes)
	};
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

const movieSources: IMovieSource[] = [nontongoMovieSource, lk21Source, zonafilmSource];
const movieSourcesById = new Map(
	movieSources.map((source) => [source.id.toLowerCase(), source] as const)
);

export const MOVIE_SOURCE_IDS = new Set(movieSourcesById.keys());

export function getMovieSource(sourceId: string): IMovieSource {
	const source = movieSourcesById.get(sourceId.toLowerCase());
	if (!source) throw new Error(`Movie source "${sourceId}" not found.`);
	return source;
}

export function hasMovieSource(sourceId: string): boolean {
	return MOVIE_SOURCE_IDS.has(sourceId.toLowerCase());
}

export function getAllMovieSources(): IMovieSource[] {
	return movieSources;
}

export function getMovieSourceList(): Array<{ id: string; name: string }> {
	return getAllMovieSources().map(({ id, name }) => ({ id, name }));
}
