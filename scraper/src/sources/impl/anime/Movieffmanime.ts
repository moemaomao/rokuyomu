/**
 * Movieffm / mvffm.net — Traditional Chinese streaming (DooPlay + Vue player)
 *
 * Latest  : /tvtype/anime/  &  /tvtype/anime/page/{n}/
 * Search  : /xssearch?q={q}&f=_all
 * Detail  : /drama/{id}/
 * Episodes + Streams from Vue data on detail page:
 *   videourls: [[{name:"01",url:"base64-m3u8"}, ...], ...]
 *
 * ID: series={id}  episode={id}/ep-{n}
 * CF: BaseAnimeSource.fetchHtml -> fetchWithCf
 */

import * as cheerio from 'cheerio';
import { BaseAnimeSource } from '../../BaseAnimeSource';
import type {
	Anime,
	AnimeDetails,
	AnimeEpisode,
	AnimeStreamSource,
	AnimeStreamType,
	IAnimeSource
} from '../../types-anime';

const PER_PAGE = 24;

interface VueEpisode {
	name: string;
	url: string;
}

type VueSourceList = VueEpisode[];

export class MovieffmanimeSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'cn', lang: 'ZH', isR18: false };
	id = 'movieffmanime';
	name = 'Movieffmanime';
	baseUrl = 'https://www.mvffm.net';

	constructor() {
		super();
		this.headers = {
			...this.headers,
			'User-Agent':
				'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
			Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
			'Accept-Language': 'zh-TW,zh;q=0.9,zh-CN;q=0.8,en;q=0.7',
			Referer: 'https://www.mvffm.net/'
		};
	}

	private abs(url: string): string {
		if (!url) return '';
		if (url.startsWith('http')) return url;
		if (url.startsWith('//')) return `https:${url}`;
		return `${this.baseUrl}${url.startsWith('/') ? '' : '/'}${url}`;
	}

	private cleanId(input: string): string {
		let s = String(input || '').trim();
		s = s.replace(/^https?:\/\/[^/]+/i, '');
		s = s.replace(/^\//, '').replace(/\/$/, '');
		s = s.replace(/^drama\//i, '');
		s = s.replace(/^movies\//i, '');
		s = s.replace(/\/ep-\d+(?:\.\d+)?$/i, '');
		return s;
	}

	private episodeParts(episodeId: string): { id: string; ep: string } {
		const s = String(episodeId || '').replace(/^\//, '');
		const m = s.match(/^(.+?)\/ep-(\d+(?:\.\d+)?)$/i);
		if (m) return { id: this.cleanId(m[1]), ep: m[2] };
		const m2 = s.match(/ep-(\d+(?:\.\d+)?)/i);
		return { id: this.cleanId(s), ep: m2?.[1] || '1' };
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls') || u.includes('playlist')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private imgSrc($el: cheerio.Cheerio<any>): string {
		const img = $el.find('img').first().length ? $el.find('img').first() : $el;
		const src =
			img.attr('data-src') ||
			img.attr('data-lazy-src') ||
			img.attr('data-original') ||
			img.attr('src') ||
			'';
		if (!src || src.startsWith('data:')) return '';
		return this.abs(src);
	}

	private parseLatestBadge(text: string): number | undefined {
		const t = (text || '').replace(/\s+/g, ' ').trim();
		const m =
			t.match(/(?:更新至|更新第|第)\s*0*(\d+(?:\.\d+)?)\s*集/i) ||
			t.match(/全\s*0*(\d+(?:\.\d+)?)\s*集/i) ||
			t.match(/(?:ep(?:isode)?[.\s#-]*|e)\s*(\d+(?:\.\d+)?)/i);
		if (!m) return undefined;
		const n = parseFloat(m[1]);
		if (!Number.isFinite(n) || n <= 0 || n > 2000) return undefined;
		return n;
	}

	private b64Url(raw: string): string {
		try {
			const s = String(raw || '').trim();
			if (!s) return '';
			if (/^https?:\/\//i.test(s)) return s;
			const decoded = Buffer.from(s, 'base64').toString('utf8').trim();
			if (/^https?:\/\//i.test(decoded)) return decoded;
			return '';
		} catch {
			return '';
		}
	}

	private nameToEp(name: string): number | undefined {
		const t = String(name || '').trim();
		const m =
			t.match(/^0*(\d+(?:\.\d+)?)$/) ||
			t.match(/第\s*0*(\d+(?:\.\d+)?)\s*集/) ||
			t.match(/(?:ep|e)[.\s#-]*(\d+(?:\.\d+)?)/i);
		if (!m) return undefined;
		const n = parseFloat(m[1]);
		if (!Number.isFinite(n) || n <= 0 || n > 2000) return undefined;
		return n;
	}

	private parseVueVideourls(html: string): VueSourceList[] {
		const m = html.match(/videourls\s*:\s*(\[\[)/);
		if (!m || m.index == null) return [];

		const start = m.index + m[0].length - 2;
		let depth = 0;
		let end = -1;
		for (let i = start; i < html.length; i++) {
			const c = html[i];
			if (c === '[') depth++;
			else if (c === ']') {
				depth--;
				if (depth === 0) {
					end = i + 1;
					break;
				}
			}
		}
		if (end < 0) return [];

		try {
			const data = JSON.parse(html.slice(start, end));
			if (!Array.isArray(data)) return [];
			return data.filter((src) => Array.isArray(src)) as VueSourceList[];
		} catch {
			return [];
		}
	}

	private episodesFromVue(sources: VueSourceList[], seriesId: string): AnimeEpisode[] {
		if (!sources.length) return [];
		const best = sources.reduce((a, b) => (b.length > a.length ? b : a), sources[0]);
		const seen = new Set<number>();
		const episodes: AnimeEpisode[] = [];

		for (const item of best) {
			const n = this.nameToEp(item.name);
			if (n == null || seen.has(n)) continue;
			seen.add(n);
			episodes.push({
				id: `${seriesId}/ep-${n}`,
				title: `第${n}集`,
				number: n
			});
		}

		episodes.sort((a, b) => b.number - a.number);
		return episodes;
	}

	private streamsFromVue(sources: VueSourceList[], epn: number): AnimeStreamSource[] {
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		sources.forEach((src, si) => {
			for (const item of src) {
				const n = this.nameToEp(item.name);
				if (n == null || n !== epn) continue;
				const url = this.b64Url(item.url);
				if (!url || seen.has(url)) continue;
				seen.add(url);
				streams.push({
					label: `源${si + 1} · 第${n}集`,
					url,
					type: this.detectStreamType(url),
					headers: {
						Referer: this.baseUrl + '/',
						'User-Agent': this.headers['User-Agent']
					}
				});
			}
		});

		streams.sort((a, b) => {
			const score = (t: AnimeStreamType) => (t === 'hls' ? 0 : t === 'mp4' ? 1 : 2);
			return score(a.type) - score(b.type);
		});
		return streams;
	}

	private parseCards($: cheerio.CheerioAPI, limit = PER_PAGE): Anime[] {
		const out: Anime[] = [];
		const seen = new Set<string>();

		const tryCard = ($el: cheerio.Cheerio<any>) => {
			if (out.length >= limit) return;
			const $a = $el
				.find('a[href*="/drama/"], a[href*="/movies/"]')
				.first().length
				? $el.find('a[href*="/drama/"], a[href*="/movies/"]').first()
				: $el.find('a').first();
			const href = ($a.attr('href') || '').trim();
			if (!href) return;

			const idM = href.match(/\/(?:drama|movies)\/([^/?#]+)/i);
			if (!idM) return;
			const id = this.cleanId(idM[1]);
			if (!id || seen.has(id)) return;
			seen.add(id);

			const title =
				$el.find('h2, h3, h4, .title, .entry-title, .movie-title').first().text().replace(/\s+/g, ' ').trim() ||
				$a.attr('title') ||
				$a.text().replace(/\s+/g, ' ').trim() ||
				id;
			if (!title) return;

			const cover = this.imgSrc($el);
			const badgeText = $el
				.find('.status, .episode, .ep, .badge, .ribbon, .quality, .update, .pic-text')
				.first()
				.text();
			const latest =
				this.parseLatestBadge(badgeText) ?? this.parseLatestBadge($el.text().slice(0, 120));

			out.push({
				id,
				title,
				cover,
				sourceId: this.id,
				type: 'Anime',
				latestEpisode: latest
			});
		};

		const selectors = [
			'article',
			'.post',
			'.item',
			'.video-item',
			'.ml-item',
			'.movie-item',
			'.module-item',
			'li.video',
			'.row .col-md-2',
			'.row .col-sm-3'
		];

		for (const sel of selectors) {
			$(sel).each((_, el) => tryCard($(el)));
			if (out.length >= limit) break;
		}

		if (out.length < 6) {
			$('a[href*="/drama/"], a[href*="/movies/"]').each((_, el) => {
				if (out.length >= limit) return;
				const href = ($(el).attr('href') || '').trim();
				const idM = href.match(/\/(?:drama|movies)\/([^/?#]+)/i);
				if (!idM) return;
				const id = this.cleanId(idM[1]);
				if (!id || seen.has(id)) return;
				seen.add(id);
				const title =
					$(el).attr('title') || $(el).text().replace(/\s+/g, ' ').trim() || id;
				const cover = this.imgSrc($(el).closest('article, .item, .post, li, div'));
				out.push({ id, title, cover, sourceId: this.id, type: 'Anime' });
			});
		}

		return out.slice(0, limit);
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const paths =
			p <= 1
				? ['/tvtype/anime/', '/drama/?tvtype=anime&orderby=modified', '/home/']
				: [`/tvtype/anime/page/${p}/`, `/drama/?tvtype=anime&orderby=modified&paged=${p}`];

		for (const path of paths) {
			try {
				const html = await this.fetchHtml(
					path.startsWith('http') ? path : `${this.baseUrl}${path}`
				);
				const $ = cheerio.load(html);
				const cards = this.parseCards($, PER_PAGE);
				if (cards.length) return cards;
			} catch {
				/* try next */
			}
		}
		return [];
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const p = Math.max(1, Number(opts?.page) || 1);

		const paths = [
			`/xssearch?q=${encodeURIComponent(q)}&f=_all${p > 1 ? `&p=${p}` : ''}`,
			`/?s=${encodeURIComponent(q)}${p > 1 ? `&paged=${p}` : ''}`
		];

		for (const path of paths) {
			try {
				const html = await this.fetchHtml(`${this.baseUrl}${path}`);
				const $ = cheerio.load(html);
				const cards = this.parseCards($, PER_PAGE);
				if (cards.length) return cards;
			} catch {
				/* try next */
			}
		}
		return [];
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const id = this.cleanId(animeId);
		const candidates = [
			`${this.baseUrl}/drama/${id}/`,
			`${this.baseUrl}/movies/${id}/`,
			`${this.baseUrl}/drama/${encodeURIComponent(id)}/`
		];

		let html = '';
		for (const url of candidates) {
			try {
				html = await this.fetchHtml(url);
				if (
					html &&
					html.length > 2000 &&
					!/Attention Required|Just a moment|you have been blocked/i.test(html)
				) {
					break;
				}
				html = '';
			} catch {
				/* next */
			}
		}

		const $ = cheerio.load(html || '');

		const title =
			$('h1, .entry-title, .movie-title, .title-detail, .module-info-heading h1, .hl-dc-title')
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() ||
			$('title').text().split(/[-|–]/)[0].trim() ||
			id;

		const cover = this.imgSrc(
			$(
				'.poster img, .movie-poster img, .thumb img, .module-item-pic img, .hl-dc-pic img, img.wp-post-image'
			).first()
		);

		const description = (
			$(
				'.entry-content p, .movie-description, .description, .plot, #info, .synopsys, .wp-content p'
			)
				.first()
				.text() || ''
		)
			.replace(/\s+/g, ' ')
			.trim();

		let status: string | undefined;
		let released: string | undefined;
		let score: string | undefined;
		const genres: string[] = [];

		$('.module-info-item, .hl-datas, .info-item, .movie-meta, .meta, li, .custom_fields').each(
			(_, el) => {
				const t = $(el).text().replace(/\s+/g, ' ').trim();
				if (!status) {
					const sm = t.match(/狀態[：:]\s*([^\s/]+)/);
					if (sm) {
						status = sm[1];
						if (/完結|完结|已完結/i.test(status)) status = 'Completed';
						else if (/更新|連載|连载/i.test(status)) status = 'Ongoing';
					}
				}
				if (!released) {
					const ym = t.match(/(?:上映|年份|年代)[：:]\s*((?:19|20)\d{2})/);
					if (ym) released = ym[1];
				}
				if (!score) {
					const sc = t.match(/(?:評分|评分|IMDb)[：:\s]*(\d+(?:\.\d+)?)/i);
					if (sc) score = sc[1];
				}
			}
		);

		$('a[href*="/genre/"], a[href*="/genres/"], a[href*="genres="], a[href*="/tvtype/"]').each(
			(_, a) => {
				const g = $(a).text().replace(/\s+/g, ' ').trim();
				if (g && g.length < 20 && !genres.includes(g)) genres.push(g);
			}
		);

		const vueSources = this.parseVueVideourls(html || '');
		let episodes = this.episodesFromVue(vueSources, id);

		let totalEpisodes: string | undefined;
		if (!episodes.length) {
			const bodySlice = $('body').text().replace(/\s+/g, ' ').slice(0, 3000);
			const totalM =
				bodySlice.match(/全\s*(\d{1,3})\s*集/) ||
				bodySlice.match(/(?:更新至|更新第)\s*0*(\d{1,3})\s*集/);
			if (totalM) {
				const n = parseInt(totalM[1], 10);
				if (n > 0 && n <= 200) {
					totalEpisodes = String(n);
					for (let i = 1; i <= n; i++) {
						episodes.push({ id: `${id}/ep-${i}`, title: `第${i}集`, number: i });
					}
					episodes.sort((a, b) => b.number - a.number);
				}
			}
		}

		if (!episodes.length) {
			episodes = [{ id: `${id}/ep-1`, title: '第1集', number: 1 }];
		}

		const maxEp = Math.max(...episodes.map((e) => e.number));

		return {
			id,
			title,
			cover,
			sourceId: this.id,
			type: 'Anime',
			status,
			latestEpisode: episodes[0]?.number,
			description,
			genres,
			totalEpisodes: totalEpisodes || String(maxEp),
			released,
			score,
			episodes
		};
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const { id, ep } = this.episodeParts(episodeId);
		const epn = parseFloat(ep) || 1;

		const candidates = [`${this.baseUrl}/drama/${id}/`, `${this.baseUrl}/movies/${id}/`];

		for (const pageUrl of candidates) {
			try {
				const html = await this.fetchHtml(pageUrl);
				if (!html || html.length < 500) continue;
				if (/Attention Required|Just a moment|you have been blocked/i.test(html)) continue;

				const sources = this.parseVueVideourls(html);
				const streams = this.streamsFromVue(sources, epn);
				if (streams.length) return streams;
			} catch {
				/* next */
			}
		}

		return [];
	}
}

export default MovieffmanimeSource;
