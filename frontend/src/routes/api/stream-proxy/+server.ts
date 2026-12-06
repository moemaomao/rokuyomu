import type { RequestHandler } from './$types';

const USER_AGENT =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const MAX_REDIRECTS = 5;

function isPrivateOrLocal(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
	if (
		host === 'localhost' ||
		host.endsWith('.localhost') ||
		host.endsWith('.local') ||
		host.endsWith('.internal')
	) {
		return true;
	}

	if (host.includes(':')) {
		return (
			host === '::' ||
			host === '::1' ||
			/^f[cd]/.test(host) ||
			/^fe[89ab]/.test(host) ||
			/^::ffff:(?:0*:)?(?:127\.|10\.|192\.168\.|169\.254\.)/.test(host)
		);
	}

	const octets = host.split('.');
	if (octets.length !== 4 || octets.some((part) => !/^\d{1,3}$/.test(part))) {
		return false;
	}

	const [first, second] = octets.map(Number);
	return (
		octets.some((part) => Number(part) > 255) ||
		first === 0 ||
		first === 10 ||
		first === 127 ||
		(first === 169 && second === 254) ||
		(first === 172 && second >= 16 && second <= 31) ||
		(first === 192 && second === 168) ||
		(first === 100 && second >= 64 && second <= 127) ||
		(first === 198 && (second === 18 || second === 19)) ||
		first >= 224
	);
}

function isHttpUrl(value: URL): boolean {
	return (value.protocol === 'http:' || value.protocol === 'https:') && !value.username && !value.password;
}

function proxyUrl(uri: string, baseUrl: string, referer: string): string {
	try {
		const target = new URL(uri, baseUrl);
		if (!isHttpUrl(target)) return uri;

		const params = new URLSearchParams({ url: target.toString() });
		if (referer) params.set('referer', referer);
		return `/api/stream-proxy?${params.toString()}`;
	} catch {
		return uri;
	}
}

function rewritePlaylist(playlist: string, baseUrl: string, referer: string): string {
	return playlist
		.split(/\r?\n/)
		.map((line) => {
			const trimmed = line.trim();
			if (!trimmed) return line;

			if (trimmed.startsWith('#')) {
				return line.replace(/URI=(?:"([^"]+)"|'([^']+)'|([^,\s]+))/g, (_match, double, single, bare) => {
					const uri = double ?? single ?? bare;
					return `URI="${proxyUrl(uri, baseUrl, referer)}"`;
				});
			}

			const leading = line.match(/^\s*/)?.[0] || '';
			const trailing = line.match(/\s*$/)?.[0] || '';
			return `${leading}${proxyUrl(trimmed, baseUrl, referer)}${trailing}`;
		})
		.join('\n');
}

function isRedirect(status: number): boolean {
	return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

export const GET: RequestHandler = async ({ url, request }) => {
	const target = url.searchParams.get('url');
	if (!target) return new Response('Missing url parameter', { status: 400 });

	let parsed: URL;
	try {
		parsed = new URL(target.startsWith('//') ? `https:${target}` : target);
	} catch {
		return new Response('Invalid url', { status: 400 });
	}

	if (!isHttpUrl(parsed)) return new Response('Only public http/https URLs are allowed', { status: 400 });
	if (isPrivateOrLocal(parsed.hostname)) {
		return new Response('Private/local addresses are not allowed', { status: 403 });
	}

	const refererParam = url.searchParams.get('referer') || '';
	let referer = `${parsed.origin}/`;
	if (refererParam) {
		try {
			const parsedReferer = new URL(refererParam);
			if (!isHttpUrl(parsedReferer)) throw new Error('Invalid referer');
			referer = parsedReferer.toString();
		} catch {
			return new Response('Invalid referer', { status: 400 });
		}
	}

	const headers: Record<string, string> = {
		'User-Agent': USER_AGENT,
		Accept: '*/*',
		'Accept-Encoding': 'identity',
		Referer: referer,
		Origin: new URL(referer).origin
	};
	const range = request.headers.get('Range');
	if (range) headers.Range = range;

	let upstream: Response | undefined;
	let finalUrl = parsed;
	try {
		for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
			if (isPrivateOrLocal(finalUrl.hostname)) {
				return new Response('Private/local addresses are not allowed', { status: 403 });
			}

			upstream = await fetch(finalUrl, {
				method: 'GET',
				headers,
				redirect: 'manual'
			});

			if (!isRedirect(upstream.status)) break;
			const location = upstream.headers.get('location');
			if (!location || redirects === MAX_REDIRECTS) {
				return new Response('Upstream redirect limit exceeded', { status: 502 });
			}

			finalUrl = new URL(location, finalUrl);
			if (!isHttpUrl(finalUrl)) {
				return new Response('Upstream redirected to an unsupported URL', { status: 502 });
			}
		}
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return new Response(`Upstream fetch failed: ${message}`, { status: 502 });
	}

	if (!upstream) return new Response('Upstream fetch failed', { status: 502 });
	if (!upstream.ok && upstream.status !== 206) {
		const text = await upstream.text().catch(() => '');
		return new Response(
			`Upstream returned ${upstream.status}: ${text.slice(0, 200)}`,
			{ status: upstream.status === 401 || upstream.status === 403 ? 403 : 502 }
		);
	}

	const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
	const isPlaylist =
		/\.m3u8$/i.test(finalUrl.pathname) ||
		/\/m3u8(?:\/|$)/i.test(finalUrl.pathname) ||
		/mpegurl/i.test(contentType);
	const responseHeaders = new Headers({
		'Content-Type': isPlaylist ? 'application/vnd.apple.mpegurl; charset=utf-8' : contentType,
		'Access-Control-Allow-Origin': '*',
		'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
		'Cache-Control': 'no-store',
		'Content-Disposition': 'inline'
	});

	const contentRange = upstream.headers.get('content-range');
	if (contentRange) responseHeaders.set('Content-Range', contentRange);

	const acceptRanges = upstream.headers.get('accept-ranges');
	responseHeaders.set('Accept-Ranges', acceptRanges || 'bytes');

	if (isPlaylist) {
		const playlist = await upstream.text();
		return new Response(rewritePlaylist(playlist, finalUrl.toString(), referer), {
			status: upstream.status,
			headers: responseHeaders
		});
	}

	const contentLength = upstream.headers.get('content-length');
	if (contentLength) responseHeaders.set('Content-Length', contentLength);

	return new Response(upstream.body, {
		status: upstream.status,
		headers: responseHeaders
	});
};

export const OPTIONS: RequestHandler = async () =>
	new Response(null, {
		status: 204,
		headers: {
			'Access-Control-Allow-Origin': '*',
			'Access-Control-Allow-Methods': 'GET, OPTIONS',
			'Access-Control-Allow-Headers': 'Range, Content-Type',
			'Access-Control-Max-Age': '86400'
		}
	});
