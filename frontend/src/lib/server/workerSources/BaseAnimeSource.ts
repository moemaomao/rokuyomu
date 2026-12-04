import type {
  Anime,
  AnimeDetails,
  AnimeStreamSource,
  IAnimeSource,
} from "./types-anime";
import { fetchWithCf } from "../fetchWithCf";

export abstract class BaseAnimeSource implements IAnimeSource {
  abstract id: string;
  abstract name: string;
  abstract baseUrl: string;

  protected headers: Record<string, string> = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9,id;q=0.8",
  };

  protected async fetchHtml(path: string): Promise<string> {
    const url = /^https?:\/\//i.test(path)
      ? path
      : `${this.baseUrl.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
    return fetchWithCf(url, {
      headers: { ...this.headers, Referer: this.baseUrl },
    });
  }

  abstract getLatestAnime(
    page: number,
    opts?: { type?: string },
  ): Promise<Anime[]>;
  abstract searchAnime(
    query: string,
    opts?: { page?: number; type?: string },
  ): Promise<Anime[]>;
  abstract getAnimeDetails(animeId: string): Promise<AnimeDetails>;
  abstract getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]>;
}
