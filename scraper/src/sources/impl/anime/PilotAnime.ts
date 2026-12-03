import { BaseAnimeSource } from '../../BaseAnimeSource';
import type { Anime, AnimeDetails, AnimeStreamSource } from '../../types-anime';

export class PilotAnimeSource extends BaseAnimeSource {
	id = 'pilotanime';
	name = 'Pilot Anime (stub)';
	baseUrl = 'https://example.invalid';

	async getLatestAnime(_page: number, _opts?: { type?: string }): Promise<Anime[]> {
		// TODO: add a real public anime source and its listing selectors.
		return [];
	}

	async searchAnime(
		_query: string,
		_opts?: { page?: number; type?: string }
	): Promise<Anime[]> {
		// TODO: implement search when a real anime source is selected.
		return [];
	}

	async getAnimeDetails(_animeId: string): Promise<AnimeDetails> {
		throw new Error('Not implemented: pilotanime details require a real source adapter');
	}

	async getEpisodeStreams(_episodeId: string): Promise<AnimeStreamSource[]> {
		throw new Error('Not implemented: pilotanime streams require a real source adapter');
	}
}
