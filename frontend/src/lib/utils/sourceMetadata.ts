export type SourceMeta = {
	flag:
		| 'jp'
		| 'gb'
		| 'id'
		| 'es'
		| 'cn'
		| 'ru'
		| 'un'
		| 'kr'
		| 'tw'
		| 'hk'
		| 'th'
		| 'vn'
		| 'ph'
		| 'my'
		| 'sg'
		| 'in'
		| 'fr'
		| 'de'
		| 'it'
		| 'pt'
		| 'br'
		| 'pl'
		| 'nl'
		| 'tr'
		| 'ua'
		| 'ar'
		| 'ir'
		| string;
	lang:
		| 'EN'
		| 'JP'
		| 'ID'
		| 'ES'
		| 'CN'
		| 'RU'
		| 'Multi'
		| 'KR'
		| 'TW'
		| 'HK'
		| 'TH'
		| 'VN'
		| 'PH'
		| 'MY'
		| 'SG'
		| 'IN'
		| 'FR'
		| 'DE'
		| 'IT'
		| 'PT'
		| 'BR'
		| 'PL'
		| 'NL'
		| 'TR'
		| 'UA'
		| 'AR'
		| 'IR'
		| 'Other'
		| string;
	isR18?: boolean;
	isError?: boolean;
	isGL?: boolean;
	isBL?: boolean;
};

export type SourceWithMeta = {
	id?: string;
	name?: string;
	meta?: SourceMeta;
};

export const DEFAULT_META: SourceMeta = {
	flag: 'un',
	lang: 'Other',
	isR18: false,
	isError: false,
	isGL: false,
	isBL: false
};

export const LANG_LABELS: Record<string, string> = {
	Multi: 'Multilingual',
	EN: 'English',
	JP: 'Japanese',
	ID: 'Indonesian',
	ES: 'Spanish',
	CN: 'Chinese',
	RU: 'Russian',
	KR: 'Korean',
	TW: 'Chinese (Traditional)',
	HK: 'Cantonese / HK',
	TH: 'Thai',
	VN: 'Vietnamese',
	PH: 'Filipino',
	MY: 'Malay',
	SG: 'Singapore',
	IN: 'Hindi / Indian',
	FR: 'French',
	DE: 'German',
	IT: 'Italian',
	PT: 'Portuguese',
	BR: 'Portuguese (Brazil)',
	PL: 'Polish',
	NL: 'Dutch',
	TR: 'Turkish',
	UA: 'Ukrainian',
	AR: 'Arabic',
	IR: 'Persian',
};

export const LANG_FILTER_SOURCES = [
	'hitomi',
	'nhentai',
	'imhentai',
	'ehentai',
	'hentaiera',
	'mangadex',
	'mangafire',
	'asmhentai',
	'muchohentai'
];

export function getSourceMeta(id: string | SourceWithMeta): SourceMeta {
	if (typeof id === 'string') return DEFAULT_META;
	return id.meta ? { ...DEFAULT_META, ...id.meta } : DEFAULT_META;
}

export function groupSourcesByLang<T extends SourceWithMeta & { id: string; name?: string }>(
	sources: T[]
): Record<string, T[]> {
	const groups: Record<string, T[]> = {};
	for (const src of sources) {
		const key = getSourceMeta(src).lang || 'Other';
		if (!groups[key]) groups[key] = [];
		groups[key].push(src);
	}

	for (const key of Object.keys(groups)) {
		groups[key].sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));
	}

	const order = ['Multi', 'JP', 'EN', 'ID', 'ES', 'CN', 'RU'];
	const sorted: Record<string, T[]> = {};
	for (const k of order) if (groups[k]) sorted[k] = groups[k];
	for (const k of Object.keys(groups).sort()) if (!sorted[k]) sorted[k] = groups[k];
	return sorted;
}

export function normalizeSourceId(id: string): string {
	return String(id || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function sourceHasError(
	id: string | SourceWithMeta,
	brokenIds?: Set<string> | Iterable<string> | null
): boolean {
	const meta = getSourceMeta(id);
	if (meta.isError) return true;
	if (!brokenIds) return false;
	const clean = normalizeSourceId(typeof id === 'string' ? id : id.id || '');
	if (brokenIds instanceof Set) return brokenIds.has(clean);
	for (const x of brokenIds) {
		if (normalizeSourceId(String(x)) === clean) return true;
	}
	return false;
}
