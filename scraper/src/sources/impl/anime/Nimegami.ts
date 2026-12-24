/**
 * Nimegami (nimegami.id)
 *
 * Next.js App Router (RSC). Metadata, episode list, download & stream
 * semuanya di satu halaman anime: /{slug}/
 *
 * List     : /  (latest)  |  /anime/?sort=updated&page={n}
 * Search   : /anime/?q={query}
 * Detail   : /{slug}/
 * Stream   : /{slug}/streaming/{ep}/{quality}/{mediaId}/  → data-src direct video
 * Download : host file (Filedon, Pixeldrain, Acefile, GoFile, VikingFile, MEGA file, /download/)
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

interface NgLink {
	id: string;
	url: string;
	playUrl: string;
	provider: string;
	label: string;
	quality: string;
	kind: string;
	episode: number | null;
}

const DOWNLOAD_HOST_RE =
	/filedon\.|pixeldrain\.|acefile\.|gofile\.|vikingfile\.|mediafire\.|krakenfiles\.|terabox\.|workupload\.|pixeldrain|acefile|gofile|vikingfile|filedon|pdrain/i;

const EMBED_PLAYER_RE =
	/vidhide|odvidhide|filemoon|mp4upload|streamtape|doodstream|dood\.|mega\.nz\/embed|ok\.ru\/videoembed|yourupload|streamwish|luluvdo/i;

const DIRECT_VIDEO_RE =
	/stream-stor\.berkasdrive\.com|workers-anime\.berkasdrive\.com|video\.sumantritelnologi\.workers\.dev|\.m3u8(\?|$)/i;

export class NimegamiSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'id', lang: 'ID', isR18: false };
	id = 'nimegami';
	name = 'Nimegami';
	baseUrl = 'https://nimegami.id';

	private absUrl(url: string): string {
		if (!url) return '';
		if (url.startsWith('http')) return url;
		if (url.startsWith('//')) return `https:${url}`;
		return `${this.baseUrl}${url.startsWith('/') ? '' : '/'}${url}`;
	}

	private toSlug(raw: string): string {
		let id = (raw || '').trim();
		if (id.startsWith('http')) {
			try {
				id = new URL(id).pathname;
			} catch {
				/* ignore */
			}
		}
		id = id.replace(/^\/+/, '').replace(/\/+$/, '');
		id = id.replace(/\/(?:streaming|download)\/.*$/, '');
		id = id.split('#')[0];
		return id.replace(/\/+$/, '') || id;
	}

	private epFromId(episodeId: string): number {
		const id = episodeId.replace(/^\/+/, '');
		const mHash = id.match(/#episode[_-]?(\d+)/i);
		if (mHash) return parseInt(mHash[1], 10);
		const mPath = id.match(/\/(?:streaming|download)\/(\d+)\//i);
		if (mPath) return parseInt(mPath[1], 10);
		const mEp = id.match(/(?:ep|episode)[=/_-]?(\d+)/i);
		if (mEp) return parseInt(mEp[1], 10);
		const mTilde = id.match(/~(\d+)(?:~|$)/);
		if (mTilde) return parseInt(mTilde[1], 10);
		return 1;
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = (url || '').toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls')) return 'hls';
		if (DIRECT_VIDEO_RE.test(u) || /\.(mp4|mkv|webm|m4v)(\?|$)/i.test(u)) return 'mp4';
		if (/\/download\//i.test(u) || /mega\.nz\/file\//i.test(u) || DOWNLOAD_HOST_RE.test(u)) {
			return 'download';
		}
		return 'embed';
	}

	private isDownloadOnly(url: string, provider = '', label = ''): boolean {
		const blob = `${url} ${provider} ${label}`;
		if (/\/download\//i.test(url)) return true;
		if (/mega\.nz\/file\//i.test(url)) return true;
		if (/mega\.nz/i.test(url) && !/\/embed/i.test(url)) return true;
		if (DOWNLOAD_HOST_RE.test(blob)) return true;
		if (/filedon\.co\/view\//i.test(url)) return true;
		return false;
	}

	private isPlayableEmbed(url: string): boolean {
		return EMBED_PLAYER_RE.test(url);
	}

	private isDirectVideo(url: string): boolean {
		return DIRECT_VIDEO_RE.test(url) || /\.(mp4|mkv|webm|m4v)(\?|$)/i.test(url);
	}

	private resolveImage(src: string | undefined | null): string {
		if (!src) return '';
		if (src.startsWith('data:')) return '';
		const m = src.match(/[?&]url=([^&]+)/);
		if (m) {
			try {
				return this.absUrl(decodeURIComponent(m[1]));
			} catch {
				/* fallthrough */
			}
		}
		return this.absUrl(src);
	}

	private parseLatestEpisode(text: string): number | undefined {
		const matches = [
			...text.matchAll(/(?:episodes?|eps?)\s*\.?\s*[:#-]?\s*(\d+(?:\.\d+)?)/gi)
		];
		const latest = matches[matches.length - 1]?.[1];
		if (!latest) return undefined;
		const episode = Number(latest);
		return Number.isFinite(episode) ? episode : undefined;
	}

	private parseCards($: cheerio.CheerioAPI): Anime[] {
		const out: Anime[] = [];
		const seen = new Set<string>();

		$('a.poster-link').each((_, el) => {
			const a = $(el);
			const href = (a.attr('href') || '').trim();
			if (!href || href === '/' || href.startsWith('#')) return;
			if (/\/(anime|category|login|akun|bookmark|search)\b/i.test(href)) return;

			const slug = this.toSlug(href);
			if (!slug || seen.has(slug)) return;

			const card = a.closest('.anime-card, .card, article');
			let title =
				card.find('.card-title').first().text().trim() ||
				a.find('.card-title').first().text().trim() ||
				a.attr('title') ||
				a.attr('aria-label') ||
				'';

			if (!title || /^(series|movie|ova|ona|special)/i.test(title)) {
				const siblingTitle = a
					.closest('.anime-card, [class*="card"]')
					.find('.card-title')
					.first()
					.text()
					.trim();
				if (siblingTitle) title = siblingTitle;
			}

			if (!title) {
				title = slug
					.replace(/-sub-indo$/i, '')
					.replace(/-/g, ' ')
					.replace(/\b\w/g, (c) => c.toUpperCase());
			}

			const img =
				a.find('img').attr('src') ||
				a.find('img').attr('data-src') ||
				card.find('img').attr('src') ||
				'';

			const lastEp =
				card.find('.card-last-episode').text().trim() ||
				a.find('.card-last-episode').text().trim() ||
				undefined;
			const latestEpisode = lastEp ? this.parseLatestEpisode(lastEp) : undefined;

			const statusText = card.find('.card-meta, .poster-top, .badge').text() || a.text();
			let status: string | undefined;
			if (/ongoing/i.test(statusText)) status = 'Ongoing';
			else if (/completed|end|tamat/i.test(statusText)) status = 'Completed';

			let type: string | undefined;
			if (/movie/i.test(statusText)) type = 'Movie';
			else if (/ova/i.test(statusText)) type = 'OVA';
			else if (/series|tv/i.test(statusText)) type = 'TV';

			seen.add(slug);
			out.push({
				id: `/${slug}/`,
				title: title.replace(/\s+/g, ' ').trim(),
				cover: this.resolveImage(img),
				sourceId: this.id,
				status,
				type,
				latestEpisode
			});
		});

		return out;
	}

	private extractLinks(html: string): NgLink[] {
		const links: NgLink[] = [];
		const seen = new Set<string>();
		const re =
			/\\"id\\":\\"([a-f0-9]+)\\".{0,200}?\\"url\\":\\"([^\\]+)\\".{0,200}?\\"playUrl\\":\\"([^\\]+)\\".{0,300}?\\"provider\\":\\"([^\\]+)\\".{0,120}?\\"label\\":\\"([^\\]*)\\".{0,120}?\\"quality\\":\\"([^\\]+)\\".{0,100}?\\"kind\\":\\"([^\\]+)\\".{0,80}?\\"episode\\":(\d+|null)/g;

		let m: RegExpExecArray | null;
		while ((m = re.exec(html))) {
			const id = m[1];
			if (seen.has(id)) continue;
			seen.add(id);
			const epRaw = m[8];
			links.push({
				id,
				url: m[2].replace(/\\u0026/g, '&'),
				playUrl: m[3].replace(/\\u0026/g, '&'),
				provider: m[4],
				label: (m[5] || m[4]).replace(/\\"/g, '"'),
				quality: m[6],
				kind: m[7],
				episode: epRaw === 'null' ? null : parseInt(epRaw, 10)
			});
		}

		return links;
	}

	private async resolvePlayerDirect(playPath: string): Promise<string | null> {
		try {
			const html = await this.fetchHtml(playPath);
			const dataSrc =
				html.match(/data-src="(https?:\/\/[^"]+)"/i)?.[1] ||
				html.match(/data-src='(https?:\/\/[^']+)'/i)?.[1];
			if (dataSrc) return dataSrc.replace(/&amp;/g, '&');

			const media =
				html.match(
					/https?:\/\/(?:stream-stor\.berkasdrive\.com|workers-anime\.berkasdrive\.com|video\.sumantritelnologi\.workers\.dev)[^"'\s<>\\]+/i
				)?.[0] ||
				html.match(/https?:\/\/[^"'\s<>\\]+\.m3u8[^"'\s<>\\]*/i)?.[0] ||
				html.match(/https?:\/\/[^"'\s<>\\]+\.mp4[^"'\s<>\\]*/i)?.[0];
			if (media) return media.replace(/\\u0026/g, '&').replace(/\\+$/, '');
		} catch {
			/* ignore */
		}
		return null;
	}

	private parseMeta($: cheerio.CheerioAPI, html: string): Partial<AnimeDetails> {
		const title =
			$('h1').first().text().trim() ||
			$('meta[property="og:title"]')
				.attr('content')
				?.replace(/\s*\|\s*Nimegami.*$/i, '')
				.trim() ||
			'';

		const cover =
			this.resolveImage($('meta[property="og:image"]').attr('content')) ||
			this.resolveImage($('.poster img, img[alt]').first().attr('src'));

		let description =
			$('meta[property="og:description"]').attr('content') ||
			$('meta[name="description"]').attr('content') ||
			'';

		const descM = html.match(/\\"description\\":\\"((?:[^\\]|\\.)+?)\\"/);
		if (descM) {
			try {
				const d = JSON.parse(`"${descM[1]}"`);
				if (d && String(d).length > 20) description = String(d);
			} catch {
				const d = descM[1].replace(/\\n/g, '\n').replace(/\\"/g, '"');
				if (d.length > 20) description = d;
			}
		}

		description = (description || '')
			.replace(/DI BALIK CERITANYA/gi, '')
			.replace(/SIMPAN UNTUK NANTI[\s\S]*$/i, '')
			.replace(/Download anime[\s\S]*$/i, '')
			.replace(/PAKET\s*EPISODE[\s\S]*$/i, '')
			.replace(/\s+/g, ' ')
			.trim();

		const genres: string[] = [];
		$('a[href*="/category/"]').each((_, el) => {
			const t = $(el).text().trim();
			if (t && !genres.includes(t) && t.length < 40) genres.push(t);
		});

		const genreM = html.match(/\\"genre\\":\[((?:\\"[^\\]*\\",?)*)\]/);
		if (genreM && !genres.length) {
			const parts = genreM[1].match(/\\"([^\\]+)\\"/g) || [];
			for (const p of parts) {
				const g = p.replace(/\\"/g, '');
				if (g && !genres.includes(g)) genres.push(g);
			}
		}

		let status: string | undefined;
		const bodyText = $('body').text();
		if (/ongoing/i.test(bodyText)) status = 'Ongoing';
		else if (/completed|tamat|finished/i.test(bodyText)) status = 'Completed';

		const scoreM = bodyText.match(/(?:score|rating)[:\s]*([0-9]+(?:\.[0-9]+)?)/i);
		const score = scoreM ? scoreM[1] : undefined;

		return { title, cover, description, genres, status, score };
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const path = p === 1 ? '/' : `/anime/?sort=updated&page=${p}`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		return this.parseCards($).slice(0, 24);
	}

	async searchAnime(query: string, opts?: { page?: number; type?: string }): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const page = Math.max(1, Number(opts?.page) || 1);
		const path =
			page > 1
				? `/anime/?q=${encodeURIComponent(q)}&page=${page}`
				: `/anime/?q=${encodeURIComponent(q)}`;
		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		return this.parseCards($).slice(0, 24);
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.toSlug(animeId);
		const html = await this.fetchHtml(`/${slug}/`);
		const $ = cheerio.load(html);
		const meta = this.parseMeta($, html);
		const links = this.extractLinks(html);

		const epNums = new Set<number>();
		for (const l of links) {
			if (l.kind === 'episode' && l.episode != null && l.episode > 0) {
				epNums.add(l.episode);
			}
		}

		$('a[href*="#episode"]').each((_, el) => {
			const href = $(el).attr('href') || '';
			const m = href.match(/#episode[_-]?(\d+)/i);
			if (m) epNums.add(parseInt(m[1], 10));
		});

		const sorted = Array.from(epNums).sort((a, b) => a - b);
		const episodes: AnimeEpisode[] = sorted.map((n) => ({
			id: `/${slug}/#episode_${n}`,
			title: `Episode ${n}`,
			number: n
		}));

		return {
			id: `/${slug}/`,
			title: meta.title || slug,
			cover: meta.cover || '',
			sourceId: this.id,
			description: meta.description,
			genres: meta.genres || [],
			status: meta.status,
			score: meta.score,
			totalEpisodes: episodes.length ? String(episodes.length) : undefined,
			episodes
		};
	}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		const slug = this.toSlug(episodeId);
		const ep = this.epFromId(episodeId);

		const html = await this.fetchHtml(`/${slug}/`);
		const links = this.extractLinks(html).filter(
			(l) => l.kind === 'episode' && l.episode === ep
		);

		const streams: AnimeStreamSource[] = [];
		const downloads: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const pushStream = (label: string, url: string, forceType?: AnimeStreamType) => {
			const abs = this.absUrl(url);
			if (!abs || seen.has(abs)) return;
			if (
				/nimegami\.id\/[^/]+\/?(?:#|$)/i.test(abs) &&
				!/\/(?:streaming|download)\//i.test(abs)
			) {
				return;
			}
			if (/chatango|discord\.com|doubleclick|googlesyndication|histats/i.test(abs)) return;
			seen.add(abs);
			streams.push({
				label: label || 'Server',
				url: abs,
				type: forceType || this.detectStreamType(abs),
				headers: { Referer: this.baseUrl + '/', Origin: this.baseUrl }
			});
		};

		const pushDownload = (label: string, url: string) => {
			const abs = this.absUrl(url);
			if (!abs || seen.has(abs)) return;
			if (/chatango|discord\.com|doubleclick|googlesyndication|histats/i.test(abs)) return;
			seen.add(abs);
			downloads.push({
				label: label || 'Download',
				url: abs,
				type: 'download',
				headers: { Referer: this.baseUrl + '/', Origin: this.baseUrl }
			});
		};

		const qualityScore = (q: string) => {
			const n = parseInt(q, 10);
			return Number.isFinite(n) ? n : 0;
		};

		links.sort((a, b) => qualityScore(b.quality) - qualityScore(a.quality));
		const relative = links.filter(
			(l) => l.playUrl.startsWith('/') && /berkas/i.test(l.provider + l.label)
		);
		await Promise.all(
			relative.slice(0, 6).map(async (l) => {
				const label = `${l.label || l.provider}${l.quality ? ` ${l.quality}` : ''}`.trim();
				const direct = await this.resolvePlayerDirect(l.playUrl);
				if (direct) {
					pushStream(label, direct, this.detectStreamType(direct));
				}
				if (l.url && /\/download\//i.test(l.url)) {
					pushDownload(`${label}`, l.url);
				}
			})
		);

		for (const l of links) {
			const label = `${l.label || l.provider}${l.quality ? ` ${l.quality}` : ''}`.trim();
			const candidates = [l.playUrl, l.url].filter(Boolean);

			for (const raw of candidates) {
				if (!raw || raw.startsWith('/')) continue;
				if (!/^https?:\/\//i.test(raw)) continue;

				if (this.isDownloadOnly(raw, l.provider, l.label)) {
					pushDownload(label, raw);
					continue;
				}

				if (this.isDirectVideo(raw)) {
					pushStream(label, raw, 'mp4');
					continue;
				}

				if (this.isPlayableEmbed(raw)) {
					pushStream(label, raw, 'embed');
					continue;
				}

				pushDownload(label, raw);
			}
		}

		return [...streams, ...downloads];
	}
}
