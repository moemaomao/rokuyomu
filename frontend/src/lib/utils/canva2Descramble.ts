const SHA256_K = [
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
	0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
	0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
	0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
	0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
	0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
	0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
	0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
	0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];

function rotateRight(value: number, amount: number): number {
	return (value >>> amount) | (value << (32 - amount));
}

function sha256(bytes: Uint8Array): Uint8Array {
	const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
	const padded = new Uint8Array(paddedLength);
	padded.set(bytes);
	padded[bytes.length] = 0x80;
	const view = new DataView(padded.buffer);
	view.setUint32(
		paddedLength - 8,
		Math.floor(bytes.length / 0x20000000),
		false
	);
	view.setUint32(paddedLength - 4, (bytes.length << 3) >>> 0, false);

	const hash = new Uint32Array([
		0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
		0x1f83d9ab, 0x5be0cd19
	]);
	const words = new Uint32Array(64);

	for (let offset = 0; offset < paddedLength; offset += 64) {
		for (let i = 0; i < 16; i++)
			words[i] = view.getUint32(offset + i * 4, false);
		for (let i = 16; i < 64; i++) {
			const x = words[i - 15];
			const y = words[i - 2];
			const s0 = rotateRight(x, 7) ^ rotateRight(x, 18) ^ (x >>> 3);
			const s1 = rotateRight(y, 17) ^ rotateRight(y, 19) ^ (y >>> 10);
			words[i] = (words[i - 16] + s0 + words[i - 7] + s1) >>> 0;
		}

		let a = hash[0];
		let b = hash[1];
		let c = hash[2];
		let d = hash[3];
		let e = hash[4];
		let f = hash[5];
		let g = hash[6];
		let h = hash[7];

		for (let i = 0; i < 64; i++) {
			const sum1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
			const choice = (e & f) ^ (~e & g);
			const temp1 = (h + sum1 + choice + SHA256_K[i] + words[i]) >>> 0;
			const sum0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
			const majority = (a & b) ^ (a & c) ^ (b & c);
			const temp2 = (sum0 + majority) >>> 0;
			h = g;
			g = f;
			f = e;
			e = (d + temp1) >>> 0;
			d = c;
			c = b;
			b = a;
			a = (temp1 + temp2) >>> 0;
		}

		hash[0] = (hash[0] + a) >>> 0;
		hash[1] = (hash[1] + b) >>> 0;
		hash[2] = (hash[2] + c) >>> 0;
		hash[3] = (hash[3] + d) >>> 0;
		hash[4] = (hash[4] + e) >>> 0;
		hash[5] = (hash[5] + f) >>> 0;
		hash[6] = (hash[6] + g) >>> 0;
		hash[7] = (hash[7] + h) >>> 0;
	}

	const result = new Uint8Array(32);
	const resultView = new DataView(result.buffer);
	hash.forEach((value, i) => resultView.setUint32(i * 4, value, false));
	return result;
}

function bytesToHex(bytes: Uint8Array): string {
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
		''
	);
}

function hmacSha256Hex(key: Uint8Array, message: Uint8Array): string {
	const block = new Uint8Array(64);
	block.set(key.length > block.length ? sha256(key) : key);
	const inner = new Uint8Array(block.length + message.length);
	const outer = new Uint8Array(block.length + 32);
	for (let i = 0; i < block.length; i++) {
		inner[i] = block[i] ^ 0x36;
		outer[i] = block[i] ^ 0x5c;
	}
	inner.set(message, block.length);
	outer.set(sha256(inner), block.length);
	return bytesToHex(sha256(outer));
}

/** Alea PRNG used by seedrandom's default algorithm. */
class Alea {
	private s0 = 0;
	private s1 = 0;
	private s2 = 0;
	private c = 1;

	constructor(seed: string) {
		let n = 0xefc8249d;
		const mash = (data: string): number => {
			for (let i = 0; i < data.length; i++) {
				n += data.charCodeAt(i);
				let h = 0.02519603282416938 * n;
				n = h >>> 0;
				h -= n;
				h *= n;
				n = h >>> 0;
				h -= n;
				n += h * 0x100000000;
			}
			return (n >>> 0) * 2.3283064365386963e-10;
		};
		this.s0 = mash(' ');
		this.s1 = mash(' ');
		this.s2 = mash(' ');
		this.s0 -= mash(seed);
		if (this.s0 < 0) this.s0 += 1;
		this.s1 -= mash(seed);
		if (this.s1 < 0) this.s1 += 1;
		this.s2 -= mash(seed);
		if (this.s2 < 0) this.s2 += 1;
	}

	next(): number {
		const t = 2091639 * this.s0 + this.c * 2.3283064365386963e-10;
		this.s0 = this.s1;
		this.s1 = this.s2;
		this.c = t | 0;
		this.s2 = t - this.c;
		return this.s2;
	}
}

export function seedrandom(seed: string): () => number {
	const alea = new Alea(seed);
	return () => alea.next();
}

type Tile = { index: number; x: number; y: number; w: number; h: number };
type Transform = { dstIdx: number; rot: number; flipH: number; flipV: number };
export type Canva2Plan = {
	tiles: Tile[];
	mapping: Map<number, Transform>;
	width: number;
	height: number;
};

