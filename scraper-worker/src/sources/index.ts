/**
 * Worker-local sources — HANYA source yang diblokir outbound IP Vercel.
 *
 * File ini DIGENERATE otomatis oleh scripts/sync-worker-sources.mjs
 * Jangan edit manual. Edit daftar ID di scripts/worker-sources.json lalu jalankan:
 *
 *   pnpm sync-worker-sources
 *
 * Lazy load: module adapter hanya di-import saat source tersebut benar-benar dipakai.
 * WORKER_NOVEL_SOURCE_IDS hanya subset novel dari allowlist Worker, untuk fallback jika scraper tidak tersedia.
 *
 * Alur:
 *   UI → CF Worker → (worker source?) → dynamic import + parse lokal (Cheerio)
 *                  → (else)           → fetch JSON ke scraper Vercel/Render
 */

import type { IMangaSource } from './types-manga';
import type { IAnimeSource } from './types-anime';

export const WORKER_SOURCE_IDS = new Set([
	'ainzscans',
	'akknovel',
	'areakomik',
	'asmhentai',
	'asmotoon',
	'athreascans',
	'bacakomik',
	'bacami',
	'botitranslation',
	'brightnovels',
	'crotpedia',
	'dobytranslations',
	'doujinku',
	'dragonholic',
	'drowsic',
	'easternwordsmith',
	'fenrirealm',
	'flamecomics',
	'foxaholic',
	'freewebnovel',
	'hentaicrot',
	'hentaipaw',
	'hentairead',
	'holodek',
	'ikiru',
	'kingcomix',
	'kiryuu',
	'klz9',
	'komikindo',
	'komikstation',
	'lhtranslation',
	'literaturecity',
	'lovelyblossoms',
	'lumos',
	'luvyaa',
	'manhuarmtl',
	'manhwadesu',
	'manhwaindo',
	'meionovel',
	'ngomik',
	'nhvnovels',
	'noicetranslations',
	'nomadtranslations',
	'novelib',
	'novelshaven',
	'noveltoon',
	'onemanga',
	'pixhentai',
	'rawkuma',
	'sakuranovel',
	'sasangeyou',
	'setsuscans',
	'shanghaifantasy',
	'siikomik',
	'silentquill',
	'simplyhentai',
	'skydemonorder',
	'softkomik',
	'storyseedling',
	'tangerinearchive',
	'tinytranslation',
	'toasteful',
	'voratoon',
	'weebcentral',
	'yumeneijiworks',
	'zkytl'
]);

export const WORKER_NOVEL_SOURCE_IDS = new Set([
	'akknovel',
	'botitranslation',
	'brightnovels',
	'dobytranslations',
	'dragonholic',
	'drowsic',
	'easternwordsmith',
	'fenrirealm',
	'foxaholic',
	'freewebnovel',
	'literaturecity',
	'lovelyblossoms',
	'meionovel',
	'nhvnovels',
	'noicetranslations',
	'nomadtranslations',
	'novelib',
	'novelshaven',
	'noveltoon',
	'sakuranovel',
	'shanghaifantasy',
	'skydemonorder',
	'storyseedling',
	'tangerinearchive',
	'tinytranslation',
	'toasteful',
	'yumeneijiworks',
	'zkytl'
]);

export const WORKER_ANIME_SOURCE_IDS = new Set([
	'anichin',
	'anichinmyid',
	'anikura',
	'animeindo',
	'anisail',
	'aniwatchcoat',
	'donghuastream',
	'hanime',
	'hanimu',
	'hentaihaven',
	'kaa',
	'kuramanime',
	'movieffmanime',
	'muchohentai',
	'nekopoi',
	'ohentai',
	'otakudesu',
	'reynime',
	'samehadaku'
]);

const instanceCache = new Map<string, IMangaSource>();

