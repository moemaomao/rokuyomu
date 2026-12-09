import type { RequestHandler } from './$types';
import { unscrambleJmImage, parseJmImageUrl } from '$lib/server/unscramble';

async function descrambleGigaImage(buffer: ArrayBuffer): Promise<Uint8Array> {
	const blob = new Blob([buffer]);
	const img = await createImageBitmap(blob);

	const canvas = new OffscreenCanvas(img.width, img.height);
	const ctx = canvas.getContext('2d')!;

	const COLS = 4;
	const ROWS = 4;
	const tileW = Math.floor(img.width / COLS);
	const tileH = Math.floor(img.height / ROWS);

	for (let y = 0; y < ROWS; y++) {
		for (let x = 0; x < COLS; x++) {
			const srcX = y * tileW;
			const srcY = x * tileH;
			const dstX = x * tileW;
			const dstY = y * tileH;

			ctx.drawImage(
				img,
				srcX, srcY, tileW, tileH,
				dstX, dstY, tileW, tileH
			);
		}
	}

	const remainW = img.width - tileW * COLS;
	const remainH = img.height - tileH * ROWS;
	if (remainW > 0) {
		ctx.drawImage(img, tileW * COLS, 0, remainW, img.height, tileW * COLS, 0, remainW, img.height);
	}
	if (remainH > 0) {
		ctx.drawImage(img, 0, tileH * ROWS, img.width - remainW, remainH, 0, tileH * ROWS, img.width - remainW, remainH);
	}

	const outBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.92 });
	return new Uint8Array(await outBlob.arrayBuffer());
}

const USER_AGENT =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const FETCH_TIMEOUT_MS = 12000;
const REDIRECT_CACHE_CONTROL = 'public, max-age=86400';

const ryukomikSessionCache = new Map<string, { cookie: string; expires: number }>();

function getFilename(url: string, contentType: string): string {
	let filename = 'image';

	try {
		const pathname = new URL(url).pathname;
		const lastPart = pathname.split('/').pop() || '';

		if (lastPart) {
			filename = decodeURIComponent(lastPart);
		}
	} catch {
	}

	filename = filename.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim();

	if (!filename) {
		filename = 'image';
	}

	if (!/\.[a-zA-Z0-9]{2,5}$/.test(filename)) {
		const extension = contentType.split('/')[1]?.split(';')[0];

		const extensionMap: Record<string, string> = {
			jpeg: 'jpg',
			pjpeg: 'jpg',
			webp: 'webp',
			png: 'png',
			gif: 'gif',
			avif: 'avif'
		};

		filename += `.${extensionMap[extension] || 'jpg'}`;
	}

	return filename;
}

function ryukomikChapterKeyFromUrl(url: string): string | null {
	const m = url.match(/\/chapters\/([^/]+)\/(\d+)\//i);
	if (!m) return null;
	return `${m[1]}/chapter-${m[2]}`;
}

async function unlockRyukomik(chapterKey: string): Promise<string | null> {
	const now = Math.floor(Date.now() / 1000);
	const hit = ryukomikSessionCache.get(chapterKey);
	if (hit && hit.expires > now + 30) return hit.cookie;

	const res = await fetch('https://ryukomik.my.id/api/image-session', {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			accept: 'application/json',
			'user-agent': USER_AGENT,
			referer: `https://ryukomik.my.id/chapter/project/${chapterKey}`,
			origin: 'https://ryukomik.my.id'
		},
		body: JSON.stringify({ chapter: chapterKey })
	});

	const rawText = await res.text();
	if (!res.ok) {
		console.warn('[proxy/ryukomik] image-session', res.status, rawText.slice(0, 200));
		return null;
	}

	let data: { ok?: boolean; expires?: number } = {};
	try {
		data = JSON.parse(rawText);
	} catch {
		/* ignore */
	}

	const lines: string[] = [];
	const anyHeaders = res.headers as Headers & { getSetCookie?: () => string[] };
	if (typeof anyHeaders.getSetCookie === 'function') {
		lines.push(...anyHeaders.getSetCookie());
	}

	res.headers.forEach((value, key) => {
		if (key.toLowerCase() === 'set-cookie') lines.push(value);
	});
	const single = res.headers.get('set-cookie');
	if (single && !lines.includes(single)) lines.push(single);

	let cookieVal = '';
	for (const line of lines) {
		const m = String(line).match(/ryu_image_access=([^;\s]+)/i);
		if (m) {
			cookieVal = `ryu_image_access=${m[1]}`;
			break;
		}
	}

	if (!cookieVal) {
		console.warn(
			'[proxy/ryukomik] no ryu_image_access in headers; lines=',
			lines.length,
			'raw=',
			rawText.slice(0, 120)
		);
		return null;
	}

	const expires = typeof data.expires === 'number' ? data.expires : now + 3500;
	ryukomikSessionCache.set(chapterKey, { cookie: cookieVal, expires });
	console.log('[proxy/ryukomik] unlocked', chapterKey, 'exp', expires);
	return cookieVal;
}

