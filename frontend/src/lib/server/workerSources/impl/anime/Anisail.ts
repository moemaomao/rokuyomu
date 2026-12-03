import * as cheerio from "cheerio";
import { BaseAnimeSource } from "../../BaseAnimeSource";
import type {
  Anime,
  AnimeDetails,
  AnimeEpisode,
  AnimeStreamSource,
  AnimeStreamType,
  IAnimeSource,
} from "../../types-anime";

export class AnisailSource extends BaseAnimeSource implements IAnimeSource {
  id = "anisail";
  name = "Anisail";
  baseUrl = "https://anisail.com/";

  private absUrl(value: string): string {
    if (!value) return "";
    try {
      return new URL(value, this.baseUrl).toString();
    } catch {
      return "";
    }
  }

  private cleanId(value: string): string {
    let path = value.trim();
    if (!path) return "";
    try {
      path = new URL(path, this.baseUrl).pathname;
    } catch {
      return "";
    }
    return `/${path.replace(/^\/+|\/+$/g, "")}`;
  }

  private extractSlug(value: string, episodePath = false): string {
    const parts = this.cleanId(value).split("/").filter(Boolean);
    const filtered = parts.filter(
      (part) =>
        !["anime", "episode", "watch", "rilisan-anime-terbaru"].includes(
          part.toLowerCase(),
        ),
    );
    const slug = filtered.pop() || parts.pop() || "";
    if (!episodePath && parts.includes("anime")) return slug;
    return slug
      .replace(/-(?:episode|ep|eps?)-?\d+(?:\.\d+)?(?:-sub-indo)?$/i, "")
      .replace(/-\d+(?:\.\d+)?(?:-sub-indo)?$/i, "");
  }

  private animeSeriesId(value: string, episodePath = false): string {
    const slug = this.extractSlug(value, episodePath);
    return slug ? `/${slug}` : "";
  }

  private imageSource(element: cheerio.Cheerio<any>): string {
    return (
      element.attr("data-src") ||
      element.attr("data-lazy-src") ||
      element.attr("src") ||
      ""
    ).trim();
  }

