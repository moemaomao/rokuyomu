export type ScrapeCache = {
	get(key: string): Promise<string | null>;
	put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
};

export function cacheKey(sourceId: string, endpoint: string, params: Record<string, unknown>): string {
	return `${sourceId}:${endpoint}:${JSON.stringify(params)}`;
}

export async function getCached<T>(cache: ScrapeCache | undefined, key: string): Promise<T | undefined> {
	if (!cache) return undefined;
	try {
		const value = await cache.get(key);
		return value ? JSON.parse(value) as T : undefined;
	} catch (error) {
		console.warn('[cache get]', error);
		return undefined;
	}
}

export async function setCached(cache: ScrapeCache | undefined, key: string, value: unknown): Promise<void> {
	if (!cache) return;
	try {
		await cache.put(key, JSON.stringify(value), { expirationTtl: 20 * 60 });
	} catch (error) {
		console.warn('[cache put]', error);
	}
}
