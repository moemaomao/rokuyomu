export type SourceMeta = {
	flag: 'jp' | 'gb' | 'id' | 'es' | 'cn' | 'ru' | 'un' | 'kr' | 'tw' | 'hk' | 'th' | 'vn' | 'ph' | 'my' | 'sg' | 'in' | 'fr' | 'de' | 'it' | 'pt' | 'br' | 'pl' | 'nl' | 'tr' | 'ua' | 'ar' | 'ir' | string;
	lang: 'JP' | 'EN' | 'ID' | 'ES' | 'CN' | 'RU' | 'Multi' | 'KR' | 'TW' | 'HK' | 'TH' | 'VN' | 'PH' | 'MY' | 'SG' | 'IN' | 'FR' | 'DE' | 'IT' | 'PT' | 'BR' | 'PL' | 'NL' | 'TR' | 'UA' | 'AR' | 'IR' | 'Other' | string;
	isR18?: boolean;
	isGL?: boolean;
	isBL?: boolean;
	isError?: boolean;
};

export interface Novel {
	id: string;
	title: string;
	cover: string;
	sourceId: string;
	type?: string;
	status?: string;
	latestChapter?: string | number;
	lang?: string;
	updatedAt?: number;
}

export interface NovelChapter {
	id: string;
	title: string;
	number: number;
	date?: string;
	lang?: string;
}

export interface NovelDetails extends Novel {
	description: string;
	authors: string[];
	status: string;
	genres: string[];
	chapters: NovelChapter[];
}

export interface NovelChapterContent {
	title: string;
	content: string;
	prevChapterId?: string | null;
	nextChapterId?: string | null;
}

export interface INovelSource {
	id: string;
	name: string;
	baseUrl: string;
	kind: 'novel';
	meta?: SourceMeta;

	getLatestNovels(
		page: number,
		opts?: { lang?: string; type?: string }
	): Promise<Novel[]>;

	searchNovels(
		query: string,
		opts?: { page?: number; lang?: string; type?: string }
	): Promise<Novel[]>;

	getNovelDetails(
		novelId: string,
		opts?: { lang?: string }
	): Promise<NovelDetails>;

	getChapterContent(chapterId: string): Promise<NovelChapterContent>;
}