  private cleanTitle(title: string): string {
    return title
      .replace(/Subtitle Indonesia/gi, "")
      .replace(/Episode\s*\d+/gi, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  private parseEpisodeNumber(text: string, path = ""): number {
    const fromPath = path.match(/episode[_-]?(\d+(?:\.\d+)?)/i);
    if (fromPath) return Number.parseFloat(fromPath[1]);
    const fromText = text.match(/(?:episode|ep)\s*[#:]?\s*(\d+(?:\.\d+)?)/i);
    if (fromText) return Number.parseFloat(fromText[1]);
    const bare = text.match(/\b(\d+(?:\.\d+)?)\b/);
    return bare ? Number.parseFloat(bare[1]) : 0;
  }

  private detectStreamType(url: string): AnimeStreamType {
    const lowerUrl = url.toLowerCase();
    if (lowerUrl.includes(".m3u8") || lowerUrl.includes("/hls")) return "hls";
    if (/\.(mp4|mkv|webm)(\?|$)/i.test(lowerUrl)) return "mp4";
    return "embed";
  }

  async getLatestAnime(
    page: number,
    _opts?: { type?: string },
  ): Promise<Anime[]> {
    const currentPage = Math.max(1, Number(page) || 1);
    const path =
      currentPage === 1
        ? "/rilisan-anime-terbaru/"
        : `/rilisan-anime-terbaru/page/${currentPage}/`;
    const $ = cheerio.load(await this.fetchHtml(path));
    const results: Anime[] = [];
    const seen = new Set<string>();

    const cards = $(
      ".episode-list .item, .anime-list .item, .post, .bs, .bsx, article, .card, .grid-item, .listupd .bs",
    );
    cards.each((_, element) => {
      const card = $(element);
      const link = card.find("a").first();
      const sourcePath = this.cleanId(link.attr("href") || "");
      const id = this.animeSeriesId(sourcePath, true);
      if (!id || seen.has(id)) return;
      seen.add(id);

      const text =
        card.find(".title, .tt, h2, h3, .entry-title").first().text().trim() ||
        link.attr("title") ||
        link.text().trim();
      const title = this.cleanTitle(text);
      if (!title) return;

      const cardText = card.text();
      const episodeText = cardText.match(/(?:episode|ep)\s*[#:]?\s*(\d+(?:\.\d+)?)/i);
      const episodePath = sourcePath.match(
        /-(?:episode|ep|eps?)-?(\d+(?:\.\d+)?)(?:-sub-indo)?$/i,
      ) || sourcePath.match(/-(\d+(?:\.\d+)?)(?:-sub-indo)?$/i);
      const latestEpisode = Number(episodeText?.[1] || episodePath?.[1]) || undefined;
      results.push({
        id,
        title,
        cover: this.absUrl(this.imageSource(card.find("img").first())),
        sourceId: this.id,
        latestEpisode,
        type: /ONA/i.test(cardText)
          ? "ONA"
          : /Movie/i.test(cardText)
            ? "Movie"
            : "TV",
      });
    });

    if (results.length === 0) {
      $('a[href*="episode"], a[href*="/anime/"]').each((_, element) => {
        const link = $(element);
        const title = this.cleanTitle(
          link.text().trim() || link.attr("title") || "",
        );
        const id = this.animeSeriesId(link.attr("href") || "", true);
        if (title.length < 3 || !id || seen.has(id)) return;
        seen.add(id);
        results.push({ id, title, cover: "", sourceId: this.id });
      });
    }

    return results;
  }

  async searchAnime(
    query: string,
    opts?: { page?: number; type?: string },
  ): Promise<Anime[]> {
    const searchTerm = String(query || "").trim();
    if (!searchTerm) return [];
    const page = Math.max(1, Number(opts?.page) || 1);
    const path =
      page === 1
        ? `/?s=${encodeURIComponent(searchTerm)}`
        : `/page/${page}/?s=${encodeURIComponent(searchTerm)}`;
    const $ = cheerio.load(await this.fetchHtml(path));
    const results: Anime[] = [];
    const seen = new Set<string>();

    $(
      ".bs, .bsx, .post, article, .search-item, .anime-item, .listupd .bs",
    ).each((_, element) => {
      const card = $(element);
      const link = card.find("a").first();
      const id = this.animeSeriesId(link.attr("href") || "");
      if (!id || seen.has(id)) return;
      seen.add(id);

      const title = this.cleanTitle(
        card.find(".tt, .title, h2, h3").first().text().trim() ||
          link.attr("title") ||
          link.text().trim(),
      );
      if (!title) return;
      results.push({
        id,
        title,
        cover: this.absUrl(this.imageSource(card.find("img").first())),
        sourceId: this.id,
      });
    });

    return results;
  }

  async getAnimeDetails(animeId: string): Promise<AnimeDetails> {
    const slug = this.extractSlug(animeId) || animeId.replace(/^\/+|\/+$/g, "");
    const id = `/anime/${slug}`;
    const $ = cheerio.load(await this.fetchHtml(`${id}/`));
    const title =
      $("h1.entry-title, h1, .anime-title, .title").first().text().trim() ||
      $('meta[property="og:title"]').attr("content") ||
      slug;
    const cover = this.absUrl(
      this.imageSource($(".thumb img, .cover img, .poster img").first()) ||
        $('meta[property="og:image"]').attr("content") ||
        "",
    );
    const description =
      $(".sinopsis, .entry-content, .desc, .synopsis, .description")
        .first()
        .text()
        .replace(/\s+/g, " ")
        .trim() || "";
    const genres: string[] = [];
    $('.genre a, .genres a, a[href*="/genre/"]').each((_, element) => {
      const genre = $(element).text().trim();
      if (genre && !genres.includes(genre)) genres.push(genre);
    });

    const episodes: AnimeEpisode[] = [];
    const seenEpisodes = new Set<string>();
    $(
      ".eplister ul li a, .episode-list a, .episodelist a, .list-episode a, .episodelist li a",
    ).each((_, element) => {
      const link = $(element);
      const episodeId = this.cleanId(link.attr("href") || "");
      if (!episodeId || seenEpisodes.has(episodeId)) return;
      seenEpisodes.add(episodeId);

      const episodeTitle = link.text().trim();
      const number =
        this.parseEpisodeNumber(episodeTitle, episodeId) || episodes.length + 1;
      episodes.push({
        id: episodeId,
        title: episodeTitle || `Episode ${number}`,
        number,
      });
    });
    episodes.sort((left, right) => right.number - left.number);

    return {
      id: id.replace(/\/+$/, "") || `/anime/${slug}`,
      title: this.cleanTitle(title),
      cover,
      sourceId: this.id,
      description,
      genres,
      episodes,
      latestEpisode: episodes[0]?.number,
    };
  }

  async getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]> {
    const path = this.cleanId(episodeId);
    const $ = cheerio.load(
      await this.fetchHtml(`${path.replace(/\/+$/, "")}/`),
    );
    const streams: AnimeStreamSource[] = [];
    const seen = new Set<string>();
    const addStream = (label: string, value: string) => {
      const url = this.absUrl(value);
      if (!url || seen.has(url)) return;
      seen.add(url);
      streams.push({
        label: label || "Server",
        url,
        type: this.detectStreamType(url),
        headers: { Referer: this.baseUrl },
      });
    };

    $(
      "select option, .player-option, .server-list a, .mirror a, [data-player], .east_player_option",
    ).each((_, element) => {
      const option = $(element);
      const label =
        option.text().trim() ||
        option.attr("data-label") ||
        option.attr("title") ||
        "Server";
      const value =
        option.attr("value") ||
        option.attr("data-url") ||
        option.attr("href") ||
        option.attr("data-player") ||
        "";
      if (value && value !== "#") addStream(label, value);
    });

    if (streams.length === 0) {
      $("iframe").each((_, element) => {
        const iframe = $(element);
        const src = iframe.attr("src") || iframe.attr("data-src") || "";
        if (src) addStream("Embed", src);
      });
    }

    return streams;
  }
}