function fisherYates<T>(items: T[], rng: () => number): T[] {
	for (let i = items.length - 1; i > 0; i--) {
		const j = Math.floor(rng() * (i + 1));
		[items[i], items[j]] = [items[j], items[i]];
	}
	return items;
}

function splitSizes(total: number, rng: () => number): number[] {
	let count = Math.max(1, Math.round(total / 0xde));
	let size = Math.floor(total / count);
	while (size > 0x103) {
		count++;
		size = Math.floor(total / count);
	}
	while (size < 0xb9 && count > 1) {
		count--;
		size = Math.floor(total / count);
	}
	const base = Math.floor(total / count);
	const remainder = total - base * count;
	const sizes = Array.from(
		{ length: count },
		(_, i) => base + (i < remainder ? 1 : 0)
	);
	return fisherYates(sizes, rng);
}

function makeTiles(width: number, height: number, rng: () => number): Tile[] {
	const columns = splitSizes(width, rng);
	const rows = splitSizes(height, rng);
	const tiles: Tile[] = [];
	let y = 0;
	for (const h of rows) {
		let x = 0;
		for (const w of columns) {
			tiles.push({ index: tiles.length, x, y, w, h });
			x += w;
		}
		y += h;
	}
	return tiles;
}

function genTransform(
	rng: () => number,
	allowSwap: boolean,
	isSquare: boolean
): Omit<Transform, 'dstIdx'> {
	const rot = allowSwap
		? rng() < 0.5
			? 1
			: 3
		: isSquare
			? Math.floor(rng() * 4)
			: rng() < 0.5
				? 0
				: 2;
	return {
		rot,
		flipH: rng() < 0.5 ? 1 : 0,
		flipV: rng() < 0.5 ? 1 : 0
	};
}

function buildMapping(tiles: Tile[], seed: string): Map<number, Transform> {
	const bySize = new Map<string, number[]>();
	for (const tile of tiles) {
		const key = `${tile.w}x${tile.h}`;
		const group = bySize.get(key) ?? [];
		group.push(tile.index);
		bySize.set(key, group);
	}

	const done = new Set<string>();
	const mapping = new Map<number, Transform>();
	for (const [key, indices] of bySize) {
		if (done.has(key)) continue;
		const [width, height] = key.split('x').map(Number);
		const isSquare = width === height;
		const swapKey = `${height}x${width}`;
		if (swapKey !== key && bySize.has(swapKey)) {
			const other = bySize.get(swapKey)!;
			done.add(key);
			done.add(swapKey);
			const pairRng = seedrandom(`${seed}|pair|${key}|${swapKey}`);
			const a = fisherYates(indices.slice(), pairRng);
			const b = fisherYates(other.slice(), pairRng);
			const paired = Math.min(a.length, b.length);
			for (let i = 0; i < paired; i++) {
				mapping.set(a[i], {
					dstIdx: b[i],
					...genTransform(
						seedrandom(`${seed}|tf|AtoB|${key}|${i}`),
						true,
						false
					)
				});
				mapping.set(b[i], {
					dstIdx: a[i],
					...genTransform(
						seedrandom(`${seed}|tf|BtoA|${swapKey}|${i}`),
						true,
						false
					)
				});
			}
			for (const [rest, label, restKey] of [
				[a.slice(paired), 'A', key],
				[b.slice(paired), 'B', swapKey]
			] as const) {
				const permutation = fisherYates(
					rest.slice(),
					seedrandom(`${seed}|perm|${label}|${restKey}`)
				);
				for (let i = 0; i < rest.length; i++) {
					mapping.set(rest[i], {
						dstIdx: permutation[i],
						...genTransform(
							seedrandom(`${seed}|tf|${label}|${restKey}|rest|${i}`),
							false,
							isSquare
						)
					});
				}
			}
		} else {
			done.add(key);
			const permutation = fisherYates(
				indices.slice(),
				seedrandom(`${seed}|perm|${key}`)
			);
			for (let i = 0; i < indices.length; i++) {
				mapping.set(indices[i], {
					dstIdx: permutation[i],
					...genTransform(
						seedrandom(`${seed}|tf|self|${key}|${i}`),
						false,
						isSquare
					)
				});
			}
		}
	}
	return mapping;
}

export function canva2Seed(chapterId: string | number): string {
	const id = String(chapterId);
	const encoder = new TextEncoder();
	const secret = bytesToHex(sha256(encoder.encode(`${id}/fuCkYou!!!`)));
	return hmacSha256Hex(encoder.encode(secret), encoder.encode(id));
}

