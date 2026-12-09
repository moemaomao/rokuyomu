/**
 * HentaiSmile (www.hentaismile.com)
 *
 * Latest  : /latest-updates/  &  /latest-updates/{page}/
 *           (fallback homepage section "New Hentai Videos — Latest Updates")
 * Search  : /search/{query}/  &  /search/{query}/{page}/
 * Detail  : /videos/{id}/{slug}/
 * Episode : same as detail (single-video tube; 1 episode per title)
 * Streams : flowplayer / #kt_player direct MP4 (get_file/...) + optional iframe embeds
 *           + download link when same MP4 URL is exposed
 *
 * ID format:
 *   anime/episode : /videos/{numericId}/{slug}
 *
 * Notes:
 * - Target ~24 titles per page (site often serves ~20; pad from next page if needed)
 * - Episode badge = duration (MM:SS) or episode number parsed from title
 * - Meta: tags → genres; duration; views/rating when available
 * - Uses BaseAnimeSource.fetchHtml → fetchWithCf (CF challenge auto-handled)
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

export class HentaiSmileSource extends BaseAnimeSource implements IAnimeSource {
    id = 'hentaismile';
    name = 'HentaiSmile';
    baseUrl = 'https://www.hentaismile.com';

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

    private isVideoPath(path: string): boolean {
        return /^\/videos\/\d+\/[^/]+/i.test(path);
    }

    private imgSrc($el: cheerio.Cheerio<any>): string {
        return (
            $el.attr('data-original') ||
            $el.attr('data-src') ||
            $el.attr('data-lazy-src') ||
            $el.attr('data-webp') ||
            $el.attr('src') ||
            ''
        ).trim();
    }

    private isLikelyCover(url: string): boolean {
        const u = url.toLowerCase();
        if (!u || u.startsWith('data:')) return false;
        if (/favicon|logo|sprite|emoji|avatar|badge|1x1|pixel|blank|placeholder/i.test(u)) {
            return false;
        }
        if (/videos_screenshots|contents\/videos|preview\.jpg|640x360/i.test(u)) return true;
        if (/\.(jpe?g|png|webp|avif)(\?|$)/i.test(u)) return true;
        return false;
    }

    private extractCover($card: cheerio.Cheerio<any>): string {
        const $img = $card.find('img').first();
        const src = this.imgSrc($img);
        if (src && this.isLikelyCover(src)) return this.absUrl(src);

        const style = $card.find('[style*="background"]').first().attr('style') || '';
        const m = style.match(/url\((['"]?)([^'")]+)\1\)/i);
        if (m?.[2] && this.isLikelyCover(m[2])) return this.absUrl(m[2]);

        return src ? this.absUrl(src) : '';
    }

    private parseDurationBadge(text: string): string | undefined {
        const t = String(text || '').replace(/\s+/g, ' ').trim();
        const m = t.match(/\b(\d{1,2}:\d{2}(?::\d{2})?)\b/);
        return m?.[1];
    }

    private parseEpisodeNumberFromTitle(title: string): number | undefined {
        const t = String(title || '');
        const patterns = [
            /\b(?:ep|episode)\s*[#.:]?\s*(\d+(?:\.\d+)?)\b/i,
            /\bpart\s*(\d+)\b/i,
            /\bv(?:ol(?:ume)?|er)?\.?\s*(\d+)\b/i,
            /\b(\d+)\s*(?:of|\/)\s*\d+\b/i
        ];
        for (const re of patterns) {
            const m = t.match(re);
            if (m) return parseFloat(m[1]);
        }
        return undefined;
    }

    private detectStreamType(url: string): AnimeStreamType {
        const u = url.toLowerCase();
        if (/\.m3u8(\?|$)/i.test(u) || /\/hls|mpegurl/i.test(u)) return 'hls';
        if (/\.(mp4|mkv|webm)(\?|$)/i.test(u) || /\/get_file\//i.test(u)) return 'mp4';
        if (/gofile|mediafire|pixeldrain|mega\.nz|krakenfiles|racaty|hxfile/i.test(u)) {
            return 'download';
        }
        return 'embed';
    }

    private cleanTitle(raw: string): string {
        return String(raw || '')
            .replace(/\s+/g, ' ')
            .replace(/\s*[|–—-]\s*HentaiSmile\.com.*$/i, '')
            .trim();
    }

    private parseListCards($: cheerio.CheerioAPI): Anime[] {
        const out: Anime[] = [];
        const seen = new Set<string>();

        const pushCard = ($card: cheerio.Cheerio<any>, href: string, titleHint = '') => {
            const id = this.cleanId(href);
            if (!this.isVideoPath(id) || seen.has(id)) return;

            let title =
                this.cleanTitle(titleHint) ||
                this.cleanTitle($card.find('a[title]').first().attr('title') || '') ||
                this.cleanTitle($card.find('.title, h2, h3, .name').first().text()) ||
                this.cleanTitle($card.find('a').first().attr('title') || '') ||
                this.cleanTitle($card.find('img').first().attr('alt') || '');

            if (!title || title.length < 2) {
                const slug = decodeURIComponent(id.split('/').pop() || '');
                title = slug
                    .replace(/-/g, ' ')
                    .replace(/\b\w/g, (c) => c.toUpperCase())
                    .trim();
            }
            if (!title) return;

            seen.add(id);

            const cover = this.extractCover($card);
            const badgeText =
                $card.find('.duration, .time, .length, .badge, .hd, .quality').first().text() ||
                $card.find('[class*="duration"], [class*="time"]').first().text() ||
                '';
            const duration = this.parseDurationBadge(badgeText) || this.parseDurationBadge($card.text());
            const epNum = this.parseEpisodeNumberFromTitle(title);

            const latestEpisode: string | number | undefined =
                epNum != null ? epNum : duration || undefined;

            out.push({
                id,
                title,
                cover,
                sourceId: this.id,
                type: 'Hentai',
                latestEpisode
            });
        };

        $('.thumb.item, .item.thumb, div.thumb').each((_, el) => {
            const $card = $(el);
            const $a = $card
                .find('a[href*="/videos/"]')
                .filter((_, a) => this.isVideoPath(this.cleanId($(a).attr('href') || '')))
                .first();
            const href = $a.attr('href') || '';
            if (!href) return;
            pushCard($card, href, $a.attr('title') || '');
        });

        if (out.length < 8) {
            $('a[href*="/videos/"]').each((_, el) => {
                const $a = $(el);
                const href = $a.attr('href') || '';
                const id = this.cleanId(href);
                if (!this.isVideoPath(id) || seen.has(id)) return;
                const $card = $a.closest('.thumb, .item, article, li, .col, .video');
                pushCard($card.length ? $card : $a, href, $a.attr('title') || $a.text());
            });
        }

        return out;
    }

    private extractGenres($: cheerio.CheerioAPI): string[] {
        const genres: string[] = [];
        const seen = new Set<string>();
        const selectors = [
            'a[href*="/tags/"]',
            'a[href*="/categories/"]',
            '.tags a',
            '.tag-list a',
            '.categories a',
            '.video-tags a'
        ];
        for (const sel of selectors) {
            $(sel).each((_, el) => {
                const g = $(el).text().replace(/\s+/g, ' ').trim();
                if (!g || g.length > 40) return;
                if (/^(tags?|categories|more|\d+)$/i.test(g)) return;
                const key = g.toLowerCase();
                if (seen.has(key)) return;
                seen.add(key);
                genres.push(g);
            });
            if (genres.length) break;
        }
        return genres;
    }

    private extractDescription($: cheerio.CheerioAPI): string {
        const candidates = [
            $('meta[property="og:description"]').attr('content'),
            $('meta[name="description"]').attr('content'),
            $('.description, .desc, .video-description, .info-desc, .content-desc')
                .first()
                .text()
        ];
        for (const c of candidates) {
            const t = String(c || '')
                .replace(/\s+/g, ' ')
                .trim();
            if (t.length >= 20 && !/watch .+ free|sign up|premium access/i.test(t)) return t;
        }
        return '';
    }

    private extractMetaExtras($: cheerio.CheerioAPI): {
        duration?: string;
        released?: string;
        score?: string;
    } {
        const textBlob = $('body').text().replace(/\s+/g, ' ');
        const duration =
            this.parseDurationBadge($('.duration, .time, .length').first().text()) ||
            this.parseDurationBadge(
                textBlob.match(/\bDuration\s*[:：]?\s*(\d{1,2}:\d{2}(?::\d{2})?)/i)?.[1] || ''
            );

        const releasedMatch = textBlob.match(
            /\b(?:Added|Published|Uploaded|Release(?:d)?)\s*[:：]?\s*([A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4})/i
        );
        const scoreMatch =
            textBlob.match(/\b(\d{1,3})\s*%\s*(?:like|rating)?/i) ||
            $('.rating, .rate, .score').first().text().match(/(\d+(?:\.\d+)?)/);

        return {
            duration: duration || undefined,
            released: releasedMatch?.[1]?.trim(),
            score: scoreMatch?.[1] ? String(scoreMatch[1]) : undefined
        };
    }

    private collectMp4FromHtml(html: string): string[] {
        const found = new Set<string>();
        const patterns = [
            /https?:\/\/[^"'\\\s<>]*\/get_file\/[^"'\\\s<>]+\.mp4[^"'\\\s<>]*/gi,
            /https?:\/\/[^"'\\\s<>]+\.mp4\?[^"'\\\s<>]*/gi,
            /src=["'](https?:\/\/[^"']+\.mp4[^"']*)["']/gi,
            /file\s*:\s*["'](https?:\/\/[^"']+)["']/gi
        ];
        for (const re of patterns) {
            let m: RegExpExecArray | null;
            const r = new RegExp(re.source, re.flags);
            while ((m = r.exec(html)) !== null) {
                const u = (m[1] || m[0] || '').replace(/&amp;/g, '&').trim();
                if (u && /get_file|\.mp4/i.test(u) && !/preview\.mp4|_preview/i.test(u)) {
                    found.add(this.absUrl(u));
                }
            }
        }
        return Array.from(found);
    }

    async getLatestAnime(page: number, _opts?: { type?: string }): Promise<Anime[]> {
        const p = Math.max(1, Number(page) || 1);
        const collected: Anime[] = [];
        const seen = new Set<string>();

        const pagesToFetch = [p, p + 1];
        for (const pageNum of pagesToFetch) {
            if (collected.length >= PER_PAGE_TARGET) break;
            const path = pageNum <= 1 ? '/latest-updates/' : `/latest-updates/${pageNum}/`;
            try {
                const html = await this.fetchHtml(path);
                if (
                    /just a moment|cf-browser-verification|challenge-platform|attention required/i.test(
                        html.slice(0, 1500)
                    )
                ) {
                    console.warn('[hentaismile] CF challenge on', path);
                    continue;
                }
                const $ = cheerio.load(html);
                for (const item of this.parseListCards($)) {
                    if (seen.has(item.id)) continue;
                    seen.add(item.id);
                    collected.push(item);
                    if (collected.length >= PER_PAGE_TARGET) break;
                }
            } catch (e) {
                console.warn('[hentaismile] latest failed', path, e);
            }
        }

        if (collected.length === 0 && p === 1) {
            try {
                const html = await this.fetchHtml('/');
                const $ = cheerio.load(html);
                for (const item of this.parseListCards($)) {
                    if (seen.has(item.id)) continue;
                    seen.add(item.id);
                    collected.push(item);
                    if (collected.length >= PER_PAGE_TARGET) break;
                }
            } catch {
                /* ignore */
            }
        }

        return collected.slice(0, PER_PAGE_TARGET);
    }

    async searchAnime(
        query: string,
        opts?: { page?: number; type?: string }
    ): Promise<Anime[]> {
        const q = String(query || '').trim();
        if (!q) return this.getLatestAnime(1, opts);

        const page = Math.max(1, Number(opts?.page) || 1);
        const slug = encodeURIComponent(q).replace(/%20/g, '+');
        const paths =
            page <= 1
                ? [`/search/${slug}/`, `/?q=${encodeURIComponent(q)}`]
                : [`/search/${slug}/${page}/`, `/search/${slug}/?from=${(page - 1) * 24}`];

        const collected: Anime[] = [];
        const seen = new Set<string>();

        for (const path of paths) {
            try {
                const html = await this.fetchHtml(path);
                if (
                    /just a moment|cf-browser-verification|challenge-platform/i.test(
                        html.slice(0, 1500)
                    )
                ) {
                    continue;
                }
                const $ = cheerio.load(html);
                for (const item of this.parseListCards($)) {
                    if (seen.has(item.id)) continue;
                    seen.add(item.id);
                    collected.push(item);
                    if (collected.length >= PER_PAGE_TARGET) break;
                }
                if (collected.length) break;
            } catch {
                /* try next path */
            }
        }

        return collected.slice(0, PER_PAGE_TARGET);
    }

    async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
        const id = this.cleanId(animeId);
        if (!this.isVideoPath(id)) {
            throw new Error(`Invalid HentaiSmile id: ${animeId}`);
        }

        const html = await this.fetchHtml(id);
        const $ = cheerio.load(html);

        const title =
            this.cleanTitle($('h1').first().text()) ||
            this.cleanTitle($('meta[property="og:title"]').attr('content') || '') ||
            this.cleanTitle($('title').text());

        const cover =
            this.absUrl($('meta[property="og:image"]').attr('content') || '') ||
            this.extractCover($.root()) ||
            this.absUrl(this.imgSrc($('.player img, .video img, img').first()));

        const genres = this.extractGenres($);
        const description = this.extractDescription($);
        const extras = this.extractMetaExtras($);

        const epNum = this.parseEpisodeNumberFromTitle(title) ?? 1;
        const episode: AnimeEpisode = {
            id,
            title: title || id,
            number: epNum,
            lang: 'en',
            thumbnail: cover || undefined
        };

        return {
            id,
            title: title || id,
            cover,
            sourceId: this.id,
            type: 'Hentai',
            status: 'Completed',
            description: description || title,
            genres,
            duration: extras.duration,
            released: extras.released,
            score: extras.score,
            totalEpisodes: '1',
            latestEpisode: epNum,
            episodes: [episode]
        };
    }

    async getEpisodeStreams(
        episodeId: string,
        _options?: { resolveEmbeds?: boolean }
    ): Promise<AnimeStreamSource[]> {
        const id = this.cleanId(episodeId);
        if (!this.isVideoPath(id)) {
            throw new Error(`Invalid HentaiSmile episode id: ${episodeId}`);
        }

        const html = await this.fetchHtml(id);
        const $ = cheerio.load(html);
        const streams: AnimeStreamSource[] = [];
        const seen = new Set<string>();

        const add = (label: string, url: string, type?: AnimeStreamType) => {
            const u = this.absUrl(url);
            if (!u || seen.has(u)) return;
            seen.add(u);
            const t = type || this.detectStreamType(u);
            streams.push({
                label,
                url: u,
                type: t,
                headers: {
                    Referer: this.baseUrl + '/',
                    Origin: this.baseUrl
                }
            });
        };

        const mp4s = this.collectMp4FromHtml(html);
        for (let i = 0; i < mp4s.length; i++) {
            const label = mp4s.length === 1 ? 'MP4' : `MP4 ${i + 1}`;
            add(label, mp4s[i], 'mp4');
            add(`Download ${label}`, mp4s[i], 'download');
        }

        $('video source, video[src], source[src]').each((_, el) => {
            const src = ($(el).attr('src') || '').trim();
            if (src) add('Player', src);
        });

        $('iframe[src]').each((_, el) => {
            const src = ($(el).attr('src') || '').trim();
            if (!src) return;
            if (/adtng|ads?\.|doubleclick|nelvoroq|traffic|pop/i.test(src)) return;
            add('Embed', src, 'embed');
        });

        const fpMatch = html.match(
            /flowplayer\([^)]*\{[\s\S]*?clip\s*:\s*\{[\s\S]*?url\s*:\s*["']([^"']+)["']/i
        );
        if (fpMatch?.[1]) add('Flowplayer', fpMatch[1]);

        streams.sort((a, b) => {
            const rank = (t: AnimeStreamType) =>
                t === 'hls' ? 0 : t === 'mp4' ? 1 : t === 'embed' ? 2 : 3;
            return rank(a.type) - rank(b.type);
        });

        return streams;
    }
}

export default HentaiSmileSource;
