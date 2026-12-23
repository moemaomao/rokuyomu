import { getAdminSourceCatalog } from '$lib/server/adminSources';
import { getDisabledSourceIds, getSourceNotes } from '$lib/server/sourceConfig';

export async function load({
	locals,
	platform
}: {
	locals: App.Locals;
	platform?: App.Platform;
}) {
	const kv = locals.kv ?? platform?.env?.MIKOROKU_CACHE ?? null;
	const { sources, animeSourcesError, movieSourcesError } = await getAdminSourceCatalog();
	const disabled = await getDisabledSourceIds(kv);
	const notes = await getSourceNotes(kv);
	const disabledSet = new Set(disabled.map((id) => id.toLowerCase()));

	const enabledSources = sources.map((s) => ({
		id: s.id,
		name: s.name,
		kind: s.kind,
		enabled: !disabledSet.has(s.id.toLowerCase()),
		note: notes[s.id.toLowerCase()] || ''
	}));

	return {
		sources: enabledSources,
		disabledIds: disabled,
		notes,
		animeSourcesError,
		movieSourcesError
	};
}
