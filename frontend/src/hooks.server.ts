import type { Handle } from '@sveltejs/kit';
import { configureWorkerFetchEnv } from '$lib/server/fetchWithCf';

export const handle: Handle = async ({ event, resolve }) => {
	if (event.platform?.env?.MIKOROKU_CACHE) {
		event.locals.kv = event.platform.env.MIKOROKU_CACHE;
	}
	if (event.platform?.env) {
		configureWorkerFetchEnv(event.platform.env as Record<string, unknown>);
	}

	return resolve(event);
};