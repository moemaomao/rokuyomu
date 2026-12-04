/**
 * Soraraw image descrambler
 * - canva  : variable tiles + rotate/flip (butuh chapterId + token)
 * - canva2 : grid 8x8 + rotate (cukup chapterId)
 *
 * Port dari Tachiyomi CanvaDescrambler / Canva2Descrambler
 */

// ─── SHA-256 / HMAC (pure JS fallback + WebCrypto async) ───────────────────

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
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function rotateRight(v: number, n: number): number {
  return (v >>> n) | (v << (32 - n));
}

function sha256(bytes: Uint8Array): Uint8Array {
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  // bit length as 64-bit big-endian
  const bitLen = bytes.length * 8;
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const hash = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
    0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);

  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15];
      const y = w[i - 2];
      const s0 = rotateRight(x, 7) ^ rotateRight(x, 18) ^ (x >>> 3);
      const s1 = rotateRight(y, 17) ^ rotateRight(y, 19) ^ (y >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = hash[0],
      b = hash[1],
      c = hash[2],
      d = hash[3];
    let e = hash[4],
      f = hash[5],
      g = hash[6],
      h = hash[7];

    for (let i = 0; i < 64; i++) {
      const S1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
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

  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) ov.setUint32(i * 4, hash[i], false);
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function utf8(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

/** HMAC-SHA256 → hex (pure JS) */
function hmacSha256Hex(keyBytes: Uint8Array, msg: Uint8Array): string {
  const block = new Uint8Array(64);
  const key = keyBytes.length > 64 ? sha256(keyBytes) : keyBytes;
  block.set(key);

  const inner = new Uint8Array(64 + msg.length);
  const outer = new Uint8Array(64 + 32);
  for (let i = 0; i < 64; i++) {
    inner[i] = block[i] ^ 0x36;
    outer[i] = block[i] ^ 0x5c;
  }
  inner.set(msg, 64);
  outer.set(sha256(inner), 64);
  return bytesToHex(sha256(outer));
}

async function hmacSha256HexAsync(
  keyStr: string,
  msgStr: string,
): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return hmacSha256Hex(utf8(keyStr), utf8(msgStr));
  const key = await subtle.importKey(
    "raw",
    utf8(keyStr) as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await subtle.sign("HMAC", key, utf8(msgStr) as BufferSource);
  return bytesToHex(new Uint8Array(sig));
}

// ─── seedrandom (ARC4) — dipakai Canva mode ────────────────────────────────

const RW = 0x100;
const RM = RW - 1;
const RCH = 6;
const RSTART = Math.pow(RW, RCH);
const RSIG = Math.pow(2, 52);
const ROVF = RSIG * 2;

class Arc4 {
  private i = 0;
  private j = 0;
  private readonly s = new Uint8Array(RW);

  constructor(seed: string) {
    const key: number[] = [];
    let smear = 0;
    for (let i = 0; i < seed.length; i++) {
      const idx = RM & i;
      smear ^= (key[idx] ?? 0) * 19;
      key[idx] = RM & (smear + seed.charCodeAt(i));
    }
    if (key.length === 0) key.push(0);

    for (let i = 0; i < RW; i++) this.s[i] = i;
    let j = 0;
    for (let i = 0; i < RW; i++) {
      const v = this.s[i];
      j = RM & (j + key[i % key.length] + v);
      this.s[i] = this.s[j];
      this.s[j] = v;
    }
    this.gen(RW);
  }

  gen(n: number): number {
    let r = 0;
    for (let k = n; k > 0; k--) {
      this.i = RM & (this.i + 1);
      const v = this.s[this.i];
      this.j = RM & (this.j + v);
      const sw = this.s[this.j];
      this.s[this.i] = sw;
      this.s[this.j] = v;
      r = RW * r + this.s[RM & (this.s[this.i] + this.s[this.j])];
    }
    return r;
  }
}

function seedrandom(seed: string): () => number {
  const arc4 = new Arc4(seed);
  return () => {
    let num = arc4.gen(RCH);
    let den = RSTART;
    let extra = 0;
    while (num < RSIG) {
      num = (num + extra) * RW;
      den *= RW;
      extra = arc4.gen(1);
    }
    while (num >= ROVF) {
      num /= 2;
      den /= 2;
      extra >>>= 1;
    }
    return (num + extra) / den;
  };
}

// ─── Mulberry32 — dipakai Canva2 ───────────────────────────────────────────

class Mulberry32 {
  private state: number;
  constructor(seed: number) {
    this.state = seed | 0;
  }
  nextDouble(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), this.state | 1);
    t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  nextInt(bound: number): number {
    return Math.floor(this.nextDouble() * bound);
  }
}

// ─── shared types ──────────────────────────────────────────────────────────

type Tile = { x: number; y: number; w: number; h: number };

function fisherYates<T>(arr: T[], rng: () => number): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function canvasToObjectUrl(
  canvas: HTMLCanvasElement,
  quality = 0.92,
): Promise<string> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) =>
        b
          ? resolve(URL.createObjectURL(b))
          : reject(new Error("toBlob failed")),
      "image/jpeg",
      quality,
    );
  });
}

