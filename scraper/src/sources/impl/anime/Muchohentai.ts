/**
 * MuchoHentai — https://muchohentai.com/
 *
 * Latest  : /latest-hentai-posts/ (+ page/n) — series digabung, badge episode
 * Search  : /?s={q}
 * Detail  : /series/{slug}/ — episode list (Raw/EN/ES entry terpisah + lang flag)
 * Streams : /avH6Dh/{postId} → va01/va02.edge.tmncdn.io HLS
 *
 * ID:
 *   series  : {seriesSlug}
 *   episode : {seriesSlug}/{postId}
 *
 * lang badge (seperti MangaDex Chapter.lang):
 *   ja = Raw / Japanese
 *   en = English Subbed
 *   es = En Español
 *
 * CF: fetchWithCf
 */

import { BaseAnimeSource } from '../../BaseAnimeSource';
import { fetchWithCf } from '../../../lib/fetchWithCf';
import type {
	Anime,
	AnimeDetails,
	AnimeEpisode,
	AnimeStreamSource,
	AnimeStreamType,
	IAnimeSource
} from '../../types-anime';

const SKIP_CATS = new Set([
	'pv',
	'n',
	'raw',
	'preview',
	'eng-subbed',
	'english-subbed',
	'japanese',
	'subtitulado-en-espanol',
	'uncensored',
	'censored'
]);

export class MuchohentaiSource extends BaseAnimeSource implements IAnimeSource {
	id = 'muchohentai';
	name = 'MuchoHentai';
	baseUrl = 'https://muchohentai.com';

	private absUrl(url: string): string {
		if (!url) return '';
		if (url.startsWith('http')) return url;
		if (url.startsWith('//')) return `https:${url}`;
		return `${this.baseUrl}${url.startsWith('/') ? '' : '/'}${url}`;
	}

	private cleanId(id: string): string {
		return String(id || '').replace(/^\/+/, '').trim();
	}

	private detectStreamType(url: string): AnimeStreamType {
		const u = url.toLowerCase();
		if (u.includes('.m3u8') || u.includes('/hls')) return 'hls';
		if (/\.(mp4|mkv|webm)(\?|$)/i.test(u)) return 'mp4';
		return 'embed';
	}

	private async getHtml(path: string): Promise<string> {
		const url = path.startsWith('http') ? path : `${this.baseUrl}${path}`;
		return fetchWithCf(url, {
			headers: {
				...this.headers,
				Referer: `${this.baseUrl}/`,
				Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
			}
		});
	}

	private parseEpNum(title: string): number | undefined {
		const m = title.match(/\b(?:episode|ep\.?)\s*(\d+)\b/i);
		return m ? Number(m[1]) : undefined;
	}

	private detectLang(title: string, cats: string[] = []): string | undefined {
		const t = title.toLowerCase();
		const c = cats.map((x) => x.toLowerCase());
		if (
			/\ben\s*espa[nñ]ol\b/.test(t) ||
			/\bsubtitulado\b/.test(t) ||
			c.includes('subtitulado-en-espanol')
		) {
			return 'es';
		}
		if (
			/\benglish\s*sub(?:bed)?\b/.test(t) ||
			c.includes('eng-subbed') ||
			c.includes('english-subbed')
		) {
			return 'en';
		}
		if (/\braw\b/.test(t) || c.includes('raw') || c.includes('japanese')) {
			return 'ja';
		}
		return 'ja';
	}

	private cleanTitle(title: string): string {
		return title
			.replace(/\s*Episode\s*\d+.*$/i, '')
			.replace(/\s*\((?:Raw|English Subbed|En Español|PV)\)\s*$/i, '')
			.replace(/\s+(?:Raw|English Subbed|En Español)\s*$/i, '')
			.replace(/^【PV】\s*/i, '')
			.trim();
	}

