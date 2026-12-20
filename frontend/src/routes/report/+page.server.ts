import { getAvailableSourceList } from '$lib/server/sourceCatalog';

export const load = async () => {
	return {
		sources: await getAvailableSourceList()
	};
};