export async function canva2SeedAsync(
	chapterId: string | number
): Promise<string> {
	const id = String(chapterId);
	const subtle = globalThis.crypto?.subtle;
	if (!subtle) return canva2Seed(id);
	const encoder = new TextEncoder();
	const hash = await subtle.digest(
		'SHA-256',
		encoder.encode(`${id}/fuCkYou!!!`)
	);
	const secret = bytesToHex(new Uint8Array(hash));
	const key = await subtle.importKey(
		'raw',
		encoder.encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	const signature = await subtle.sign('HMAC', key, encoder.encode(id));
	return bytesToHex(new Uint8Array(signature));
}

export function planCanva2Descramble(
	width: number,
	height: number,
	chapterId: string | number
): Canva2Plan {
	if (
		!Number.isInteger(width) ||
		!Number.isInteger(height) ||
		width < 1 ||
		height < 1
	) {
		throw new Error(`Invalid Canva2 image dimensions: ${width}x${height}`);
	}
	const seed = canva2Seed(chapterId);
	const tiles = makeTiles(width, height, seedrandom(seed));
	return { tiles, mapping: buildMapping(tiles, seed), width, height };
}

function transformCanvas(
	source: HTMLCanvasElement,
	rot: number,
	flipH: number,
	flipV: number
): HTMLCanvasElement {
	const width = source.width;
	const height = source.height;
	const odd = rot % 2 === 1;
	const outputWidth = odd ? height : width;
	const outputHeight = odd ? width : height;
	const output = document.createElement('canvas');
	output.width = outputWidth;
	output.height = outputHeight;
	const context = output.getContext('2d');
	if (!context)
		throw new Error('Unable to create Canva2 transform canvas context');
	context.imageSmoothingEnabled = false;
	context.save();
	if (rot === 1) {
		context.translate(0, width);
		context.rotate(-Math.PI / 2);
	} else if (rot === 3) {
		context.translate(height, 0);
		context.rotate(Math.PI / 2);
	} else if (rot === 2) {
		context.translate(width, height);
		context.rotate(Math.PI);
	}
	context.translate(flipH ? outputWidth : 0, flipV ? outputHeight : 0);
	context.scale(flipH ? -1 : 1, flipV ? -1 : 1);
	context.drawImage(source, 0, 0);
	context.restore();
	return output;
}

export async function descrambleCanva2Bitmap(
	source: ImageBitmap | HTMLImageElement,
	chapterId: string | number
): Promise<string> {
	const width =
		'naturalWidth' in source
			? source.naturalWidth || source.width
			: source.width;
	const height =
		'naturalHeight' in source
			? source.naturalHeight || source.height
			: source.height;
	const seed = await canva2SeedAsync(chapterId);
	const tiles = makeTiles(width, height, seedrandom(seed));
	const plan: Canva2Plan = {
		tiles,
		mapping: buildMapping(tiles, seed),
		width,
		height
	};

	const sourceCanvas = document.createElement('canvas');
	sourceCanvas.width = width;
	sourceCanvas.height = height;
	const sourceContext = sourceCanvas.getContext('2d');
	if (!sourceContext)
		throw new Error('Unable to create Canva2 source canvas context');
	sourceContext.drawImage(source, 0, 0);

	const output = document.createElement('canvas');
	output.width = width;
	output.height = height;
	const outputContext = output.getContext('2d');
	if (!outputContext)
		throw new Error('Unable to create Canva2 output canvas context');
	outputContext.imageSmoothingEnabled = true;

	const piece = document.createElement('canvas');
	const pieceContext = piece.getContext('2d');
	if (!pieceContext)
		throw new Error('Unable to create Canva2 piece canvas context');
	for (const [sourceIndex, transform] of plan.mapping) {
		const destination = plan.tiles[sourceIndex];
		const tile = plan.tiles[transform.dstIdx];
		piece.width = tile.w;
		piece.height = tile.h;
		pieceContext.clearRect(0, 0, tile.w, tile.h);
		pieceContext.drawImage(
			sourceCanvas,
			tile.x,
			tile.y,
			tile.w,
			tile.h,
			0,
			0,
			tile.w,
			tile.h
		);
		const transformed = transformCanvas(
			piece,
			transform.rot,
			transform.flipH,
			transform.flipV
		);
		outputContext.drawImage(transformed, destination.x, destination.y);
	}

	return new Promise((resolve, reject) => {
		output.toBlob(
			(blob) => {
				if (!blob) {
					reject(new Error('Canva2 canvas toBlob failed'));
					return;
				}
				resolve(URL.createObjectURL(blob));
			},
			'image/jpeg',
			0.92
		);
	});
}

export async function descrambleCanva2Url(
	url: string,
	chapterId: string | number
): Promise<string> {
	const response = await fetch(url, { referrerPolicy: 'no-referrer' });
	if (!response.ok)
		throw new Error(`Canva2 image fetch failed: ${response.status}`);
	return descrambleCanva2Blob(await response.blob(), chapterId);
}

export async function descrambleCanva2Blob(
	blob: Blob,
	chapterId: string | number
): Promise<string> {
	const bitmap = await createImageBitmap(blob);
	try {
		return await descrambleCanva2Bitmap(bitmap, chapterId);
	} finally {
		bitmap.close();
	}
}

export const CANVA2_QUERY = 'sr_canva2';
export const CANVA2_SOURCES = new Set(['soraraw']);

export function parseCanva2Tag(url: string): string | null {
	try {
		return new URL(url).searchParams.get(CANVA2_QUERY);
	} catch {
		return null;
	}
}
