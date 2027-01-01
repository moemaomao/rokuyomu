import { fetchWithCf } from '../lib/fetchWithCf';
import type {
	Anime,
	AnimeDetails,
	AnimeStreamSource,
	IAnimeSource
} from './types-anime';

export abstract class BaseAnimeSource implements IAnimeSource {
	abstract id: string;
	abstract name: string;
	abstract baseUrl: string;

	protected headers: Record<string, string> = {
		'User-Agent':
			'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
		Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
		'Accept-Language': 'en-US,en;q=0.5'
	};

	protected async fetchHtml(path: string, options: { useWreq?: boolean } = {}): Promise<string> {
		const url = path.startsWith('http') ? path : `${this.baseUrl}${path}`;
		return fetchWithCf(url, {
			headers: {
				...this.headers,
				Referer: this.baseUrl
			},
			...options
		});
	}

	protected async fetchJson<T>(path: string): Promise<T> {
		const url = path.startsWith('http') ? path : `${this.baseUrl}${path}`;
		const response = await fetch(url, {
			headers: {
				...this.headers,
				Referer: this.baseUrl,
				Accept: 'application/json'
			}
		});
		if (!response.ok) {
			throw new Error(`Failed to fetch ${url}: ${response.status} ${response.statusText}`);
		}
		return (await response.json()) as T;
	}

	abstract getLatestAnime(page: number, opts?: { type?: string }): Promise<Anime[]>;
	abstract searchAnime(query: string, opts?: { page?: number; type?: string }): Promise<Anime[]>;
	abstract getAnimeDetails(animeId: string): Promise<AnimeDetails>;
	abstract getEpisodeStreams(episodeId: string): Promise<AnimeStreamSource[]>;
}
