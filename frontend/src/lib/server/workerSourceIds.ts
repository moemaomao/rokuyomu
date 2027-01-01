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
	'samehadaku'
]);

export const WORKER_MOVIE_SOURCE_IDS = new Set([
	'cineby',
	'cinebymovie',
	'movieffm',
	'rumahfilm'
]);

export function isWorkerSource(sourceId: string): boolean {
	return WORKER_SOURCE_IDS.has(sourceId.toLowerCase());
}

export function isWorkerAnimeSource(sourceId: string): boolean {
	return WORKER_ANIME_SOURCE_IDS.has(sourceId.toLowerCase());
}

export function isWorkerMovieSource(sourceId: string): boolean {
	return WORKER_MOVIE_SOURCE_IDS.has(sourceId.toLowerCase());
}
