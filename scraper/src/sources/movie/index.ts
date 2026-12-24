import type { IMovieSource } from '../types-movie';
import { lk21Source } from '../impl/movie/Lk21';
import { nontongoMovieSource } from '../impl/movie/nontongo';
import { oppadramaMovieSource } from '../impl/movie/oppadrama';
import { zonafilmSource } from '../impl/movie/ZonaFilm';
import { okruSource } from '../impl/movie/okru';
import { rebahintvSource } from '../impl/movie/RebahinTV';
import { rebahinlk21Source } from '../impl/movie/RebahinLK21';
import { sarangfilmSource } from '../impl/movie/SarangFilm';
import { dutamovie21Source } from '../impl/movie/DutaMovie21';
import { dunia21Source } from '../impl/movie/Dunia21';
import { pusatfilm21Source } from '../impl/movie/PusatFilm21';
import { pusatMovie21Source } from '../impl/movie/PusatMovie21';
import { moviemania21Source } from '../impl/movie/Moviemania21';
import { idlix21Source } from '../impl/movie/Idlix21';
import { rebahinBeautySource } from '../impl/movie/RebahinBeauty';
import { filmkeren21Source } from '../impl/movie/Filmkeren21';
import { kawanFilm21Source } from '../impl/movie/KawanFilm21';
import { ngefilm21Source } from '../impl/movie/Ngefilm21';
import { film21Source } from '../impl/movie/Film21';
import { rumahfilmSource } from '../impl/movie/RumahFilm';
import { movies123playSource } from '../impl/movie/Movies123Play';
import { fmovieSource } from '../impl/movie/Fmovie';
import { ww8fmoviesSource } from '../impl/movie/Ww8Fmovies';
import { soaptodaySource } from '../impl/movie/SoapToday';
import { flixhqzSource } from '../impl/movie/FlixHQZ';
import { cinebySource } from '../impl/movie/Cineby';
import { cinebyMovieSource } from '../impl/movie/CinebyMovie';
import { filmzieSource } from '../impl/movie/Filmzie';
import { fawesomeSource } from '../impl/movie/Fawesome';
import { tokusatsuindoSource } from '../impl/movie/Tokusatsuindo';
import { movieffmSource } from '../impl/movie/Movieffm';

const movieSources: Record<string, IMovieSource> = {
	movieffm: movieffmSource,
	tokusatsuindo: tokusatsuindoSource,
	fawesome: fawesomeSource,
	filmzie: filmzieSource,
	cinebyMovie: cinebyMovieSource,
	cineby: cinebySource,
	flixhqz: flixhqzSource,
	soaptoday: soaptodaySource,
	ww8fmovies: ww8fmoviesSource,
	fmovie: fmovieSource,
	movies123play: movies123playSource,
	rumahfilm: rumahfilmSource,
	film21: film21Source,
	ngefilm21: ngefilm21Source,
	kawanfilm21: kawanFilm21Source,
	filmkeren21: filmkeren21Source,
	rebahinbeauty: rebahinBeautySource,
	idlix21: idlix21Source,
	moviemania21: moviemania21Source,
	pusatmovie21: pusatMovie21Source,
	dunia21: dunia21Source,
	pusatfilm21: pusatfilm21Source,
	sarangfilm: sarangfilmSource,
	dutamovie21: dutamovie21Source,
	nontongo: nontongoMovieSource,
	lk21: lk21Source,
	zonafilm: zonafilmSource,
	oppadrama: oppadramaMovieSource,
	okru: okruSource,
	rebahintv: rebahintvSource,
	rebahinlk21: rebahinlk21Source,
};

export const MOVIE_SOURCE_IDS = new Set(Object.keys(movieSources));

export function getMovieSource(sourceId: string): IMovieSource {
	const source = movieSources[sourceId.toLowerCase()];
	if (!source) {
		throw new Error(
			`Movie source "${sourceId}" not found. Available: ${Object.keys(movieSources).join(', ')}`
		);
	}
	return source;
}

export function hasMovieSource(sourceId: string): boolean {
	return MOVIE_SOURCE_IDS.has(sourceId.toLowerCase());
}

export function getAllMovieSources(): IMovieSource[] {
	return Object.values(movieSources);
}

export function getMovieSourceList(): Array<{ id: string; name: string; meta?: import('../types-movie').SourceMeta }> {
	return getAllMovieSources().map(({ id, name, meta }) => ({ id, name, meta }));
}