	private parseCardsAsSeries(html: string, limit = 24): Anime[] {
		const bySeries = new Map<
			string,
			{ title: string; cover: string; latestEpisode?: number }
		>();

		const re =
			/<a class="clip-link" data-id="(\d+)" title="([^"]*)" href="([^"]+)"[\s\S]*?<img[^>]+src="([^"]+)"/gi;

		let m: RegExpExecArray | null;
		while ((m = re.exec(html)) !== null) {
			const title = m[2].trim();
			const cover = this.absUrl(m[4]);
			const lookBack = html.slice(Math.max(0, m.index - 500), m.index);
			const cats = Array.from(lookBack.matchAll(/category-([a-z0-9\-]+)/gi)).map(
				(x) => x[1].toLowerCase()
			);
			const seriesSlug =
				cats.find((c) => !SKIP_CATS.has(c) && c.length > 3) || null;
			if (!seriesSlug) continue;

			const ep = this.parseEpNum(title);
			const existing = bySeries.get(seriesSlug);
			if (!existing) {
				bySeries.set(seriesSlug, {
					title: this.cleanTitle(title) || title,
					cover,
					latestEpisode: ep
				});
			} else if (ep && (!existing.latestEpisode || ep > existing.latestEpisode)) {
				existing.latestEpisode = ep;
				existing.cover = cover || existing.cover;
			}
			if (bySeries.size >= limit * 3) break;
		}

		const out: Anime[] = [];
		for (const [id, v] of bySeries) {
			out.push({
				id,
				title: v.title,
				cover: v.cover,
				sourceId: this.id,
				...(v.latestEpisode != null ? { latestEpisode: v.latestEpisode } : {})
			});
			if (out.length >= limit) break;
		}
		return out;
	}

	async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
		const p = Math.max(1, Number(page) || 1);
		const path =
			p === 1 ? '/latest-hentai-posts/' : `/latest-hentai-posts/page/${p}/`;
		const html = await this.getHtml(path);
		let list = this.parseCardsAsSeries(html, 24);

		if (list.length < 24 && p === 1) {
			try {
				const html2 = await this.getHtml('/latest-hentai-posts/page/2/');
				const extra = this.parseCardsAsSeries(html2, 24);
				const seen = new Set(list.map((a) => a.id));
				for (const a of extra) {
					if (seen.has(a.id)) continue;
					seen.add(a.id);
					list.push(a);
					if (list.length >= 24) break;
				}
			} catch {
				/* ignore */
			}
		}
		return list.slice(0, 24);
	}

	async searchAnime(
		query: string,
		opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		const q = String(query || '').trim();
		if (!q) return [];
		const p = Math.max(1, Number(opts?.page) || 1);
		const path =
			p === 1
				? `/?s=${encodeURIComponent(q)}`
				: `/page/${p}/?s=${encodeURIComponent(q)}`;
		const html = await this.getHtml(path);
		return this.parseCardsAsSeries(html, 24);
	}

	async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
		const slug = this.cleanId(animeId).split('/')[0];

		if (slug.startsWith('post-')) {
			return this.detailsFromPost(slug.replace(/^post-/, ''), slug);
		}

		const html = await this.getHtml(`/series/${encodeURIComponent(slug)}/`);
		if (!html || /Just a moment/i.test(html) || html.length < 500) {
			return {
				id: slug,
				title: slug,
				cover: '',
				sourceId: this.id,
				description: '',
				genres: [],
				episodes: []
			};
		}

		const title =
			this.metaContent(html, 'og:title') ||
			this.tagText(html, 'h1') ||
			slug.replace(/-/g, ' ');
		const cover =
			this.metaContent(html, 'og:image') || this.firstClipImg(html) || '';
		const description =
			this.metaContent(html, 'description') ||
			this.metaContent(html, 'og:description') ||
			'';

		const episodes = this.parseSeriesEpisodes(html, slug);
		const latestEpisode =
			episodes.length > 0 ? Math.max(...episodes.map((e) => e.number)) : undefined;

		return {
			id: slug,
			title: this.cleanTitle(title.replace(/\s*-\s*MuchoHentai\s*$/i, '')),
			cover: this.absUrl(cover),
			sourceId: this.id,
			description: description.trim(),
			genres: this.parseGenres(html),
			type: 'OVA',
			totalEpisodes: episodes.length ? String(episodes.length) : undefined,
			latestEpisode,
			episodes
		};
	}

	private async detailsFromPost(
		postId: string,
		id: string
	): Promise<AnimeDetails> {
		const html = await this.getHtml(`/avH6Dh/${postId}`);
		const title =
			this.metaContent(html, 'og:title') ||
			this.tagText(html, 'h1') ||
			`Post ${postId}`;
		const cover = this.metaContent(html, 'og:image') || '';
		const epNum = this.parseEpNum(title) || 1;
		const lang = this.detectLang(title);
		const seriesHref = html.match(
			/href="https?:\/\/muchohentai\.com\/series\/([^"/]+)"/i
		);
		const seriesSlug = seriesHref ? seriesHref[1] : id;

		const ep: AnimeEpisode = {
			id: `${seriesSlug}/${postId}`,
			title: `Episode ${epNum}`,
			number: epNum,
			lang
		};

		return {
			id: seriesSlug,
			title: this.cleanTitle(title.replace(/\s*-\s*MuchoHentai\s*$/i, '')),
			cover: this.absUrl(cover),
			sourceId: this.id,
			description: '',
			genres: this.parseGenres(html),
			type: 'OVA',
			latestEpisode: epNum,
			episodes: [ep]
		};
	}

	private parseSeriesEpisodes(html: string, seriesSlug: string): AnimeEpisode[] {
		const out: AnimeEpisode[] = [];
		const seen = new Set<string>();
		const re =
			/<a class="clip-link" data-id="(\d+)" title="([^"]*)" href="([^"]+)"/gi;
		let m: RegExpExecArray | null;
		let auto = 0;

		while ((m = re.exec(html)) !== null) {
			const postId = m[1];
			if (seen.has(postId)) continue;
			seen.add(postId);

			const rawTitle = m[2].trim();
			const lookBack = html.slice(Math.max(0, m.index - 500), m.index);
			const cats = Array.from(lookBack.matchAll(/category-([a-z0-9\-]+)/gi)).map(
				(x) => x[1].toLowerCase()
			);
			const lang = this.detectLang(rawTitle, cats);
			auto += 1;
			const num = this.parseEpNum(rawTitle) || auto;

			out.push({
				id: `${seriesSlug}/${postId}`,
				title: this.parseEpNum(rawTitle) != null ? `Episode ${num}` : this.cleanTitle(rawTitle) || `Episode ${num}`,
				number: num,
				lang
			});
		}

		const langOrder = (l?: string) =>
			l === 'ja' ? 0 : l === 'en' ? 1 : l === 'es' ? 2 : 3;
		out.sort((a, b) => {
			const dn = a.number - b.number;
			if (dn !== 0) return dn;
			return langOrder(a.lang) - langOrder(b.lang);
		});
		return out;
	}

	private parseGenres(html: string): string[] {
		const genres: string[] = [];
		for (const m of html.matchAll(
			/href="https?:\/\/muchohentai\.com\/(?:tag|genre)\/([^"/]+)"[^>]*>([^<]+)/gi
		)) {
			const name = (m[2] || m[1]).trim();
			if (name && !genres.includes(name)) genres.push(name);
		}
		return genres.slice(0, 20);
	}

	private metaContent(html: string, name: string): string {
		const og = html.match(
			new RegExp(
				`<meta[^>]+(?:property|name)=["']${name}["'][^>]+content=["']([^"']+)["']`,
				'i'
			)
		);
		if (og) return og[1];
		const og2 = html.match(
			new RegExp(
				`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${name}["']`,
				'i'
			)
		);
		return og2 ? og2[1] : '';
	}

	private tagText(html: string, tag: string): string {
		const m = html.match(new RegExp(`<${tag}[^>]*>([^<]+)`, 'i'));
		return m ? m[1].trim() : '';
	}

	private firstClipImg(html: string): string {
		const m = html.match(
			/<a class="clip-link"[\s\S]*?<img[^>]+src="([^"]+)"/i
		);
		return m ? m[1] : '';
	}

	async getEpisodeStreams(
		episodeId: string,
		_options?: { resolveEmbeds?: boolean }
	): Promise<AnimeStreamSource[]> {
		const out: AnimeStreamSource[] = [];
		const seen = new Set<string>();
		const raw = this.cleanId(episodeId);

		let postId = '';
		const parts = raw.split('/');
		if (parts.length >= 2 && /^\d+$/.test(parts[parts.length - 1])) {
			postId = parts[parts.length - 1];
		} else if (/^\d+$/.test(raw)) {
			postId = raw;
		} else if (raw.startsWith('post-')) {
			postId = raw.replace(/^post-/, '');
		}
		if (!postId) return out;

		const html = await this.getHtml(`/avH6Dh/${postId}`);

		const filesMatch = html.match(/var\s+files\s*=\s*(\[[\s\S]*?\]);/);
		const serversMatch = html.match(/var\s+servers\s*=\s*(\[[\s\S]*?\]);/);

		let files: Array<{ file?: string }> = [];
		let servers: string[] = ['va01', 'va02'];
		try {
			if (filesMatch) files = JSON.parse(filesMatch[1]);
		} catch {
			/* ignore */
		}
		try {
			if (serversMatch) servers = JSON.parse(serversMatch[1].replace(/'/g, '"'));
		} catch {
			/* ignore */
		}

		for (const f of files) {
			const file = String(f.file || '').replace(/\\\//g, '/').trim();
			if (!file) continue;

			const urls = /^https?:\/\//i.test(file)
				? [file]
				: file.startsWith('//')
					? [`https:${file}`]
					: servers.map((srv) => {
							const path = file.startsWith('/') ? file : `/${file}`;
							return `https://${srv}.edge.tmncdn.io${path}`;
						});

			for (const url of urls) {
				if (seen.has(url)) continue;
				seen.add(url);
				out.push({
					label: new URL(url).hostname.split('.')[0].toUpperCase(),
					url,
					type: this.detectStreamType(url),
					headers: {
						Referer: `${this.baseUrl}/`,
						Origin: this.baseUrl
					}
				});
			}
		}

		const dl = html.match(
			/https?:\/\/downloads\.muchohentai\.com\/[^"'\s]+\.mp4/i
		);
		if (dl && !seen.has(dl[0])) {
			seen.add(dl[0]);
			out.push({
				label: 'Download MP4',
				url: dl[0],
				type: 'mp4',
				headers: {
					Referer: `${this.baseUrl}/`,
					Origin: this.baseUrl
				}
			});
		}

		return out;
	}
}

export default MuchohentaiSource;
