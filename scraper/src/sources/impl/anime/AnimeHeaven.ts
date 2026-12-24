/**
 * AnimeHeaven (animeheaven.me) — Subbed anime
 *
 * Latest  : GET /  (schedule chart) or /new.php
 * Search  : GET /search.php?s={q}
 * Detail  : GET /anime.php?{code}
 * Episodes: on detail page — <a onclick="gatea('{hash}')"> … Episode N
 * Stream  : set Cookie key={hash} then GET /gate.php
 *           → <video><source src="https://co.animeheaven.me/video.mp4?{hash}&{token}">
 *
 * ID format:
 *   series  : {code}              e.g. 0pqfl
 *   episode : {code}/ep-{n}       e.g. 0pqfl/ep-12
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

export class AnimeHeavenSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'gb', lang: 'EN', isR18: false };
	id = 'animeheaven';
	name = 'AnimeHeaven';
	baseUrl = 'https://animeheaven.me';

	private epHashCache = new Map<string, Map<number, string>>();

	constructor() {
		super();
		this.headers = {
			...this.headers,
			'User-Agent':
				'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
			Accept: 'text/html,application/xhtml+xml,*/*',
			'Accept-Language': 'en-US,en;q=0.9',
			Referer: 'https://animeheaven.me/'
		};
	}

	private abs(url: string): string {
		if (!url) return '';
		if (url.startsWith('http')) return url;
		if (url.startsWith('//')) return `https:${url}`;
		return `${this.baseUrl}/${url.replace(/^\//, '')}`;
	}

	private cleanId(input: string): string {
		let s = String(input || '').trim();
		s = s.replace(/^https?:\/\/[^/]+/i, '');
		s = s.replace(/^\//, '').replace(/\/$/, '');
		s = s.replace(/^anime\.php\?/i, '');
		s = s.replace(/\/ep-\d+(?:\.\d+)?$/i, '');
		const m = s.match(/^([a-z0-9]{3,12})$/i);
		return m ? m[1] : s.split(/[/?#&]/)[0];
	}

	private episodeParts(episodeId: string): { code: string; ep: string } {
		const s = String(episodeId || '').replace(/^\//, '');
		const m = s.match(/^(.+?)\/ep-(\d+(?:\.\d+)?)$/i);
		if (m) return { code: this.cleanId(m[1]), ep: m[2] };
		const m2 = s.match(/ep-(\d+(?:\.\d+)?)/i);
		return { code: this.cleanId(s), ep: m2?.[1] || '' };
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private parseCards(html: string, limit = PER_PAGE): Anime[] {
		const $ = cheerio.load(html);
		const out: Anime[] = [];
		const seen = new Set<string>();

		$('a[href*="anime.php?"], .chart a, .chartimg a').each((_, el) => {
			if (out.length >= limit) return;
			const href = ($(el).attr('href') || '').trim();
			const m = href.match(/anime\.php\?([a-z0-9]+)/i);
			if (!m) return;
			const code = m[1];
			if (seen.has(code)) return;
			seen.add(code);

			const $row = $(el).closest('.chart, .chartinfo, .c, tr, .boxitem2');
			const title =
				$row.find('.charttitle, .infotitle, .linetitle').first().text().replace(/\s+/g, ' ').trim() ||
				$(el).find('.charttitle').text().replace(/\s+/g, ' ').trim() ||
				$codeTitleFallback(code);

			const img =
				$row.find('img.coverimg, img').first().attr('src') ||
				$(el).find('img').attr('src') ||
				'';

			let latest: number | undefined;
			const epTxt =
				$row.find('.chartep, .chartepm, .watch2').first().text().replace(/\s+/g, ' ').trim() ||
				'';
			const em = epTxt.match(/(\d+)/);
			if (em) {
				const n = parseInt(em[1], 10);
				if (n > 0 && n < 1900) latest = n;
			}

			out.push({
				id: code,
				title: title || code,
				cover: img ? this.abs(img) : '',
				sourceId: this.id,
				type: 'Anime',
				latestEpisode: latest
			});
		});

		if (out.length < 5) {
			$('a[href*="anime.php?"]').each((_, el) => {
				if (out.length >= limit) return;
				const href = ($(el).attr('href') || '').trim();
				const m = href.match(/anime\.php\?([a-z0-9]+)/i);
				if (!m) return;
				const code = m[1];
				if (seen.has(code)) return;
				seen.add(code);

				const $parent = $(el).parent();
				const title =
					$parent.find('.charttitle, .infotitle, .linetitle').text().replace(/\s+/g, ' ').trim() ||
					$(el).text().replace(/\s+/g, ' ').trim() ||
					code;
				const img =
					$parent.find('img').attr('src') ||
					$(el).find('img').attr('src') ||
					'';

				out.push({
					id: code,
					title: title || code,
					cover: img ? this.abs(img) : '',
					sourceId: this.id,
					type: 'Anime'
				});
			});
		}

		return out.slice(0, limit);
	}

	private parseEpisodeMap(html: string, code: string): Map<number, string> {
		const map = new Map<number, string>();
		const re =
			/gatea\(\s*["']([a-f0-9]{16,})["'][\s\S]{0,400}?class\s*=\s*['"][^'"]*watch2[^'"]*['"][^>]*>(\d+)/gi;
		let m: RegExpExecArray | null;
		while ((m = re.exec(html)) !== null) {
			const hash = m[1];
			const n = parseInt(m[2], 10);
			if (n > 0 && hash) map.set(n, hash);
		}

		if (map.size === 0) {
			const re2 =
				/id\s*=\s*["']([a-f0-9]{16,})["'][\s\S]{0,200}?gatea\(\s*["']\1["'][\s\S]{0,300}?watch2[^>]*>(\d+)/gi;
			while ((m = re2.exec(html)) !== null) {
				const n = parseInt(m[2], 10);
				if (n > 0) map.set(n, m[1]);
			}
		}
		this.epHashCache.set(code, map);
		return map;
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const path = p === 1 ? '/' : '/new.php';
		const html = await this.fetchHtml(`${this.baseUrl}${path}`);
		const all = this.parseCards(html, PER_PAGE * Math.max(1, p));
		if (p === 1) return all.slice(0, PER_PAGE);
		const start = (p - 1) * PER_PAGE;
		return all.slice(start, start + PER_PAGE);
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const html = await this.fetchHtml(
			`${this.baseUrl}/search.php?s=${encodeURIComponent(q)}`
		);
		const cards = this.parseCards(html, PER_PAGE * 2);
		const p = Math.max(1, Number(opts?.page) || 1);
		const start = (p - 1) * PER_PAGE;
		return cards.slice(start, start + PER_PAGE);
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const code = this.cleanId(animeId);
		const html = await this.fetchHtml(`${this.baseUrl}/anime.php?${code}`);
		const $ = cheerio.load(html);

		const title =
			$('.infotitle').first().text().replace(/\s+/g, ' ').trim() ||
			$('title').text().split('|')[0].replace(/Anime.*$/i, '').trim() ||
			code;

		const description = $('.infodes')
			.first()
			.text()
			.replace(/\s+/g, ' ')
			.trim();

		const cover =
			this.abs(
				$('.infoimg img, .coverimg, img.coverimg').first().attr('src') ||
					$('.infoimg img').attr('src') ||
					''
			) || this.abs($('img').first().attr('src') || '');

		const genres: string[] = [];
		$('a[href*="tags.php?tag="]').each((_, a) => {
			const g = $(a).text().replace(/\s+/g, ' ').trim();
			if (g && !genres.includes(g)) genres.push(g);
		});

		let totalEpisodes: string | undefined;
		const yearLine = $('.infoyear').text().replace(/\s+/g, ' ');
		const em = yearLine.match(/Episodes?:\s*(\d+)/i);
		if (em) totalEpisodes = em[1];

		const epMap = this.parseEpisodeMap(html, code);
		const episodes: AnimeEpisode[] = [];
		for (const [num, hash] of epMap) {
			episodes.push({
				id: `${code}/ep-${num}`,
				title: `Episode ${num}`,
				number: num
			});
			void hash;
		}
		episodes.sort((a, b) => b.number - a.number);

		if (!totalEpisodes && episodes.length) {
			totalEpisodes = String(Math.max(...episodes.map((e) => e.number)));
		}

		return {
			id: code,
			title,
			cover,
			sourceId: this.id,
			type: 'Anime',
			description: description || undefined,
			genres: genres.length ? genres : undefined,
			totalEpisodes,
			latestEpisode: episodes[0]?.number,
			episodes
		};
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const { code, ep } = this.episodeParts(episodeId);
		const epn = Math.floor(parseFloat(ep));
		if (!code || !Number.isFinite(epn) || epn <= 0) return [];

		let epMap = this.epHashCache.get(code);
		if (!epMap || !epMap.has(epn)) {
			const html = await this.fetchHtml(`${this.baseUrl}/anime.php?${code}`);
			epMap = this.parseEpisodeMap(html, code);
		}
		const hash = epMap.get(epn);
		if (!hash) return [];

		const gateUrl = `${this.baseUrl}/gate.php`;
		let gateHtml = '';
		try {
			const res = await fetch(gateUrl, {
				method: 'GET',
				headers: {
					...this.headers,
					Cookie: `key=${hash}`,
					Referer: `${this.baseUrl}/anime.php?${code}`
				}
			});
			gateHtml = await res.text();
		} catch {
			return [];
		}

		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const push = (label: string, url: string) => {
			const u = (url || '').trim();
			if (!u || !/^https?:\/\//i.test(u)) return;
			if (/&bot(?:&|$)/i.test(u) && streams.length > 0) return;
			if (seen.has(u)) return;
			seen.add(u);
			streams.push({
				label,
				url: u,
				type: this.detectStreamType(u),
				headers: {
					Referer: this.baseUrl + '/',
					'User-Agent': this.headers['User-Agent']
				}
			});
		};

		const $ = cheerio.load(gateHtml);
		$('video source[src], source[src]').each((_, el) => {
			const src = ($(el).attr('src') || '').trim();
			if (!src) return;
			if (/&error/i.test(src)) return;
			const host = src.includes('co.animeheaven')
				? 'CO'
				: src.includes('ct.animeheaven')
					? 'CT'
					: src.includes('ck.animeheaven')
						? 'CK'
						: 'CDN';
			push(`SUB · ${host}`, src);
		});

		if (!streams.length) {
			const re =
				/https:\/\/c[a-z]\.animeheaven\.me\/video\.mp4\?[a-f0-9]+&[a-f0-9]+/gi;
			let m: RegExpExecArray | null;
			while ((m = re.exec(gateHtml)) !== null) {
				if (/&error/i.test(m[0])) continue;
				push('SUB · MP4', m[0]);
			}
		}

		return streams;
	}
}

function $codeTitleFallback(code: string): string {
	return code;
}

export default AnimeHeavenSource;
