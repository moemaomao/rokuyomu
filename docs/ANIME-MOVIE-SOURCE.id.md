# Tutorial: Menambah Adapter Source (Anime & Movie) di Rokuyomu

Panduan praktis menambah source **anime** dan **movie/series**, struktur yang wajib diikuti, dan masalah yang sering muncul — terutama **player iframe / AJAX embed**, **link download**, **sandbox/iklan player pihak ketiga**, dan **Open stream in new tab** — beserta solusinya.

Contoh kasus nyata di dokumen ini: **PusatMovie21** (tema WordPress MuviPro + AbyssPlayer).

---

## Daftar Isi

1. [Arsitektur singkat](#1-arsitektur-singkat)
2. [Checklist sebelum coding](#2-checklist-sebelum-coding)
3. [Langkah menambah adapter Movie](#3-langkah-menambah-adapter-movie)
4. [Langkah menambah adapter Anime](#4-langkah-menambah-adapter-anime)
5. [Kontrak method yang wajib](#5-kontrak-method-yang-wajib)
6. [Format ID yang disarankan](#6-format-id-yang-disarankan)
7. [Player: iframe statis vs AJAX (MuviPro / Abyss)](#7-player-iframe-statis-vs-ajax-muvipro--abyss) — termasuk [§7.5 ringkasan playback / sandbox / iklan](#75-ringkasan-playback-iframe-ajax-sandbox-iklan)
8. [Download links (terpisah dari video server)](#8-download-links-terpisah-dari-video-server)
9. [Masalah yang sering dihadapi](#9-masalah-yang-sering-dihadapi)
10. [Debug cepat](#10-debug-cepat)
11. [Checklist sebelum PR / merge](#11-checklist-sebelum-pr--merge)
12. [Referensi path penting](#12-referensi-path-penting)
13. [Contoh kasus nyata: PusatMovie21](#13-contoh-kasus-nyata-pusatmovie21)

---

## 1. Arsitektur singkat

```
Browser (Rokuyomu frontend)
    │
    └─ Scraper source → HTTP ke microservice scraper/
           # Movie
           GET /:sourceId/latest?page=
           GET /:sourceId/search?q=&page=
           GET /:sourceId/detail?id=
           GET /:sourceId/streams?id=          ← embed + download (serverId dl-*)

           # Anime
           GET /:sourceId/latest
           GET /:sourceId/search?q=
           GET /:sourceId/anime/*
           GET /:sourceId/episode-streams?…
```

Adapter hidup di:

| Lokasi | Kapan dipakai |
|--------|----------------|
| `scraper/src/sources/impl/movie/NamaSource.ts` | Source film / serial |
| `scraper/src/sources/impl/anime/NamaSource.ts` | Source anime |
| Registry movie / anime (`index.ts` di folder masing-masing) | Registrasi `id → instance` |

Frontend **tidak** parse HTML site target. Semua scraping ada di adapter scraper.

Tipe utama:

| Domain | File tipe |
|--------|-----------|
| Movie | `scraper/src/sources/types-movie.ts` → `IMovieSource`, `MovieTitle`, `MovieStream` |
| Anime | `scraper/src/sources/types-anime.ts` (atau setara) |

---

## 2. Checklist sebelum coding

Buka site target di browser (View Source / `curl`, **bukan hanya F12** jika site memblokir DevTools), catat:

### Listing
- [ ] URL **latest** + pola pagination (`/page/2/`, `?page=2`, …)
- [ ] URL **search**
- [ ] Apakah homepage mencampur **movie + series**? (perlu digabung atau difilter)
- [ ] Di mana **episode badge** / quality badge di card?
- [ ] Selector cover: `src` vs `data-src` / `data-lazy-src`

### Detail
- [ ] URL detail movie / series / episode
- [ ] Metadata: genre, tahun, studio, produser, cast, status, durasi
- [ ] Daftar episode (untuk series): selector + pola URL episode

### Player (paling kritis)
- [ ] Apakah ada `<iframe src="https://…">` **langsung di HTML**?
- [ ] Atau player kosong + tab **Server 1 / Server 2**?
- [ ] Cari di HTML: `muvipro_player_content`, `data-id`, `admin-ajax.php`, `tab-content-ajax`
- [ ] Network tab (jika F12 tidak diblokir): request ke `admin-ajax.php`? domain `abysscdn` / `iamcdn` / `morencius`?

### Download
- [ ] Section `#download` / `.gmr-download-wrap` / list hoster
- [ ] Domain link download (sering beda dari domain embed)

Simpan 1 sample HTML detail (View Source → save) saat struktur masih “sehat”.

---

## 3. Langkah menambah adapter Movie

### 3.1 Buat file class

```
scraper/src/sources/impl/movie/ContohMovie.ts
```

Skeleton minimal:

```ts
import * as cheerio from 'cheerio';
import { fetchWithCf } from '../../../lib/fetchWithCf';
import type {
  IMovieSource,
  MovieServer,
  MovieStream,
  MovieTitle,
  MovieEpisode
} from '../../types-movie';

const BASE = 'https://example.com';
const SOURCE_ID = 'contohmovie';
const SOURCE_NAME = 'Contoh Movie';
const PAGE_SIZE = 24; // target homepage sering 24 card

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

async function fetchHtml(pathOrUrl: string): Promise<string> {
  const url = pathOrUrl.startsWith('http') ? pathOrUrl : `${BASE}${pathOrUrl}`;
  return fetchWithCf(url, {
    headers: {
      'User-Agent': UA,
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'id-ID,id;q=0.9,en;q=0.8',
      Referer: `${BASE}/`
    }
  });
}

export class ContohMovieSource implements IMovieSource {
  id = SOURCE_ID;
  name = SOURCE_NAME;
  kind = 'movie' as const;
  supportsSearch = true;
  supportsLatest = true;
  supportsDownload = true; // wajib true jika ada link download

  async latest(page = 1): Promise<MovieTitle[]> {
    const p = Math.max(1, page | 0);
    const path = p <= 1 ? '/' : `/page/${p}/`;
    const html = await fetchHtml(path);
    const $ = cheerio.load(html);
    // parse cards → MovieTitle[] (maks PAGE_SIZE)
    return [];
  }

  async search(query: string, page = 1): Promise<MovieTitle[]> {
    const q = encodeURIComponent(query.trim());
    if (!q) return [];
    const p = Math.max(1, page | 0);
    const path = p <= 1 ? `/?s=${q}` : `/page/${p}/?s=${q}`;
    const html = await fetchHtml(path);
    const $ = cheerio.load(html);
    return [];
  }

  async detail(id: string): Promise<MovieTitle> {
    const html = await fetchHtml(id.startsWith('/') ? id : `/${id}`);
    const $ = cheerio.load(html);
    // title, cover, genres, year, episodes?, streams?, downloads?
    return {
      id,
      sourceId: SOURCE_ID,
      kind: 'movie',
      contentType: 'movie', // atau 'series'
      title: '',
      status: 'released'
    };
  }

  /**
   * Dipakai UI player + dropdown download.
   * Embed → serverId biasa (p1, s1, …)
   * Download → serverId HARUS diawali "dl-" (lihat §8)
   */
  async streams(id: string): Promise<MovieStream[]> {
    const html = await fetchHtml(id.startsWith('/') ? id : `/${id}`);
    const $ = cheerio.load(html);
    const embeds: MovieStream[] = [];
    const downloads: MovieStream[] = [];
    // ...
    return [...embeds, ...downloads];
  }
}

export const contohMovieSource = new ContohMovieSource();
export default contohMovieSource;
```

### 3.2 Daftarkan di registry

Cari file registry movie (biasanya `scraper/src/sources/movie/index.ts` atau setara) dan daftar:

```ts
import { ContohMovieSource } from '../impl/movie/ContohMovie';

// …
contohmovie: new ContohMovieSource(),
```

Key **harus sama** dengan `id` di class.

### 3.3 Restart & uji

```bash
cd scraper && npx tsx src/index.ts
cd scraper-worker && pnpm dev
cd frontend && pnpm dev
```

Uji manual:

1. Source list → source muncul  
2. Latest → ~24 judul, badge episode/tahun benar  
3. Search  
4. Buka movie → metadata + **video server** playable  
5. **Download** muncul terpisah (bukan di dropdown video server)  
6. Series → episode list + stream per episode  
7. Pagination next/prev di homepage  

---

## 4. Langkah menambah adapter Anime

Pola mirip manga/anime yang sudah ada (`Samehadaku.ts`, dll.):

```
scraper/src/sources/impl/anime/ContohAnime.ts
```

Method tipikal:

| Method | Fungsi |
|--------|--------|
| `latest` / `getLatest` | Card anime terbaru |
| `search` | Pencarian |
| `detail` / `getAnimeDetails` | Info + daftar episode |
| `episodeStreams` / `streams` | Server embed (+ download jika ada) |

Untuk anime, **download multi-quality** sering mengikuti pola Samehadaku:

- Section download per episode  
- Label: `MKV · 720p · Acefile`  
- `type: 'download'` + `serverId: 'dl-…'` jika frontend movie-style, atau field khusus anime  

Selalu baca adapter anime terdekat di repo sebelum menulis dari nol.

---

## 5. Kontrak method yang wajib

### Movie — `latest` / `search`

Return `MovieTitle[]`:

```ts
{
  id: string;                 // path stabil, mis. /the-cat-in-the-hat-2026
  sourceId: string;           // this.id
  kind: 'movie';
  contentType?: 'movie' | 'series';
  title: string;
  cover?: string;             // URL absolut
  year?: number;
  rating?: number;
  episodeBadge?: string;      // "Eps 6" — JANGAN taruh tahun (2026) di sini
  totalEpisodes?: number;
  status?: string;
}
```

### Movie — `detail(id)`

Tambahan:

```ts
{
  description?: string;
  genres?: string[];
  altTitles?: string[];
  duration?: number;          // menit
  episodes?: MovieEpisode[];  // series
  servers?: MovieServer[];
  streams?: MovieStream[];    // opsional; UI utama pakai streams()
  downloads?: MovieStream[];  // opsional; UI download dari streams() + serverId dl-*
}
```

### Movie — `streams(id)` ⚠️ kritis

Return `MovieStream[]` yang **menggabungkan**:

1. Embed playable (`embedUrl` / `url` iframe player)  
2. Link download dengan **`serverId` diawali `dl-`**

```ts
{
  serverId: string;      // "p1" | "s1" | "dl-1"
  serverName: string;    // "Server 1" | "Link Download 1"
  type: 'sub' | 'dub' | 'raw'; // download: cast 'download' as any jika perlu
  quality?: string;
  url: string;
  embedUrl?: string;     // wajib untuk iframe player
}
```

Frontend (`frontend/src/routes/api/movie/streams/+server.ts`):

```ts
const isDownload = /^dl-/i.test(stream.serverId || '');
// isDownload → type: 'download' (dropdown unduh)
// else + embedUrl → type: 'embed' (video server)
```

**Jika download hanya di `detail.downloads` dan tidak dikirim lewat `streams()`, UI tidak menampilkan link unduh.**

---

## 6. Format ID yang disarankan

| Entity | Contoh baik | Hindari |
|--------|-------------|---------|
| Movie | `/the-cat-in-the-hat-2026` atau `the-cat-in-the-hat-2026` | URL penuh dengan query acak |
| Series | `/tv/gift-2026` | ID yang berubah tiap request |
| Episode | `/eps/gift-2026-episode-6` | Index saja tanpa path stabil |

Konsistensi:

- `id` di card latest = `id` yang dibuka `detail`  
- `episodes[].id` = argumen `streams(episodeId)`  
- Jangan campur format path di satu source tanpa normalizer (`cleanPath`)

---

## 7. Player: iframe statis vs AJAX (MuviPro / Abyss)

Ini sumber bug #1 di source film Indonesia (Lk21-like, Rebahin, PusatMovie21, dll.).

### 7.1 Tipe A — iframe sudah ada di HTML

```html
<iframe src="https://filemoon.to/e/xxxx" …></iframe>
```

atau:

```html
<select id="player-select">
  <option value="https://…">Server 1</option>
</select>
```

**Cara handle:** parse `iframe[src]`, `option[value]`, `[data-iframe]`, absolutkan URL, filter domain sampah.

Referensi: `Lk21.ts` → `extractEmbeds`.

### 7.2 Tipe B — MuviPro AJAX (Server 1–4 kosong di HTML)

HTML awal:

```html
<div id="muvipro_player_content_id" data-id="358447" class="muvipro_player_content">
  <ul class="muvipro-player-tabs" id="gmr-tab">
    <li><a href="#p1" id="player1">Server 1</a></li>
    <li><a href="#p2" id="player2">Server 2</a></li>
    …
  </ul>
  <div id="p1" class="tab-content-ajax"></div>
  <div id="p2" class="tab-content-ajax"></div>
  …
</div>
```

**Tidak ada iframe** sampai browser POST:

```http
POST /wp-admin/admin-ajax.php
Content-Type: application/x-www-form-urlencoded

action=muvipro_player_content&tab=p1&post_id=358447
```

Response AJAX berisi HTML iframe (sering **AbyssPlayer** / `abysscdn.com/?v=…` / `morencius.com`).

**Implementasi (pola RebahinTV / PusatMovie21):**

```ts
async function fetchPlayerEmbed(postId: string, tab: string): Promise<string> {
  const body = new URLSearchParams({
    action: 'muvipro_player_content',
    tab,           // p1, p2, p3, p4
    post_id: postId
  }).toString();

  return fetchWithCf(`${BASE}/wp-admin/admin-ajax.php`, {
    method: 'POST',
    headers: {
      'User-Agent': UA,
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-Requested-With': 'XMLHttpRequest',
      Referer: `${BASE}/`,
      Origin: BASE
    },
    body
  });
}

function parseMuviproPlayer($: cheerio.CheerioAPI) {
  const postId =
    $('#muvipro_player_content_id').attr('data-id') ||
    $('.muvipro_player_content').attr('data-id') ||
    $('body').attr('class')?.match(/postid-(\d+)/)?.[1] ||
    '';

  const streamTabs: { tab: string; name: string }[] = [];
  $('ul.muvipro-player-tabs a[href^="#p"], a[id^="player"][href^="#p"]').each((_, el) => {
    const href = ($(el).attr('href') || '').replace(/^#/, '');
    if (!/^p\d+$/i.test(href)) return;
    streamTabs.push({
      tab: href,
      name: $(el).text().trim() || `Server ${href.slice(1)}`
    });
  });
  if (!streamTabs.length && postId) {
    streamTabs.push({ tab: 'p1', name: 'Server 1' });
  }
  return { postId, streamTabs };
}

async function loadMuviproStreams(postId: string, tabs: { tab: string; name: string }[]) {
  const out: MovieStream[] = [];
  await Promise.all(
    tabs.map(async ({ tab, name }) => {
      const html = await fetchPlayerEmbed(postId, tab);
      const $ = cheerio.load(html);
      const src = $('iframe').attr('src') || $('iframe').attr('data-src') || '';
      if (!src || !isValidEmbed(src)) return;
      const embedUrl = absUrl(src);
      out.push({
        serverId: tab,
        serverName: name,
        type: 'sub',
        url: embedUrl,
        embedUrl
      });
    })
  );
  return out;
}
```

### 7.3 AbyssPlayer / anti-DevTools

Gejala di browser:

- Player jalan, tapi F12 memunculkan *"Security alert… refrain from opening developer tools"*
- Network: `iamcdn.net/player-v5/abyssplayer.*.js`, segmen HLS di `*.acek-cdn.com`, Origin `morencius.com`

**Implikasi untuk scraper:**

- Jangan andalkan “copy iframe dari Elements panel” saat alert aktif  
- Pakai **View Source** (`Ctrl+U`) atau response AJAX  
- Embed yang valid biasanya **bukan** domain site sendiri  

### 7.4 Filter embed yang wajib

```ts
function isValidEmbed(url: string): boolean {
  if (!/^https?:\/\//i.test(url)) return false;
  // TOLAK domain site sendiri (sering terambil sebagai "embed" palsu)
  if (/pusatmovie21|contohdomain/i.test(url)) return false;
  // TOLAK download hoster
  if (isDownloadHost(url)) return false;
  // TERIMA player dikenal
  if (/abysscdn|abyssplayer|short\.ink|hydrax|iamcdn|morencius|filemoon|streamtape|dood/i.test(url)) {
    return true;
  }
  return /\/(embed|player|e|v)\//i.test(url);
}
```

**Bug klasik:** iframe `src` = `https://site.com/uefaeuro/` (halaman internal) → UI menampilkan **seluruh website** di dalam player. Selalu tolak same-origin.

### 7.5 Ringkasan playback (iframe, AJAX, sandbox, iklan)

Sebagian besar source film/anime **tidak** host video di domain sendiri. Halaman detail hanya menampilkan tab player; stream sebenarnya adalah **iframe embed pihak ketiga** atau URL yang di-load lewat **AJAX** (contoh: WordPress MuviPro `admin-ajax.php` → Abyss / Hydrax / Filemoon / sejenisnya).

#### Cara stream di-resolve

| Pola | Yang dilakukan site | Yang wajib dilakukan adapter |
|------|---------------------|------------------------------|
| **Static iframe** | `<iframe src="https://player…">` sudah di HTML | Parse `iframe[src]` / opsi `<select>` player |
| **AJAX player (MuviPro, dll.)** | Tab “Server 1…N”; body diisi lewat `POST admin-ajax.php` | POST per tab, parse iframe dari HTML AJAX |
| **Direct file** | `<video><source src="…mp4">` atau HLS di CDN | Kembalikan URL file (bukan halaman `/play/` site) |

Item stream harus memakai URL player/media yang nyata. **Jangan** mengisi `embedUrl` dengan halaman site source sendiri (mis. `/movie/…/play/`) — UI akan me-iframe **seluruh website** (nav, iklan, menu) alih-alih player.

Link download hoster terpisah: `serverId` diawali `dl-` agar masuk dropdown unduh, bukan daftar video server (lihat §8).

#### Sandbox iframe & pemblokiran iklan di player pihak ketiga

Player embed pihak ketiga (Abyss, Filemoon, Dood, Streamtape, Hydrax, banyak CDN wrapper) sering **tidak bisa** jalan di dalam sandbox iframe yang ketat jika tujuannya memblokir iklan:

- Banyak player butuh `allow-scripts`, `allow-same-origin`, dan kadang `allow-popups` agar quality switcher / HLS loader / init player jalan.
- Sandbox diperketat (tanpa script / same-origin / popups) → biasanya **playback rusak**: layar hitam, spinner terus, atau “player failed to load”.
- Script iklan dan runtime player sering satu origin atau satu bundle JS — tidak ada cara andal memotong iklan saja tanpa merusak stream di semua hoster.

Rokuyomu memprioritaskan **playback yang jalan** daripada ad-block agresif di dalam iframe embed. Opsi praktis jika iklan mengganggu:

1. Utamakan server yang memberi **MP4/HLS langsung** (bisa diputar/diunduh tanpa chrome halaman hoster).
2. Pakai alur **Download** jika adapter mengembalikan `serverId` `dl-*` atau URL media langsung.
3. Ganti tab server jika source punya beberapa embed.
4. **Open stream in new tab** — membuka URL embed/media di tab sendiri biasanya **tidak membawa iklan** dari UI Rokuyomu / halaman induk; yang tampil hanya apa yang hoster itu sendiri tampilkan.
5. Extension pemblokir di browser kadang membantu; hasilnya bervariasi dan bisa merusak player sama seperti sandbox ketat.

#### Jangan pakai halaman site sendiri sebagai embed

| Yang dikembalikan adapter | Hasil di UI |
|---------------------------|-------------|
| `embedUrl` = `https://playersite.com/e/xxx` atau MP4 CDN | Player / file yang benar |
| `embedUrl` = `https://fmovie.example/movie/…/play/` (same-origin) | **Seluruh website** ikut ke iframe (nav, menu, iklan site) |

Untuk direct file (`<video><source src="…mp4">`), set **`url` saja** ke file media; **jangan** set `embedUrl` ke halaman `/play/` site target.

#### Bug stream yang sering (referensi cepat)

| Gejala | Sebab tipikal | Perbaikan di adapter |
|--------|----------------|----------------------|
| Player menampilkan **seluruh site** | `embedUrl` same-origin (halaman detail/play) | Tolak hostname `BASE`; hanya izinkan host embed nyata |
| “No streams found” | AJAX MuviPro tidak pernah dipanggil | Implementasi POST `muvipro_player_content` (atau setara) |
| Download muncul di **Video server** | URL hoster tanpa `serverId` `dl-*` | Prefiks `dl-` dan kembalikan lewat `streams()` |
| Download hilang di UI | Hanya di `detail.downloads` | Juga return download dari `streams()` |
| Badge episode = **tahun** | Parser menangkap `2026` sebagai nomor episode | Abaikan angka 1900–2099 untuk badge episode |

#### Ringkas untuk kontributor adapter

- Embed playable → `url` + `embedUrl` ke host player **pihak ketiga** (bukan `BASE`).
- Direct MP4/HLS → `url` ke file; tanpa `embedUrl` halaman site.
- Download → `serverId` diawali `dl-`, ikut return `streams()`.
- Jangan andalkan sandbox frontend untuk “membersihkan” iklan hoster — itu di luar kontrak adapter dan sering mematikan video.

---

## 8. Download links (terpisah dari video server)

### 8.1 HTML tipikal (MuviPro)

```html
<div id="download" class="gmr-download-wrap">
  <h3 class="title-download">Download Judul (2026)</h3>
  <ul class="list-inline gmr-download-list">
    <li><a href="https://morencius.com/download/xxx" class="button">Link Download 1</a></li>
    <li><a href="https://hgcloud.to/f/yyy">Link Download 2</a></li>
    <li><a href="https://luplaylu.com/d/zzz">Link Download 3</a></li>
  </ul>
</div>
```

### 8.2 Aturan frontend

| serverId | Tampil di UI sebagai |
|----------|----------------------|
| `p1`, `s1`, `Server 1` | **Video server** (dropdown player) |
| `dl-1`, `dl-2`, … | **Download** (dropdown/tombol unduh) |

Deteksi di API:

```ts
const isDownload = /^dl-/i.test(stream.serverId || '');
```

### 8.3 Implementasi extract + streams()

```ts
function extractDownloads($: cheerio.CheerioAPI): MovieStream[] {
  const out: MovieStream[] = [];
  const seen = new Set<string>();
  const roots = $('#download, .gmr-download-wrap, .gmr-download-list');
  if (!roots.length) return out;

  roots.find('a[href]').each((_, el) => {
    const href = ($(el).attr('href') || '').trim();
    if (!href || href.startsWith('#')) return;
    const url = absUrl(href);
    // skip same-site
    if (url.includes(new URL(BASE).hostname)) return;
    if (seen.has(url)) return;
    seen.add(url);

    const name =
      $(el).text().replace(/\s+/g, ' ').trim() ||
      $(el).attr('title') ||
      'Download';

    out.push({
      serverId: `dl-${out.length + 1}`,  // WAJIB prefix dl-
      serverName: name.replace(/\s+The\s+.+$/i, '').slice(0, 80),
      type: 'download' as MovieStream['type'],
      url
    });
  });
  return out;
}

async streams(id: string): Promise<MovieStream[]> {
  const $ = cheerio.load(await fetchHtml(id));
  const embeds = await loadMuviproStreams(/* … */);
  const downloads = extractDownloads($);
  return [...embeds, ...downloads]; // keduanya dikirim
}
```

### 8.4 Jangan

- Memasukkan URL download ke daftar video server (user melihat “Link Download 1 · MP4” di dropdown player → error play)  
- Hanya mengisi `detail.downloads` tanpa mengembalikan lewat `streams()`  
- Memakai `serverId` tanpa prefix `dl-` untuk link unduh  

---

## 9. Masalah yang sering dihadapi

### 9.1 “No streams were found for this episode”

| Sebab | Perbaikan |
|-------|-----------|
| Player AJAX, scraper hanya parse iframe statis | Implement `muvipro_player_content` POST |
| `streams()` dipanggil dengan series hub, padahal player di episode | Pastikan episode `id` mengarah ke halaman yang punya `data-id` player |
| Response AJAX kosong / CF block | `fetchWithCf` + header `X-Requested-With`, `Origin`, `Referer` |
| `isValidEmbed` menolak URL Abyss | Tambah domain `abysscdn`, `morencius`, `short.ink`, … |

### 9.2 Player menampilkan seluruh website

**Sebab:** embed URL = halaman internal site (mis. `/uefaeuro/` atau `/movie/…/play/`).

**Perbaikan:** tolak hostname yang sama dengan `BASE` di `isValidEmbed`. Untuk stream MP4 langsung, jangan isi `embedUrl` dengan halaman `/play/` site target (lihat §7.5).

### 9.2b Iklan mengganggu / sandbox mematikan video

**Sebab:** mencoba memblokir iklan hoster dengan sandbox iframe ketat, atau mengharapkan UI bisa strip iklan di dalam embed pihak ketiga.

**Perbaikan / ekspektasi:** jangan andalkan sandbox untuk ad-block di dalam player pihak ketiga (playback biasanya rusak). Sarankan **Open stream in new tab** (iklan dari app/parent biasanya tidak terbawa), server alternatif, atau download `dl-*` / MP4 langsung — lihat §7.5.

### 9.3 Download muncul di dropdown Video server

**Sebab:** link unduh ikut `streams` tanpa `serverId` `dl-*`, atau UI lama mencampur array.

**Perbaikan:** prefix `dl-` + biarkan API men-set `type: 'download'`.

### 9.4 Download tidak muncul sama sekali

**Sebab:** hanya di `detail.downloads`, tidak di return `streams()`.

**Perbaikan:** `return [...embeds, ...extractDownloads($)]` di `streams()`.

### 9.5 Badge episode = tahun (`EP. 2026`)

**Sebab:** `parseEpisodeNumber` menangkap `2026` dari judul.

**Perbaikan:**

```ts
const n = parseInt(m[1], 10);
if (n >= 1900 && n <= 2099) return undefined; // tahun, bukan episode
if (n < 1 || n > 500) return undefined;
```

### 9.6 Cloudflare / 403 / HTML challenge

- Selalu `fetchWithCf` untuk site Indonesia film  
- Jangan andalkan IP datacenter tanpa bypass  
- Simpan sample HTML lokal untuk regress selector  

### 9.7 F12 diblokir di site target

- Gunakan `view-source:https://…` atau Ctrl+U  
- Atau `curl -sL -A "Mozilla/5.0" URL -o sample.html`  
- Jangan paste script ke Console jika player auto-clear saat DevTools terbuka  

### 9.8 Series: stream kosong, movie oke

Player sering hanya di **halaman episode**, bukan hub `/tv/slug/`.

- `detail(series)` → isi `episodes[]`, biarkan `streams` kosong di hub  
- `streams(episodeId)` → AJAX player di halaman episode  

### 9.9 Metadata genre berantakan

Selector `a[rel="category tag"]` kadang mencampur “Movies”, “BOX OFFICE”, “Serial TV”.

Filter slug generik:

```ts
if (/^(movie|movies|serial\s*tv|box\s*office|anime)$/i.test(name)) return;
```

---

## 10. Debug cepat

### Ambil HTML detail

```bash
curl -sL -A "Mozilla/5.0" \
  -H "Accept-Language: id-ID,id;q=0.9" \
  "https://example.com/judul-2026/" -o /tmp/detail.html
```

Cari:

```bash
grep -oE 'muvipro_player_content|data-id="[0-9]+"|admin-ajax|gmr-download|abysscdn|Server [0-9]' /tmp/detail.html
```

### Test AJAX player manual

```bash
curl -sL -A "Mozilla/5.0" \
  -X POST "https://example.com/wp-admin/admin-ajax.php" \
  -H "Content-Type: application/x-www-form-urlencoded" \
  -H "X-Requested-With: XMLHttpRequest" \
  -H "Referer: https://example.com/" \
  --data "action=muvipro_player_content&tab=p1&post_id=358447"
```

Harus ada `<iframe src="https://…">` di body response.

### Cek response scraper lokal

```http
GET http://localhost:PORT/contohmovie/latest
GET http://localhost:PORT/contohmovie/search?q=gift
GET http://localhost:PORT/contohmovie/detail?id=/the-cat-in-the-hat-2026
GET http://localhost:PORT/contohmovie/streams?id=/the-cat-in-the-hat-2026
```

JSON `streams` harus berisi:

- item dengan `embedUrl` (player)  
- item dengan `serverId: "dl-1"` (download)  

### Di UI Rokuyomu

- Network → `/api/movie/streams?source=…&id=…`  
- Pastikan ada object `type: "download"` dan `type: "embed"`  

---

## 11. Checklist sebelum PR / merge

- [ ] `id` unik, lowercase, cocok key registry  
- [ ] `supportsDownload = true` jika ada link unduh  
- [ ] Latest mengembalikan ~PAGE_SIZE item, cover absolut  
- [ ] `episodeBadge` bukan tahun  
- [ ] Detail: title, genre (bersih), year, description  
- [ ] Series: `episodes[]` dengan `id` + `number` benar  
- [ ] `streams()` mengembalikan embed playable (bukan same-site URL)  
- [ ] `streams()` mengembalikan download dengan `serverId` `dl-*`  
- [ ] Download **tidak** muncul sebagai video server  
- [ ] AJAX player: `post_id` + tab `p1…pN` di-handle jika site MuviPro  
- [ ] Cloudflare lewat `fetchWithCf`  
- [ ] Tidak ada hardcode HTML satu judul saja tanpa selector generik  

---

## 12. Referensi path penting

```
scraper/src/lib/fetchWithCf.ts              # bypass CF
scraper/src/sources/types-movie.ts          # IMovieSource, MovieStream, …
scraper/src/sources/impl/movie/Lk21.ts      # iframe + select player + download
scraper/src/sources/impl/movie/RebahinTV.ts # MuviPro AJAX player (referensi utama)
scraper/src/sources/impl/movie/PusatMovie21.ts  # MuviPro + Abyss + gmr-download
scraper/src/sources/impl/anime/Samehadaku.ts    # pola download anime multi-quality

frontend/src/routes/api/movie/streams/+server.ts
  → isDownload = /^dl-/i.test(serverId)
frontend/src/routes/movie/[source]/[...id]/+page.svelte
  → playableStreams vs downloadStreams
```

---

## 13. Contoh kasus nyata: PusatMovie21

| Masalah | Root cause | Fix |
|---------|------------|-----|
| No streams | Player di-load AJAX MuviPro, bukan iframe statis | `POST admin-ajax.php` `action=muvipro_player_content&tab=pN&post_id=` |
| Iframe = seluruh web | Embed terambil URL internal site | `isValidEmbed` tolak hostname `BASE` |
| Download di video server | Hoster ikut array embed tanpa penanda | Pisahkan; `serverId = dl-N` |
| Download tidak ada di UI | Hanya di `detail.downloads` | Gabungkan ke return `streams()` |
| Badge `EP. 2026` | Parser episode menangkap tahun | Tolak angka 1900–2099 |
| F12 / Console dibersihkan | AbyssPlayer anti-devtools | View Source + AJAX response, jangan andalkan Elements live |
| Network Origin `morencius.com` | CDN/player Abyss | Terima domain `morencius` / `abysscdn` / `acek-cdn` sebagai embed valid |

**Pola yang berulang di banyak site film ID:**

1. WordPress + tema **MuviPro** / mirip  
2. Tab Server 1…N → AJAX `admin-ajax.php`  
3. Embed akhir di **Abyss / Hydrax / short.ink**  
4. Download di `#download.gmr-download-wrap` ke hoster pihak ketiga  
5. Cloudflare di depan  

Mulai dari `RebahinTV.ts` atau `PusatMovie21.ts`, lalu sesuaikan selector dan `BASE`.

---

## Ringkasan alur decision

```
HTML detail punya <iframe src="https://player…"> ?
  YA → extract iframe / select option (pola Lk21)
  TIDAK → ada #muvipro_player_content_id[data-id] ?
            YA → POST muvipro_player_content per tab (pola Rebahin/PusatMovie21)
            TIDAK → cari data-url / script ?v= / dokumentasikan struktur baru

Ada #download a[href] eksternal ?
  YA → extract sebagai serverId dl-* dan sertakan di streams()
  TIDAK → supportsDownload = false
```

---

Selamat menambah source. Utamakan **satu adapter yang benar di scraper** daripada workaround di frontend. Jika site ganti tema player, perbaiki `loadStreams` / `fetchPlayerEmbed` di satu tempat.
