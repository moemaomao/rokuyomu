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
