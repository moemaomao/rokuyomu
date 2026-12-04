export const NOVEL_SOURCE_IDS = new Set<string>([
	'sakuranovel',
	'noveltoon',
	'meionovel',
	'bacalightnovel',
	'lovelyblossoms',
	'botitranslation',
	'goldennovel',
	'shanghaifantasy',
	'yumeneijiworks',
	'brightnovels',
	'tinytranslation',
	'dragonholic',
	'flenser',
	'skydemonorder',
	'cherrymist',
	'karistudio',
	'storyseedling',
	'azurechronicles',
	'novelshaven',
	'nulltranslation',
	'novelspyramid',
	'fenrirealm',
	'marinetl',
	'rubynovels',
	'krakenbites',
	'lazygirltranslations',
	'curspe',
	'foxaholic',
	'redpandatranslations',
	'skynovelvault',
	'mochistar',
	'dobytranslations',
	'raysvault',
	'harishtranslation',
	'nomadtranslations',
	'wetriedtls',
	'kaystls',
	'stabbingwithasyringe',
	'zeustranslations',
	'drowsic',
	'machineslicedbread',
	'transweaver',
	'dasuitl',
	'melreads',
	'mainichitl',
	'toasteful',
	'novelib',
	'hostednovel',
	'bcatranslation',
	'duskblossoms',
	'wordexcerpt',
	'saihiroto',
	'nhvnovels',
	'akknovel',
	'zkytl',
	'ossantl',
	'starlittales',
	'sekaitranslations',
	'nobadnovel',
	'noicetranslations',
	'tigertranslations',
	'mythoriatales',
	'milousarchive',
	'primodialtranslation',
	'tangerinearchive',
	'crimsonscrolls',
	'flyonthewalls',
	'sakuraze',
	'novelsocean',
	'knoxt',
	'easternwordsmith',
	'puffberry',
	'mboognovel',
	'razure',
	'etherreads',
	'freewebnovel',
	'genesistudio',
	'opheliascans',
	'xianhuatales',
	'readgon',
	'kjnovels',
	'bailiantales',
	'nightjarreads',
	'noveostories',
	'littlepandatranslations',
	'mznovels',
	'zirusmusings',
	'literaturecity',
	'secondlifetranslations',
]);

export function isNovelSource(sourceId: string | null | undefined): boolean {
	if (!sourceId) return false;
	return NOVEL_SOURCE_IDS.has(sourceId.toLowerCase());
}

export function chapterReadBase(sourceId: string): '/novel-reader' | '/manga-reader' {
	return isNovelSource(sourceId) ? '/novel-reader' : '/manga-reader';
}

export function chapterHref(sourceId: string, chapterId: string): string {
	const base = chapterReadBase(sourceId);
	const id = chapterId.startsWith('/') ? chapterId : `/${chapterId}`;
	return `${base}/${sourceId}${id}`;
}

type HistoryLinkEntry = {
	sourceId: string;
	mangaId: string;
	chapterId: string;
	contentType?: 'anime';
};

export function historyTitleHref(entry: Pick<HistoryLinkEntry, 'sourceId' | 'mangaId' | 'contentType'>): string {
	const base = entry.contentType === 'anime' ? '/anime/series' : '/series';
	const id = entry.mangaId.startsWith('/') ? entry.mangaId : `/${entry.mangaId}`;
	return `${base}/${encodeURIComponent(entry.sourceId)}${id}`;
}

export function historyEntryHref(entry: HistoryLinkEntry): string {
	if (entry.contentType === 'anime') {
		return `${historyTitleHref(entry)}?episode=${encodeURIComponent(entry.chapterId)}`;
	}
	return chapterHref(entry.sourceId, entry.chapterId);
}
