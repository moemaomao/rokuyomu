import type { RequestHandler } from './$types';

const USER_AGENT =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

function isPrivateOrLocal(hostname: string): boolean {
	const h = hostname.toLowerCase();
	if (h === 'localhost' || h === '127.0.0.1' || h === '::1') return true;
	if (h.endsWith('.local') || h.endsWith('.internal')) return true;
	if (/^10\./.test(h)) return true;
	if (/^192\.168\./.test(h)) return true;
	if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
	return false;
}

export const GET: RequestHandler = async ({ url, request }) => {
	const target = url.searchParams.get('url');
	if (!target) {
		return new Response('Missing url parameter', { status: 400 });
	}

	let decoded: string;
	try {
		decoded = decodeURIComponent(target);
	} catch {
		return new Response('Invalid url encoding', { status: 400 });
	}

	if (decoded.startsWith('//')) {
		decoded = 'https:' + decoded;
	}

	let parsed: URL;
	try {
		parsed = new URL(decoded);
	} catch {
		return new Response('Invalid url', { status: 400 });
	}

	if (!['http:', 'https:'].includes(parsed.protocol)) {
		return new Response('Only http/https allowed', { status: 400 });
	}

	if (isPrivateOrLocal(parsed.hostname)) {
		return new Response('Private/local addresses are not allowed', { status: 403 });
	}

	const refererParam = url.searchParams.get('referer') || '';
	let referer = refererParam;
	if (!referer) {
		try {
			referer = parsed.origin + '/';
		} catch {
			referer = '';
		}
	}

	const headers: Record<string, string> = {
		'User-Agent': USER_AGENT,
		Accept: '*/*',
		'Accept-Encoding': 'identity'
	};

	if (referer) {
		headers['Referer'] = referer;
		try {
			headers['Origin'] = new URL(referer).origin;
		} catch {
			/* ignore */
		}
	}

	const range = request.headers.get('Range');
	if (range) {
		headers['Range'] = range;
	}

	let upstream: Response;
	try {
		upstream = await fetch(decoded, {
			method: 'GET',
			headers,
			redirect: 'follow'
		});
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		return new Response(`Upstream fetch failed: ${message}`, { status: 502 });
	}

	if (!upstream.ok && upstream.status !== 206) {
		const text = await upstream.text().catch(() => '');
		return new Response(
			`Upstream returned ${upstream.status}: ${text.slice(0, 200)}`,
			{ status: upstream.status === 403 || upstream.status === 401 ? 403 : 502 }
		);
	}

	const responseHeaders = new Headers();

	const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
	responseHeaders.set('Content-Type', contentType);

	const contentLength = upstream.headers.get('content-length');
	if (contentLength) {
		responseHeaders.set('Content-Length', contentLength);
	}

	const contentRange = upstream.headers.get('content-range');
	if (contentRange) {
		responseHeaders.set('Content-Range', contentRange);
	}

	const acceptRanges = upstream.headers.get('accept-ranges');
	if (acceptRanges) {
		responseHeaders.set('Accept-Ranges', acceptRanges);
	} else {
		responseHeaders.set('Accept-Ranges', 'bytes');
	}

	responseHeaders.set('Access-Control-Allow-Origin', '*');
	responseHeaders.set('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
	responseHeaders.set('Cache-Control', 'no-store');

	const disposition = upstream.headers.get('content-disposition');
	if (disposition) {
		responseHeaders.set('Content-Disposition', disposition);
	} else {
		const filename = parsed.pathname.split('/').pop() || 'video.mp4';
		responseHeaders.set(
			'Content-Disposition',
			`attachment; filename="${filename.replace(/[^\w.\-]+/g, '_')}"`
		);
	}

	return new Response(upstream.body, {
		status: upstream.status,
		headers: responseHeaders
	});
};

export const OPTIONS: RequestHandler = async () => {
	return new Response(null, {
		status: 204,
		headers: {
			'Access-Control-Allow-Origin': '*',
			'Access-Control-Allow-Methods': 'GET, OPTIONS',
			'Access-Control-Allow-Headers': 'Range, Content-Type',
			'Access-Control-Max-Age': '86400'
		}
	});
};
