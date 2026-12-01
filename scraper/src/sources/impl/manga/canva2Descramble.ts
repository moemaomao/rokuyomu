export const CANVA2_QUERY = 'sr_canva2';

export function tagCanva2Url(url: string, chapterId: string | number): string {
	const tagged = new URL(url);
	tagged.searchParams.set(CANVA2_QUERY, String(chapterId));
	return tagged.toString();
}
