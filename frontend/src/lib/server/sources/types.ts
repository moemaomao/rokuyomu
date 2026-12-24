export type SourceMeta = {
	flag: 'jp' | 'gb' | 'id' | 'es' | 'cn' | 'ru' | 'un' | 'kr' | 'tw' | 'hk' | 'th' | 'vn' | 'ph' | 'my' | 'sg' | 'in' | 'fr' | 'de' | 'it' | 'pt' | 'br' | 'pl' | 'nl' | 'tr' | 'ua' | 'ar' | 'ir' | string;
	lang: 'JP' | 'EN' | 'ID' | 'ES' | 'CN' | 'RU' | 'Multi' | 'KR' | 'TW' | 'HK' | 'TH' | 'VN' | 'PH' | 'MY' | 'SG' | 'IN' | 'FR' | 'DE' | 'IT' | 'PT' | 'BR' | 'PL' | 'NL' | 'TR' | 'UA' | 'AR' | 'IR' | 'Other' | string;
	isR18?: boolean;
	isGL?: boolean;
	isBL?: boolean;
	isError?: boolean;
};

export interface Manga {
	id: string;
	title: string;
	cover: string;
	sourceId: string;
	type?: string;
	status?: string;
	latestChapter?: string | number;
	year?: number;
	lang?: string;
	updatedAt?: number;
}

export interface Chapter {
	id: string;
	title: string;
	number: number;
	date?: string;
	cover?: string;
	lang?: string;
	isLocked?: boolean;
}

export interface MangaDetails extends Manga {
	description: string;
	authors: string[];
	status: string;
	genres: string[];
	chapters: Chapter[];
}

export interface IMangaSource {
	id: string;
	name: string;
	baseUrl: string;
	meta?: SourceMeta;

	getLatestManga(
		page: number,
		opts?: { lang?: string; type?: string }
	): Promise<Manga[]>;

	searchManga(
		query: string,
		opts?: { page?: number; lang?: string; type?: string }
	): Promise<Manga[]>;

	getMangaDetails(
		mangaId: string,
		opts?: { lang?: string }
	): Promise<MangaDetails>;

	getChapterPages(chapterId: string): Promise<string[]>;
}