export const GET: RequestHandler = async ({ url }) => {
	const targetUrl = url.searchParams.get('url');
	const sourceId = url.searchParams.get('source') || '';
	const w = url.searchParams.get('w');
	const h = url.searchParams.get('h');

	if (!targetUrl) {
		return new Response('Missing URL parameter', { status: 400 });
	}

	try {
		let decodedUrl = decodeURIComponent(targetUrl);

		if (decodedUrl.startsWith('//')) {
			decodedUrl = 'https:' + decodedUrl;
		}

		if (sourceId === 'hentaimama') {
			for (let i = 0; i < 3; i++) {
				let imageUrl: URL;
				try {
					imageUrl = new URL(decodedUrl);
				} catch {
					break;
				}
				if (!/^(?:images\.)?weserv\.nl$|^wsrv\.nl$/i.test(imageUrl.hostname)) break;
				const original = imageUrl.searchParams.get('url');
				if (!original) break;
				decodedUrl = original.startsWith('//') ? `https:${original}` : original;
			}
		}

		const isHitomi =
			/hitomi\.la|gold-usergeneratedcontent\.net/i.test(decodedUrl);

		let targetHostname = '';
		try {
			targetHostname = new URL(decodedUrl).hostname.toLowerCase();
		} catch {
			/* ignore invalid URLs; the normal fetch path will return an error */
		}
		const isHentaiMamaHost =
			targetHostname === 'hentaimama.io' || targetHostname.endsWith('.hentaimama.io');
		if (isHentaiMamaHost) {
			return new Response(null, {
				status: 302,
				headers: {
					Location: decodedUrl,
					'Cache-Control': REDIRECT_CACHE_CONTROL,
					'Referrer-Policy': 'no-referrer'
				}
			});
		}

		const isAnimeMetadataCdn =
			targetHostname === 'anilist.co' ||
			targetHostname.endsWith('.anilist.co') ||
			targetHostname === 'myanimelist.net' ||
			targetHostname.endsWith('.myanimelist.net');

		const isBlockedWeserv =
			/ihlv1\.xyz|jfimv2\.xyz/i.test(decodedUrl);

		const isNhentai =
			/nhentai\.net/i.test(decodedUrl);

		const isHentairead =
			sourceId === 'hentairead' ||
			/hentairead\.com|hencover|henread/i.test(decodedUrl);

		const isKlz9 =
			sourceId === 'klz9' ||
			/klz9\.com|jfimv2\.xyz/i.test(decodedUrl);

		const isLove4u =
			sourceId === 'love4u' ||
			/love4u\.net/i.test(decodedUrl);

		const isRawkuma =
			sourceId === 'rawkuma' ||
			/rawkuma\.(net|com)|kuma\.kyut\.dev/i.test(decodedUrl);

		const isMangaKatana =
			sourceId === 'mangakatana' ||
			/mangakatana\.com|i\d+\.mangakatana\.com/i.test(decodedUrl);

		const isMangaBats =
			sourceId === 'mangabats' ||
			/mangabats\.xyz|amzim\.beer/i.test(decodedUrl);

		const isMangaBatsCom =
			sourceId === 'mangabatscom' ||
			/mangabats\.com|2xstorage\.com/i.test(decodedUrl);

		const isDoujinDesu =
			sourceId === 'doujindesu' ||
			/desu\.xxx|desu\.pics|amz-ch\.desu\.pics|pic\.desu\.xxx|cdn-static\.desu\.xxx/i.test(
				decodedUrl
			);

		const isCrotpedia =
			sourceId === 'crotpedia' ||
			/crotpedia\.net|eromanga\.cfd|reader\.eromanga\.cfd|cover\.eromanga\.cfd/i.test(
				decodedUrl
			);

		const isBacaKomik =
			sourceId === 'bacakomik' ||
			/bacakomik\.pics|warungkomikcdn\.icu/i.test(decodedUrl);

		const isPixHentai =
			sourceId === 'pixhentai' ||
			/pixhentai\.com|openhentai\.net/i.test(decodedUrl);

		const isMangaCopy =
			sourceId === 'mangacopy' ||
			/mangafun[a-z]*\.(fun|xyz)|mangacopy\.com|copy2000\.|copy-manga\.|202[0-9]copy\.|copy20\.com/i.test(
				decodedUrl
			);
		const isIsekaiKomik =
			sourceId === 'isekaikomik' ||
			/isekaikomik\.(site|com)|cdn\.isekaikomik\.com/i.test(decodedUrl);

		const isIkiru =
			sourceId === 'ikiru' ||
			/ikiru\.wtf|cdn\.uqni\.net/i.test(decodedUrl);
		const isMangakuri =
			sourceId === 'mangakuri' ||
			/mangakuri\.online|cdnmangakuri|lonedev\.my\.id/i.test(decodedUrl);
		const isManhwaIndo =
			sourceId === 'manhwaindo' ||
			/manhwaindo\.my|upload\.gmbr\.pro|kacu\.gmbr\.pro/i.test(decodedUrl);
		const isManhwaDesu =
			sourceId === 'manhwadesu' ||
			/manhwadesu\.wiki|cdn\.uqni\.net/i.test(decodedUrl);
		const isVoratoon =
			sourceId === 'voratoon' ||
			/voratoon\.(com|id)|cvr\.voratoon\.id/i.test(decodedUrl);
		const isMangaDex =
			sourceId === 'mangadex' ||
			/mangadex\.org|uploads\.mangadex\.org/i.test(decodedUrl);
		const isKumopoi =
			sourceId === 'kumopoi' ||
			/kumo\.gorae\.my\.id|kumopoi\.com/i.test(decodedUrl);
		const isAsmHentai =
			sourceId === 'asmhentai' ||
			/asmhentai\.com|images\.asmhentai\.com/i.test(decodedUrl);

		const isManhuagui =
			sourceId === 'manhuagui' ||
			/hamreus\.com|manhuagui\.com|mhgui\.com/i.test(decodedUrl);
		const isJmcomic =
			sourceId === 'jmcomic' ||
			/jmapiproxy|jmapinode|cdn-msp\.|18comic/i.test(decodedUrl);

		const isRyukomik =
			sourceId === 'ryukomik' ||
			/storage\.ryukomik\.my\.id|ryukomik\.my\.id/i.test(decodedUrl);

		const isSoftkomik =
			sourceId === 'softkomik' ||
			/image\.komik\.im|psy1\.komik\.im|softkomik\.(co|org)/i.test(decodedUrl);
		const isAreakomik =
            sourceId === 'areakomik' ||
            /areakomik\.com|pic\.gudangkomik\.top|gudangkomik\.top/i.test(decodedUrl);
		const isHentaiWorld =
			sourceId === 'hentaiworld' ||
			targetHostname === 'hentaiworld.tv' ||
			targetHostname.endsWith('.hentaiworld.tv');

		if (isAnimeMetadataCdn) {
			return new Response(null, {
				status: 302,
				headers: {
					Location: decodedUrl,
					'Cache-Control': REDIRECT_CACHE_CONTROL
				}
			});
		}

		const skipWeserv =
			isHitomi ||
			isBlockedWeserv ||
			isNhentai ||
			isHentairead ||
			isKlz9 ||
			isLove4u ||
			isRawkuma ||
			isMangaKatana ||
			isMangaBats ||
			isMangaBatsCom ||
			isDoujinDesu ||
			isMangaCopy ||
			isIsekaiKomik ||
			isIkiru ||
			isMangaDex ||
			isKumopoi ||
			isAsmHentai ||
			isVoratoon ||
			isManhuagui ||
			isRyukomik ||
			isAreakomik ||
			isSoftkomik ||
			isHentaiWorld;

		// ============================================================
		// WESERV
		// ============================================================

		if (
			w &&
			!skipWeserv &&
			/^https?:\/\//i.test(decodedUrl)
		) {
			const weserv =
				'https://images.weserv.nl/?url=' +
				encodeURIComponent(decodedUrl) +
				`&w=${encodeURIComponent(w)}` +
				(h
					? `&h=${encodeURIComponent(h)}&fit=cover`
					: '') +
				'&q=70&output=webp&n=-1';

			return new Response(null, {
				status: 302,
				headers: {
					Location: weserv,
					'Cache-Control': REDIRECT_CACHE_CONTROL
				}
			});
		}

		if (isSoftkomik && /^https?:\/\//i.test(decodedUrl)) {
			return new Response(null, {
				status: 302,
				headers: {
					Location: decodedUrl,
					'Cache-Control': REDIRECT_CACHE_CONTROL
				}
			});
		}

		// ============================================================
		// REFERER + COOKIE (ryukomik image-session)
		// ============================================================

		let referer = 'https://nhentai.net/';
		let extraCookie = '';

		try {
			referer = new URL(decodedUrl).origin + '/';
		} catch {
		}

		if (sourceId === 'hitomi' || isHitomi) {
			referer = 'https://hitomi.la/';
		} else if (sourceId === 'asura') {
			referer = 'https://asuracomic.net/';
		} else if (sourceId === 'weloma') {
			referer = 'https://weloma.net/';
		} else if (sourceId === 'nhentai' || isNhentai) {
			referer = 'https://nhentai.net/';
		} else if (isHentairead) {
			referer = 'https://hentairead.com/';
		} else if (isKlz9) {
			referer = 'https://klz9.com/';
		} else if (isLove4u) {
			referer = 'https://love4u.net/';
		} else if (isRawkuma) {
			referer = 'https://rawkuma.net/';
		} else if (sourceId === 'komiku') {
			referer = 'https://komiku.id/';
		} else if (isMangaKatana) {
			referer = 'https://mangakatana.com/';
		} else if (isMangaBatsCom) {
			referer = 'https://www.mangabats.com/';
		} else if (isMangaBats) {
			referer = 'https://mangabats.xyz/';
		} else if (isDoujinDesu) {
			referer = 'https://doujin.desu.xxx/';
		} else if (isCrotpedia) {
			referer = 'https://crotpedia.net/';
		} else if (isBacaKomik) {
			referer = 'https://bacakomik.pics/';
		} else if (isPixHentai) {
			referer = 'https://pixhentai.com/';
		} else if (isMangaCopy) {
			referer = 'https://www.mangacopy.com/';
		} else if (isIsekaiKomik) {
			referer = 'https://ch1.isekaikomik.site/';
		} else if (isIkiru) {
			referer = 'https://08.ikiru.wtf/';
		} else if (isMangakuri) {
			referer = 'https://lc2.mangakuri.online/';
		} else if (isManhwaIndo) {
			referer = 'https://www.manhwaindo.my/';
		} else if (isManhwaDesu) {
			referer = 'https://manhwadesu.wiki/';
		} else if (isVoratoon) {
			referer = 'https://v2.voratoon.com/';
		} else if (isMangaDex) {
			referer = 'https://mangadex.org/';
		} else if (isKumopoi) {
			referer = 'https://beta.kumopoi.com/';
		} else if (isAsmHentai) {
			referer = 'https://asmhentai.com/';
		} else if (isManhuagui) {
			referer = 'https://www.manhuagui.com/';
		} else if (isJmcomic) {
			referer = 'https://www.cdnhjk.net/';
		} else if (isRyukomik) {
			const key = ryukomikChapterKeyFromUrl(decodedUrl);
			if (key) {
				referer = `https://ryukomik.my.id/chapter/project/${key}`;
				const cookie = await unlockRyukomik(key);
				if (cookie) extraCookie = cookie;
			} else {
				referer = 'https://ryukomik.my.id/';
			}
		} else if (sourceId === 'areakomik' || /gudangkomik|pic\.gudangkomik/i.test(decodedUrl)) {
            referer = 'https://areakomik.com/';
        } else if (
	             sourceId === 'comicgardo' ||
	         /cdn-scissors\.gigaviewer\.com|comic-gardo\.com|gigaviewer\.com/i.test(decodedUrl)
        )   {
	           referer = 'https://comic-gardo.com/';
        }

		// ============================================================
		// FETCH IMAGE
		// ============================================================

		const controller = new AbortController();

		const timer = setTimeout(() => {
			controller.abort();
		}, FETCH_TIMEOUT_MS);

		try {
			const headers: Record<string, string> = {
				'User-Agent': USER_AGENT,
				Referer: referer,
				Accept: 'image/webp,image/apng,image/*,*/*;q=0.8',
				'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
			};
			if (extraCookie) headers['Cookie'] = extraCookie;

			const imageResponse = await fetch(decodedUrl, {
				headers,
				signal: controller.signal
			});

			if (!imageResponse.ok) {
				console.warn('[proxy] image fetch fail', imageResponse.status, decodedUrl.slice(0, 120));
				return new Response(
					`Failed to fetch image: ${imageResponse.status}`,
					{
						status: imageResponse.status
					}
				);
			}

			const guard = imageResponse.headers.get('x-ryukomik-image-guard') || '';
			if (isRyukomik && guard === 'promo') {
				console.warn('[proxy/ryukomik] still promo after unlock', decodedUrl.slice(0, 120));
				const k = ryukomikChapterKeyFromUrl(decodedUrl);
				if (k) ryukomikSessionCache.delete(k);
				return new Response('Ryukomik image still locked (promo)', { status: 502 });
			}

			const contentType =
				imageResponse.headers.get('content-type') || 'image/jpeg';

			const filenameParam = url.searchParams.get('filename');
			const filename = filenameParam
				? filenameParam.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim()
				: getFilename(decodedUrl, contentType);

			// ── JMComic unscramble ──
let body: BodyInit = imageResponse.body as any;

if (isJmcomic) {
	const parsed = parseJmImageUrl(decodedUrl);
	if (parsed) {
		const buf = Buffer.from(await imageResponse.arrayBuffer());
		const fixed = await unscrambleJmImage(buf, parsed.photoId, parsed.filename);
		body = new Uint8Array(fixed);
	}
}

// ── GigaViewer unscramble ──
const isGiga =
	sourceId === 'comicgardo' ||
	/cdn-scissors\.gigaviewer\.com|comic-gardo\.com|gigaviewer\.com/i.test(decodedUrl);

if (isGiga) {
	try {
		const buf = await imageResponse.arrayBuffer();
		const fixed = await descrambleGigaImage(buf);
		body = fixed as any;
	} catch (e) {
		console.warn('[proxy] giga descramble failed', e);
	}
}

return new Response(body, {
				headers: {
					'Content-Type': contentType,
					'Content-Disposition': `inline; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
					'Cache-Control':
						'public, max-age=31536000, immutable',
					'Access-Control-Allow-Origin': '*'
				}
			});

		} finally {
			clearTimeout(timer);
		}
	} catch (error) {
		console.error('Proxy error:', error);

		return new Response('Failed to proxy image', {
			status: 500
		});
	}
};
