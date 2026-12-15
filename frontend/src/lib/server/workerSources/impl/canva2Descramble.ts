export const CANVA2_QUERY = 'sr_canva2';

export function tagCanva2Url(url: string, chapterId: string | number): string {
	const tagged = new URL(url);
	tagged.searchParams.set(CANVA2_QUERY, String(chapterId));
	return tagged.toString();
}

export function tagSoraScrambleUrl(
	url: string,
	mode: 'canva' | 'canva2',
	chapterId: string | number,
	token?: string
): string {
	const tagged = new URL(url);
	tagged.searchParams.set('sr_mode', mode);
	tagged.searchParams.set('sr_cid', String(chapterId));
	if (mode === 'canva' && token) tagged.searchParams.set('sr_token', token);
	else tagged.searchParams.delete('sr_token');
	tagged.searchParams.delete(CANVA2_QUERY);
	return tagged.toString();
}