const loaders: Record<string, () => Promise<IMangaSource>> = {
	ainzscans: async () => new (await import('./impl/manga/AinzScans')).AinzScansSource(),
	akknovel: async () => new (await import('./impl/novel/AkkNovel')).AkkNovelSource(),
	areakomik: async () => new (await import('./impl/manga/Areakomik')).AreakomikSource(),
	asmhentai: async () => new (await import('./impl/manga/AsmHentai')).AsmHentaiSource(),
	asmotoon: async () => new (await import('./impl/manga/AsmoToon')).AsmoToonSource(),
	athreascans: async () => new (await import('./impl/manga/AthreaScans')).AthreaScansSource(),
	bacakomik: async () => new (await import('./impl/manga/Bacakomik')).BacaKomikSource(),
	bacami: async () => new (await import('./impl/manga/Bacami')).BacamiSource(),
	botitranslation: async () => new (await import('./impl/novel/BotiTranslation')).BotiTranslationSource(),
	brightnovels: async () => new (await import('./impl/novel/BrightNovels')).BrightNovelsSource(),
	crotpedia: async () => new (await import('./impl/manga/Crotpedia')).CrotpediaSource(),
	dobytranslations: async () => new (await import('./impl/novel/DobyTranslations')).DobyTranslationsSource(),
	doujinku: async () => new (await import('./impl/manga/Doujinku')).DoujinkuSource(),
	dragonholic: async () => new (await import('./impl/novel/Dragonholic')).DragonholicSource(),
	drowsic: async () => new (await import('./impl/novel/Drowsic')).DrowsicSource(),
	easternwordsmith: async () => new (await import('./impl/novel/EasternWordsmith')).EasternWordsmithSource(),
	fenrirealm: async () => new (await import('./impl/novel/FenrirRealm')).FenrirRealmSource(),
	flamecomics: async () => new (await import('./impl/manga/FlameComics')).FlameComicsSource(),
	foxaholic: async () => new (await import('./impl/novel/Foxaholic')).FoxaholicSource(),
	freewebnovel: async () => new (await import('./impl/novel/FreeWebNovel')).FreeWebNovelSource(),
	hentaicrot: async () => new (await import('./impl/manga/Hentaicrot')).HentaicrotSource(),
	hentaipaw: async () => new (await import('./impl/manga/HentaiPaw')).HentaiPawSource(),
	hentairead: async () => new (await import('./impl/manga/Hentairead')).HentaireadSource(),
	holodek: async () => new (await import('./impl/manga/Holodek')).HolodekSource(),
	ikiru: async () => new (await import('./impl/manga/Ikiru')).IkiruSource(),
	kingcomix: async () => new (await import('./impl/manga/Kingkomix')).KingcomixSource(),
	kiryuu: async () => new (await import('./impl/manga/Kiryuu')).KiryuuSource(),
	klz9: async () => new (await import('./impl/manga/Klz9')).Klz9Source(),
	komikindo: async () => new (await import('./impl/manga/Komikindo')).KomikindoSource(),
	komikstation: async () => new (await import('./impl/manga/KomikStation')).KomikStationSource(),
	lhtranslation: async () => new (await import('./impl/manga/LHTranslation')).LHTranslationSource(),
	literaturecity: async () => new (await import('./impl/novel/LiteratureCity')).LiteratureCitySource(),
	lovelyblossoms: async () => new (await import('./impl/novel/LovelyBlossoms')).LovelyBlossomsSource(),
	lumos: async () => new (await import('./impl/manga/Lumos')).LumosSource(),
	luvyaa: async () => new (await import('./impl/manga/Luvyaa')).LuvyaaSource(),
	manhuarmtl: async () => new (await import('./impl/manga/Manhuarmtl')).ManhuarmtlSource(),
	manhwadesu: async () => new (await import('./impl/manga/ManhwaDesu')).ManhwaDesuSource(),
	manhwaindo: async () => new (await import('./impl/manga/ManhwaIndo')).ManhwaIndoSource(),
	meionovel: async () => new (await import('./impl/novel/Meionovel')).MeionovelSource(),
	ngomik: async () => new (await import('./impl/manga/Ngomik')).NgomikSource(),
	nhvnovels: async () => new (await import('./impl/novel/NhvNovels')).NhvNovelsSource(),
	noicetranslations: async () => new (await import('./impl/novel/NoiceTranslations')).NoiceTranslationsSource(),
	nomadtranslations: async () => new (await import('./impl/novel/NomadTranslations')).NomadTranslationsSource(),
	novelib: async () => new (await import('./impl/novel/Novelib')).NovelibSource(),
	novelshaven: async () => new (await import('./impl/novel/NovelsHaven')).NovelsHavenSource(),
	noveltoon: async () => new (await import('./impl/novel/Noveltoon')).Noveltoon(),
	onemanga: async () => new (await import('./impl/manga/OneManga')).OneMangaSource(),
	pixhentai: async () => new (await import('./impl/manga/PixHentai')).PixHentaiSource(),
	rawkuma: async () => new (await import('./impl/manga/Rawkuma')).RawkumaSource(),
	sakuranovel: async () => new (await import('./impl/novel/Sakuranovel')).SakuranovelSource(),
	sasangeyou: async () => new (await import('./impl/manga/Sasangeyou')).SasangeyouSource(),
	setsuscans: async () => new (await import('./impl/manga/SetsuScans')).SetsuScansSource(),
	shanghaifantasy: async () => new (await import('./impl/novel/ShanghaiFantasy')).ShanghaiFantasySource(),
	siikomik: async () => new (await import('./impl/manga/Siikomik')).SiikomikSource(),
	silentquill: async () => new (await import('./impl/manga/SilentQuill')).SilentQuillSource(),
	simplyhentai: async () => new (await import('./impl/manga/Simplyhentai')).SimplyHentaiSource(),
	skydemonorder: async () => new (await import('./impl/novel/SkyDemonOrder')).SkyDemonOrderSource(),
	softkomik: async () => new (await import('./impl/manga/Softkomik')).SoftkomikSource(),
	storyseedling: async () => new (await import('./impl/novel/StorySeedling')).StorySeedlingSource(),
	tangerinearchive: async () => new (await import('./impl/novel/TangerineArchive')).TangerineArchiveSource(),
	tinytranslation: async () => new (await import('./impl/novel/TinyTranslation')).TinyTranslationSource(),
	toasteful: async () => new (await import('./impl/novel/Toasteful')).ToastefulSource(),
	voratoon: async () => new (await import('./impl/manga/Voratoon')).VoratoonSource(),
	weebcentral: async () => new (await import('./impl/manga/WeebCentral')).WeebCentralSource(),
	yumeneijiworks: async () => new (await import('./impl/novel/YumeNeijiWorks')).YumeNeijiWorksSource(),
	zkytl: async () => new (await import('./impl/novel/ZkyTL')).ZkyTLSource(),
};

