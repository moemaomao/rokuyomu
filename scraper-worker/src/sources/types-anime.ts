export type SourceMeta = {
	flag: 'jp' | 'gb' | 'id' | 'es' | 'cn' | 'ru' | 'un' | 'kr' | 'tw' | 'hk' | 'th' | 'vn' | 'ph' | 'my' | 'sg' | 'in' | 'fr' | 'de' | 'it' | 'pt' | 'br' | 'pl' | 'nl' | 'tr' | 'ua' | 'ar' | 'ir' | string;
	lang: 'JP' | 'EN' | 'ID' | 'ES' | 'CN' | 'RU' | 'Multi' | 'KR' | 'TW' | 'HK' | 'TH' | 'VN' | 'PH' | 'MY' | 'SG' | 'IN' | 'FR' | 'DE' | 'IT' | 'PT' | 'BR' | 'PL' | 'NL' | 'TR' | 'UA' | 'AR' | 'IR' | 'Other' | string;
	isR18?: boolean;
	isGL?: boolean;
	isBL?: boolean;
	isError?: boolean;
};

export interface Anime {
	id: string;
	title: string;
	cover: string;
	sourceId: string;
	type?: string;
	status?: string;
	latestEpisode?: string | number;
	year?: number;
	updatedAt?: number;
}

export interface AnimeEpisode {
	id: string;
	title: string;
	number: number;
	lang?: string;
	date?: string;
	thumbnail?: string;
}

export interface AnimeDetails extends Anime {
	description: string;
	genres: string[];
	studios?: string[];
	japaneseTitle?: string;
	englishTitle?: string;
	synonyms?: string[];
	sourceMaterial?: string;
	duration?: string;
	totalEpisodes?: string;
	season?: string;
	producers?: string[];
	released?: string;
	score?: string;
	episodes: AnimeEpisode[];
}

export type AnimeStreamType = 'hls' | 'mp4' | 'embed' | 'download';

export interface AnimeStreamSource {
	label: string;
	url: string;
	type: AnimeStreamType;
	headers?: Record<string, string>;
}

export interface IAnimeSource {
	id: string;
	name: string;
	baseUrl: string;
	meta?: SourceMeta;
	getLatestAnime(page: number, opts?: { type?: string }): Promise<Anime[]>;
	searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]>;
	getAnimeDetails(animeId: string): Promise<AnimeDetails>;
	getEpisodeStreams(
		episodeId: string,
		options?: { resolveEmbeds?: boolean }
	): Promise<AnimeStreamSource[]>;
}