async function loadBitmap(url: string): Promise<ImageBitmap> {
  const res = await fetch(url, { referrerPolicy: "no-referrer" });
  if (!res.ok) throw new Error(`fetch image failed: ${res.status}`);
  return createImageBitmap(await res.blob());
}

// ═══════════════════════════════════════════════════════════════════════════
// CANVA2 — grid 8x8, rotate only, seed dari chapterId
// ═══════════════════════════════════════════════════════════════════════════

const CANVA2_GRID = 8;
const CANVA2_SALT =
  "6a0248ad1ca4208275aed64d336e81595ecb149422a8e621f70e23b9f01b9c1c";

function canva2Rng(
  chapterId: string,
  width: number,
  height: number,
): Mulberry32 {
  const h1 = bytesToHex(sha256(utf8(chapterId + CANVA2_SALT)));
  const h2 = sha256(utf8(`${h1}:nxn:${CANVA2_GRID}:${width}x${height}`));
  // first 4 bytes big-endian
  const seed = (h2[0] << 24) | (h2[1] << 16) | (h2[2] << 8) | h2[3];
  return new Mulberry32(seed);
}

function buildCanva2Tiles(width: number, height: number): Tile[] {
  const tileW = Math.floor(width / CANVA2_GRID);
  const tileH = Math.floor(height / CANVA2_GRID);
  const extraW = width - tileW * CANVA2_GRID;
  const extraH = height - tileH * CANVA2_GRID;
  const tiles: Tile[] = [];
  let y = 0;
  for (let r = 0; r < CANVA2_GRID; r++) {
    const h = r < extraH ? tileH + 1 : tileH;
    let x = 0;
    for (let c = 0; c < CANVA2_GRID; c++) {
      const w = c < extraW ? tileW + 1 : tileW;
      tiles.push({ x, y, w, h });
      x += w;
    }
    y += h;
  }
  return tiles;
}

