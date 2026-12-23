import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

function normalizeTitle(value: string): string {
	return value
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s]/gu, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

function score(query: string, candidate: string): number {
	const q = normalizeTitle(query);
	const c = normalizeTitle(candidate);
	if (!q || !c) return 0;
	if (q === c) return 100;
	if (c.includes(q) || q.includes(c)) return 75;
	const qWords = new Set(q.split(' ').filter((word) => word.length > 1));
	const cWords = new Set(c.split(' ').filter((word) => word.length > 1));
	let hits = 0;
	for (const word of qWords) if (cWords.has(word)) hits++;
	return qWords.size ? Math.round((hits / qWords.size) * 70) : 0;
}

export const GET: RequestHandler = async ({ url, fetch, platform }) => {
	const q = (url.searchParams.get('q') || '').trim();
	if (!q) throw error(400, 'q is required');
	if (q.length > 300) throw error(400, 'q too long');

	const fallback = `https://myanimelist.net/anime.php?q=${encodeURIComponent(q)}&cat=anime`;
	const kv = (platform?.env as { MIKOROKU_CACHE?: KVNamespace } | undefined)?.MIKOROKU_CACHE;
	const key = `tracker:myanimelist:${normalizeTitle(q).replace(/\s+/g, '-').slice(0, 180)}`;

	if (kv) {
		try {
			const cached = await kv.get(key, 'json');
			if (cached && typeof cached === 'object') {
				return json(cached, { headers: { 'Cache-Control': 'public, max-age=300, s-maxage=3600' } });
			}
		} catch (e) {
			console.error('[MAL tracker] KV read failed:', e);
		}
	}

	try {
		const res = await fetch(`https://api.jikan.moe/v4/anime?q=${encodeURIComponent(q)}&limit=10&sfw=true`, {
			headers: { Accept: 'application/json' }
		});
		if (!res.ok) throw new Error(`Jikan ${res.status}`);
		const data = (await res.json()) as {
			data?: Array<{
				mal_id?: number;
				title?: string;
				title_english?: string | null;
				title_japanese?: string | null;
				url?: string;
			}>;
		};

		const ranked = (data.data || [])
			.map((anime) => {
				const titles = [anime.title, anime.title_english, anime.title_japanese].filter(Boolean);
				const animeScore = Math.max(
					...titles.map((title) => score(q, String(title)))
				);
				return { anime, score: animeScore };
			})
			.filter(({ anime, score: animeScore }) => !!anime.mal_id && animeScore >= 55)
			.sort((a, b) => b.score - a.score);

		const best = ranked[0];
		const payload = best
			? {
					ok: true,
					matched: true,
					url: `https://myanimelist.net/anime/${best.anime.mal_id}`,
					title: best.anime.title_english || best.anime.title || null,
					mal_id: best.anime.mal_id,
					score: best.score
				}
			: { ok: true, matched: false, url: fallback, title: null, mal_id: null, score: 0 };

		if (kv) await kv.put(key, JSON.stringify(payload), { expirationTtl: 86400 });
		return json(payload, { headers: { 'Cache-Control': 'public, max-age=300, s-maxage=3600' } });
	} catch (e) {
		console.error('[MAL tracker] fetch failed:', e);
		const payload = { ok: false, matched: false, url: fallback, title: null, mal_id: null, score: 0 };
		return json(payload, { headers: { 'Cache-Control': 'public, max-age=60, s-maxage=300' } });
	}
};
