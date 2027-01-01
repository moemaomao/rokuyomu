import type { IAnimeSource } from '../types-anime';
import { SamehadakuSource } from '../impl/anime/Samehadaku';
import { AnisailSource } from '../impl/anime/Anisail';
import { NekoPoiSource } from '../impl/anime/NekoPoi';
import { HanimeSource } from '../impl/anime/Hanime';
import { KuramanimeSource } from '../impl/anime/Kuramanime';
import { HentaiTvSource } from '../impl/anime/HentaiTv';
import { NontonAnimeIDSource } from '../impl/anime/NontonAnimeID';
import { OtakudesuSource } from '../impl/anime/Otakudesu';
import { OploverzSource } from '../impl/anime/Oploverz';
import { SakunimeSource } from '../impl/anime/Sakunime';
import { NimegamiSource } from '../impl/anime/Nimegami';
import { AnichinSource } from '../impl/anime/Anichin';
import { AnimekuSource } from '../impl/anime/Animeku';
import { YlnimeSource } from '../impl/anime/Ylnime';
import { AniwatchTVSource } from '../impl/anime/AniwatchTV';
import { AniwatchCoAtSource } from '../impl/anime/AniwatchCoAt';
import { HiAnimesSource } from '../impl/anime/HiAnimes';
import { AniwaveSource } from '../impl/anime/Aniwave';
import { AniwaveCxSource } from '../impl/anime/AniwaveCx';
import { AnimegoSource } from '../impl/anime/Animego';
import { AnichinmyidSource } from '../impl/anime/Anichinmyid';
import { HentaiHavenSource } from '../impl/anime/HentaiHaven';
import { AnoboySource } from '../impl/anime/Anoboy';
import { AnimeindoSource } from '../impl/anime/Animeindo';
import { GogoanimeSource } from '../impl/anime/Gogoanime';
import { GogoanimesSource } from '../impl/anime/Gogoanimes';
import { AnikotoSource } from '../impl/anime/Anikoto';
import { ReanimeSource } from '../impl/anime/Reanime';
import { AnichiSource } from '../impl/anime/Anichi';
import { AnikuraSource } from '../impl/anime/Anikura';
import { GotakuSource } from '../impl/anime/Gotaku';
import { KaaSource } from '../impl/anime/Kaa';
import { MuchohentaiSource } from '../impl/anime/Muchohentai';
import { HentaiMamaSource } from '../impl/anime/HentaiMama';
import { HentaiSmileSource } from '../impl/anime/HentaiSmile';
import { OhentaiSource } from '../impl/anime/Ohentai';
import { HentaiWorldSource } from '../impl/anime/HentaiWorld';
import { HentaiPlaySource } from '../impl/anime/HentaiPlay';
import { AnimeSexSource } from '../impl/anime/AnimeSex';
import { AnimePaheSource } from '../impl/anime/AnimePahe';
import { KissAnimeSource } from '../impl/anime/KissAnime';
import { HentaiCopSource } from '../impl/anime/HentaiCop';
import { HanimuSource } from '../impl/anime/Hanimu';
import { AnimeHeavenSource } from '../impl/anime/AnimeHeaven';
import { MovieffmanimeSource } from '../impl/anime/Movieffmanime';
import { ReynimeSource } from '../impl/anime/Reynime';
import { DonghuaStreamSource } from '../impl/anime/DonghuaStream';

const animeSources: Record<string, IAnimeSource> = {
	donghuastream: new DonghuaStreamSource(),
	reynime: new ReynimeSource(),
	movieffmanime: new MovieffmanimeSource(),
	animeheaven: new AnimeHeavenSource(),
	hanimu: new HanimuSource(),
	animesex: new AnimeSexSource(),
	animepahe: new AnimePaheSource(),
	kissanime: new KissAnimeSource(),
	hentaicop: new HentaiCopSource(),
	hentaiplay: new HentaiPlaySource(),
	hentaiworld: new HentaiWorldSource(),
	ohentai: new OhentaiSource(),
	hentaismile: new HentaiSmileSource(),
	hentaimama: new HentaiMamaSource(),
	gogoanimes: new GogoanimesSource(),
	gogoanime: new GogoanimeSource(),
	anikoto: new AnikotoSource(),
	anikura: new AnikuraSource(),
	anichi: new AnichiSource(),
	reanime: new ReanimeSource(),
	animeindo: new AnimeindoSource(),
	gotaku: new GotakuSource(),
	kaa: new KaaSource(),
	anoboy: new AnoboySource(),
	muchohentai: new MuchohentaiSource(),
	hentaihaven: new HentaiHavenSource(),
	anichinmyid: new AnichinmyidSource(),
	animego: new AnimegoSource(),
	aniwatchtv: new AniwatchTVSource(),
	aniwatchcoat: new AniwatchCoAtSource(),
	hianimes: new HiAnimesSource(),
	aniwave: new AniwaveSource(),
	aniwavecx: new AniwaveCxSource(),
	ylnime: new YlnimeSource(),
	animeku: new AnimekuSource(),
	anichin: new AnichinSource(),
	nimegami: new NimegamiSource(),
	sakunime: new SakunimeSource(),
	oploverz: new OploverzSource(),
	otakudesu: new OtakudesuSource(),
	nontonanimeid: new NontonAnimeIDSource(),
	hentaitv: new HentaiTvSource(),
	kuramanime: new KuramanimeSource(),
	hanime: new HanimeSource(),
	nekopoi: new NekoPoiSource(),
	anisail: new AnisailSource(),
	samehadaku: new SamehadakuSource()
};

export const ANIME_SOURCE_IDS = new Set(Object.keys(animeSources));

export function getAnimeSource(sourceId: string): IAnimeSource {
	const source = animeSources[sourceId.toLowerCase()];
	if (!source) {
		throw new Error(
			`Anime source "${sourceId}" not found. Available: ${Object.keys(animeSources).join(', ')}`
		);
	}
	return source;
}

export function hasAnimeSource(sourceId: string): boolean {
	return ANIME_SOURCE_IDS.has(sourceId.toLowerCase());
}

export function getAllAnimeSources(): IAnimeSource[] {
	return Object.values(animeSources);
}

export function getAnimeSourceList(): Array<{ id: string; name: string; meta?: import('../types-anime').SourceMeta }> {
	return getAllAnimeSources().map(({ id, name, meta }) => ({ id, name, meta }));
}