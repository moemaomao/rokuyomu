export type SourceMeta = {
	flag: string;
	lang: string;
	isR18: boolean;
	isError?: boolean;
	isGL?: boolean;
	isBL?: boolean;
};

const meta = (
	flag: string,
	lang: string,
	isR18 = false,
	extras: Partial<SourceMeta> = {}
): SourceMeta => ({ flag, lang, isR18, ...extras });

export const SOURCE_META: Record<string, SourceMeta> = {};

const add = (ids: string, value: SourceMeta) => {
	for (const id of ids.split(' ')) SOURCE_META[id] = value;
};

// Japanese / JP
add('dokiraw mangarawuk mangarw weloma mangamura rawuwu klmanga klz9 love4u rawkuma jmanga', meta('jp', 'JP'));

// Japanese R18 / JP
add('momonga hentaipaw soraraw mangarsw', meta('jp', 'JP', true));

// English / EN
add('animeheaven aniwave filmzie fawesome cineby flixhqz soaptoday ww8fmovies fmovie movies123play kissanime athreascans mangaread madarascans mangataro mangasushi mangakakalot gdscans ksgroupscans vortexscans silentquill weebcentral kaynscans asura manhuarmtl onemanga mangakatana mangabatscom mangabats asurascans flamecomics renascans sakuraze kappabeast krakenbites lazygirltranslations nobadnovel', meta('gb', 'EN'));
add('ravenscans demonicscans genztoons thunderscans setsuscans genesistudio noveostories zirusmusings orionscans rokaricomics noveltoon lovelyblossoms botitranslation goldennovel shanghaifantasy yumeneijiworks brightnovels storyseedling novelshaven nulltranslation novelspyramid marinetl saihiroto mboognovel azurechronicles ossantl fenrirealm violetmanga starlittales rubynovels novelib duskblossoms milousarchive curspe foxaholic redpandatranslations skynovelvault mochistar dobytranslations raysvault harishtranslation nomadtranslations wetriedtls kaystls stabbingwithasyringe zeustranslations drowsic dasuitl melreads mainichitl toasteful hostednovel sekaitranslations bcatranslation tigertranslations akknovel zkytl noicetranslations primodialtranslation crimsonscrolls novelsocean easternwordsmith razure readgon littlepandatranslations etherreads kjnovels comix qimanga manta freewebnovel luacomic literaturecity nightjarreads mznovels asmotoon artlapsa hivetoons lhtranslation valirscans ezmanga drakecomic aniwatchcoat aniwatchtv hianimes animego gogoanime animepahe gogoanimes anikoto reanime anichi anikura gotaku kaa', meta('gb', 'EN'));

// English R18 / EN
add('hanimu doujins hentaifox hentailoop pornhwa lunatoons kingcomix hentai2read pornhwa18 hentairead simplyhentai omegascans kitsunedawn tinytranslation skydemonorder cherrymist karistudio wordexcerpt nhvnovels machineslicedbread hentaimama hentaismile ohentai hentaiworld hentaiplay animesex mythoriatales knoxt tangerinearchive flyonthewalls opheliascans xianhuatales erisscans hanime hentaitv hentaihaven bailiantales secondlifetranslations', meta('gb', 'EN', true));
add('cucumbermanga transweaver dragonholic puffberry', meta('gb', 'EN', true, { isBL: true }));
add('flenser', meta('gb', 'EN', true, { isGL: true }));

// Indonesian / ID
add('tokusatsuindo rumahfilm film21 ngefilm21 kawanfilm21 rebahin filmkeren21 idlix21 moviemania21 pusatmovie21 pusatfilm21 dunia21 dutamovie21 sarangfilm rebahinlk21 rebahintv oppadrama zonafilm lk21 nontongo komiku anisail samehadaku voratoon softkomik komikindo mangaindo mgkomik kiryuu komikstation shinigami ainzscans bacami comicaso holodek ikiru isekaikomik maid lumos lunarx manhwaindo manhwadesu natsu ngomik noromax ryukomik siikomik westmanga soulscans kuramanime otakudesu oploverz sakunime nontonanimeid nimegami anichin anichinmyid animeku ylnime anoboy animeindo sakuranovel meionovel bacalightnovel', meta('id', 'ID'));

// Indonesian R18 / ID
add('hentaicop doujindesu crotpedia bacakomik pixhentai luvyaa dojing doujinku mangakuri mangasusu sasangeyou sektedoujin kumopoi areakomik hentaicrot nekopoi', meta('id', 'ID', true));

// Spanish / ES
add('zonatmo lectortmo', meta('es', 'ES'));

// Chinese / CN
add('mangacopy jmcomic manhuagui', meta('cn', 'CN'));

// Russian / RU
add('okru', meta('ru', 'RU'));

// Multilingual / Multi
add('mangadex mangafire', meta('un', 'Multi'));

// Multilingual R18 / Multi
add('hitomi asmhentai hitomila imhentai hentaiera nhentai nhentainet muchohentai ehentai', meta('un', 'Multi', true));

export const DEFAULT_META: SourceMeta = {
	flag: 'un',
	lang: 'Other',
	isR18: false,
	isError: false,
	isGL: false,
	isBL: false
};

export const LANG_LABELS: Record<string, string> = {
	EN: 'English',
	JP: 'Japanese',
	ID: 'Indonesian',
	ES: 'Spanish',
	CN: 'Chinese',
	RU: 'Russian',
	Multi: 'Multilingual'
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

export function getSourceMeta(id: string): SourceMeta {
	if (!id) return DEFAULT_META;
	const clean = id.toLowerCase().replace(/[^a-z0-9]/g, '');
	if (SOURCE_META[clean]) return SOURCE_META[clean];
	const key = Object.keys(SOURCE_META).find((k) => clean.includes(k));
	return key ? SOURCE_META[key] : DEFAULT_META;
}

export function groupSourcesByLang<T extends { id: string; name?: string }>(sources: T[]): Record<string, T[]> {
	const groups: Record<string, T[]> = {};
	for (const src of sources) {
		const key = getSourceMeta(src.id).lang || 'Other';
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
	id: string,
	brokenIds?: Set<string> | Iterable<string> | null
): boolean {
	const meta = getSourceMeta(id);
	if (meta.isError) return true;
	if (!brokenIds) return false;
	const clean = normalizeSourceId(id);
	if (brokenIds instanceof Set) return brokenIds.has(clean);
	for (const x of brokenIds) {
		if (normalizeSourceId(String(x)) === clean) return true;
	}
	return false;
}
