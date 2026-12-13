import type { IMangaSource } from '$lib/server/sources/types';
import type { IAnimeSource } from '$lib/server/sources/types-anime';

export const WORKER_SOURCE_IDS = new Set([
	'klz9',
	'rawkuma',
	'athreascans',
	'flamecomics',
	'hentairead',
	'kingcomix',
	'manhuarmtl',
	'simplyhentai',
	'weebcentral',
	'ainzscans',
	'bacakomik',
	'crotpedia',
	'doujinku',
	'holodek',
	'ikiru',
	'voratoon',
	'onemanga',
	'kiryuu',
	'komikindo',
	'komikstation',
	'lumos',
	'luvyaa',
	'manhwadesu',
	'manhwaindo',
	'ngomik',
	'pixhentai',
	'sasangeyou',
	'siikomik',
	'sakuranovel',
	'silentquill',
	'setsuscans',
	'meionovel',
	'noveltoon',
	'lovelyblossoms',
	'botitranslation',
	'shanghaifantasy',
	'yumeneijiworks',
	'brightnovels',
	'tinytranslation',
	'dragonholic',
	'skydemonorder',
	'storyseedling',
	'novelshaven',
	'fenrirealm',
	'softkomik',
	'areakomik',
	'foxaholic',
	'dobytranslations',
	'nomadtranslations',
	'drowsic',
	'toasteful',
	'novelib',
	'akknovel',
	'nhvnovels',
	'zkytl',
	'bacami',
	'freewebnovel',
	'asmotoon',
	'lhtranslation',
	'hentaicrot',
	'hentaipaw',
	'tangerinearchive',
	'noicetranslations',
	'easternwordsmith',
	'literaturecity',
	'asmhentai'
]);

export const WORKER_ANIME_SOURCE_IDS = new Set([
	'anisail',
	'kuramanime',
	'otakudesu',
	'anichin',
	'hanime',
	'nekopoi',
	'aniwaves',
	'hentaihaven',
	'animeindo',
	'anikura',
	'muchohentai',
	'kaa',
	'ohentai',
	'hanimu',
	'samehadaku'
]);

export function isWorkerSource(sourceId: string): boolean {
	return WORKER_SOURCE_IDS.has(sourceId.toLowerCase());
}

export function isWorkerAnimeSource(sourceId: string): boolean {
	return WORKER_ANIME_SOURCE_IDS.has(sourceId.toLowerCase());
}

export async function resolveWorkerSource(sourceId: string): Promise<IMangaSource> {
	const registry = await import('../../../../scraper/src/sources/index');
	return registry.getSource(sourceId);
}

export async function resolveWorkerAnimeSource(sourceId: string): Promise<IAnimeSource> {
	const registry = await import('../../../../scraper/src/sources/anime/index');
	return registry.getAnimeSource(sourceId);
}
