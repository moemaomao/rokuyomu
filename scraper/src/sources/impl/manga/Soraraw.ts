/**
 * Soraraw (soraraw.com) — Japanese manga raw
 *
 * - Homepage latest: __NEXT_DATA__ → data.results
 * - Pagination: /newest/page/{n}
 * - Detail: /manga/{slug}
 * - Chapter pages: {apiImage}/{mangaId}/{chapterId}.json  (XOR /fuCkYou!!!)
 * - Image path: AES-256-CTR decrypt of item.b with chapter.uuid as key
 * - Search: client index mangas_1.json … mangas_N.json (N dari config.json)
 *
 * Uses fetchWithCf via BaseSource.fetchHtml.
 */

import { createDecipheriv } from 'crypto';
import { BaseSource } from '../../BaseSource';
import type { Chapter, Manga, MangaDetails } from '../../types-manga';
import { fetchWithCf } from '../../../lib/fetchWithCf';
import { tagSoraScrambleUrl } from './canva2Descramble';

const PER_PAGE = 24;
const THUMB_BASE = 'https://i.mangaraw.lat';
const DEFAULT_IMAGE_CDN = 'https://lh2.rawcontent.top';
const DEFAULT_API_IMAGE = 'https://api.mangarawgo.site';
const XOR_KEY = '/fuCkYou!!!';
const AES_SALT = '202508055d0db38bae2e86cc41649f90';
const DEFAULT_SEARCH_INDEX_MAX = 25;

type SiteConfig = {
	apiImage?: string;
	catalogPages?: number;
};

type RawListItem = {
	id: number;
	name: string;
	author?: string;
	slug: string;
	thumbnail?: string;
	image?: string;
	img?: string;
	type?: string;
	c_name?: string | number | null;
	c_title?: string | null;
	updated_at?: string;
	c_published_at?: string;
	c_published?: string;
	is_adult?: string;
	genres?: number[] | { id: number; name: string }[];
	alt_names?: string;
	views?: number;
};

type RawChapter = {
	id: number;
	name?: string | number | null;
	title?: string | null;
	order?: string | number;
	path?: string;
	published_at?: string;
	updated_at?: string;
	schedule_open_at?: string | null;
	mode?: string;
};

type NextData = {
	props?: {
		pageProps?: {
			data?: {
				results?: RawListItem[];
				hot?: RawListItem[];
				pagination?: {
					total?: number;
					current_page?: number;
					per_page?: number;
					total_page?: number;
				};
				manga?: {
					id: number;
					name: string;
					author?: string;
					description?: string | null;
					content?: string | null;
					type?: string;
					slug: string;
					image?: string;
					updated_at?: string;
					published_at?: string | null;
					genres?: { id: number; name: string; slug?: string }[];
					names?: { id: number; name: string }[];
					chapters?: RawChapter[];
					is_adult?: string;
					mode?: string;
				};
				chapter?: {
					id: number | string;
					manga_id?: number | string;
					manga?: { id: number };
					mode?: string;
					token?: string;
					updated_at?: string;
					uuid?: string;
					_b?: string;
					_d?: string;
					_t?: string;
					_p?: string;
					path?: string;
					order?: string | number;
					title?: string | null;
					name?: string | number | null;
				};
				backChapter?: { path?: string; order?: string | number } | null;
				nextChapter?: { path?: string; order?: string | number } | null;
			};
		};
	};
};

export class SorarawSource extends BaseSource {
	meta = { flag: 'jp', lang: 'JP', isR18: true };
	id = 'soraraw';
	name = 'Soraraw';
	baseUrl = 'https://soraraw.com';

	protected override headers: Record<string, string> = {
		'User-Agent':
			'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
		Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7',
		'Accept-Encoding': 'gzip, deflate, br, zstd',
		'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
		'Cache-Control': 'no-cache',
		Pragma: 'no-cache',
		Priority: 'u=0, i',
		'Sec-CH-UA': '"Chromium";v="142", "Google Chrome";v="142", "Not_A Brand";v="99"',
		'Sec-CH-UA-Mobile': '?0',
		'Sec-CH-UA-Platform': '"Windows"',
		'Sec-Fetch-Dest': 'document',
		'Sec-Fetch-Mode': 'navigate',
		'Sec-Fetch-Site': 'same-origin',
		'Sec-Fetch-User': '?1',
		'Upgrade-Insecure-Requests': '1'
	};