const animeInstanceCache = new Map<string, IAnimeSource>();

const animeLoaders: Record<string, () => Promise<IAnimeSource>> = {
	anichin: async () => new (await import('./impl/anime/Anichin')).AnichinSource(),
	anichinmyid: async () => new (await import('./impl/anime/Anichinmyid')).AnichinmyidSource(),
	anikura: async () => new (await import('./impl/anime/Anikura')).AnikuraSource(),
	animeindo: async () => new (await import('./impl/anime/Animeindo')).AnimeindoSource(),
	anisail: async () => new (await import('./impl/anime/Anisail')).AnisailSource(),
	aniwatchcoat: async () => new (await import('./impl/anime/AniwatchCoAt')).AniwatchCoAtSource(),
	donghuastream: async () => new (await import('./impl/anime/DonghuaStream')).DonghuaStreamSource(),
	hanime: async () => new (await import('./impl/anime/Hanime')).HanimeSource(),
	hanimu: async () => new (await import('./impl/anime/Hanimu')).HanimuSource(),
	hentaihaven: async () => new (await import('./impl/anime/HentaiHaven')).HentaiHavenSource(),
	kaa: async () => new (await import('./impl/anime/Kaa')).KaaSource(),
	kuramanime: async () => new (await import('./impl/anime/Kuramanime')).KuramanimeSource(),
	movieffmanime: async () => new (await import('./impl/anime/Movieffmanime')).MovieffmanimeSource(),
	muchohentai: async () => new (await import('./impl/anime/Muchohentai')).MuchohentaiSource(),
	nekopoi: async () => new (await import('./impl/anime/NekoPoi')).NekoPoiSource(),
	ohentai: async () => new (await import('./impl/anime/Ohentai')).OhentaiSource(),
	otakudesu: async () => new (await import('./impl/anime/Otakudesu')).OtakudesuSource(),
	reynime: async () => new (await import('./impl/anime/Reynime')).ReynimeSource(),
	samehadaku: async () => new (await import('./impl/anime/Samehadaku')).SamehadakuSource(),
};

export function isWorkerSource(sourceId: string): boolean {
	return WORKER_SOURCE_IDS.has(sourceId);
}

export function isWorkerAnimeSource(sourceId: string): boolean {
	return WORKER_ANIME_SOURCE_IDS.has(sourceId);
}

export async function getWorkerSource(sourceId: string): Promise<IMangaSource> {
	const cached = instanceCache.get(sourceId);
	if (cached) return cached;

	const loader = loaders[sourceId];
	if (!loader) {
		throw new Error(`Worker source "${sourceId}" not registered`);

	}

	const src = await loader();
	instanceCache.set(sourceId, src);
	return src;
}

export async function getWorkerAnimeSource(sourceId: string): Promise<IAnimeSource> {
	const cached = animeInstanceCache.get(sourceId);
	if (cached) return cached;

	const loader = animeLoaders[sourceId];
	if (!loader) {
		throw new Error(`Worker anime source "${sourceId}" not registered`);
	}

	const source = await loader();
	animeInstanceCache.set(sourceId, source);
	return source;
}

export async function getSource(sourceId: string): Promise<IMangaSource> {
	return getWorkerSource(sourceId);
}

export async function getSourceList(): Promise<Array<{ id: string; name: string; meta?: unknown }>> {
	const ids = [...WORKER_SOURCE_IDS].filter((id) => !WORKER_NOVEL_SOURCE_IDS.has(id));
	return Promise.all(ids.map(async (id) => {
		const source = await getWorkerSource(id);
		return { id: source.id, name: source.name, meta: source.meta };
	}));
}

export async function getNovelSourceList(): Promise<Array<{ id: string; name: string; meta?: unknown }>> {
	return Promise.all([...WORKER_NOVEL_SOURCE_IDS].map(async (id) => {
		const source = await getWorkerSource(id);
		return { id: source.id, name: source.name, meta: source.meta };
	}));
}

export async function getAnimeSource(sourceId: string): Promise<IAnimeSource> {
	return getWorkerAnimeSource(sourceId);
}

export function hasAnimeSource(sourceId: string): boolean {
	return WORKER_ANIME_SOURCE_IDS.has(sourceId.toLowerCase());
}

export async function getAnimeSourceList(): Promise<Array<{ id: string; name: string; meta?: unknown }>> {
	return Promise.all([...WORKER_ANIME_SOURCE_IDS].map(async (id) => {
		const source = await getWorkerAnimeSource(id);
		return { id: source.id, name: source.name, meta: source.meta };
	}));
}
