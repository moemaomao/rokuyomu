/**
 * Hentai.tv (https://hentai.tv)
 *
 * Public JSON API (no CF challenge on these endpoints):
 *   Latest  : GET /api/browse?page={n}&sort=latest
 *             → { videos: Video[], total, pages }  (~28 per page)
 *   Search  : GET /api/search?q={query}&page={n}
 *             → { videos: Video[] }
 *
 * HTML (via fetchWithCf):
 *   Series  : /series/{titleSlug}   — episode grid + studio/brand
 *   Watch   : /hentai/{slug}        — iframe nhplayer.com
 *
 * ID format:
 *   anime   : /series/{titleSlug}
 *   episode : /hentai/{slug}
 *
 * Streams: embed iframe (nhplayer) same as the site.
 * Download: none exposed by the site (embed only); field left ready if
 *           a direct mp4/m3u8 appears in the page later.
 */

import * as cheerio from 'cheerio';
import { BaseAnimeSource } from '../../BaseAnimeSource';
import type {
    Anime,
    AnimeDetails,
    AnimeEpisode,
    AnimeStreamSource,
    IAnimeSource
} from '../../types-anime';

const PER_PAGE = 24;

type HtVideo = {
    id?: string;
    slug?: string;
    title?: string;
    titleSlug?: string;
    titleId?: string;
    ep?: number;
    views?: number;
    likes?: number;
    dislikes?: number;
    rating?: number;
    censored?: boolean;
    brand?: string;
    quality?: string;
    year?: number;
    language?: string;
    duration?: string;
    tags?: string[];
    cover?: string;
    thumb?: string;
    backdrop?: string;
    featureImage?: string;
    embedUrl?: string;
    description?: string;
    releasedAt?: string;
    seoTitle?: string;
    seoDescription?: string;
};

type BrowseResponse = {
    videos?: HtVideo[];
    total?: number;
    pages?: number;
};

type SearchResponse = {
    videos?: HtVideo[];
};

export class HentaiTvSource extends BaseAnimeSource implements IAnimeSource {
	meta = { flag: 'gb', lang: 'EN', isR18: true };
    id = 'hentaitv';
    name = 'Hentai.tv';
    baseUrl = 'https://hentai.tv';