	private readonly DEFAULT_LANG = 'ja';

	private siteConfig: SiteConfig | null = null;
	private apiImage = DEFAULT_API_IMAGE;
	private searchIndexMax = DEFAULT_SEARCH_INDEX_MAX;

	private absThumb(img?: string | null, thumbnail?: string | null): string {
		if (thumbnail && /^https?:\/\//i.test(thumbnail)) return thumbnail;
		if (img && /^https?:\/\//i.test(img)) return img;
		const name = (img || thumbnail || '').replace(/^\/+/, '');
		if (!name) return '';
		return `${THUMB_BASE}/${name}`;
	}

	private statusFromType(t?: string | null): string {
		const u = String(t || '').toLowerCase();
		if (u === 'complete' || u === 'completed' || u === '完結') return 'Completed';
		if (u === 'hiatus') return 'Hiatus';
		return 'Ongoing';
	}

	private parseNumber(v: unknown): number {
		if (typeof v === 'number' && Number.isFinite(v)) return v;
		const s = String(v ?? '').trim();
		const m = s.match(/(\d+(?:\.\d+)?)/);
		return m ? parseFloat(m[1]) : NaN;
	}

	private cleanChapterTitle(_raw: RawChapter, number: number): string {
		return `Chapter ${number}`;
	}

	private isChapterLocked(ch: RawChapter): boolean {
		const open = ch.schedule_open_at;
		if (open) {
			const t = Date.parse(open);
			if (Number.isFinite(t) && t > Date.now()) return true;
		}
		return false;
	}

	private extractNextData(html: string): NextData | null {
		const m = html.match(
			/<script id="__NEXT_DATA__" type="application\/json">(.*?)<\/script>/s
		);
		if (!m?.[1]) return null;
		try {
			return JSON.parse(m[1]) as NextData;
		} catch {
			return null;
		}
	}

	private mapListItem(it: RawListItem): Manga | null {
		const title = String(it.name || '').trim();
		const slug = String(it.slug || '').trim();
		if (!title || !slug) return null;

		const latest =
			it.c_name != null && it.c_name !== ''
				? String(it.c_name)
				: it.c_title
					? String(this.parseNumber(it.c_title) || it.c_title)
					: undefined;

		const updated =
			it.updated_at || it.c_published_at || it.c_published || undefined;

		return {
			id: `/manga/${slug}`,
			sourceId: this.id,
			title,
			cover: this.absThumb(it.image || it.img, it.thumbnail),
			type: 'manga',
			status: this.statusFromType(it.type),
			latestChapter: latest,
			lang: this.DEFAULT_LANG,
			updatedAt: updated ? Date.parse(updated) || undefined : undefined
		};
	}

	private parseDescription(raw: string | null | undefined): string {
		if (!raw) return '';
		const s = String(raw).trim();
		if (!s) return '';
		if (s.startsWith('{')) {
			try {
				const j = JSON.parse(s) as {
					blocks?: { type?: string; data?: { text?: string } }[];
				};
				if (Array.isArray(j.blocks)) {
					return j.blocks
						.map((b) => (b?.data?.text || '').replace(/<[^>]+>/g, '').trim())
						.filter(Boolean)
						.join('\n\n');
				}
			} catch {
				/* fallthrough */
			}
		}
		return s.replace(/<[^>]+>/g, '').trim();
	}

	private xorDecryptBase64(payload: string, key: string): string {
		const b64 = payload.replace(/-/g, '+').replace(/_/g, '/');
		const pad = '='.repeat((4 - (b64.length % 4)) % 4);
		const buf = Buffer.from(b64 + pad, 'base64');
		const kb = Buffer.from(key, 'utf8');
		const out = Buffer.alloc(buf.length);
		for (let i = 0; i < buf.length; i++) {
			out[i] = buf[i] ^ kb[i % kb.length];
		}
		return out
			.toString('utf8')
			.replace(/^\uFEFF/, '')
			.replace(/\u0000/g, '')
			.trim();
	}

	private decryptImagePath(encrypted: string, uuidHex: string): string {
		const key = Buffer.from(uuidHex, 'hex');
		if (key.length !== 32) {
			throw new Error(`Soraraw: invalid uuid key length ${key.length}`);
		}
		const salt = Buffer.from(AES_SALT, 'utf8');
		const b64 = encrypted.replace(/-/g, '+').replace(/_/g, '/');
		const pad = '='.repeat((4 - (b64.length % 4)) % 4);
		const data = Buffer.from(b64 + pad, 'base64');
		const xored = Buffer.alloc(data.length);
		for (let i = 0; i < data.length; i++) {
			xored[i] = data[i] ^ salt[i % salt.length];
		}
		const iv = xored.subarray(0, 16);
		const ct = xored.subarray(16);
		const decipher = createDecipheriv('aes-256-ctr', key, iv);
		return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
	}

	private async fetchJsonUrl<T>(url: string): Promise<T> {
		const html = await fetchWithCf(url, {
			headers: {
				...this.headers,
				Accept: 'application/json, text/plain, */*',
				'Accept-Encoding': 'gzip, deflate, br, zstd',
				'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
				Referer: this.baseUrl,
				'Sec-Fetch-Dest': 'empty',
				'Sec-Fetch-Mode': 'cors',
				'Sec-Fetch-Site': 'same-origin'
			}
		});
		return JSON.parse(html) as T;
	}

	private async ensureSiteConfig(): Promise<void> {
		if (this.siteConfig) return;
		try {
			const cfg = await this.fetchJsonUrl<SiteConfig>(`${this.baseUrl}/config.json`);
			this.siteConfig = cfg || {};
			if (cfg?.apiImage) this.apiImage = cfg.apiImage.replace(/\/+$/, '');
			if (typeof cfg?.catalogPages === 'number' && cfg.catalogPages > 0) {
				this.searchIndexMax = Math.min(cfg.catalogPages, 40);
			}
		} catch {
			// fallback ke nilai default
			this.siteConfig = {};
		}
	}

	private latestMergedCache: RawListItem[] | null = null;

	private itemUpdatedTs(it: RawListItem): number {
		const raw = it.c_published_at || it.c_published || it.updated_at || '';
		const t = Date.parse(String(raw));
		return Number.isFinite(t) ? t : 0;
	}

	private async buildLatestMerged(): Promise<RawListItem[]> {
		if (this.latestMergedCache) return this.latestMergedCache;

		await this.ensureSiteConfig();

		const bySlug = new Map<string, RawListItem>();

		for (let sitePage = 1; sitePage <= 5; sitePage++) {
			const path = sitePage <= 1 ? '/newest' : `/newest/page/${sitePage}`;
			try {
				const html = await this.fetchHtml(path);
				const next = this.extractNextData(html);
				const results = next?.props?.pageProps?.data?.results;
				if (!Array.isArray(results) || !results.length) break;
				for (const it of results) {
					const slug = String(it.slug || '');
					if (!slug) continue;
					bySlug.set(slug, it);
				}
			} catch {
				break;
			}
		}

		const index = await this.loadSearchIndex();
		for (const it of index) {
			const slug = String(it.slug || '');
			if (!slug) continue;
			const prev = bySlug.get(slug);
			if (!prev || this.itemUpdatedTs(it) >= this.itemUpdatedTs(prev)) {
				bySlug.set(slug, it);
			}
		}

		const merged = Array.from(bySlug.values()).sort(
			(a, b) => this.itemUpdatedTs(b) - this.itemUpdatedTs(a)
		);
		this.latestMergedCache = merged;
		return merged;
	}

	async getLatestManga(
		page: number,
		_opts?: { lang?: string; type?: string }
	): Promise<Manga[]> {
		const p = Math.max(1, page | 0);
		const merged = await this.buildLatestMerged();
		const start = (p - 1) * PER_PAGE;
		return merged
			.slice(start, start + PER_PAGE)
			.map((it) => this.mapListItem(it))
			.filter((x): x is Manga => !!x);
	}

	private searchIndexCache: RawListItem[] | null = null;

	private async loadSearchIndex(): Promise<RawListItem[]> {
		if (this.searchIndexCache) return this.searchIndexCache;

		await this.ensureSiteConfig();

		const all: RawListItem[] = [];
		for (let i = 1; i <= this.searchIndexMax; i++) {
			try {
				const data = await this.fetchJsonUrl<{ list?: RawListItem[] }>(
					`${this.baseUrl}/mangas_${i}.json`
				);
				if (!data?.list?.length) break;
				all.push(...data.list);
			} catch {
				break;
			}
		}
		this.searchIndexCache = all;
		return all;
	}

	async searchManga(
		query: string,
		opts?: { page?: number; lang?: string; type?: string }
	): Promise<Manga[]> {
		const q = query.trim().toLowerCase();
		if (!q) return [];
		const page = Math.max(1, opts?.page ?? 1);
		const index = await this.loadSearchIndex();

		const matched = index.filter((it) => {
			const name = String(it.name || '').toLowerCase();
			const alt = String(it.alt_names || '').toLowerCase();
			const author = String(it.author || '').toLowerCase();
			const slug = String(it.slug || '').toLowerCase();
			return (
				name.includes(q) ||
				alt.includes(q) ||
				author.includes(q) ||
				slug.includes(q)
			);
		});

		const start = (page - 1) * PER_PAGE;
		return matched
			.slice(start, start + PER_PAGE)
			.map((it) => this.mapListItem(it))
			.filter((x): x is Manga => !!x);
	}

	async getMangaDetails(
		mangaId: string,
		_opts?: { lang?: string }
	): Promise<MangaDetails> {
		let path = mangaId.startsWith('/') ? mangaId : `/${mangaId}`;
		if (!path.startsWith('/manga/')) {
			path = `/manga/${path.replace(/^\/+/, '')}`;
		}
		path = path.replace(/\/+$/, '');

		const html = await this.fetchHtml(path);
		const next = this.extractNextData(html);
		const m = next?.props?.pageProps?.data?.manga;
		if (!m?.slug) {
			throw new Error(`Soraraw: manga not found for ${mangaId}`);
		}

		const authors = String(m.author || '')
			.split(/[,、]/)
			.map((s) => s.trim())
			.filter(Boolean);

		const altTitles = (m.names || [])
			.map((n) => String(n.name || '').trim())
			.filter(Boolean);

		const genres = (m.genres || [])
			.map((g) => String(g.name || '').trim())
			.filter(Boolean);

		const description =
			this.parseDescription(m.content) ||
			this.parseDescription(m.description) ||
			(altTitles.length ? altTitles.join(' / ') : '');

		const chapters: Chapter[] = [];
		const seen = new Set<string>();
		for (const ch of m.chapters || []) {
			const num =
				this.parseNumber(ch.name) ||
				this.parseNumber(ch.order) ||
				this.parseNumber(ch.title) ||
				chapters.length + 1;

			let id: string;
			if (ch.path) {
				const pm = String(ch.path).match(/^(.+)-ch-(.+)$/i);
				if (pm) {
					id = `/manga/${pm[1]}/ch-${pm[2]}`;
				} else {
					id = `/manga/${m.slug}/ch-${num}`;
				}
			} else {
				id = `/manga/${m.slug}/ch-${num}`;
			}

			if (seen.has(id)) continue;
			seen.add(id);

			const locked = this.isChapterLocked(ch);
			chapters.push({
				id,
				title: this.cleanChapterTitle(ch, num),
				number: num,
				date: (ch.published_at || ch.updated_at || '').slice(0, 10) || undefined,
				lang: this.DEFAULT_LANG,
				isLocked: locked || undefined
			});
		}

		return {
			id: `/manga/${m.slug}`,
			sourceId: this.id,
			title: String(m.name || '').trim(),
			cover: this.absThumb(m.image, null),
			type: 'manga',
			status: this.statusFromType(m.type),
			lang: this.DEFAULT_LANG,
			description,
			authors,
			genres,
			chapters,
			...(altTitles.length ? ({ altTitles } as object) : {}),
			...(m.published_at ? { release: String(m.published_at).slice(0, 10) } : {}),
			...(authors[1] ? ({ artists: [authors[1]] } as object) : {})
		} as MangaDetails;
	}

	private parseChapterParts(chapterId: string): { slug: string; chKey: string } {
		const id = chapterId.replace(/^\/+/, '');
		const m = id.match(/^(?:manga\/)?([^/]+)\/ch-(.+)$/i);
		if (m) return { slug: m[1], chKey: m[2] };
		const m2 = id.match(/^(.+)-ch-(.+)$/i);
		if (m2) return { slug: m2[1], chKey: m2[2] };
		return { slug: id, chKey: '' };
	}

	async getChapterPages(chapterId: string): Promise<string[]> {
		const { slug, chKey } = this.parseChapterParts(chapterId);
		if (!slug || !chKey) {
			throw new Error(`Soraraw: invalid chapter id ${chapterId}`);
		}

		await this.ensureSiteConfig();

		const path = `/manga/${slug}/ch-${chKey}`;
		const html = await this.fetchHtml(path);
		const next = this.extractNextData(html);
		const ch = next?.props?.pageProps?.data?.chapter;
		if (!ch?.id) {
			throw new Error(`Soraraw: chapter not found ${path}`);
		}

		const mangaId = ch.manga_id ?? ch.manga?.id;
		const chapterNumericId = ch.id;
		const uuid = String(ch.uuid || '').trim();
		if (mangaId == null) {
			throw new Error(`Soraraw: missing manga id for chapter ${path}`);
		}
		if (!uuid || uuid.length !== 64) {
			throw new Error(`Soraraw: missing/invalid chapter uuid for ${path}`);
		}

		const t = ch.updated_at ? Date.parse(ch.updated_at) || Date.now() : Date.now();
		const apiUrl = `${this.apiImage}/${mangaId}/${chapterNumericId}.json?t=${t}`;

		let payload: { d?: string };
		try {
			payload = await this.fetchJsonUrl<{ d?: string }>(apiUrl);
		} catch (e) {
			throw new Error(
				`Soraraw: failed to fetch image list ${apiUrl}: ${(e as Error).message}`
			);
		}

		if (!payload?.d) {
			throw new Error(`Soraraw: empty image payload for ${apiUrl}`);
		}

		const decrypted = this.xorDecryptBase64(payload.d, XOR_KEY);
		let images: { id?: number; order?: number; b?: string; d?: string; t?: string }[];
		try {
			images = JSON.parse(decrypted);
		} catch {
			throw new Error('Soraraw: failed to parse decrypted image list');
		}

		if (!Array.isArray(images) || !images.length) {
			return [];
		}

		const cdn = (ch._b || DEFAULT_IMAGE_CDN).replace(/\/+$/, '');
		const sorted = images
			.slice()
			.sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));

		const pages: string[] = [];
		for (const im of sorted) {
			const enc = im.b || im.d || im.t;
			if (!enc) continue;
			try {
				const rel = this.decryptImagePath(enc, uuid).replace(/^\/+/, '');
				pages.push(`${cdn}/${rel}`);
			} catch {
				if (im.id != null && im.order != null) {
					const order = Number(im.order) || 0;
					pages.push(
						`${cdn}/c${chapterNumericId}/${String(order).padStart(3, '0')}_${im.id}.webp`
					);
				}
			}
		}

		const mode = ch.mode;
		if (mode === 'canva' || mode === 'canva2') {
			const token = String(ch.token || '').trim();
			if (mode === 'canva' && !token) {
				throw new Error(
					`Soraraw: missing canva token for chapter ${chapterNumericId}`
				);
			}
			return pages.map((url) =>
				tagSoraScrambleUrl(url, mode, chapterNumericId, token)
			);
		}
		return pages;
	}
}