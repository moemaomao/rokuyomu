/**
 * Mangarsw (mangarsw.com) — Japanese manga raw
 *
 * Sibling of Soraraw (same CDN / image pipeline).
 * - Homepage latest: __NEXT_DATA__ → data.results (slice to 24)
 * - Pagination: /page/{n}
 * - Detail: /series/{slug} → chapters (clean number titles, lock badge)
 * - Chapter pages: api.mangarawgo.site/{mangaId}/{chapterId}.json (XOR /fuCkYou!!!)
 * - Image path: AES-256-CTR decrypt of item.b with chapter.uuid as key
 * - Search: /search?q= → __NEXT_DATA__ data list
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
const IMAGE_CDN = 'https://lh2.rawcontent.top';
const API_IMAGE = 'https://api.mangarawgo.site';
const XOR_KEY = '/fuCkYou!!!';
const AES_SALT = '202508055d0db38bae2e86cc41649f90';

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
};

type RawChapter = {
	id: number;
	name?: string | number | null;
	title?: string | null;
	order?: string | number;
	path?: string;
	path_ja?: string;
	published_at?: string;
	updated_at?: string;
	schedule_open_at?: string | null;
	mode?: string;
	jump?: boolean;
};

type NextData = {
	props?: {
		pageProps?: {
			data?:
				| {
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
							path?: string;
							order?: string | number;
							title?: string | null;
							name?: string | number | null;
						};
						backChapter?: { path?: string; path_ja?: string; order?: string | number } | null;
						nextChapter?: { path?: string; path_ja?: string; order?: string | number } | null;
				  }
				| RawListItem[];
		};
	};
};

export class MangarswSource extends BaseSource {
	meta = { flag: 'jp', lang: 'JP', isR18: true };
	id = 'mangarsw';
	name = 'Mangarsw';
	baseUrl = 'https://mangarsw.com';

	private readonly DEFAULT_LANG = 'ja';

	protected override async fetchHtml(path: string): Promise<string> {
		const toUrl = (raw: string): string => {
			if (/^https?:\/\//i.test(raw)) {
				try {
					const u = new URL(raw);
					u.pathname = u.pathname
						.split('/')
						.map((seg) => {
							if (!seg) return seg;
							try {
								return encodeURIComponent(decodeURIComponent(seg));
							} catch {
								return encodeURIComponent(seg);
							}
						})
						.join('/');
					return u.toString();
				} catch {
					return raw;
				}
			}
			const parts = raw.split('/');
			const encoded = parts
				.map((seg, i) => {
					if (i === 0 && seg === '') return '';
					if (!seg) return seg;
					try {
						return encodeURIComponent(decodeURIComponent(seg));
					} catch {
						return encodeURIComponent(seg);
					}
				})
				.join('/');
			return `${this.baseUrl}${encoded.startsWith('/') ? encoded : `/${encoded}`}`;
		};
		const url = toUrl(path);
		return fetchWithCf(url, {
			headers: {
				...this.headers,
				Referer: this.baseUrl,
				'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8'
			}
		});
	}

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
		return String(number);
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
			id: `/series/${slug}`,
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
			throw new Error(`Mangarsw: invalid uuid key length ${key.length}`);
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
				Accept: 'application/json,text/plain,*/*',
				Referer: this.baseUrl
			}
		});
		return JSON.parse(html) as T;
	}

	async getLatestManga(
		page: number,
		_opts?: { lang?: string; type?: string }
	): Promise<Manga[]> {
		const p = Math.max(1, Number(page) || 1);
		const path = p <= 1 ? '/' : `/page/${p}`;
		try {
			const html = await this.fetchHtml(path);
			const next = this.extractNextData(html);
			const results = next?.props?.pageProps?.data;
			const list: RawListItem[] = Array.isArray(results)
				? results
				: (results as { results?: RawListItem[] })?.results || [];

			const out = list
				.map((it) => this.mapListItem(it))
				.filter((x): x is Manga => !!x)
				.slice(0, PER_PAGE);

			console.log(`[mangarsw] latest page=${p} → ${out.length}`);
			return out;
		} catch (e) {
			console.error('[mangarsw] getLatestManga', e);
			return [];
		}
	}

	async searchManga(
		query: string,
		opts?: { page?: number; lang?: string; type?: string }
	): Promise<Manga[]> {
		const q = (query || '').trim();
		const page = Math.max(1, opts?.page ?? 1);
		if (!q) return this.getLatestManga(page, opts);

		try {
			const path = `/search?q=${encodeURIComponent(q)}${page > 1 ? `&page=${page}` : ''}`;
			const html = await this.fetchHtml(path);
			const next = this.extractNextData(html);
			const data = next?.props?.pageProps?.data;
			const list: RawListItem[] = Array.isArray(data)
				? data
				: (data as { results?: RawListItem[] })?.results || [];

			const out = list
				.map((it) => this.mapListItem(it))
				.filter((x): x is Manga => !!x)
				.slice(0, PER_PAGE);

			console.log(`[mangarsw] search "${q}" page=${page} → ${out.length}`);
			return out;
		} catch (e) {
			console.error('[mangarsw] searchManga', e);
			return [];
		}
	}

	async getMangaDetails(
		mangaId: string,
		_opts?: { lang?: string }
	): Promise<MangaDetails> {
		let path = mangaId.startsWith('/') ? mangaId : `/${mangaId}`;
		if (path.includes('/episodes/')) {
			const ep = path.split('/episodes/')[1] || '';
			const base = ep
				.replace(/-\d+(?:\.\d+)?話-raw$/i, '')
				.replace(/-raw-\d+(?:\.\d+)?話$/i, '')
				.replace(/-raw$/i, '');
			path = `/series/${base}-raw`;
		} else if (!path.startsWith('/series/')) {
			path = `/series/${path.replace(/^\/+/, '')}`;
		}
		path = path.replace(/\/+$/, '');

		const html = await this.fetchHtml(path);
		const next = this.extractNextData(html);
		const data = next?.props?.pageProps?.data;
		const m = !Array.isArray(data) ? data?.manga : undefined;
		if (!m?.slug) {
			throw new Error(`Mangarsw: manga not found for ${mangaId}`);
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

		const descriptionParts = [
			altTitles.length ? `Alt: ${altTitles.join(' / ')}` : '',
			this.parseDescription(m.content) || this.parseDescription(m.description)
		].filter(Boolean);

		const chapters: Chapter[] = [];
		const seen = new Set<string>();

		const rawChapters = [...(m.chapters || [])].sort((a, b) => {
			const na = this.parseNumber(a.name) || this.parseNumber(a.order) || 0;
			const nb = this.parseNumber(b.name) || this.parseNumber(b.order) || 0;
			return nb - na;
		});

		const titleBase = String(m.slug || '').replace(/-raw$/i, '');

		for (const ch of rawChapters) {
			const num =
				this.parseNumber(ch.name) ||
				this.parseNumber(ch.order) ||
				this.parseNumber(ch.title) ||
				chapters.length + 1;

			const id = `/episodes/${titleBase}-${num}話-raw`;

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
			id: `/series/${m.slug}`,
			sourceId: this.id,
			title: String(m.name || '').trim(),
			cover: this.absThumb(m.image, null),
			type: 'manga',
			status: this.statusFromType(m.type),
			lang: this.DEFAULT_LANG,
			description: descriptionParts.join('\n\n'),
			authors,
			genres,
			chapters,
			latestChapter: chapters[0]?.number
		};
	}

	async getChapterPages(chapterId: string): Promise<string[]> {
		let path = chapterId.startsWith('/') ? chapterId : `/${chapterId}`;
		if (!path.startsWith('/episodes/')) {
			path = `/episodes/${path.replace(/^\/+/, '')}`;
		}

		const html = await this.fetchHtml(path);
		const next = this.extractNextData(html);
		const data = next?.props?.pageProps?.data;
		const ch = !Array.isArray(data) ? data?.chapter : undefined;
		if (!ch?.id) {
			throw new Error(`Mangarsw: chapter not found ${path}`);
		}

		const mangaId = ch.manga_id ?? ch.manga?.id;
		const chapterNumericId = ch.id;
		const uuid = String(ch.uuid || '').trim();
		if (mangaId == null) {
			throw new Error(`Mangarsw: missing manga id for chapter ${path}`);
		}
		if (!uuid || uuid.length !== 64) {
			throw new Error(`Mangarsw: missing/invalid chapter uuid for ${path}`);
		}

		const t = ch.updated_at ? Date.parse(ch.updated_at) || Date.now() : Date.now();
		const apiUrl = `${API_IMAGE}/${mangaId}/${chapterNumericId}.json?t=${t}`;

		let payload: { d?: string };
		try {
			payload = await this.fetchJsonUrl<{ d?: string }>(apiUrl);
		} catch (e) {
			throw new Error(
				`Mangarsw: failed to fetch image list ${apiUrl}: ${(e as Error).message}`
			);
		}

		if (!payload?.d) {
			throw new Error(`Mangarsw: empty image payload for ${apiUrl}`);
		}

		const decrypted = this.xorDecryptBase64(payload.d, XOR_KEY);
		let images: {
			id?: number;
			order?: number;
			b?: string;
			d?: string;
			t?: string;
		}[];
		try {
			images = JSON.parse(decrypted);
		} catch {
			throw new Error('Mangarsw: failed to parse decrypted image list');
		}

		if (!Array.isArray(images) || !images.length) {
			return [];
		}

		const cdn = (ch._b || IMAGE_CDN).replace(/\/+$/, '');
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
					`Mangarsw: missing canva token for chapter ${chapterNumericId}`
				);
			}
			return pages.map((url) =>
				tagSoraScrambleUrl(url, mode, chapterNumericId, token)
			);
		}

		console.log(`[mangarsw] ${pages.length} pages → ${path}`);
		return pages;
	}
}

export default MangarswSource;
