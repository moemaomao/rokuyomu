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

	const fallback = `https://www.imdb.com/find/?q=${encodeURIComponent(q)}&s=tt`;
	const kv = (platform?.env as { MIKOROKU_CACHE?: KVNamespace } | undefined)?.MIKOROKU_CACHE;
	const key = `tracker:imdb:${normalizeTitle(q).replace(/\s+/g, '-').slice(0, 180)}`;

	if (kv) {
		try {
			const cached = await kv.get(key, 'json');
			if (cached && typeof cached === 'object') {
				return json(cached, { headers: { 'Cache-Control': 'public, max-age=300, s-maxage=3600' } });
			}
		} catch (e) {
			console.error('[IMDb tracker] KV read failed:', e);
		}
	}

	try {
		const first = encodeURIComponent(normalizeTitle(q).charAt(0) || 'a');
		const res = await fetch(`https://v2.sg.media-imdb.com/suggestion/titles/${first}/${encodeURIComponent(q)}.json`, {
			headers: { Accept: 'application/json' }
		});
		if (!res.ok) throw new Error(`IMDb ${res.status}`);
		const data = (await res.json()) as {
			d?: Array<{ id?: string; l?: string; y?: number; q?: string }>;
		};

		const ranked = (data.d || [])
			.map((item) => ({
				item,
				score: score(q, String(item.l || ''))
			}))
			.filter(({ item, score: itemScore }) =>
				/^tt\d+$/.test(String(item.id || '')) &&
				itemScore >= 55 &&
				(!item.q || /^(feature|movie|tvMovie)$/i.test(String(item.q)))
			)
			.sort((a, b) => b.score - a.score);

		const best = ranked[0];
		const payload = best
			? {
					ok: true,
					matched: true,
					url: `https://www.imdb.com/title/${best.item.id}/`,
					title: best.item.l || null,
					imdb_id: best.item.id,
					year: best.item.y || null,
					score: best.score
				}
			: { ok: true, matched: false, url: fallback, title: null, imdb_id: null, year: null, score: 0 };

		if (kv) await kv.put(key, JSON.stringify(payload), { expirationTtl: 86400 });
		return json(payload, { headers: { 'Cache-Control': 'public, max-age=300, s-maxage=3600' } });
	} catch (e) {
		console.error('[IMDb tracker] fetch failed:', e);
		const payload = { ok: false, matched: false, url: fallback, title: null, imdb_id: null, year: null, score: 0 };
		return json(payload, { headers: { 'Cache-Control': 'public, max-age=60, s-maxage=300' } });
	}
};
