/**
 * NontonAnimeID (s13.nontonanimeid.boats)
 *
 * Latest  : /  (section latest update / release)  &  /page/{n}/
 *           fallback list: /anime/?mode=&sort=series_tahun_newest&status=&type=
 * Search  : /?s={q}
 * Detail  : /anime/{slug}/
 * Episode : /{slug}-episode-{n}/
 * Streams : iframe (same as site) + player_ajax (data-post / data-nume / nonce)
 *           + download links (.listlink a)
 *
 * ID format:
 *   anime   : /anime/{slug}
 *   episode : /{slug}-episode-{n}   (pathname only)
 *
 * CF: BaseAnimeSource.fetchHtml → fetchWithCf (Byparr + cookie jar)
 */

import * as cheerio from 'cheerio';
import { BaseAnimeSource } from '../../BaseAnimeSource';
import { applyCfSessionHeaders, getCfSession } from '../../../lib/cfCookieJar';
import type {
	Anime,
	AnimeDetails,
	AnimeEpisode,
	AnimeStreamSource,
	AnimeStreamType,
	IAnimeSource
} from '../../types-anime';

export class NontonAnimeIDSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
	id = 'nontonanimeid';
	name = 'NontonAnimeID';
	baseUrl = 'https://s13.nontonanimeid.boats';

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
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('data-setbg') ||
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
		return 'embed';
	}

	private cleanTitle(t: string): string {
		return t
			.replace(/^Nonton\s+/i, '')
			.replace(/\s+Sub\s*Indo$/i, '')
			.replace(/\s*Episode\s*\d+.*$/i, '')
			.replace(/\s+/g, ' ')
			.trim();
	}

	// ── Card parser ──────────────────────────────────────────────────────────

	private parseCard($: cheerio.CheerioAPI, el: any): Anime | null {
		const $el = $(el);
		const hrefOf = (node: cheerio.Cheerio<any>) => (node.attr('href') || '').trim();

		let $a: cheerio.Cheerio<any>;
		if ($el.is('a') && (/\/anime\//i.test(hrefOf($el)) || /-episode-/i.test(hrefOf($el)))) {
			$a = $el;
		} else if ($el.find('a[href*="/anime/"]').length) {
			$a = $el.find('a[href*="/anime/"]').first();
		} else if ($el.find('a[href*="-episode-"]').length) {
			$a = $el.find('a[href*="-episode-"]').first();
		} else {
			$a = $el.find('a').first();
		}

		const href = hrefOf($a);
		if (!href) return null;

		const id = this.animeSeriesId(href);
		if (!id.includes('/anime/')) return null;

		const title = this.cleanTitle(
			$el.find('.as-anime-title, h3.title span, .title span, h2, h3, h4, .tt, [class*="title"]')
				.first()
				.text()
				.trim() ||
				$a.attr('title') ||
				$el.find('img').attr('alt') ||
				$a.text().trim()
		);
		if (!title || title.length < 2) return null;

		const cover = this.absUrl(this.imgSrc($el.find('img').first()));
		const epBadgeText =
			$el
				.find(
					[
						'.epx',
						'.epl',
						'.ep',
						'.episode',
						'.as-episode',
						'.lastep',
						'.numepisode',
						'.num-episode',
						'.episode-number',
						'span.ep',
						'.badge.ep',
						'.status .ep',
						'.bt .epx',
						'.box .epx',
						'.typez',
						'[class*="episode"]'
					].join(', ')
				)
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() ||
	
			($el.text().match(/(?:episode|ep)\s*[#:]?\s*(\d+(?:\.\d+)?)/i)?.[0] ?? '');

		const epFromHref = this.parseEpisodeNumber('', href);
		const epFromText = this.parseEpisodeNumber(epBadgeText || title, href);
		const latestEpisode =
			epFromText ||
			epFromHref ||
			(epBadgeText && /\d/.test(epBadgeText) ? epBadgeText : undefined);

		const typeText =
			$el.find('.as-type, .type, .typeseries, span.type, .typez').first().text().trim() ||
			undefined;

		const typeClean =
			typeText && !/episode|ep\s*\d/i.test(typeText) ? typeText.slice(0, 20) : undefined;

		const statusText =
			$el
				.find(
					'.status, .as-status, span.statusseries, .info-item.status-airing, .info-item.status-finish'
				)
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() || undefined;

		let status: string | undefined;
		if (statusText && !/episode|ep\s*\d/i.test(statusText)) {
			if (/airing|ongoing|currently/i.test(statusText)) status = 'Ongoing';
			else if (/finish|completed|complete/i.test(statusText)) status = 'Completed';
			else status = statusText.slice(0, 24);
		}

		const yearMatch = ($el.text() || '').match(/\b(19|20)\d{2}\b/);
		const year = yearMatch ? parseInt(yearMatch[0], 10) : undefined;

		return {
			id,
			title,
			cover,
			sourceId: this.id,
			type: typeClean,
			status,
			latestEpisode: latestEpisode || undefined,
			year
		};
	}

	private collectCards($: cheerio.CheerioAPI, limit = this.targetPerPage): Anime[] {
		const out: Anime[] = [];
		const seen = new Set<string>();

		const selectors = [
			'.listupd article, .listupd .bs, .listupd .bsx, .listupd a.as-anime-card',
			'.latestupdate article, .latest-update article, .release article',
			'section.latest article, .animeupdate article, .episode-list article',
			'.listupd .animepost, .listupd .status-publish',
			'article.animeseries, .animeseries, a.as-anime-card',
			'.result > ul > li, .result li',
			'article.anime, article.post',
			'article a[href*="/anime/"], .bsx a[href*="/anime/"], .animposx a[href*="/anime/"]'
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
			$('a[href*="/anime/"], a[href*="-episode-"]').each((_, el) => {
				if (out.length >= limit) return;
				const card = this.parseCard($, el);
				if (!card || seen.has(card.id)) return;
				seen.add(card.id);
				out.push(card);
			});
		}

		return out.slice(0, limit);
	}

	// ── Latest ───────────────────────────────────────────────────────────────

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const archiveQuery = 'mode=&sort=series_tahun_newest&status=&type=';

		if (p <= 1) {
			const html = await this.fetchHtml('/');
			const $ = cheerio.load(html);
			let cards = this.collectCards($, this.targetPerPage);

			if (cards.length < 8) {
				const listHtml = await this.fetchHtml(`/anime/?${archiveQuery}`);
				cards = this.collectCards(cheerio.load(listHtml), this.targetPerPage);
			}
			return cards;
		}

		const candidates = [
			`/anime/page/${p}/?${archiveQuery}`,
			`/anime/?${archiveQuery}&paged=${p}`,
			`/page/${p}/`
		];

		let best: Anime[] = [];
		for (const path of candidates) {
			try {
				const html = await this.fetchHtml(path);
				const cards = this.collectCards(cheerio.load(html), this.targetPerPage);
				if (cards.length > best.length) best = cards;
				if (cards.length >= Math.min(12, this.targetPerPage)) break;
			} catch {
			}
		}

		return best;
	}

	// ── Search ───────────────────────────────────────────────────────────────

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = (query || '').trim();
		if (!q) return [];

		const p = Math.max(1, Number(opts?.page) || 1);
		const params = new URLSearchParams({ s: q });

		const candidates =
			p <= 1
				? [`/?${params.toString()}`]
				: [`/page/${p}/?${params.toString()}`, `/?${params.toString()}&paged=${p}`];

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

	// ── Meta helpers ─────────────────────────────────────────────────────────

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

		$(
			'.details-list li, .info-content li, .anime-card__info li, .info-item, .spe span, .infox .spe span, .data-info span, .anime__details__widget li'
		).each((_, el) => {
			const $el = $(el);
			const $b = $el.find('b, strong, span.label, .label').first();
			const full = $el.text().replace(/\s+/g, ' ').trim();

			if ($b.length) {
				const label = $b.text().replace(/:/g, '').trim();
				const value = $el
					.clone()
					.children('b, strong, span.label, .label')
					.remove()
					.end()
					.text()
					.replace(/^[:\s]+/, '')
					.trim();
				if (label && value) {
					setMeta(label, value);
					return;
				}
			}

			if (full.includes(':')) {
				const parts = full.split(':');
				if (parts.length >= 2) setMeta(parts[0], parts.slice(1).join(':'));
			}
		});

		const statusEl = $(
			'.info-item.status-finish, .info-item.status-airing, span.statusseries, .status'
		)
			.first()
			.text()
			.trim();
		if (statusEl) setMeta('status', statusEl);

		const typeEl = $('span.typeseries, .as-type').first().text().trim();
		if (typeEl) setMeta('type', typeEl);

		const score =
			$('[itemprop="ratingValue"]').first().text().trim() ||
			$('.anime-card__score, .ratingvalue, .score, .rtg, span.nilaiseries, .rating strong')
				.first()
				.text()
				.replace(/[^\d.]/g, '')
				.trim();
		if (score && /^\d+(\.\d+)?$/.test(score)) setMeta('score', score);

		if (meta['status']) {
			const st = meta['status'];
			if (/airing|ongoing|currently/i.test(st)) meta['status'] = 'Ongoing';
			else if (/finish|completed|complete/i.test(st)) meta['status'] = 'Completed';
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
			'.anime-card__genres .genre-tag',
			'.tagline > a',
			'.genxed a',
			'.genre-info a',
			'.genres a[href*="/genre/"]',
			'a[href*="/genre/"]'
		];

		for (const sel of selectors) {
			$(sel).each((_, el) => {
				const $a = $(el);
				const g = $a.text().replace(/\s+/g, ' ').trim();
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

	// ── Episodes ─────────────────────────────────────────────────────────────

	private parseEpisodeList($: cheerio.CheerioAPI): AnimeEpisode[] {
		const episodes: AnimeEpisode[] = [];
		const seen = new Set<string>();

		const pushEp = (href: string, text: string) => {
			const id = this.cleanId(href);
			if (!id || seen.has(id)) return;
			if (/^\/anime\/[^/]+\/?$/i.test(id)) return;
			const looksEp =
				/episode/i.test(id) ||
				/episode/i.test(text) ||
				/\/\d+\/?$/i.test(id);
			if (!looksEp && !/ep(?:isode)?[\s_-]*\d+/i.test(text)) return;

			seen.add(id);

			const number = this.parseEpisodeNumber(text, id);
			const title =
				text.replace(/\s+/g, ' ').trim() ||
				(number ? `Episode ${number}` : id.split('/').pop() || 'Episode');

			episodes.push({ id, title, number: number || episodes.length + 1 });
		};

		const modern = $('.episode-list-items a.episode-item, a.episode-item');
		if (modern.length) {
			modern.each((_, el) => {
				const $a = $(el);
				const href = (
					$a.attr('href') ||
					$a.attr('data-episode-url') ||
					$a.attr('data-href') ||
					''
				).trim();
				if (!href || href === '#' || /^javascript:/i.test(href)) return;
				const text =
					$a.find('.ep-title, .episode-title, .title, span').first().text().trim() ||
					$a.text();
				pushEp(href, text);
			});
		}

		if (!episodes.length) {
			const selectors = [
				'ul.misha_posts_wrap2 > li a',
				'.lstepi > li a',
				'.episodelist > ul > li a',
				'.episodelist li a',
				'#episode_list a',
				'.eplister a',
				'.listeps a',
				'.episode-list a',
				'ul.episodelist li a',
				'.episodes-list a',
				'.episode-list-items a',
				'.list-episode a',
				'.episodelist a',
				'#episodes a',
				'.box-episode a'
			];

			for (const sel of selectors) {
				$(sel).each((_, el) => {
					const $a = $(el);
					const href = ($a.attr('href') || $a.attr('data-episode-url') || '').trim();
					if (!href || href === '#' || /^javascript:/i.test(href)) return;
					pushEp(href, $a.text());
				});
				if (episodes.length) break;
			}
		}

		if (!episodes.length) {
			$('a[href*="-episode-"], a[href*="/episode/"]').each((_, el) => {
				const $a = $(el);
				const href = ($a.attr('href') || '').trim();
				if (!href || href === '#' || /^javascript:/i.test(href)) return;
				pushEp(href, $a.text());
			});
		}

		episodes.sort((a, b) => (a.number || 0) - (b.number || 0));
		return episodes;
	}

	private async fetchEpisodesViaAjax(
		seriesId: string,
		maxGuess = 1000,
		refererPath = '/'
	): Promise<AnimeEpisode[]> {
		const ajaxUrl = this.absUrl('/wp-admin/admin-ajax.php');
		const body = new URLSearchParams({
			misha_number_of_results: String(maxGuess),
			misha_order_by: 'date-DESC',
			action: 'mishafilter',
			series_id: seriesId
		});

		const baseHeaders: Record<string, string> = {
			...this.headers,
			'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
			Accept: '*/*',
			Referer: this.absUrl(refererPath),
			Origin: this.baseUrl,
			'X-Requested-With': 'XMLHttpRequest'
		};

		const headers = applyCfSessionHeaders(ajaxUrl, baseHeaders);
		const session = getCfSession(ajaxUrl);
		if (session?.userAgent) headers['User-Agent'] = session.userAgent;

		try {
			const res = await fetch(ajaxUrl, {
				method: 'POST',
				headers,
				body,
				redirect: 'follow'
			});
			if (!res.ok) return [];
			const raw = await res.text();
			if (!raw || /just a moment|cf-browser-verification|challenge-platform/i.test(raw)) {
				return [];
			}

			let content = raw;
			try {
				const json = JSON.parse(raw) as { content?: string };
				if (json?.content) content = json.content;
			} catch {
				/* plain HTML */
			}

			const $ = cheerio.load(content);
			const eps = this.parseEpisodeList($);
			if (eps.length) return eps;
			const out: AnimeEpisode[] = [];
			const seen = new Set<string>();
			$('li a, a').each((_, el) => {
				const $a = $(el);
				const href = ($a.attr('href') || '').trim();
				if (!href || href === '#') return;
				const id = this.cleanId(href);
				if (seen.has(id)) return;
				if (/^\/anime\/[^/]+\/?$/i.test(id)) return;
				seen.add(id);
				const text = $a.text().replace(/\s+/g, ' ').trim();
				const number = this.parseEpisodeNumber(text, id);
				out.push({
					id,
					title: text || (number ? `Episode ${number}` : id),
					number: number || out.length + 1
				});
			});
			out.sort((a, b) => (a.number || 0) - (b.number || 0));
			return out;
		} catch {
			return [];
		}
	}

	// ── Details ──────────────────────────────────────────────────────────────

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const path = this.cleanId(animeId);
		const pagePath = path.includes('/anime/')
			? path.endsWith('/')
				? path
				: `${path}/`
			: `/anime/${this.slugFromAnimeId(path)}/`;

		const html = await this.fetchHtml(pagePath);
		const $ = cheerio.load(html);

		const title = this.cleanTitle(
			$('h1.entry-title.cs, h1.entry-title, h1.title, h1').first().text().trim()
		);

		const cover = this.absUrl(
			this.imgSrc(
				$(
					'.anime-card__sidebar img, .poster > img, .thumb > img, .series-thumb img, .bixbox .thumb img, img.wp-post-image'
				).first()
			)
		);

		const description = (
			$('.synopsis-prose > p, .entry-content.seriesdesc > p, .desc > p, .entry-content p, .sinopsis p')
				.map((_, el) => $(el).text().trim())
				.get()
				.join('\n') ||
			$('.synopsis-prose, .seriesdesc, .desc, .sinopsis').first().text()
		)
			.replace(/\s+/g, ' ')
			.trim();

		const genres = this.extractGenres($);
		const meta = this.extractMeta($);

		const japaneseTitle = meta['japanese'];
		const englishTitle = meta['english'];
		const synonyms = this.splitMetaList(meta['synonyms']);
		const sourceMaterial = meta['source'];
		const duration = meta['duration'];
		const totalEpisodes = meta['total episodes'];
		const season = meta['season'];
		const studios = this.splitMetaList(meta['studio']);
		const producers = this.splitMetaList(meta['producers']);
		const released = meta['released'];
		const score = meta['score'];
		const status = meta['status'];
		const type = meta['type'];

		let year: number | undefined;
		const yearFromReleased = released?.match(/\b(19|20)\d{2}\b/);
		if (yearFromReleased) year = parseInt(yearFromReleased[0], 10);
		else {
			const y = $('.info-item.season, .bottomtitle, .info-content, .details-list')
				.text()
				.match(/\b(19|20)\d{2}\b/);
			if (y) year = parseInt(y[0], 10);
		}

		let episodes = this.parseEpisodeList($);

		const seriesInput =
			$('input[name=series_id]').attr('value')?.trim() ||
			$('input#series_id').attr('value')?.trim() ||
			$('[data-series-id]').attr('data-series-id')?.trim() ||
			$('[data-id][data-post-type], .anime-card').attr('data-id')?.trim();

		if (seriesInput && episodes.length < 2) {
			const latestHint =
				$('.latestepisode > a, .episode-list-items a.episode-item, a.episode-item')
					.first()
					.text()
					.replace(/\D/g, '') ||
				$('.numepisode, .epx, .lastep').first().text().replace(/\D/g, '') ||
				'1000';
			const ajaxEps = await this.fetchEpisodesViaAjax(
				seriesInput,
				parseInt(latestHint, 10) || 1000,
				pagePath
			);
			if (ajaxEps.length > episodes.length) episodes = ajaxEps;
		}

		const seenEp = new Set<string>();
		episodes = episodes.filter((ep) => {
			if (seenEp.has(ep.id)) return false;
			seenEp.add(ep.id);
			return true;
		});

		const totalEpisodesFinal =
			totalEpisodes || (episodes.length ? String(episodes.length) : undefined);

		return {
			id: this.animeSeriesId(pagePath),
			title: title || this.slugFromAnimeId(pagePath),
			cover,
			sourceId: this.id,
			type,
			status,
			year,
			description: description || '',
			genres,
			studios,
			japaneseTitle,
			englishTitle,
			synonyms,
			sourceMaterial,
			duration,
			totalEpisodes: totalEpisodesFinal,
			season,
			producers,
			released,
			score,
			episodes
		};
	}

	// ── Streams ──────────────────────────────────────────────────────────────

	private extractPlayerUrl(raw: string): string | null {
		const candidates = [raw.trim()];
		const seen = new Set<string>();

		while (candidates.length) {
			const value = candidates.shift()?.trim() || '';
			if (!value || seen.has(value)) continue;
			seen.add(value);

			try {
				const parsed: unknown = JSON.parse(value);
				if (typeof parsed === 'string') {
					candidates.push(parsed);
				} else if (parsed && typeof parsed === 'object') {
					const response = parsed as Record<string, unknown>;
					for (const key of ['iframe', 'url', 'embed', 'data', 'player', 'src']) {
						if (typeof response[key] === 'string') candidates.push(response[key] as string);
					}
				}
			} catch {
				/* not JSON */
			}

			if (/^[a-z\d+/]+=*$/i.test(value) && value.length > 32) {
				try {
					const decoded = Buffer.from(value, 'base64').toString('utf8');
					if (/<(?:iframe|video|source)\b|https?:\/\//i.test(decoded)) {
						candidates.push(decoded);
					}
				} catch {
					/* not base64 */
				}
			}

			if (/^https?:\/\//i.test(value) || value.startsWith('//')) {
				return this.absUrl(value);
			}

			const $markup = cheerio.load(value);
			const playerUrl =
				$markup('iframe').first().attr('src') ||
				$markup('iframe').first().attr('data-src') ||
				$markup('video').first().attr('src') ||
				$markup('video source').first().attr('src') ||
				$markup('source').first().attr('src') ||
				'';
			if (playerUrl) return this.absUrl(playerUrl);

			const dataEm = $markup('[data-em]').first().attr('data-em');
			if (dataEm) candidates.push(dataEm);
		}

		return null;
	}

	private collectPlayerOptions($: cheerio.CheerioAPI): Array<{
		nume: string;
		post: string;
		dtype: string;
		label: string;
	}> {
		const out: Array<{ nume: string; post: string; dtype: string; label: string }> = [];
		const seen = new Set<string>();

		const selectors = [
			'.serverplayer[data-post][data-nume]',
			'.container1 > ul > li[data-post][data-nume]',
			'.east_player_option',
			'li.east_player_option',
			'.player-option',
			'.mirror li',
			'.server ul li',
			'#server ul li',
			'[data-nume][data-post]',
			'li[data-nume]',
			'div[data-nume][data-post]',
			'a[data-nume][data-post]',
			'button[data-nume][data-post]'
		].join(', ');

		$(selectors).each((_, el) => {
			const $opt = $(el);
			const nume = ($opt.attr('data-nume') || '').trim();
			const post = ($opt.attr('data-post') || '').trim();
			const dtype = ($opt.attr('data-type') || $opt.attr('data-server') || 'schtml').trim();
			if (!nume || !post) return;

			const key = `${post}:${nume}:${dtype}`;
			if (seen.has(key)) return;
			seen.add(key);

			const label =
				$opt.find('span').first().text().replace(/\s+/g, ' ').trim() ||
				$opt.text().replace(/\s+/g, ' ').trim() ||
				`Server ${nume}`;

			out.push({ nume, post, dtype, label });
		});

		return out;
	}

	private extractAjaxNonce($: cheerio.CheerioAPI): { ajaxUrl: string; nonce?: string } {
		let ajaxUrl = this.absUrl('/wp-admin/admin-ajax.php');
		let nonce: string | undefined;

		const $script = $('script#ajax_video-js-extra, script#ajax_video-js-after');
		let blob = '';

		const src = $script.attr('src') || '';
		const b64 = src.match(/base64,([A-Za-z0-9+/=]+)/)?.[1];
		if (b64) {
			try {
				blob = Buffer.from(b64, 'base64').toString('utf8');
			} catch {
				/* ignore */
			}
		}
		if (!blob) blob = $script.html() || '';

		if (!blob.includes('nonce')) {
			$('script').each((_, el) => {
				const t = $(el).html() || '';
				if (/player_ajax|ajax_video|\"nonce\"/.test(t) && t.length < 5000) {
					blob += '\n' + t;
				}
			});
		}

		const urlM = blob.match(/"url"\s*:\s*"([^"]+)"/);
		if (urlM?.[1]) {
			ajaxUrl = this.absUrl(urlM[1].replace(/\\\//g, '/'));
		}
		const nonceM = blob.match(/"nonce"\s*:\s*"([^"]+)"/);
		if (nonceM?.[1]) nonce = nonceM[1];

		return { ajaxUrl, nonce };
	}

	private async resolvePlayerAjax(
		ajaxUrl: string,
		post: string,
		nume: string,
		dtype: string,
		refererPath: string,
		nonce?: string
	): Promise<string | null> {
		const body = new URLSearchParams({
			action: 'player_ajax',
			post,
			nume,
			type: dtype
		});
		if (nonce) {
			body.set('nonce', nonce);
			body.set('serverName', dtype);
		}

		const baseHeaders: Record<string, string> = {
			...this.headers,
			'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
			Accept: '*/*',
			Referer: this.absUrl(refererPath),
			Origin: this.baseUrl,
			'X-Requested-With': 'XMLHttpRequest'
		};

		const headers = applyCfSessionHeaders(ajaxUrl, baseHeaders);
		const session = getCfSession(ajaxUrl);
		if (session?.userAgent) headers['User-Agent'] = session.userAgent;

		try {
			const res = await fetch(ajaxUrl, {
				method: 'POST',
				headers,
				body,
				redirect: 'follow'
			});
			if (!res.ok) return null;
			const raw = await res.text();
			if (!raw || /just a moment|cf-browser-verification|challenge-platform/i.test(raw)) {
				return null;
			}
			return this.extractPlayerUrl(raw);
		} catch {
			return null;
		}
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const path = this.cleanId(episodeId);
		const pagePath = path.endsWith('/') ? path : `${path}/`;
		const html = await this.fetchHtml(pagePath);
		const $ = cheerio.load(html);
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const pushStream = (label: string, url: string, forceType?: AnimeStreamType) => {
			const abs = this.absUrl(url);
			if (!abs || seen.has(abs)) return;
			if (/chatango|discord\.com|doubleclick|googlesyndication|facebook\.com\/plugins/i.test(abs)) {
				return;
			}
			seen.add(abs);

			const type: AnimeStreamType = forceType || this.detectStreamType(abs);
			streams.push({
				label: label || 'Server',
				url: abs,
				type,
				headers: { Referer: this.baseUrl + '/' }
			});
		};

		$(
			'#pembed iframe, .player-embed iframe, .playerarea iframe, #player-embed iframe, #embed_holder iframe, .video-content iframe, .player iframe, iframe[src*="video"], iframe'
		).each((i, el) => {
			const src = ($(el).attr('src') || $(el).attr('data-src') || '').trim();
			if (!src) return;
			if (/chatango|discord|ads|facebook|google/i.test(src)) return;
			pushStream(`Embed ${i + 1}`, src);
		});

		const { ajaxUrl, nonce } = this.extractAjaxNonce($);
		const options = this.collectPlayerOptions($);
		if (options.length) {
			const results = await Promise.all(
				options.map(async (opt) => {
					const src = await this.resolvePlayerAjax(
						ajaxUrl,
						opt.post,
						opt.nume,
						opt.dtype,
						pagePath,
						nonce
					);
					return src ? { label: opt.label, src } : null;
				})
			);
			for (const r of results) {
				if (r) pushStream(r.label, r.src);
			}
		}

		const nested = streams.filter(
			(s) => /\/video-frame\/|\/video-embed\//i.test(s.url) && s.type === 'embed'
		);
		for (const n of nested.slice(0, 4)) {
			try {
				const nestedHtml = await this.fetchHtml(n.url);
				const $n = cheerio.load(nestedHtml);
				const inner =
					$n('iframe').first().attr('data-src') || $n('iframe').first().attr('src') || '';
				if (inner) pushStream(`${n.label} (inner)`, inner);
			} catch {
				/* ignore */
			}
		}

		const downloadSelectors = [
			'.listlink a',
			'.download-eps a',
			'.download a',
			'.dl-box a',
			'.list-download a',
			'.download-content a',
			'.box-download a',
			'#download a',
			'.downloady a',
			'.rld a',
			'.download-link a',
			'.dlbox a'
		].join(', ');

		$(downloadSelectors).each((_, el) => {
			const $a = $(el);
			const href = ($a.attr('href') || '').trim();
			if (!href || href === '#' || /^javascript:/i.test(href)) return;

			const label = $a.text().replace(/\s+/g, ' ').trim() || 'Download';
			const isDirectVideo = /\.(mp4|mkv|webm)(\?|$)/i.test(href);
			const isHls = /\.m3u8(\?|$)/i.test(href);

			if (isDirectVideo) {
				pushStream(label, href, 'mp4');
			} else if (isHls) {
				pushStream(label, href, 'hls');
			} else {
				pushStream(label.startsWith('DL') ? label : `DL ${label}`, href, 'download');
			}
		});

		return streams;
	}
}
