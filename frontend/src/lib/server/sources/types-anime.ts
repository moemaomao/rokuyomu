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
	date?: string;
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

export type AnimeStreamType = 'hls' | 'mp4' | 'embed';

export interface AnimeStreamSource {
	label: string;
	url: string;
	type: AnimeStreamType;
	headers?: Record<string, string>;
}