    private absUrl(path: string): string {
        if (!path) return '';
        if (/^https?:\/\//i.test(path)) return path;
        if (path.startsWith('//')) return `https:${path}`;
        return `${this.baseUrl}${path.startsWith('/') ? '' : '/'}${path}`;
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

    private seriesId(titleSlug: string): string {
        return `/series/${titleSlug}`;
    }

    private episodeId(slug: string): string {
        return `/hentai/${slug}`;
    }

    private parseSeriesSlug(animeId: string): string {
        const id = this.cleanId(animeId);
        const m = id.match(/\/series\/([^/]+)/i);
        if (m?.[1]) return decodeURIComponent(m[1]);
        return id.replace(/^\//, '');
    }

    private parseEpisodeSlug(episodeId: string): string {
        const id = this.cleanId(episodeId);
        const m = id.match(/\/hentai\/([^/]+)/i);
        if (m?.[1]) return decodeURIComponent(m[1]);
        return id.replace(/^\//, '');
    }

    private async apiGet<T>(path: string): Promise<T> {
        const url = this.absUrl(path);
        const html = await this.fetchHtml(url);
        try {
            return JSON.parse(html) as T;
        } catch {
            throw new Error(`Hentai.tv: invalid JSON from ${path}`);
        }
    }

    private mapVideoToAnime(v: HtVideo): Anime | null {
        const titleSlug = String(v.titleSlug || '').trim();
        const title = String(v.title || '').trim();
        if (!titleSlug || !title) return null;

        const cover = this.absUrl(
            v.featureImage || v.cover || v.thumb || v.backdrop || ''
        );
        const ep = typeof v.ep === 'number' ? v.ep : undefined;
        const year = typeof v.year === 'number' ? v.year : undefined;
        const released = v.releasedAt ? Date.parse(v.releasedAt) : undefined;

        return {
            id: this.seriesId(titleSlug),
            title,
            cover,
            sourceId: this.id,
            type: 'hentai',
            status: undefined,
            latestEpisode: ep,
            year,
            updatedAt: Number.isFinite(released) ? released : undefined
        };
    }

    /** Unique by titleSlug, keep first (newest) occurrence. */
    private uniqueSeries(videos: HtVideo[], limit = PER_PAGE): Anime[] {
        const seen = new Set<string>();
        const out: Anime[] = [];
        for (const v of videos) {
            const slug = String(v.titleSlug || '').trim();
            if (!slug || seen.has(slug)) continue;
            seen.add(slug);
            const mapped = this.mapVideoToAnime(v);
            if (mapped) out.push(mapped);
            if (out.length >= limit) break;
        }
        return out;
    }

    async getLatestAnime(
        page: number,
        _opts?: { type?: string }
    ): Promise<Anime[]> {
        const p = Math.max(1, Number(page) || 1);
        const collected: HtVideo[] = [];
        const startApiPage = p;
        const maxApiPages = 3;

        for (let i = 0; i < maxApiPages; i++) {
            const apiPage = startApiPage + i;
            const data = await this.apiGet<BrowseResponse>(
                `/api/browse?page=${apiPage}&sort=latest`
            );
            const list = Array.isArray(data.videos) ? data.videos : [];
            if (!list.length) break;
            collected.push(...list);
            if (this.uniqueSeries(collected, PER_PAGE).length >= PER_PAGE) break;
        }

        const uniqueAll = this.uniqueSeries(collected, PER_PAGE * 2);
        if (p <= 1) return uniqueAll.slice(0, PER_PAGE);

        const data = await this.apiGet<BrowseResponse>(
            `/api/browse?page=${p}&sort=latest`
        );
        return this.uniqueSeries(data.videos || [], PER_PAGE);
    }

    async searchAnime(
        query: string,
        opts?: { page?: number; type?: string }
    ): Promise<Anime[]> {
        const q = query.trim();
        if (!q) return [];
        const page = Math.max(1, opts?.page ?? 1);
        const data = await this.apiGet<SearchResponse>(
            `/api/search?q=${encodeURIComponent(q)}&page=${page}`
        );
        return this.uniqueSeries(data.videos || [], PER_PAGE);
    }

    async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
        const titleSlug = this.parseSeriesSlug(animeId);
        if (!titleSlug) {
            throw new Error(`Hentai.tv: invalid series id ${animeId}`);
        }

        const search = await this.apiGet<SearchResponse>(
            `/api/search?q=${encodeURIComponent(titleSlug)}&page=1`
        );
        let videos = (search.videos || []).filter(
            (v) => String(v.titleSlug || '') === titleSlug
        );

        if (!videos.length) {
            const words = titleSlug.replace(/-/g, ' ');
            const search2 = await this.apiGet<SearchResponse>(
                `/api/search?q=${encodeURIComponent(words)}&page=1`
            );
            videos = (search2.videos || []).filter(
                (v) => String(v.titleSlug || '') === titleSlug
            );
        }

        let htmlBrand = '';
        let htmlTotalEps = '';
        let htmlCover = '';
        const htmlEpisodes: AnimeEpisode[] = [];
        try {
            const html = await this.fetchHtml(`/series/${titleSlug}`);
            const $ = cheerio.load(html);

            htmlBrand =
                $('.card-brand, .series-brand, .brand').first().text().trim() ||
                $('span:contains("Tnk"), span:contains("Pink Pineapple")')
                    .first()
                    .text()
                    .trim() ||
                '';

            const bodyText = $('main, .content, .page').text();
            const totalMatch = bodyText.match(/(\d+)\s*episodes?/i);
            if (totalMatch) htmlTotalEps = totalMatch[1];

            $('img.poster-img, .poster-img, .series-cover img')
                .first()
                .each((_, el) => {
                    const src = $(el).attr('src') || '';
                    if (src) htmlCover = this.absUrl(src);
                });

            $('button.card, a.card, .card').each((_, el) => {
                const $card = $(el);
                const titleText = $card.find('.card-title').text().replace(/\s+/g, ' ').trim();
                const epBadge = $card.find('.badge, .card-ep').text();
                const epMatch = epBadge.match(/EP\s*(\d+(?:\.\d+)?)/i) || titleText.match(/EP\s*(\d+(?:\.\d+)?)/i);
                const epNum = epMatch ? parseFloat(epMatch[1]) : NaN;
                if (!Number.isFinite(epNum)) return;

                const slugGuess = `${titleSlug}-episode-${epNum}`;
                htmlEpisodes.push({
                    id: this.episodeId(slugGuess),
                    title: `Episode ${epNum}`,
                    number: epNum
                });
            });
        } catch {
            /* series page optional */
        }

        const byEp = new Map<number, HtVideo>();
        for (const v of videos) {
            const ep = typeof v.ep === 'number' ? v.ep : 0;
            if (!byEp.has(ep) || (v.releasedAt && !byEp.get(ep)?.releasedAt)) {
                byEp.set(ep, v);
            }
        }

        const episodes: AnimeEpisode[] = [];
        const seenEp = new Set<number>();

        for (const [ep, v] of [...byEp.entries()].sort((a, b) => b[0] - a[0])) {
            if (seenEp.has(ep)) continue;
            seenEp.add(ep);
            const slug = String(v.slug || `${titleSlug}-episode-${ep}`);
            episodes.push({
                id: this.episodeId(slug),
                title: `Episode ${ep}`,
                number: ep,
                date: v.releasedAt ? String(v.releasedAt).slice(0, 10) : undefined
            });
        }

        for (const he of htmlEpisodes) {
            if (seenEp.has(he.number)) continue;
            seenEp.add(he.number);
            episodes.push(he);
        }
        episodes.sort((a, b) => b.number - a.number);

        const sample = videos[0] || byEp.values().next().value;
        const title =
            String(sample?.title || titleSlug.replace(/-/g, ' ')).trim() || titleSlug;
        const cover = this.absUrl(
            htmlCover ||
                sample?.featureImage ||
                sample?.cover ||
                sample?.thumb ||
                ''
        );
        const description = String(sample?.description || '').trim();
        const genres = Array.from(
            new Set(
                videos.flatMap((v) => (Array.isArray(v.tags) ? v.tags : [])).map((t) => String(t).trim()).filter(Boolean)
            )
        );
        const brand = String(sample?.brand || htmlBrand || '').trim();
        const studios = brand ? [brand] : undefined;
        const producers = studios;
        const year = sample?.year;
        const duration = sample?.duration;
        const score =
            typeof sample?.rating === 'number' ? String(sample.rating) : undefined;
        const released = sample?.releasedAt
            ? String(sample.releasedAt).slice(0, 10)
            : undefined;
        const totalEpisodes =
            htmlTotalEps ||
            (episodes.length
                ? String(Math.max(...episodes.map((e) => e.number)))
                : undefined);
        const latestEpisode = episodes[0]?.number;
        const censoredFlags = videos.map((v) => v.censored);
        const synonyms: string[] = [];
        if (sample?.censored === false) synonyms.push('Uncensored');
        if (sample?.censored === true) synonyms.push('Censored');
        if (sample?.quality) synonyms.push(sample.quality);
        if (sample?.language) synonyms.push(sample.language);

        return {
            id: this.seriesId(titleSlug),
            title,
            cover,
            sourceId: this.id,
            type: 'hentai',
            status: episodes.length >= Number(totalEpisodes || 0) && Number(totalEpisodes) > 0
                ? 'Completed'
                : 'Ongoing',
            latestEpisode,
            year,
            description,
            genres,
            studios,
            producers,
            duration,
            totalEpisodes,
            released,
            score,
            synonyms: synonyms.length ? synonyms : undefined,
            episodes
        };
    }

    async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
    const slug = this.parseEpisodeSlug(episodeId);
    if (!slug) {
        throw new Error(`Hentai.tv: invalid episode id ${episodeId}`);
    }

    const streams: AnimeStreamSource[] = [];
    const seen = new Set<string>();

    const push = (label: string, url: string, type: 'embed' | 'mp4' | 'hls' | 'download') => {
        const abs = this.absUrl(url);
        if (!abs || seen.has(abs)) return;
        if (/adtng|doubleclick|googlesyndication|chatango|discord/i.test(abs)) return;
        seen.add(abs);
        streams.push({
            label,
            url: abs,
            type,
            headers: { Referer: `${this.baseUrl}/` }
        });
    };

    let embedUrl = '';
    try {
        const search = await this.apiGet<SearchResponse>(
            `/api/search?q=${encodeURIComponent(slug)}&page=1`
        );
        const match =
            (search.videos || []).find((v) => v.slug === slug) ||
            (search.videos || []).find((v) =>
                String(v.slug || '').includes(slug.replace(/-episode-\d+$/i, ''))
            );
        if (match?.embedUrl) {
            embedUrl = match.embedUrl;
            push(
                match.quality ? `nhplayer ${match.quality}` : 'nhplayer',
                match.embedUrl,
                'embed'
            );
        }
    } catch { /* continue */ }

    if (!embedUrl) {
        try {
            const html = await this.fetchHtml(`/hentai/${slug}`);
            const $ = cheerio.load(html);
            $('iframe').each((_, el) => {
                const src = ($(el).attr('src') || $(el).attr('data-src') || '').trim();
                if (src && /nhplayer\.com/i.test(src)) {
                    embedUrl = src;
                    push('nhplayer', src, 'embed');
                }
            });
        } catch { /* ignore */ }
    }

    if (embedUrl) {
        try {
            const playerHtml = await this.fetchHtml(embedUrl);
            const dataIdMatch = playerHtml.match(/data-id=["'](\/player\.php\?[^"']+)["']/i);
            if (dataIdMatch) {
                const playerPath = dataIdMatch[1];
                const qs = new URLSearchParams(playerPath.split('?')[1] || '');
                const vid = qs.get('vid') || qs.get('u');
                if (vid) {
                    try {
                        const decoded = Buffer.from(vid, 'base64').toString('utf-8');
                        const mp4 = decoded.split('|')[0]?.trim();
                        if (mp4 && /^https?:\/\//i.test(mp4)) {
                            push('Direct MP4', mp4, 'mp4');
                        }
                    } catch { /* ignore decode error */ }
                }
            }

        } catch (e) {
        }
    }

    try {
        const html = await this.fetchHtml(`/hentai/${slug}`);
        const $ = cheerio.load(html);
        $('a[href]').each((_, el) => {
            const href = ($(el).attr('href') || '').trim();
            if (/\.(mp4|mkv|webm)(\?|$)/i.test(href)) {
                push($(el).text().trim() || 'Download', href, 'mp4');
            } else if (/\.m3u8(\?|$)/i.test(href)) {
                push('HLS', href, 'hls');
            }
        });
    } catch { /* ignore */ }

    return streams;
  }
}
