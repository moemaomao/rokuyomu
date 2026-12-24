/**
 * Gogoanimes (gogoanimes.dk)
 *
 * Sibling of gogoanime.by — same animestream theme, slightly different paths.
 *
 * Latest  : /  (article.bs)  &  /page/{n}/
 * Search  : /?s={q}
 * Detail  : /anime/{slug}/
 * Episode : /{slug}-episode-{n}/
 * Streams : iframe data-litespeed-src / src →
 *           https://gogoanime.me.uk/newplayer.php?mal_id=X&ep=Y&category=sub|dub
 *           → resolve to https://megaplay.buzz/stream/mal/{id}/{ep}/sub|dub
 *
 * ID format:
 *   anime   : /anime/{slug}
 *   episode : /{slug}-episode-{n}
 *
 * CF: BaseAnimeSource.fetchHtml → fetchWithCf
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

export class GogoanimesSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'gb', lang: 'EN', isR18: false };
	id = 'gogoanimes';
	name = 'Gogoanimes';
	baseUrl = 'https://gogoanimes.dk';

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

		const anime = path.match(/\/anime\/([^/]+)/i);
		if (anime?.[1]) return `/anime/${decodeURIComponent(anime[1])}`;

		const cat = path.match(/\/category\/([^/]+)/i);
		if (cat?.[1]) return `/anime/${decodeURIComponent(cat[1])}`;

		const ep = path.match(/^\/(.+?)-episode-[\d.]+(?:-english-subbed|-english-dubbed|-subbed|-dubbed)?$/i);
		if (ep?.[1]) return `/anime/${ep[1]}`;

		return path;
	}

	private slugFromAnimeId(animeId: string): string {
		const id = this.cleanId(animeId);
		const m = id.match(/\/(?:anime|category|series)\/([^/]+)/i);
		if (m?.[1]) return decodeURIComponent(m[1]);
		return id
			.replace(/^\//, '')
			.replace(/-episode-\d+(?:\.\d+)?(?:-english-subbed|-english-dubbed|-subbed|-dubbed)?$/i, '');
	}

	private imgSrc($el: cheerio.Cheerio<any>): string {
		return (
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('data-original') ||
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
		if (u.includes('.m3u8') || u.includes('/hls')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		if (/download/i.test(u) && !/embed|player/i.test(u)) return 'download';
		return 'embed';
	}

	private cleanTitle(t: string): string {
		return String(t || '')
			.replace(/\s*English\s*Sub(?:bed)?.*$/i, '')
			.replace(/\s*English\s*Dub(?:bed)?.*$/i, '')
			.replace(/\s*Episode\s*\d+.*$/i, '')
			.replace(/\s*Subbed.*$/i, '')
			.replace(/\s+/g, ' ')
			.trim();
	}

	private streamHeaders(): Record<string, string> {
		return {
			Referer: `${this.baseUrl}/`,
			Origin: this.baseUrl
		};
	}

	private parseCard($: cheerio.CheerioAPI, el: any): Anime | null {
		const $el = $(el);
		const $a =
			$el.is('a') && ($el.attr('href') || '')
				? $el
				: $el.find('a.tip, a[href*="-episode-"], a[href*="/anime/"], a[href*="/category/"]').first()
						.length
					? $el.find('a.tip, a[href*="-episode-"], a[href*="/anime/"], a[href*="/category/"]').first()
					: $el.find('a').first();

		const href = ($a.attr('href') || '').trim();
		if (!href || href === '#' || /^javascript:/i.test(href)) return null;

		const seriesId = this.animeSeriesId(href);
		if (
			!seriesId.includes('/anime/') &&
			!seriesId.includes('/category/') &&
			!/-episode-/i.test(href)
		) {
			return null;
		}

		const title = this.cleanTitle(
			$el.find('.tt, .title, h2, h3').first().text().trim() ||
				$a.attr('title') ||
				$el.find('img').attr('alt') ||
				$a.text().trim() ||
				''
		);
		if (!title || title.length < 2) return null;

		const cover = this.absUrl(this.imgSrc($el.find('img').first()));

		const epBadge =
			$el.find('span.epx, .epx, .ep, .episode, .bt .epx').first().text().replace(/\s+/g, ' ').trim() ||
			'';
		const epFromHref = this.parseEpisodeNumber('', href);
		const epFromText = this.parseEpisodeNumber(epBadge || title, href);
		const latestEpisode = epFromText || epFromHref || (/\d/.test(epBadge) ? epBadge : undefined);

		const typeText =
			$el.find('.typez, .type, span.typez').first().text().replace(/\s+/g, ' ').trim() || undefined;
		const typeClean =
			typeText && !/episode|ep\s*\d|sub|dub/i.test(typeText) ? typeText.slice(0, 24) : undefined;

		return {
			id: seriesId,
			title,
			cover,
			sourceId: this.id,
			type: typeClean,
			latestEpisode: latestEpisode || undefined
		};
	}

	private collectCards($: cheerio.CheerioAPI, limit = this.targetPerPage): Anime[] {
		const out: Anime[] = [];
		const seen = new Set<string>();

		const selectors = [
			'.listupd.normal article.bs',
			'article.bs',
			'.listupd article.bs',
			'.listupd .bs',
			'.bixbox .listupd .bs',
			'.bsx',
			'article.bs .bsx'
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
			$('a[href*="-episode-"], a[href*="/anime/"]').each((_, el) => {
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
		return this.collectCards(cheerio.load(html), this.targetPerPage);
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];

		const p = Math.max(1, Number(opts?.page) || 1);
		const params = new URLSearchParams({ s: q });
		const path =
			p <= 1 ? `/?${params.toString()}` : `/page/${p}/?${params.toString()}`;

		const html = await this.fetchHtml(path);
		return this.collectCards(cheerio.load(html), this.targetPerPage);
	}

	private normalizeMetaKey(raw: string): string | null {
		const k = raw
			.toLowerCase()
			.replace(/[:\s]+$/g, '')
			.replace(/\s+/g, ' ')
			.trim();
		if (!k) return null;

		const map: Array<[RegExp, string]> = [
			[/^japanese$|^judul\s*jepang$|^japan$|^native$/, 'japanese'],
			[/^english$|^judul\s*inggris$/, 'english'],
			[/^synonyms?$|^judul\s*lain$|^alt(\s*title)?$|^alternative$|^other\s*name/, 'synonyms'],
			[/^status$/, 'status'],
			[/^type$|^tipe$/, 'type'],
			[/^source$|^sumber$/, 'source'],
			[/^duration$|^durasi$/, 'duration'],
			[/^total\s*episodes?$|^episodes?$|^episode$/, 'total episodes'],
			[/^season$|^musim$/, 'season'],
			[/^studios?$/, 'studio'],
			[/^producers?$|^produser$/, 'producers'],
			[/^director$|^sutradara$/, 'director'],
			[/^released?$|^rilis$|^aired$|^tayang$|^premiered$|^release\s*date|^released\s*on/, 'released'],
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

		$(
			'.info-content span, .spe span, .infox span, .data-info span, .anime-info span, .infozingle p, .tsinfo .imptdt'
		).each((_, el) => {
			const $el = $(el);
			const $b = $el.find('b, strong, .label').first();
			if ($b.length) {
				const label = $b.text().replace(/:/g, '').trim();
				const value = $el
					.clone()
					.children('b, strong, .label')
					.remove()
					.end()
					.text()
					.replace(/^[:\s]+/, '')
					.trim();
				if (label && value) setMeta(label, value);
				return;
			}

			const t = $el.text().replace(/\s+/g, ' ').trim();
			const colon = t.match(/^([A-Za-z][A-Za-z\s]{1,24}?)\s*:\s*(.+)$/);
			if (colon) setMeta(colon[1], colon[2]);
		});

		$('.tsinfo .imptdt, .info-content .imptdt').each((_, el) => {
			const $el = $(el);
			const label = $el.find('i, b, strong').first().text().replace(/:/g, '').trim();
			const value = $el
				.clone()
				.children('i, b, strong')
				.remove()
				.end()
				.text()
				.replace(/^[:\s]+/, '')
				.trim();
			if (label && value) setMeta(label, value);
		});

		const infoBlock =
			$('.info-content, .spe, .infox, .tsinfo, .anime-info').first().text() || '';
		for (const line of infoBlock.split(/\n+/)) {
			const m = line.match(/^\s*([A-Za-z][A-Za-z\s]{1,20}?)\s*:\s*(.+)$/);
			if (m) setMeta(m[1].trim(), m[2].trim());
		}

		const score =
			$('[itemprop="ratingValue"]').first().text().trim() ||
			$('.ratingvalue, .score, .rtg, .rating strong').first().text().replace(/[^\d.]/g, '').trim();
		if (score && /^\d+(\.\d+)?$/.test(score)) setMeta('score', score);

		if (meta['status']) {
			const st = meta['status'];
			const m = st.match(/\b(ongoing|completed|complete|finished|hiatus|upcoming|tba)\b/i);
			if (m) meta['status'] = m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase();
			else if (st.length > 30) delete meta['status'];
		}

		if (meta['type']) {
			const m = meta['type'].match(/\b(TV|OVA|ONA|Movie|Special|Music|TV Show)\b/i);
			if (m) meta['type'] = m[1];
			else if (meta['type'].length > 24) delete meta['type'];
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
			'.genxed a',
			'.mgen a',
			'a[href*="/genres/"]',
			'a[href*="/genre/"]',
			'.genre-info a'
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

	private parseEpisodeList($: cheerio.CheerioAPI): AnimeEpisode[] {
		const episodes: AnimeEpisode[] = [];
		const seen = new Set<string>();

		const pushEp = (href: string, text: string) => {
			const id = this.cleanId(href);
			if (!id || seen.has(id)) return;
			if (!/-episode-/i.test(id)) return;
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

		const selectors = [
			'.eplister ul li a',
			'.episodelist ul li a',
			'.eplister a[href*="-episode-"]',
			'ul.episodes a[href*="-episode-"]',
			'.epcheck a[href*="-episode-"]',
			'a[href*="-episode-"]'
		];

		for (const sel of selectors) {
			$(sel).each((_, el) => {
				const $a = $(el);
				const href = ($a.attr('href') || '').trim();
				if (!href || href === '#' || /^javascript:/i.test(href)) return;

				const text =
					$a.find('.epl-title, .epl-num, .epx').text().trim() ||
					$a.attr('title') ||
					$a.text().replace(/\s+/g, ' ').trim();
				pushEp(href, text);
			});
			if (episodes.length > 5) break;
		}

		episodes.sort((a, b) => a.number - b.number);
		return episodes;
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const id = this.cleanId(animeId);
		const slug = this.slugFromAnimeId(id);

		const candidates = [
			id.includes('/anime/') || id.includes('/category/')
				? id.endsWith('/')
					? id
					: `${id}/`
				: null,
			`/anime/${slug}/`,
			`/anime/${slug}-2026/`,
			`/category/${slug}/`
		].filter(Boolean) as string[];

		let html = '';
		let usedPath = candidates[0] || `/anime/${slug}/`;
		for (const path of candidates) {
			try {
				html = await this.fetchHtml(path);
				if (html && !/just a moment|cf-browser-verification/i.test(html) && html.length > 2000) {
					usedPath = path;
					break;
				}
			} catch {
				/* next */
			}
		}

		const $ = cheerio.load(html);

		const title =
			this.cleanTitle(
				$('h1.entry-title, h1, .entry-title').first().text().trim() ||
					$('meta[property="og:title"]').attr('content') ||
					''
			).replace(/\s*[-–|]\s*GogoAnime.*$/i, '') || slug.replace(/-/g, ' ');

		const cover = this.absUrl(
			$('meta[property="og:image"]').attr('content') ||
				this.imgSrc($('.thumb img, .poster img, .sertothumb img, img[itemprop="image"]').first())
		);

		const description =
			$('.entry-content p, .desc, .sinopsis, .summary, [itemprop="description"]')
				.map((_, el) => $(el).text().replace(/\s+/g, ' ').trim())
				.get()
				.filter((t) => t.length > 40)
				.slice(0, 4)
				.join('\n\n')
				.trim() ||
			$('meta[property="og:description"]').attr('content') ||
			'';

		const genres = this.extractGenres($);
		const meta = this.extractMeta($);
		const episodes = this.parseEpisodeList($);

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
			episodes.length > 0 ? Math.max(...episodes.map((e) => e.number)) : undefined;

		const finalId = usedPath.replace(/\/+$/, '') || `/anime/${slug}`;

		return {
			id: finalId,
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

	private extractNewplayerUrl($: cheerio.CheerioAPI): string | null {
		const candidates: string[] = [];

		$('iframe').each((_, el) => {
			const $el = $(el);
			for (const attr of ['data-litespeed-src', 'data-src', 'src']) {
				const v = ($el.attr(attr) || '').trim();
				if (v && /newplayer\.php/i.test(v)) candidates.push(v);
			}
		});

		const html = $.html();
		const re = /https?:\/\/[^"'\s<>]*newplayer\.php\?[^"'\s<>]+/gi;
		let m: RegExpExecArray | null;
		while ((m = re.exec(html)) !== null) {
			candidates.push(m[0].replace(/&amp;/g, '&'));
		}

		return candidates[0] || null;
	}

	private async resolveNewplayer(playerUrl: string): Promise<string | null> {
		const abs = this.absUrl(playerUrl);
		if (!abs) return null;

		if (/megaplay\.buzz|vidtube\.site/i.test(abs)) return abs;

		try {
			const html = await this.fetchHtml(abs);
			if (!html || /access denied|domain is not allowed/i.test(html)) return null;

			const m =
				html.match(/<iframe[^>]+src=["'](https?:\/\/(?!gogoanime)[^"']+)["']/i) ||
				html.match(/src=["'](https?:\/\/(?:megaplay|vidtube)[^"']+)["']/i) ||
				html.match(/src=["'](https?:\/\/[^"']+\/stream\/[^"']+)["']/i);

			if (m?.[1]) return m[1].trim().replace(/&amp;/g, '&');
		} catch {
			/* ignore */
		}
		return null;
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

		const push = (label: string, url: string, type?: AnimeStreamType) => {
			let u = (url || '').trim();
			if (!u || /^javascript:/i.test(u) || u === 'about:blank') return;
			if (u.startsWith('/') && !u.startsWith('//')) u = this.absUrl(u);
			else if (u.startsWith('//')) u = `https:${u}`;
			if (!u.startsWith('http')) return;
			if (seen.has(u)) return;
			seen.add(u);

			out.push({
				label: label || 'Server',
				url: u,
				type: type || this.detectStreamType(u),
				headers
			});
		};

		const newplayer = this.extractNewplayerUrl($);

		if (newplayer) {
			let malId = '';
			let epNum = '';
			try {
				const u = new URL(this.absUrl(newplayer));
				malId = u.searchParams.get('mal_id') || '';
				epNum = u.searchParams.get('ep') || '';
			} catch {
				/* ignore */
			}

			const real = await this.resolveNewplayer(newplayer);
			if (real) {
				const isDub = /\/dub(\?|$)/i.test(real) || /category=dub/i.test(newplayer);
				push(isDub ? 'Megaplay (DUB)' : 'Megaplay (SUB)', real);
			}

			if (malId && epNum) {
				const primaryCat = /category=dub/i.test(newplayer) ? 'dub' : 'sub';
				const otherCat = primaryCat === 'sub' ? 'dub' : 'sub';
				const otherPlayer = `https://gogoanime.me.uk/newplayer.php?mal_id=${malId}&ep=${epNum}&category=${otherCat}`;
				const otherReal = await this.resolveNewplayer(otherPlayer);
				if (otherReal) {
					push(
						otherCat === 'dub' ? 'Megaplay (DUB)' : 'Megaplay (SUB)',
						otherReal
					);
				}

				push(
					primaryCat === 'dub' ? 'HD Server (DUB)' : 'HD Server (SUB)',
					this.absUrl(newplayer)
				);
				push(
					otherCat === 'dub' ? 'HD Server (DUB)' : 'HD Server (SUB)',
					otherPlayer
				);
			} else if (!real) {
				push('HD Server', this.absUrl(newplayer));
			}
		}

		$('iframe').each((_, el) => {
			const $el = $(el);
			const src =
				($el.attr('data-litespeed-src') || $el.attr('data-src') || $el.attr('src') || '').trim();
			if (!src || src === 'about:blank' || /newplayer\.php/i.test(src)) return;
			push('Embed', src);
		});

		$('select.mirror option[data-index], select.mirror option[value]').each((_, el) => {
			const $opt = $(el);
			const val = ($opt.attr('value') || '').trim();
			const text = $opt.text().replace(/\s+/g, ' ').trim();
			if (!val || val === '0' || /^select/i.test(text)) return;
			if (/^https?:\/\//i.test(val)) push(text || 'Mirror', val);
		});

		$('a[href*="download"], .download a, .listlink a, a[href*="gdrive"], a[href*="mediafire"]').each(
			(_, el) => {
				const $a = $(el);
				const href = ($a.attr('href') || '').trim();
				if (!href || href === '#' || /^javascript:/i.test(href)) return;
				const text = $a.text().replace(/\s+/g, ' ').trim();
				const low = `${text} ${href}`.toLowerCase();
				if (!/download|gdrive|mp4|mkv|drive|mediafire|zippyshare|racaty|kraken/i.test(low)) {
					return;
				}
				push(text || 'Download', href, 'download');
			}
		);

		return out;
	}
}

export default GogoanimesSource;
