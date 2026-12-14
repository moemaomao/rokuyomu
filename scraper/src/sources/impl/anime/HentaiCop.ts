/**
 * HentaiCop (hentaicop.com)
 *
 * Latest  : /hentai/?order=update  + /hentai/page/{n}/?order=update
 * Search  : /?s={query}  (filter /series/ only)
 * Detail  : /series/{slug}/
 * Episode : /{slug}-episode-{n}/
 * Streams : Direct CDN mp4 via /unduh/{id}/?q={q}&go={sig}
 *           (resolves to ryuudrive.my.id … .mp4 — NOT site /play/ iframe)
 * Downloads: same signed unduh links per quality
 *
 * ID format:
 *   anime   : /series/{slug}
 *   episode : /{slug}-episode-{n}
 *
 * Uses BaseAnimeSource.fetchHtml → fetchWithCf when CF is detected.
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

export class HentaiCopSource extends BaseAnimeSource implements IAnimeSource {
	id = 'hentaicop';
	name = 'HentaiCop';
	baseUrl = 'https://hentaicop.com';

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

	private imgSrc($el: cheerio.Cheerio<any>): string {
		return (
			$el.attr('data-src') ||
			$el.attr('data-lazy-src') ||
			$el.attr('data-original') ||
			$el.attr('src') ||
			''
		).trim();
	}

	private preferFullCover(url: string): string {
		return this.absUrl(url).replace(/-\d+x\d+(\.(?:webp|jpe?g|png))/i, '$1');
	}

	private parseEpisodeNumber(text: string, path = ''): number {
		const fromPath = String(path).match(/episode[_-]?(\d+(?:\.\d+)?)/i);
		if (fromPath) return parseFloat(fromPath[1]);
		const fromText = String(text).match(/(?:episode|ep)\s*[#:]?\s*(\d+(?:\.\d+)?)/i);
		if (fromText) return parseFloat(fromText[1]);
		const bare = String(text).match(/\b(\d{1,4}(?:\.\d+)?)\b/);
		return bare ? parseFloat(bare[1]) : 0;
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		if (/\/unduh\//i.test(u) || /gofile|pixeldrain|mediafire|mega\.nz/i.test(u)) return 'download';
		return 'embed';
	}

	private decodeBase64IframeSrc(b64: string): string {
		try {
			const html = Buffer.from(b64, 'base64').toString('utf8');
			const m = html.match(/src=["']([^"']+)["']/i);
			return m?.[1] ? this.absUrl(m[1]) : '';
		} catch {
			return '';
		}
	}

	private parseCard($: cheerio.CheerioAPI, el: any): Anime | null {
		const $el = $(el);
		const $a =
			$el.find('a[href*="/series/"]').first().length
				? $el.find('a[href*="/series/"]').first()
				: $el.find('a[href]').first();
		const href = $a.attr('href') || '';
		if (!href) return null;

		let id = this.cleanId(href);
		if (/episode/i.test(id) && !/\/series\//i.test(id)) {
			const seriesSlug = id
				.replace(/^\/+/, '')
				.replace(/-episode-\d+.*$/i, '')
				.replace(/\/$/, '');
			if (seriesSlug) id = `/series/${seriesSlug}`;
			else return null;
		}
		if (!/^\/series\//i.test(id)) return null;

		const title =
			$el.find('.ht-card__title, .tt, h2, h3').first().text().replace(/\s+/g, ' ').trim() ||
			$a.attr('title')?.trim() ||
			$a.text().replace(/\s+/g, ' ').trim();
		if (!title || title.length < 2) return null;

		const cover = this.preferFullCover(this.imgSrc($el.find('img').first()));

		const badges = $el
			.find('.ht-badge, .status, .type')
			.map((_, b) => $(b).text().replace(/\s+/g, ' ').trim())
			.get()
			.filter(Boolean);

		let status: string | undefined;
		if (badges.some((b) => /ongoing|sedang/i.test(b))) status = 'Ongoing';
		else if (badges.some((b) => /completed|selesai|finish/i.test(b))) status = 'Completed';

		const epText =
			$el.find('.ht-card__ep, .epx, .episode, [class*="ep"]').first().text() ||
			$el.text();
		const latestEpisode = this.parseEpisodeNumber(epText, id) || undefined;

		return {
			id,
			title,
			cover,
			sourceId: this.id,
			type: badges.find((b) => /hentai|jav|ova|movie/i.test(b)) || 'Hentai',
			status,
			latestEpisode
		};
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const path =
			p <= 1 ? '/hentai/?order=update' : `/hentai/page/${p}/?order=update`;

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		const out: Anime[] = [];
		const seen = new Set<string>();

		$('article.ht-card, .ht-card').each((_, el) => {
			const item = this.parseCard($, el);
			if (!item || seen.has(item.id)) return;
			seen.add(item.id);
			out.push(item);
		});

		if (p === 1 && out.length < 12) {
			try {
				const homeHtml = await this.fetchHtml('/');
				const $h = cheerio.load(homeHtml);
				$h('article.ht-card, .ht-card, a[href*="-episode-"]').each((_, el) => {
					const $el = $h(el);
					const href =
						$el.is('a')
							? $el.attr('href')
							: $el.find('a[href]').first().attr('href');
					if (!href || !/episode/i.test(href)) return;
					const id = this.cleanId(href);
					const slug = id
						.replace(/^\/+/, '')
						.replace(/-episode-\d+.*$/i, '');
					if (!slug) return;
					const seriesId = `/series/${slug}`;
					if (seen.has(seriesId)) return;

					const title =
						$el.find('.ht-card__title, h2, h3').first().text().replace(/\s+/g, ' ').trim() ||
						($el.is('a') ? $el.text() : $el.find('a').first().text())
							.replace(/\s+/g, ' ')
							.replace(/\s*Episode\s*\d+.*$/i, '')
							.trim();
					if (!title) return;

					const cover = this.preferFullCover(
						this.imgSrc($el.find('img').first())
					);
					const latestEpisode = this.parseEpisodeNumber(
						$el.text(),
						id
					);

					seen.add(seriesId);
					out.push({
						id: seriesId,
						title,
						cover,
						sourceId: this.id,
						type: 'Hentai',
						latestEpisode: latestEpisode || undefined
					});
				});
			} catch {
				/* optional */
			}
		}

		return out.slice(0, 40);
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const page = Math.max(1, Number(opts?.page) || 1);

		const path =
			page <= 1
				? `/?s=${encodeURIComponent(q)}`
				: `/page/${page}/?s=${encodeURIComponent(q)}`;

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		const out: Anime[] = [];
		const seen = new Set<string>();

		$('article.ht-card, .ht-card').each((_, el) => {
			const item = this.parseCard($, el);
			if (!item || seen.has(item.id)) return;
			const href = $(el).find('a').first().attr('href') || '';
			if (/\/manga\//i.test(href)) return;
			seen.add(item.id);
			out.push(item);
		});

		$('a[href*="/series/"]').each((_, a) => {
			const href = $(a).attr('href') || '';
			const id = this.cleanId(href);
			if (!/^\/series\/[^/]+$/i.test(id) || seen.has(id)) return;
			const title = $(a).text().replace(/\s+/g, ' ').trim();
			if (!title || title.length < 2) return;
			seen.add(id);
			out.push({
				id,
				title,
				cover: '',
				sourceId: this.id,
				type: 'Hentai'
			});
		});

		return out;
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		let path = this.cleanId(animeId);
		if (!path.startsWith('/series/')) {
			const slug = path.replace(/^\/+/, '').replace(/-episode-.*$/i, '');
			path = `/series/${slug}`;
		}

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);

		const title =
			$('h1').first().text().replace(/\s+/g, ' ').trim() ||
			$('.ht-series__title, .entry-title').first().text().replace(/\s+/g, ' ').trim();

		const japaneseTitle =
			$('.ht-series__alt, .alternative, .jp-title, [class*="japanese"]')
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() || undefined;

		const cover = this.preferFullCover(
			$('meta[property="og:image"]').attr('content') ||
				this.imgSrc($('.ht-series__poster img, .ht-detail__poster img, img.wp-post-image').first())
		);

		const description =
			$('.ht-series__desc, .ht-detail__desc, .entry-content p, .sinopsis, .description')
				.first()
				.text()
				.replace(/\s+/g, ' ')
				.trim() ||
			$('meta[property="og:description"]').attr('content')?.replace(/\s+/g, ' ').trim() ||
			'';

		const meta: Record<string, string> = {};
		$('.ht-detail__meta li, .ht-info li, .info-item, .ht-meta tr, dl').each((_, el) => {
			const $el = $(el);
			const text = $el.text().replace(/\s+/g, ' ').trim();
			const m = text.match(
				/^(Status|Tipe|Type|Studio|Season|Rilis|Released|Durasi|Duration|Total\s*episode|Sensor|Posted|Diposting)\s*[:：]?\s*(.+)$/i
			);
			if (m) meta[m[1].toLowerCase()] = m[2].trim();
		});

		$('body')
			.find('div, span, li, p')
			.filter((_, el) => {
				const t = $(el).children().length === 0 ? $(el).text() : '';
				return /^(Status|Studio|Season|Rilis|Durasi|Total episode)\b/i.test(t.trim());
			})
			.each((_, el) => {
				const t = $(el).text().replace(/\s+/g, ' ').trim();
				const m = t.match(/^([^:：]+)[:：]\s*(.+)$/);
				if (m) meta[m[1].trim().toLowerCase()] = m[2].trim();
			});

		let status = meta['status'];
		if (status) {
			if (/ongoing|sedang/i.test(status)) status = 'Ongoing';
			else if (/completed|selesai|finish/i.test(status)) status = 'Completed';
		} else if ($('body').text().match(/\bONGOING\b/)) status = 'Ongoing';
		else if ($('body').text().match(/\bCOMPLETED\b|\bSELESAI\b/i)) status = 'Completed';

		const type = meta['tipe'] || meta['type'] || 'Hentai';
		const studios = meta['studio'] ? [meta['studio']] : undefined;
		const season = meta['season'] || undefined;
		const duration = meta['durasi'] || meta['duration'] || undefined;
		const released = meta['rilis'] || meta['released'] || undefined;
		const yearMatch = (released || '').match(/\b(20\d{2}|19\d{2})\b/);
		const year = yearMatch ? parseInt(yearMatch[1], 10) : undefined;
		const totalEpisodes =
			meta['total episode'] ||
			meta['total episodes'] ||
			undefined;

		const genres: string[] = [];
		const seenG = new Set<string>();
		$('a[href*="/genre"], a[href*="/genres/"], a[href*="?genre"]').each((_, a) => {
			const g = $(a).text().replace(/\s+/g, ' ').trim();
			if (!g || g.length > 40 || /^(genre|genres)$/i.test(g)) return;
			const key = g.toLowerCase();
			if (seenG.has(key)) return;
			seenG.add(key);
			genres.push(g);
		});

		const episodes: AnimeEpisode[] = [];
		const seenEp = new Set<string>();
		$('a[href*="-episode-"]').each((_, a) => {
			const href = $(a).attr('href') || '';
			if (!href || /\/v\/\d/.test(href)) return;
			const id = this.cleanId(href);
			if (!/episode/i.test(id) || seenEp.has(id)) return;
			seenEp.add(id);

			const text = $(a).text().replace(/\s+/g, ' ').trim();
			const number = this.parseEpisodeNumber(text, id);
			const dateMatch = text.match(
				/(\d{1,2}\s+\w+\s+\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})/
			);

			episodes.push({
				id,
				title: text || `Episode ${number}`,
				number: number || episodes.length + 1,
				date: dateMatch?.[1]
			});
		});
		episodes.sort((a, b) => b.number - a.number);

		const latestEpisode = episodes[0]?.number;

		return {
			id: path,
			title: title || path,
			cover,
			sourceId: this.id,
			type,
			status,
			latestEpisode,
			year,
			description,
			genres,
			studios,
			japaneseTitle,
			duration,
			totalEpisodes,
			season,
			released,
			episodes
		};
	}

	private async resolveDirectMp4(
	videoId: string,
	quality: string
): Promise<{ signedUrl: string; finalUrl: string } | null> {
	const unduhPath = `/unduh/${videoId}/?q=${quality}`;

	try {
		// 1. Ambil halaman unduh
		const page = await this.fetchHtml(unduhPath);
		const decoded = page
			.replace(/&#0*38;/gi, '&')
			.replace(/&amp;/gi, '&')
			.replace(/\\u0026/gi, '&')
			.replace(/\\\//g, '/');

		// 2. Ekstrak go= token
		const goMatch =
			decoded.match(
				new RegExp(
					`/unduh/${videoId}/\\?q=${quality}[^"'\\s>]*[&?]go=([a-zA-Z0-9.]+)`,
					'i'
				)
			) ||
			decoded.match(/[&?]go=([a-zA-Z0-9.]+)/i) ||
			decoded.match(
				new RegExp(
					`href=["']([^"']*unduh/${videoId}/[^"']*go=[a-zA-Z0-9.]+[^"']*)["']`,
					'i'
				)
			);

		let goToken = '';
		let signedUrl = '';

		if (goMatch) {
			if (goMatch[1] && goMatch[1].includes('go=')) {
				signedUrl = this.absUrl(
					goMatch[1].replace(/&#0*38;/gi, '&').replace(/&amp;/gi, '&')
				);
				goToken = signedUrl.match(/[&?]go=([a-zA-Z0-9.]+)/i)?.[1] || '';
			} else if (goMatch[1]) {
				goToken = goMatch[1];
				signedUrl = this.absUrl(`/unduh/${videoId}/?q=${quality}&go=${goToken}`);
			}
		}

		if (!signedUrl || !goToken) return null;

		let signedPage = '';
		try {
			signedPage = await this.fetchHtml(
				signedUrl.replace(this.baseUrl, '')
			);
		} catch {
			signedPage = decoded;
		}

		const signedDecoded = (signedPage || decoded)
			.replace(/&#0*38;/gi, '&')
			.replace(/&amp;/gi, '&')
			.replace(/\\u0026/gi, '&')
			.replace(/\\\//g, '/')
			.replace(/\\"/g, '"');

		const candidates: string[] = [];

		const ryuuRegex =
			/https?:\/\/(?:www\.)?ryuudrive\.my\.id\/[^\s"'<>\\]+?\.mp4[^\s"'<>\\]*/gi;
		for (const m of signedDecoded.matchAll(ryuuRegex)) {
			candidates.push(m[0]);
		}

		const pathRegex =
			/\/hc\/umum\/[a-f0-9]+\/[^\s"'<>\\]+?\.mp4[^\s"'<>\\]*/gi;
		for (const m of signedDecoded.matchAll(pathRegex)) {
			candidates.push(`https://ryuudrive.my.id${m[0]}`);
		}

		const mp4Regex =
			/https?:\/\/[^\s"'<>\\]+?\.mp4(?:\?[^\s"'<>\\]*)?/gi;
		for (const m of signedDecoded.matchAll(mp4Regex)) {
			const u = m[0];
			if (
				u.includes(videoId) ||
				u.includes(quality) ||
				/thcs=|hce=|ryuudrive|cdn/i.test(u)
			) {
				candidates.push(u);
			}
		}

		const jsonUrlRegex =
			/["'](https?:\\\/\\\/[^"']+?\.mp4[^"']*)["']/gi;
		for (const m of signedDecoded.matchAll(jsonUrlRegex)) {
			const u = m[1].replace(/\\\//g, '/').replace(/\\u0026/g, '&');
			if (/ryuudrive|\.mp4/i.test(u)) candidates.push(u);
		}

		const dataAttrRegex =
			/data-(?:href|url|link|src|download)=["']([^"']+)["']/gi;
		for (const m of signedDecoded.matchAll(dataAttrRegex)) {
			const u = m[1];
			if (/\.mp4|ryuudrive/i.test(u)) {
				candidates.push(this.absUrl(u));
			}
		}

		const cleanCandidates = [...new Set(
			candidates
				.map((u) =>
					u
						.replace(/\\u0026/g, '&')
						.replace(/&amp;/g, '&')
						.replace(/\\\//g, '/')
						.replace(/\\"/g, '')
						.trim()
				)
				.filter((u) => u.startsWith('http') && /\.mp4/i.test(u))
		)];

		let finalUrl = signedUrl;

		if (cleanCandidates.length > 0) {
			const preferred =
				cleanCandidates.find(
					(u) => u.includes(videoId) && u.includes(quality)
				) ||
				cleanCandidates.find((u) => u.includes(videoId)) ||
				cleanCandidates[0];

			finalUrl = preferred;
		} else {
			try {
				const res = await fetch(signedUrl, {
					method: 'GET',
					redirect: 'manual',
					headers: {
						...this.headers,
						Referer: this.absUrl(unduhPath),
						Accept: '*/*',
						'User-Agent':
							(this.headers && this.headers['User-Agent']) ||
							'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
					}
				});

				const loc =
					res.headers.get('location') || res.headers.get('Location');
				if (loc && /\.mp4|ryuudrive|cdn|\.my\.id/i.test(loc)) {
					finalUrl = this.absUrl(loc);
				}
			} catch {
				// ignore
			}
		}

		return { signedUrl, finalUrl };
	} catch {
		return null;
	}
}

	async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
		let path = this.cleanId(episodeId);
		if (!path.startsWith('/')) path = `/${path}`;

		const html = await this.fetchHtml(path);
		const $ = cheerio.load(html);
		const streams: AnimeStreamSource[] = [];
		const seen = new Set<string>();

		const push = (label: string, url: string, type?: AnimeStreamType) => {
			const abs = this.absUrl(url);
			if (!abs || seen.has(abs)) return;
			if (
				/chatango|discord|doubleclick|googlesyndication|jads\.co|hc-ads|\/play\/v\//i.test(
					abs
				)
			) {
				return;
			}
			seen.add(abs);
			streams.push({
				label: label || 'Server',
				url: abs,
				type: type || this.detectStreamType(abs),
				headers: {
					Referer: this.baseUrl + '/',
					'User-Agent':
						(this.headers && this.headers['User-Agent']) ||
						'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
				}
			});
		};

		const videoId =
			html.match(/\/play\/v\/([a-f0-9]+)\//i)?.[1] ||
			html.match(/\/unduh\/([a-f0-9]+)\//i)?.[1];

		if (videoId) {
			const listed = Array.from(
				html.matchAll(new RegExp(`/unduh/${videoId}/\\?q=(\\d+)`, 'gi'))
			).map((x) => x[1]);
			const qualities = (
				listed.length ? [...new Set(listed)] : ['1080', '720', '480', '360']
			).sort((a, b) => Number(b) - Number(a));

			const results = await Promise.all(
				qualities.map(async (q) => {
					const resolved = await this.resolveDirectMp4(videoId, q);
					return resolved ? { q, ...resolved } : null;
				})
			);

			for (const r of results) {
				if (!r) continue;
				const { q, finalUrl, signedUrl } = r;
				if (/\.mp4/i.test(finalUrl)) {
					push(`HC ${q}p`, finalUrl, 'mp4');
				} else if (/\.m3u8/i.test(finalUrl)) {
					push(`HC ${q}p`, finalUrl, 'hls');
				} else {
					push(`HC ${q}p`, signedUrl, 'mp4');
				}
				push(`Download ${q}p`, signedUrl, 'download');
			}
		}

		$('a[href*="gofile"], a[href*="pixeldrain"], a[href*="mediafire"], a[href$=".mp4"]').each(
			(_, el) => {
				const href = ($(el).attr('href') || '').trim();
				if (!href || href.includes('#')) return;
				const label = $(el).text().replace(/\s+/g, ' ').trim() || 'Download';
				push(label, href, this.detectStreamType(href));
			}
		);

		return streams;
	}
}