function descrambleCanva2Pixels(
  pixels: Uint8ClampedArray | Uint32Array,
  width: number,
  height: number,
  chapterId: string | number,
): Uint8ClampedArray {
  const id = String(chapterId);
  const rng = canva2Rng(id, width, height);
  const tiles = buildCanva2Tiles(width, height);

  // group by size
  const classes = new Map<string, number[]>();
  tiles.forEach((t, i) => {
    const k = `${t.w}x${t.h}`;
    const g = classes.get(k) ?? [];
    g.push(i);
    classes.set(k, g);
  });

  const sources = new Map<string, number[]>();
  const rotations = new Map<string, number[]>();

  for (const [size, members] of classes) {
    const order = members.slice();
    // Fisher-Yates with Mulberry32 (same as Kotlin downTo 2)
    for (let count = order.length; count >= 2; count--) {
      const j = rng.nextInt(count);
      const i = count - 1;
      [order[i], order[j]] = [order[j], order[i]];
    }
    sources.set(size, order);

    const [sw, sh] = size.split("x").map(Number);
    const rots: number[] = [];
    for (let i = 0; i < order.length; i++) {
      if (sw === sh) rots.push(rng.nextInt(4));
      else rots.push(rng.nextDouble() < 0.5 ? 0 : 2);
    }
    rotations.set(size, rots);
  }

  // work in RGBA
  const src =
    pixels instanceof Uint8ClampedArray
      ? pixels
      : (() => {
          // if IntArray-style, convert — we always pass ImageData.data
          return pixels as unknown as Uint8ClampedArray;
        })();

  const out = new Uint8ClampedArray(width * height * 4);
  const position = new Map<string, number>();

  for (const dst of tiles) {
    const size = `${dst.w}x${dst.h}`;
    const pos = position.get(size) ?? 0;
    position.set(size, pos + 1);
    const srcTile = tiles[sources.get(size)![pos]];
    const rot = rotations.get(size)![pos];
    const w = dst.w;
    const h = dst.h;

    for (let r = 0; r < h; r++) {
      for (let c = 0; c < w; c++) {
        let y: number, x: number;
        switch (rot) {
          case 1:
            y = c;
            x = h - 1 - r;
            break;
          case 2:
            y = h - 1 - r;
            x = w - 1 - c;
            break;
          case 3:
            y = w - 1 - c;
            x = r;
            break;
          default:
            y = r;
            x = c;
        }
        const si = ((srcTile.y + r) * width + (srcTile.x + c)) * 4;
        const di = ((dst.y + y) * width + (dst.x + x)) * 4;
        out[di] = src[si];
        out[di + 1] = src[si + 1];
        out[di + 2] = src[si + 2];
        out[di + 3] = src[si + 3];
      }
    }
  }
  return out;
}

export async function descrambleCanva2Bitmap(
  source: ImageBitmap | HTMLImageElement,
  chapterId: string | number,
): Promise<string> {
  const width =
    "naturalWidth" in source
      ? source.naturalWidth || source.width
      : source.width;
  const height =
    "naturalHeight" in source
      ? source.naturalHeight || source.height
      : source.height;

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(source, 0, 0);
  const imageData = ctx.getImageData(0, 0, width, height);
  const out = descrambleCanva2Pixels(imageData.data, width, height, chapterId);
  imageData.data.set(out);
  ctx.putImageData(imageData, 0, 0);
  return canvasToObjectUrl(canvas);
}

export async function descrambleCanva2Url(
  url: string,
  chapterId: string | number,
  proxy = true,
): Promise<string> {
  const fetchUrl = proxy
    ? `/api/proxy?url=${encodeURIComponent(url)}&source=soraraw`
    : url;
  const bmp = await loadBitmap(fetchUrl);
  try {
    return await descrambleCanva2Bitmap(bmp, chapterId);
  } finally {
    bmp.close();
  }
}

