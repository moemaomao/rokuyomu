/**
 * Animeindo (anime-indo.lol)
 *
 * Latest  : /  (section Update Terbaru / .menu .list-anime)  &  /page/{n}/
 * Search  : /search/{q}/   (form action /search.php?q= → redirect)
 * Detail  : /anime/{slug}/
 * Episode : /{slug}-episode-{n}/   (pathname only)
 * Streams : a.server[data-video] → iframe#tontonin (sama seperti web asli)
 *           + download links (Download GDrive / MP4 / dll)
 *
 * ID format:
 *   anime   : /anime/{slug}
 *   episode : /{slug}-episode-{n}   (pathname only)
 *
 * CF: BaseAnimeSource.fetchHtml → fetchWithCf (Byparr + cookie jar)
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

export class AnimeindoSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
	id = 'animeindo';
	name = 'Animeindo';
	baseUrl = 'https://anime-indo.lol';

	private readonly targetPerPage = 24;

	private absUrl(url: string): string {
		if (!url) return '';
		if (url.startsWith('http')) return url;
		if (url.startsWith('//')) return `https:${url}`;
		return `${this.baseUrl}${url.startsWith('/') ? '' : '/'}${url}`;
	}

	private cleanId(link: string): string {
		let id = (link || '').trim();
		if (id.startsWith('http')) {
			try {
				id = new URL(id).pathname;
			} catch {
				/* ignore */
			}
		}
		if (!id.startsWith('/')) id = `/${id}`;
		return id.replace(/\/+$/, '').split('?')[0] || '/';
	}

	private animeSeriesId(href: string): string {
		const path = this.cleanId(href);
		const m = path.match(/\/anime\/([^/]+)/i);
		if (m?.[1]) return `/anime/${decodeURIComponent(m[1])}`;

		const ep = path.match(/^\/(.+?)-episode-[\d.]+(?:-sub-indo)?$/i);
		if (ep?.[1]) return `/anime/${ep[1]}`;

		return path;
	}

	private slugFromAnimeId(animeId: string): string {
		const id = this.cleanId(animeId);
		const m = id.match(/\/anime\/([^/]+)/i);
		if (m?.[1]) return decodeURIComponent(m[1]);
		return id.replace(/^\//, '').replace(/-episode-\d+(?:\.\d+)?(?:-sub-indo)?$/i, '');
	}

	private imgSrc($el: cheerio.Cheerio<any>): string {
		return (
			$el.attr('data-original') ||
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('data-srcset')?.split(/\s/)[0] ||
			$el.attr('srcset')?.split(/\s/)[0] ||
			$el.attr('src') ||
			''
		).trim();
	}

	private parseEpisodeNumber(text: string, path = ''): number {
		const fromPath = String(path).match(/episode[_-]?(\d+(?:\.\d+)?)/i);
		if (fromPath) return parseFloat(fromPath[1]);
		const fromText = String(text).match(/(?:episode|ep)\s*[#:]?\s*(\d+(?:\.\d+)?)/i);
		if (fromText) return parseFloat(fromText[1]);
		const bare = String(text).match(/\b(\d+(?:\.\d+)?)\b/);
		return bare ? parseFloat(bare[1]) : 0;
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls') || u.includes('hls.php')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		if (/download/i.test(u) && !/embed/i.test(u)) return 'download';
		return 'embed';
	}

	private cleanTitle(t: string): string {
		return t
			.replace(/\s*Subtitle\s*Indonesia.*$/i, '')
			.replace(/\s*Sub\s*Indo.*$/i, '')
			.replace(/\s*Episode\s*\d+.*$/i, '')
			.replace(/\s+/g, ' ')
			.trim();
	}

	private parseCard($: cheerio.CheerioAPI, el: any): Anime | null {
		const $el = $(el);
		const $a =
			$el.is('a') && ($el.attr('href') || '')
				? $el
				: $el.find('a[href*="-episode-"], a[href*="/anime/"]').first().length
					? $el.find('a[href*="-episode-"], a[href*="/anime/"]').first()
					: $el.closest('a').length
						? $el.closest('a')
						: $el.find('a').first();

		const href = ($a.attr('href') || '').trim();
		if (!href || href === '#' || /^javascript:/i.test(href)) return null;

		const seriesId = this.animeSeriesId(href);
		if (!seriesId.includes('/anime/') && !/-episode-/i.test(href)) return null;

		const title = this.cleanTitle(
			$el.find('p, .title, h2, h3').first().text().trim() ||
				$a.attr('title') ||
				$el.find('img').attr('alt') ||
				$a.text().trim() ||
				''
		);
		if (!title || title.length < 2) return null;

		const cover = this.absUrl(this.imgSrc($el.find('img').first()));

		const epBadge =
			$el.find('span.eps, .eps, .ep, .episode, .badge').first().text().replace(/\s+/g, ' ').trim() ||
			'';
		const epFromHref = this.parseEpisodeNumber('', href);
		const epFromText = this.parseEpisodeNumber(epBadge || title, href);
		const latestEpisode = epFromText || epFromHref || (/\d/.test(epBadge) ? epBadge : undefined);

		return {
			id: seriesId,
			title,
			cover,
			sourceId: this.id,
			latestEpisode: latestEpisode || undefined
		};
	}

	private collectCards($: cheerio.CheerioAPI, limit = this.targetPerPage): Anime[] {
		const out: Anime[] = [];
		const seen = new Set<string>();

		const selectors = [
			'.menu a:has(.list-anime)',
			'.menu .list-anime',
			'a:has(.list-anime)',
			'.list-anime',
			'.menu a[href*="-episode-"]',
			'a[href*="-episode-"]'
		];

		for (const sel of selectors) {
			$(sel).each((_, el) => {
				if (out.length >= limit) return;
				const card = this.parseCard($, el);
				if (!card || seen.has(card.id)) return;
				seen.add(card.id);
				out.push(card);
			});
			if (out.length >= limit) break;
		}

		if (out.length < 8) {
			$('a[href*="/anime/"]').each((_, el) => {
				if (out.length >= limit) return;
				const card = this.parseCard($, el);
				if (!card || seen.has(card.id)) return;
				seen.add(card.id);
				out.push(card);
			});
		}

		return out.slice(0, limit);
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const path = p <= 1 ? '/' : `/page/${p}/`;

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		return this.collectCards($, this.targetPerPage);
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = (query || '').trim();
		if (!q) return [];

		const p = Math.max(1, Number(opts?.page) || 1);
		const slug = encodeURIComponent(q).replace(/%20/g, '+');

		const candidates =
			p <= 1
				? [`/search/${slug}/`, `/search.php?q=${encodeURIComponent(q)}`]
				: [
						`/search/${slug}/page/${p}/`,
						`/search/${slug}/?page=${p}`,
						`/page/${p}/?s=${encodeURIComponent(q)}`
					];

		let best: Anime[] = [];
		for (const path of candidates) {
			try {
				const html = await this.fetchHtml(path);
				const cards = this.collectCards(cheerio.load(html), this.targetPerPage);
				if (cards.length > best.length) best = cards;
				if (cards.length >= 8) break;
			} catch {
				/* next */
			}
		}
		return best;
	}

	private normalizeMetaKey(raw: string): string | null {
		const k = raw
			.toLowerCase()
			.replace(/[:\s]+$/g, '')
			.replace(/\s+/g, ' ')
			.trim();
		if (!k) return null;

		const map: Array<[RegExp, string]> = [
			[/^japanese$|^judul\s*jepang$|^japan$|^judul\s*asli$/, 'japanese'],
			[/^english$|^judul\s*inggris$/, 'english'],
			[/^synonyms?$|^judul\s*lain$|^alt(\s*title)?$|^alternative$/, 'synonyms'],
			[/^status$/, 'status'],
			[/^type$|^tipe$/, 'type'],
			[/^source$|^sumber$/, 'source'],
			[/^duration$|^durasi$/, 'duration'],
			[/^total\s*episodes?$|^episodes?$|^episode$/, 'total episodes'],
			[/^season$|^musim$/, 'season'],
			[/^studios?$/, 'studio'],
			[/^producers?$|^produser$/, 'producers'],
			[/^released?$|^rilis$|^aired$|^tayang$|^premiered$/, 'released'],
			[/^score$|^rating$|^skor$/, 'score']
		];
		for (const [re, key] of map) {
			if (re.test(k)) return key;
		}
		return null;
	}

	private extractMeta($: cheerio.CheerioAPI): Record<string, string> {
		const meta: Record<string, string> = {};

		const setMeta = (rawKey: string, value: string) => {
			const key = this.normalizeMetaKey(rawKey);
			if (!key) return;
			const v = value.replace(/\s+/g, ' ').trim();
			if (!v || v.length > 200) return;
			if (meta[key] && meta[key].length <= v.length && meta[key].length < 40) return;
			meta[key] = v;
		};

		$('.detail li, .info li, .spe span, .infox span, .data-info span, .anime-info span').each(
			(_, el) => {
				const $el = $(el);
				const $b = $el.find('b, strong').first();
				if ($b.length) {
					const label = $b.text().replace(/:/g, '').trim();
					const value = $el
						.clone()
						.children('b, strong')
						.remove()
						.end()
						.text()
						.replace(/^[:\s]+/, '')
						.trim();
					if (label && value) setMeta(label, value);
					return;
				}

				const t = $el.text().replace(/\s+/g, ' ').trim();
				const colon = t.match(/^([A-Za-z][A-Za-z\s]{1,20}?)\s*:\s*(.+)$/);
				if (colon) setMeta(colon[1], colon[2]);
			}
		);

		const score =
			$('[itemprop="ratingValue"]').first().text().trim() ||
			$('.ratingvalue, .score, .rtg').first().text().replace(/[^\d.]/g, '').trim();
		if (score && /^\d+(\.\d+)?$/.test(score)) setMeta('score', score);

		if (meta['status']) {
			const st = meta['status'];
			const m = st.match(/\b(ongoing|completed|complete|finished|hiatus|upcoming|tba)\b/i);
			if (m) meta['status'] = m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase();
			else if (st.length > 30) delete meta['status'];
		}

		if (meta['type']) {
			const m = meta['type'].match(/\b(TV|OVA|ONA|Movie|Special|Music)\b/i);
			if (m) meta['type'] = m[1];
			else if (meta['type'].length > 20) delete meta['type'];
		}

		return meta;
	}

	private splitMetaList(value?: string): string[] | undefined {
		const items = value
			?.split(/[,;/|]/)
			.map((item) => item.trim())
			.filter((item) => item && item.length < 60);
		return items?.length ? items : undefined;
	}

	private extractGenres($: cheerio.CheerioAPI): string[] {
		const genres: string[] = [];
		const seen = new Set<string>();

		const selectors = [
			'.detail a[href*="/genres/"]',
			'.detail a[href*="/genre/"]',
			'a[href*="/genres/"]',
			'a[href*="/genre/"]',
			'.genre-info a',
			'.genxed a'
		];

		for (const sel of selectors) {
			$(sel).each((_, el) => {
				const g = $(el).text().replace(/\s+/g, ' ').trim();
				if (!g || g.length > 28) return;
				if (/^(more|genre|genres|\d+)$/i.test(g)) return;
				const key = g.toLowerCase();
				if (seen.has(key)) return;
				seen.add(key);
				genres.push(g);
			});
			if (genres.length) break;
		}

		return genres;
	}

	private parseEpisodeList($: cheerio.CheerioAPI, seriesSlug: string): AnimeEpisode[] {
		const episodes: AnimeEpisode[] = [];
		const seen = new Set<string>();

		const pushEp = (href: string, text: string) => {
			const id = this.cleanId(href);
			if (!id || seen.has(id)) return;
			if (!/-episode-/i.test(id) && !/episode/i.test(id)) return;
			seen.add(id);

			const number = this.parseEpisodeNumber(text, id);
			const title =
				text.replace(/\s+/g, ' ').trim() ||
				(number ? `Episode ${number}` : id.split('/').pop() || 'Episode');

			episodes.push({
				id,
				title,
				number: number || episodes.length + 1
			});
		};

		$('a[href*="-episode-"]').each((_, el) => {
			const $a = $(el);
			const href = ($a.attr('href') || '').trim();
			if (!href || href === '#') return;
			const text = $a.text().replace(/\s+/g, ' ').trim();
			pushEp(href, text);
		});

		if (!episodes.length && seriesSlug) {
		}

		episodes.sort((a, b) => a.number - b.number);
		return episodes;
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const id = this.cleanId(animeId);
		const slug = this.slugFromAnimeId(id);
		const path = id.includes('/anime/') ? id : `/anime/${slug}`;
		const html = await this.fetchHtml(path.endsWith('/') ? path : `${path}/`);
		const $ = cheerio.load(html);

		const title =
			this.cleanTitle(
				$('h1, h2.title, .detail h2, .detail strong').first().text().trim() ||
					$('title').text().replace(/\s*-\s*Animeindo.*$/i, '').trim()
			) || slug;

		const cover = this.absUrl(
			this.imgSrc($('.detail img, .menu .detail img, img[src*="/img/"]').first())
		);

		const description =
			$('.detail p, .sinopsis, .desc, .content p')
				.map((_, el) => $(el).text().replace(/\s+/g, ' ').trim())
				.get()
				.filter((t) => t.length > 40)
				.join('\n\n')
				.trim() || '';

		const genres = this.extractGenres($);
		const meta = this.extractMeta($);
		const episodes = this.parseEpisodeList($, slug);

		const japaneseTitle = meta['japanese'] || undefined;
		const englishTitle = meta['english'] || undefined;
		const synonyms = this.splitMetaList(meta['synonyms']);
		const studios = this.splitMetaList(meta['studio']);
		const producers = this.splitMetaList(meta['producers']);
		const status = meta['status'] || undefined;
		const type = meta['type'] || undefined;
		const score = meta['score'] || undefined;
		const released = meta['released'] || undefined;
		const duration = meta['duration'] || undefined;
		const totalEpisodes = meta['total episodes'] || undefined;
		const season = meta['season'] || undefined;
		const sourceMaterial = meta['source'] || undefined;

		const latestEpisode =
			episodes.length > 0
				? Math.max(...episodes.map((e) => e.number))
				: undefined;

		return {
			id: path.startsWith('/anime/') ? path.replace(/\/+$/, '') : `/anime/${slug}`,
			title,
			cover,
			sourceId: this.id,
			description,
			genres,
			japaneseTitle,
			englishTitle,
			synonyms,
			studios,
			producers,
			status,
			type,
			score,
			released,
			duration,
			totalEpisodes,
			season,
			sourceMaterial,
			latestEpisode,
			episodes
		};
	}

	private streamHeaders(): Record<string, string> {
		return {
			Referer: `${this.baseUrl}/`,
			Origin: this.baseUrl
		};
	}

	async getEpisodeStreams(
		episodeId: string,
		_options?: { resolveEmbeds?: boolean }
	): Promise<AnimeStreamSource[]> {
		const id = this.cleanId(episodeId);
		const path = id.endsWith('/') ? id : `${id}/`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);

		const out: AnimeStreamSource[] = [];
		const seen = new Set<string>();
		const headers = this.streamHeaders();

		const push = (
			label: string,
			url: string,
			opts: { type?: AnimeStreamType; priority?: number } = {}
		) => {
			let u = (url || '').trim();
			if (!u || /^javascript:/i.test(u)) return;
			if (u.startsWith('/') && !u.startsWith('//')) u = this.absUrl(u);
			else if (u.startsWith('//')) u = `https:${u}`;
			if (!u.startsWith('http')) return;
			if (seen.has(u)) return;
			seen.add(u);

			out.push({
				label: label || 'Server',
				url: u,
				type: opts.type || this.detectStreamType(u),
				headers
			});
		};

		type Mirror = { label: string; url: string; rank: number };
		const mirrors: Mirror[] = [];

		$('a.server[data-video], a[data-video], .server[data-video], a#allmiror[data-video]').each(
			(_, el) => {
				const $a = $(el);
				const video = ($a.attr('data-video') || '').trim();
				if (!video) return;
				const label =
					$a.text().replace(/\s+/g, ' ').trim() ||
					$a.attr('title') ||
					'Server';
				const low = `${label} ${video}`.toLowerCase();
				let rank = 50;
				if (/gdrive|gdplayer|google/i.test(low)) rank = 10;
				else if (/mp4upload|mp4\b/i.test(low)) rank = 20;
				else if (/blogger|b-tube|btube/i.test(low)) rank = 30;
				else if (/cepat|xtwap/i.test(low)) rank = 40;
				else if (/yup|yourupload/i.test(low)) rank = 35;
				mirrors.push({ label, url: video, rank });
			}
		);

		mirrors
			.sort((a, b) => a.rank - b.rank)
			.forEach((m) => push(m.label, m.url));

		const iframeSrc =
			($('#tontonin').attr('src') || '').trim() ||
			($('iframe#tontonin').attr('src') || '').trim() ||
			(
				$('iframe[src*="blogger"], iframe[src*="mp4upload"], iframe[src*="gdplayer"], iframe[src*="yourupload"]')
					.first()
					.attr('src') || ''
			).trim() ||
			($('iframe').not('[src="javascript:false"]').first().attr('src') || '').trim();

		if (iframeSrc && !/^javascript:/i.test(iframeSrc)) {
			push('Default', iframeSrc);
		}

		$(
			'a[href*="download"], a[href*="mp4upload"], a[href*="gdrive"], a[href*="gdplayer"], a[href*="google"], .download a, a[rel*="nofollow"][target="_blank"]'
		).each((_, el) => {
			const $a = $(el);
			const href = ($a.attr('href') || '').trim();
			if (!href || href === '#' || /^javascript:/i.test(href)) return;
			const text = $a.text().replace(/\s+/g, ' ').trim();
			const low = `${text} ${href}`.toLowerCase();
			if (
				!/download|gdrive|gdplayer|mp4|mkv|drive|mediafire|zippyshare|racaty|kraken/i.test(low)
			) {
				return;
			}
			const label =
				text ||
				(/mp4upload/i.test(href)
					? 'Download MP4'
					: /drive|gdrive|gdplayer/i.test(href)
						? 'Download GDrive'
						: 'Download');
			push(label, href, { type: 'download' });
		});

		return out;
	}
}


export default AnimeindoSource;
