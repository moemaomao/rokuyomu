/**
 * NekoPoi (nekopoi.care) — AV / Hentai subtitle Indonesia
 *
 * Latest  : /  &  /page/{n}/   → section Episode Terbaru (.nk-post-card)
 * Search  : /?s={q}  &  /page/{n}/?s={q}
 * Detail  : /hentai/{slug}/
 * Episode : /{slug}-subtitle-indonesia-episode-{n}/  (pathname)
 * Streams : iframe embeds (playmogo dll.) + mirror links bila ada
 *
 * ID format:
 *   anime   : /hentai/{slug}
 *   episode : full pathname (contoh: /otonari-no-nie-subtitle-indonesia-episode-1)
 *
 * Catatan:
 * - Homepage menampilkan episode; adapter mendeduplikasi ke judul series (target ~24).
 * - Episode badge diambil dari .nk-episode-badge (Ep N).
 * - Judul episode dibersihkan (tidak ikut title panjang) di list episode.
 * - Icon gembok: set locked jika ada indikator paywall/premium di kartu episode.
 * - Pakai fetchWithCf lewat BaseAnimeSource.fetchHtml.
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

const PER_PAGE_TARGET = 24;

export class NekoPoiSource extends BaseAnimeSource implements IAnimeSource {
	id = 'nekopoi';
	name = 'NekoPoi';
	baseUrl = 'https://nekopoi.care';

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

	private seriesIdFromHref(href: string): string {
		const path = this.cleanId(href);
		const m = path.match(/\/hentai\/([^/]+)/i);
		if (m?.[1]) return `/hentai/${decodeURIComponent(m[1])}`;
		// fallback: strip episode suffix dari path episode
		const slug = path
			.replace(/^\//, '')
			.replace(/-subtitle-indonesia-episode-\d+(?:\.\d+)?$/i, '')
			.replace(/-episode-\d+(?:\.\d+)?(?:-subtitle-indonesia)?$/i, '')
			.replace(/\/+$/, '');
		return slug ? `/hentai/${slug}` : '';
	}

	private slugFromAnimeId(animeId: string): string {
		const id = this.cleanId(animeId);
		const m = id.match(/\/hentai\/([^/]+)/i);
		if (m?.[1]) return decodeURIComponent(m[1]);
		return id.replace(/^\//, '').replace(/\/hentai\//i, '');
	}

	private bgImageUrl(style: string | undefined): string {
		if (!style) return '';
		const m = style.match(/url\(['"]?([^'")]+)['"]?\)/i);
		return m?.[1]?.trim() || '';
	}

	private imgFromEl($: cheerio.CheerioAPI, $el: cheerio.Cheerio<any>): string {
		const $img = $el.find('img').first();
		const direct =
			$img.attr('data-src') ||
			$img.attr('data-lazy-src') ||
			$img.attr('src') ||
			'';
		if (direct) return this.absUrl(direct.trim());
		const style =
			$el.find('.nk-thumb-crop, .nk-post-thumb, .nk-series-poster, [style*="background"]').first().attr('style') ||
			$el.attr('style') ||
			'';
		return this.absUrl(this.bgImageUrl(style));
	}

	private cleanTitle(t: string): string {
		return String(t || '')
			.replace(/\[NEW\s*Release\]/gi, '')
			.replace(/Subtitle Indonesia/gi, '')
			.replace(/Indonesian Subbed\/Dubbed Online/gi, '')
			.replace(/Unduh\s*["']?/gi, '')
			.replace(/["']/g, '')
			.replace(/\s+/g, ' ')
			.trim();
	}

	private seriesTitleFromEpisodeTitle(t: string): string {
		return this.cleanTitle(t)
			.replace(/\s*Episode\s*\d+(?:\.\d+)?\s*$/i, '')
			.replace(/\s*Ep\.?\s*\d+(?:\.\d+)?\s*$/i, '')
			.replace(/\s*-\s*[A-Z]{2,}-\d+.*$/i, '') // kode JAV di ujung
			.trim();
	}

	private parseEpisodeNumber(text: string, path = ''): number {
		const fromPath = String(path).match(/episode[_-]?(\d+(?:\.\d+)?)/i);
		if (fromPath) return parseFloat(fromPath[1]);
		const fromBadge = String(text).match(/\bEp(?:isode)?\s*[#:]?\s*(\d+(?:\.\d+)?)/i);
		if (fromBadge) return parseFloat(fromBadge[1]);
		const bare = String(text).match(/\b(\d+(?:\.\d+)?)\b/);
		return bare ? parseFloat(bare[1]) : 0;
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private isLockedCard($el: cheerio.Cheerio<any>): boolean {
		const html = ($el.html() || '') + ' ' + ($el.attr('class') || '');
		const text = $el.text();
		return /paywall|premium|locked|gembok|subscription|members?\s*only|vip|gold/i.test(
			html + ' ' + text
		);
	}

	/** Parse daftar judul series dari halaman yang berisi .nk-post-card (latest episodes). */
	private parseLatestCards($: cheerio.CheerioAPI): Anime[] {
		const out: Anime[] = [];
		const seen = new Set<string>();

		$('.nk-post-card').each((_, el) => {
			const $el = $(el);
			const $seriesA = $el.find('.nk-post-meta a[href*="/hentai/"]').first();
			const $epA = $el.find('h2 a, .nk-post-meta h2 a').first();

			let seriesHref = $seriesA.attr('href') || '';
			const epHref = $epA.attr('href') || '';
			if (!seriesHref && epHref) seriesHref = this.seriesIdFromHref(epHref);
			const id = this.seriesIdFromHref(seriesHref || epHref);
			if (!id || seen.has(id)) return;
			seen.add(id);

			const title =
				this.cleanTitle($seriesA.text()) ||
				this.seriesTitleFromEpisodeTitle($epA.text() || $epA.attr('title') || '');
			if (!title || title.length < 2) return;

			const cover = this.imgFromEl($, $el);
			const epText = $epA.text() || '';
			const latestEpisode = this.parseEpisodeNumber(epText, epHref) || undefined;

			out.push({
				id,
				title,
				cover,
				sourceId: this.id,
				latestEpisode,
				type: 'Hentai'
			});
		});

		// fallback: grid series di homepage
		if (out.length === 0) {
			$('.nk-hentai-grid a.nk-series-link, a.nk-series-link').each((_, el) => {
				const $a = $(el);
				const href = $a.attr('href') || '';
				const id = this.seriesIdFromHref(href);
				if (!id || seen.has(id)) return;
				seen.add(id);
				const title = this.cleanTitle(
					$a.attr('original-title')?.replace(/<[^>]+>/g, ' ') ||
						$a.find('.title').text() ||
						$a.attr('title') ||
						$a.text()
				);
				if (!title) return;
				out.push({
					id,
					title,
					cover: this.imgFromEl($, $a),
					sourceId: this.id,
					type: 'Hentai'
				});
			});
		}

		return out;
	}

	// ── Latest (target 24 judul unik dari Episode Terbaru) ───────────────────
	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const collected: Anime[] = [];
		const seen = new Set<string>();

		// Ambil sampai 2 halaman internal agar mendekati 24 judul unik
		const startPage = (p - 1) * 2 + 1;
		for (let i = 0; i < 2 && collected.length < PER_PAGE_TARGET; i++) {
			const pageNum = startPage + i;
			const path = pageNum <= 1 ? '/' : `/page/${pageNum}/`;
			const html = await this.fetchHtml(path);
			const $ = cheerio.load(html);
			for (const item of this.parseLatestCards($)) {
				if (seen.has(item.id)) continue;
				seen.add(item.id);
				collected.push(item);
				if (collected.length >= PER_PAGE_TARGET) break;
			}
		}

		return collected.slice(0, PER_PAGE_TARGET);
	}

	// ── Search ───────────────────────────────────────────────────────────────
	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return this.getLatestAnime(1, opts);
		const page = Math.max(1, Number(opts?.page) || 1);
		const path =
			page <= 1
				? `/?s=${encodeURIComponent(q)}`
				: `/page/${page}/?s=${encodeURIComponent(q)}`;

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		const fromCards = this.parseLatestCards($);
		if (fromCards.length) return fromCards.slice(0, PER_PAGE_TARGET);

		const out: Anime[] = [];
		const seen = new Set<string>();
		$('a[href*="/hentai/"]').each((_, el) => {
			const $a = $(el);
			const href = $a.attr('href') || '';
			const id = this.seriesIdFromHref(href);
			if (!id || seen.has(id)) return;
			seen.add(id);
			const title = this.cleanTitle($a.text() || $a.attr('title') || '');
			if (!title || title.length < 2) return;
			out.push({
				id,
				title,
				cover: this.imgFromEl($, $a.parent()),
				sourceId: this.id,
				type: 'Hentai'
			});
		});
		return out.slice(0, PER_PAGE_TARGET);
	}

	// ── Details ──────────────────────────────────────────────────────────────
	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.slugFromAnimeId(animeId);
		if (!slug) throw new Error(`Invalid nekopoi id: ${animeId}`);
		const path = `/hentai/${slug}/`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);

		const title =
			this.cleanTitle(
				$('.nk-series-synopsis b').first().text() ||
					$('h1').first().text() ||
					$('.nk-series-info h2').first().text()
			) || slug.replace(/-/g, ' ');

		const cover =
			this.absUrl(
				this.bgImageUrl($('.nk-series-poster').attr('style')) ||
					$('.nk-series-poster img, .nk-series-detail img').first().attr('src') ||
					''
			) || '';

		const synopsis = $('.nk-series-synopsis')
			.clone()
			.find('.nk-latest-episode, .latestheader, .latestepisode, .latestnow')
			.remove()
			.end()
			.text()
			.replace(title, '')
			.replace(/\s+/g, ' ')
			.trim();

		const meta: Record<string, string> = {};
		$('.nk-series-meta-list li').each((_, el) => {
			const $li = $(el);
			const label = $li.find('b').first().text().replace(/:$/, '').trim().toLowerCase();
			const value = $li
				.clone()
				.find('b')
				.remove()
				.end()
				.text()
				.replace(/^:\s*/, '')
				.replace(/\s+/g, ' ')
				.trim();
			if (label) meta[label] = value;
		});

		const genres = $('.nk-series-meta-list a[href*="/genres/"]')
			.map((_, el) => $(el).text().trim())
			.get()
			.filter(Boolean);

		const japaneseTitle = meta['judul jepang'] || meta['japanese'] || undefined;
		const status = meta['status'] || undefined;
		const type = meta['jenis'] || meta['type'] || 'Hentai';
		const released = meta['tayang'] || meta['release'] || meta['aired'] || undefined;
		const producers = (meta['produser'] || meta['producer'] || '')
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean);
		const duration = meta['durasi'] || meta['duration'] || undefined;
		const score = meta['skor'] || meta['score'] || undefined;
		const totalEpisodes = meta['episode'] || undefined;

		const episodes: AnimeEpisode[] = [];
		$('.nk-episode-grid a.nk-episode-card, a.nk-episode-card').each((_, el) => {
			const $a = $(el);
			const href = $a.attr('href') || '';
			const epId = this.cleanId(href);
			if (!epId || epId === '/') return;

			const badge = $a.find('.nk-episode-badge').text().trim();
			const rawTitle = $a.find('.nk-episode-card-title').text().trim();
			const date = $a.find('.nk-episode-card-date').text().replace(/\s+/g, ' ').trim();
			const number = this.parseEpisodeNumber(badge || rawTitle, href);

			// List episode bersih: jangan sertakan judul episode panjang
			const titleClean = badge || (number ? `Ep ${number}` : 'Episode');

			const ep: AnimeEpisode = {
				id: epId,
				title: titleClean,
				number: number || episodes.length + 1,
				date: date || undefined
			};

			// paywall → frontend bisa tampilkan icon gembok jika field locked didukung
			if (this.isLockedCard($a)) {
				(ep as AnimeEpisode & { locked?: boolean }).locked = true;
			}

			episodes.push(ep);
		});

		// urutan episode naik
		episodes.sort((a, b) => a.number - b.number);

		const latestEp =
			episodes.length > 0
				? episodes[episodes.length - 1].number
				: this.parseEpisodeNumber($('.latestepisode').text());

		return {
			id: `/hentai/${slug}`,
			title,
			cover,
			sourceId: this.id,
			description: synopsis,
			genres,
			type,
			status,
			japaneseTitle,
			studios: producers.length ? producers : undefined,
			producers: producers.length ? producers : undefined,
			released,
			duration,
			score,
			totalEpisodes,
			latestEpisode: latestEp || undefined,
			episodes
		};
	}

	// ── Episode streams ──────────────────────────────────────────────────────
	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const path = this.cleanId(episodeId);
		const html = await this.fetchHtml(path.endsWith('/') ? path : `${path}/`);
		const $ = cheerio.load(html);
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const push = (label: string, url: string) => {
			const u = this.absUrl(url.trim());
			if (!u || seen.has(u)) return;
			if (/chatango|discord\.com|googlesyndication|doubleclick|strip\.chat|hpyjmp/i.test(u))
				return;
			seen.add(u);
			streams.push({
				label: label || 'Server',
				url: u,
				type: this.detectStreamType(u)
			});
		};

		// iframe player utama
		$('iframe').each((i, el) => {
			const src = ($(el).attr('src') || $(el).attr('data-src') || '').trim();
			if (!src) return;
			push(`Server ${i + 1}`, src);
		});

		// mirror / openstream buttons
		$('a[data-url], a[data-src], .mirror a, .server a, .openstream a, [class*="player"] a').each(
			(_, el) => {
				const $a = $(el);
				const href =
					$a.attr('data-url') ||
					$a.attr('data-src') ||
					$a.attr('href') ||
					'';
				if (!href || href === '#' || /^javascript:/i.test(href)) return;
				const label = $a.text().replace(/\s+/g, ' ').trim() || 'Mirror';
				push(label, href);
			}
		);

		// direct mp4/m3u8 di area download
		$('a[href]').each((_, el) => {
			const href = ($(el).attr('href') || '').trim();
			if (!/\.(mp4|mkv|webm|m3u8)(\?|$)/i.test(href)) return;
			push($(el).text().trim() || 'Direct', href);
		});

		return streams;
	}
}

export default NekoPoiSource;