export async function descrambleCanva2Blob(
  blob: Blob,
  chapterId: string | number,
): Promise<string> {
  const bmp = await createImageBitmap(blob);
  try {
    return await descrambleCanva2Bitmap(bmp, chapterId);
  } finally {
    bmp.close();
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// CANVA — variable tiles + rotate/flip, seed = HMAC(chapterId, token)
// ═══════════════════════════════════════════════════════════════════════════

const TARGET = 222;
const SEG_MAX = 259;
const SEG_MIN = 185;

function splitSizes(total: number, rng: () => number): number[] {
  let count = Math.max(1, Math.round(total / TARGET));
  while (Math.floor(total / count) > SEG_MAX) count++;
  while (Math.floor(total / count) < SEG_MIN && count > 1) count--;
  const base = Math.floor(total / count);
  const rem = total - base * count;
  const sizes = Array.from(
    { length: count },
    (_, i) => base + (i < rem ? 1 : 0),
  );
  return fisherYates(sizes, rng);
}

function makeCanvaTiles(
  width: number,
  height: number,
  rng: () => number,
): Tile[] {
  const cols = splitSizes(width, rng);
  const rows = splitSizes(height, rng);
  const tiles: Tile[] = [];
  let y = 0;
  for (const h of rows) {
    let x = 0;
    for (const w of cols) {
      tiles.push({ x, y, w, h });
      x += w;
    }
    y += h;
  }
  return tiles;
}

type Transform = { rot: number; flipH: boolean; flipV: boolean };
type Move = { src: number; transform: Transform };

function genTransform(
  rng: () => number,
  swap: boolean,
  square: boolean,
): Transform {
  let rot: number;
  if (swap) rot = rng() < 0.5 ? 1 : 3;
  else if (square) rot = Math.floor(rng() * 4);
  else rot = rng() < 0.5 ? 0 : 2;
  return { rot, flipH: rng() < 0.5, flipV: rng() < 0.5 };
}

function buildCanvaMoves(tiles: Tile[], seed: string): Map<number, Move> {
  const bySize = new Map<string, number[]>();
  tiles.forEach((t, i) => {
    const k = `${t.w}x${t.h}`;
    const g = bySize.get(k) ?? [];
    g.push(i);
    bySize.set(k, g);
  });

  const done = new Set<string>();
  const moves = new Map<number, Move>();

  const restMoves = (
    rest: number[],
    permSeed: string,
    tfSeed: string,
    square: boolean,
  ) => {
    if (!rest.length) return;
    const order = fisherYates(rest.slice(), seedrandom(permSeed));
    for (let i = 0; i < rest.length; i++) {
      moves.set(rest[i], {
        src: order[i],
        transform: genTransform(seedrandom(`${tfSeed}|${i}`), false, square),
      });
    }
  };

  for (const [key, indices] of bySize) {
    if (done.has(key)) continue;
    const [aw, ah] = key.split("x").map(Number);
    const square = aw === ah;
    const b = `${ah}x${aw}`;

    if (b !== key && bySize.has(b)) {
      const partner = bySize.get(b)!;
      done.add(key);
      done.add(b);
      const pairRng = seedrandom(`${seed}|pair|${key}|${b}`);
      const sa = fisherYates(indices.slice(), pairRng);
      const sb = fisherYates(partner.slice(), pairRng);
      const m = Math.min(sa.length, sb.length);
      for (let i = 0; i < m; i++) {
        moves.set(sa[i], {
          src: sb[i],
          transform: genTransform(
            seedrandom(`${seed}|tf|AtoB|${key}|${i}`),
            true,
            false,
          ),
        });
        moves.set(sb[i], {
          src: sa[i],
          transform: genTransform(
            seedrandom(`${seed}|tf|BtoA|${b}|${i}`),
            true,
            false,
          ),
        });
      }
      restMoves(
        sa.slice(m),
        `${seed}|perm|A|${key}`,
        `${seed}|tf|A|${key}|rest`,
        square,
      );
      restMoves(
        sb.slice(m),
        `${seed}|perm|B|${b}`,
        `${seed}|tf|B|${b}|rest`,
        square,
      );
    } else {
      done.add(key);
      const order = fisherYates(
        indices.slice(),
        seedrandom(`${seed}|perm|${key}`),
      );
      for (let i = 0; i < indices.length; i++) {
        moves.set(indices[i], {
          src: order[i],
          transform: genTransform(
            seedrandom(`${seed}|tf|self|${key}|${i}`),
            false,
            square,
          ),
        });
      }
    }
  }
  return moves;
}

/** Pixel-level draw matching site canvas transform (incl. off-by-one on negative axis) */
function drawCanvaTile(
  srcPixels: Uint8ClampedArray,
  width: number,
  src: Tile,
  out: Uint8ClampedArray,
  dst: Tile,
  tf: Transform,
) {
  const { rot, flipH, flipV } = tf;
  let r00 = 1,
    r01 = 0,
    r10 = 0,
    r11 = 1;
  if (rot === 1) {
    r00 = 0;
    r01 = 1;
    r10 = -1;
    r11 = 0;
  } else if (rot === 2) {
    r00 = -1;
    r01 = 0;
    r10 = 0;
    r11 = -1;
  } else if (rot === 3) {
    r00 = 0;
    r01 = -1;
    r10 = 1;
    r11 = 0;
  }

  const odd = rot % 2 === 1;
  const outW = odd ? src.h : src.w;
  const outH = odd ? src.w : src.h;

  const sx = flipH ? -1 : 1;
  const sy = flipV ? -1 : 1;
  const a00 = r00 * sx;
  const a01 = r01 * sy;
  const a10 = r10 * sx;
  const a11 = r11 * sy;
  const t2x = flipH ? outW : 0;
  const t2y = flipV ? outH : 0;
  let t1x = 0,
    t1y = 0;
  if (rot === 1) {
    t1x = 0;
    t1y = outW;
  } else if (rot === 2) {
    t1x = outW;
    t1y = outH;
  } else if (rot === 3) {
    t1x = outH;
    t1y = 0;
  }

  const bx = r00 * t2x + r01 * t2y + t1x + (a00 + a01 < 0 ? -1 : 0);
  const by = r10 * t2x + r11 * t2y + t1y + (a10 + a11 < 0 ? -1 : 0);

  for (let y = 0; y < src.h; y++) {
    for (let x = 0; x < src.w; x++) {
      const ox = a00 * x + a01 * y + bx;
      const oy = a10 * x + a11 * y + by;
      if (ox >= 0 && ox < outW && oy >= 0 && oy < outH) {
        const si = ((src.y + y) * width + (src.x + x)) * 4;
        const di = ((dst.y + oy) * width + (dst.x + ox)) * 4;
        out[di] = srcPixels[si];
        out[di + 1] = srcPixels[si + 1];
        out[di + 2] = srcPixels[si + 2];
        out[di + 3] = srcPixels[si + 3];
      }
    }
  }
}

export function canvaSeed(chapterId: string | number, token: string): string {
  // Kotlin: chapterId.hmacSha256(token.encodeToByteArray()).toHexString()
  // = HMAC-SHA256(key=chapterId, message=token) → hex
  return hmacSha256Hex(utf8(String(chapterId)), utf8(token));
}

export async function canvaSeedAsync(
  chapterId: string | number,
  token: string,
): Promise<string> {
  return hmacSha256HexAsync(String(chapterId), token);
}

function descrambleCanvaPixels(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  seed: string,
): Uint8ClampedArray {
  const splitRng = seedrandom(seed);
  const tiles = makeCanvaTiles(width, height, splitRng);
  const moves = buildCanvaMoves(tiles, seed);

  const out = new Uint8ClampedArray(width * height * 4);
  // fill white-ish like Kotlin WHITE = -1 → opaque white
  for (let i = 0; i < out.length; i += 4) {
    out[i] = 255;
    out[i + 1] = 255;
    out[i + 2] = 255;
    out[i + 3] = 255;
  }

  for (const [slot, move] of moves) {
    const dst = tiles[slot];
    const src = tiles[move.src];
    drawCanvaTile(pixels, width, src, out, dst, move.transform);
  }
  return out;
}

export async function descrambleCanvaBitmap(
  source: ImageBitmap | HTMLImageElement,
  chapterId: string | number,
  token: string,
): Promise<string> {
  const width =
    "naturalWidth" in source
      ? source.naturalWidth || source.width
      : source.width;
  const height =
    "naturalHeight" in source
      ? source.naturalHeight || source.height
      : source.height;

  const seed = await canvaSeedAsync(chapterId, token);

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(source, 0, 0);
  const imageData = ctx.getImageData(0, 0, width, height);
  const out = descrambleCanvaPixels(imageData.data, width, height, seed);
  imageData.data.set(out);
  ctx.putImageData(imageData, 0, 0);
  return canvasToObjectUrl(canvas);
}

export async function descrambleCanvaUrl(
  url: string,
  chapterId: string | number,
  token: string,
  proxy = true,
): Promise<string> {
  const fetchUrl = proxy
    ? `/api/proxy?url=${encodeURIComponent(url)}&source=soraraw`
    : url;
  const bmp = await loadBitmap(fetchUrl);
  try {
    return await descrambleCanvaBitmap(bmp, chapterId, token);
  } finally {
    bmp.close();
  }
}

export async function descrambleCanvaBlob(
  blob: Blob,
  chapterId: string | number,
  token: string,
): Promise<string> {
  const bmp = await createImageBitmap(blob);
  try {
    return await descrambleCanvaBitmap(bmp, chapterId, token);
  } finally {
    bmp.close();
  }
}

// ─── helpers untuk reader ──────────────────────────────────────────────────

export const SORA_SOURCES = new Set(["soraraw", "mangarsw"]);
export const CANVA2_QUERY = "sr_canva2";
export const CANVA2_SOURCES = new Set(["soraraw", "mangarsw"]);

export function tagSoraScrambleUrl(
  url: string,
  mode: "canva" | "canva2",
  chapterId: string | number,
  token?: string,
): string {
  const tagged = new URL(url);
  tagged.searchParams.set("sr_mode", mode);
  tagged.searchParams.set("sr_cid", String(chapterId));
  if (mode === "canva" && token) {
    tagged.searchParams.set("sr_token", token);
  } else {
    tagged.searchParams.delete("sr_token");
  }
  tagged.searchParams.delete(CANVA2_QUERY);
  return tagged.toString();
}

export type SoraScrambleMeta = {
  mode: "canva" | "canva2";
  chapterId: string;
  token?: string;
};

/** Parse metadata dari URL page (kalau scraper menandai query) */
export function parseSoraScrambleTag(url: string): SoraScrambleMeta | null {
  try {
    const u = new URL(url);
    const rawMode = u.searchParams.get("sr_mode");
    const chapterId = u.searchParams.get("sr_cid");
    const token = u.searchParams.get("sr_token") ?? undefined;
    if ((rawMode === "canva" || rawMode === "canva2") && chapterId) {
      return { mode: rawMode, chapterId, token };
    }

    const legacyChapterId = u.searchParams.get(CANVA2_QUERY);
    return legacyChapterId
      ? { mode: "canva2", chapterId: legacyChapterId }
      : null;
  } catch {
    return null;
  }
}

export function parseCanva2Tag(url: string): string | null {
  try {
    return new URL(url).searchParams.get(CANVA2_QUERY) || null;
  } catch {
    return null;
  }
}

/** Entry point tunggal */
export async function descrambleSoraUrl(
  url: string,
  meta: SoraScrambleMeta,
): Promise<string> {
  if (meta.mode === "canva2") {
    return descrambleCanva2Url(url, meta.chapterId);
  }
  if (!meta.token) throw new Error("canva mode requires token");
  return descrambleCanvaUrl(url, meta.chapterId, meta.token);
}

export async function descrambleSoraBlob(
  blob: Blob,
  meta: SoraScrambleMeta,
): Promise<string> {
  if (meta.mode === "canva2") {
    return descrambleCanva2Blob(blob, meta.chapterId);
  }
  if (!meta.token) throw new Error("canva mode requires token");
  return descrambleCanvaBlob(blob, meta.chapterId, meta.token);
}
