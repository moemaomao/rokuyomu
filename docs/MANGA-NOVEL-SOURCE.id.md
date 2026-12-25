# Tutorial: Menambah Adapter Source (Manga) di RokuYomu

Panduan praktis menambah source manga baru, struktur yang wajib diikuti, dan masalah yang sering muncul (beserta solusinya).

---

## Daftar Isi

1. [Arsitektur singkat](#1-arsitektur-singkat)
2. [Checklist sebelum coding](#2-checklist-sebelum-coding)
3. [Langkah menambah adapter](#3-langkah-menambah-adapter)
4. [Kontrak method yang wajib](#4-kontrak-method-yang-wajib)
5. [Format ID yang disarankan](#5-format-id-yang-disarankan)
6. [Family / base class (opsional)](#6-family--base-class-opsional)
7. [Masalah yang sering dihadapi](#7-masalah-yang-sering-dihadapi)
8. [Debug cepat](#8-debug-cepat)
9. [Checklist sebelum PR / merge](#9-checklist-sebelum-pr--merge)

---

## 1. Arsitektur singkat

```
Browser (RokuYomu frontend)
    │
    ├─ Worker source  → HTTP JSON → scraper-worker/ (Cloudflare)
    │
    └─ Scraper source → HTTP ke microservice scraper/
           GET /:sourceId/latest
           GET /:sourceId/search?q=
           GET /:sourceId/series/*
           GET /:sourceId/chapter/*
           GET /:sourceId/manga-from-chapter?chapter=
```

Adapter manga hidup di:

| Lokasi | Kapan dipakai |
|--------|----------------|
| `scraper/src/sources/impl/manga/NamaSource.ts` | Source lewat scraper service |
| `scraper/src/sources/manga/index.ts` | Registrasi `id → instance` |
| `scraper-worker/src/sources/impl/manga/NamaSource.ts` | Source lewat Cloudflare scraper Worker |

Frontend **tidak** meng-import Cheerio untuk source scraper biasa. Semua parsing ada di adapter.

---

## 2. Checklist sebelum coding

Buka site target di browser (atau `curl`), catat:

- [ ] URL **latest** + pola pagination (`?page=2`, `/page/2`, dll.)
- [ ] URL **search**
- [ ] URL **detail manga** (series)
- [ ] URL **chapter / reader** (halaman gambar)
- [ ] Apakah chapter ID numerik murni (`457980`) atau path (`/manga/slug/ch-12`)?
- [ ] Apakah di halaman chapter ada link kembali ke series? (penting untuk next/prev)
- [ ] Di mana teks **latest chapter** di card listing? (sering di luar `<a>` cover)
- [ ] Selector genre di detail — jangan sampai ikut filter sidebar
- [ ] Lazy-load gambar: `data-src` / `data-lazy-src` / `src`

Simpan 1–2 sample HTML lokal saat struktur masih “sehat”; site raw sering berubah tanpa notice.

---

## 3. Langkah menambah adapter

### 3.1 Buat file class

```
scraper/src/sources/impl/manga/ContohSite.ts
```

Skeleton minimal:

```ts
import * as cheerio from 'cheerio';
import { BaseSource } from '../../BaseSource';
import type { Chapter, Manga, MangaDetails } from '../../types-manga';

export class ContohSiteSource extends BaseSource {
  id = 'contohsite';           // huruf kecil, unik, dipakai di URL
  name = 'Contoh Site';
  baseUrl = 'https://example.com';

  async getLatestManga(page: number): Promise<Manga[]> {
    const html = await this.fetchHtml(`/latest?page=${Math.max(1, page)}`);
    const $ = cheerio.load(html);
    // ... parse cards → Manga[]
    return [];
  }

  async searchManga(query: string, opts?: { page?: number }): Promise<Manga[]> {
    const page = Math.max(1, Number(opts?.page) || 1);
    const q = encodeURIComponent(query.trim());
    const html = await this.fetchHtml(`/search?q=${q}&page=${page}`);
    const $ = cheerio.load(html);
    return [];
  }

  async getMangaDetails(mangaId: string): Promise<MangaDetails> {
    const path = mangaId.startsWith('/') ? mangaId : `/${mangaId}`;
    const html = await this.fetchHtml(path);
    const $ = cheerio.load(html);
    // ... title, cover, genres, chapters
    return {
      id: path,
      title: '',
      cover: '',
      sourceId: this.id,
      type: 'manga',
      status: 'Ongoing',
      lang: 'ja',
      description: '',
      authors: [],
      genres: [],
      chapters: []
    };
  }

  async getChapterPages(chapterId: string): Promise<string[]> {
    const html = await this.fetchHtml(/* path reader */);
    const $ = cheerio.load(html);
    // ... kumpulkan URL gambar absolut
    return [];
  }

  /**
   * Opsional tapi SANGAT disarankan jika chapter ID tidak mengandung path series.
   * Dipanggil lewat remoteMangaFromChapter → next/prev + read marker.
   */
  async resolveMangaIdFromChapter(chapterId: string): Promise<string | null> {
    return null;
  }
}
```

### 3.2 Daftarkan di registry

File: `scraper/src/sources/manga/index.ts`

```ts
import { ContohSiteSource } from '../impl/manga/ContohSite';

const mangaSources: Record<string, IMangaSource> = {
  // ...
  contohsite: new ContohSiteSource(),
};
```

Key object **harus sama** dengan `id` di class.

### 3.3 Frontend (jika perlu)

| Kebutuhan | File | Aksi |
|-----------|------|------|
| Chapter ID tidak bisa di-derive jadi series ID | `frontend/.../manga-reader/[source]/[...id]/+page.server.ts` | Tambah `'contohsite'` ke `NEEDS_REMOTE_MANGA_RESOLVE` |
| Chapter di root domain (`/slug-chapter-12`) | file yang sama | Map di `ROOT_CHAPTER_PREFIX` |
| Source jalan di Worker, bukan scraper | Tambahkan ID di `frontend/src/lib/server/workerSourceIds.ts` dan adapter di `scraper-worker/src/sources/impl/manga/` | Ikuti pola registry scraper-worker |

Tanpa `NEEDS_REMOTE_MANGA_RESOLVE` (untuk ID chapter numerik murni), reader akan:

- gagal load list chapter
- menampilkan **Chapter 0** di history
- **next/prev mati**
- **tandai sudah dibaca** tidak muncul di chapter list

### 3.4 Restart & uji

```bash
# scraper Node
cd scraper && npx tsx src/index.ts

# scraper Worker Cloudflare
cd scraper-worker && pnpm dev

# frontend
cd frontend && pnpm dev
```

Uji manual:

1. Latest → card muncul, **badge chapter** terisi
2. Search
3. Buka series → genre benar, chapter list terurut, jumlah masuk akal
4. Buka chapter dari series → gambar load
5. **Next / Prev** di reader
6. Kembali ke series → chapter yang dibaca tertandai
7. History tidak menunjukkan "Chapter 0"

---

## 4. Kontrak method yang wajib

### `getLatestManga(page)` / `searchManga(query, opts?)`

Return `Manga[]`:

```ts
{
  id: string;              // path stabil, mis. /manga/slug/123
  title: string;
  cover: string;           // URL absolut
  sourceId: string;        // this.id
  type?: 'manga' | ...;
  status?: 'Ongoing' | 'Completed' | 'Hiatus';
  latestChapter?: number | string;  // untuk badge di UI
  lang?: string;           // 'ja', 'id', 'en', ...
}
```

### `getMangaDetails(mangaId)`

Return `MangaDetails` = `Manga` + `description`, `authors`, `genres`, `chapters`.

`chapters[]` setiap item:

```ts
{
  id: string;       // HARUS sama dengan yang dipakai di URL reader
  title: string;
  number: number;   // untuk sort + next/prev; jangan biarkan 0 jika bisa dihindari
  date?: string;
  lang?: string;
}
```

Urutan di adapter bebas (sering newest-first). Reader akan **sort ascending by `number`** sendiri.

### `getChapterPages(chapterId)`

Return `string[]` URL gambar absolut, urutan halaman 1…N.  
Filter logo, icon, ads, pixel 1×1.

### `resolveMangaIdFromChapter(chapterId)` (sangat disarankan)

Return path series (mis. `/manga/slug/11862`) atau `null`.  
Implementasi tipikal: fetch halaman reader → ambil `a[href*="/manga/"]` dari breadcrumb.

---

## 5. Format ID yang disarankan

| Entity | Contoh baik | Hindari |
|--------|-------------|---------|
| Manga | `/manga/無敵のスバル/11862` | ID yang berubah tiap request |
| Chapter | `457980` atau `/read/457980` | Campur format di satu source |

Konsistensi:

- ID yang dikirim `getMangaDetails` → sama dengan yang dibuka UI series
- ID chapter di `chapters[]` → sama dengan segmen URL `/manga-reader/{source}/{id}`
- `findChapterIndex` di reader menormalisasi dengan menambahkan `/` di depan; `457980` dan `/457980` biasanya match

---

## 6. Family / base class (opsional)

Kalau site memakai tema umum, extend family dulu sebelum menulis dari nol:

| Family | Ciri site |
|--------|-----------|
| `MadaraSource` | WordPress Madara (banyak scan EN/ID) |
| `ThemesiaSource` | Themesia (`/manga/slug`, chapter `-chapter-N`) |
| `NextDataSource` / `NextAppRouterSource` | Next.js `__NEXT_DATA__` / app router |
| `ApiJsonSource` | API JSON publik |

Cek `scraper/src/sources/family/`. Override hanya bagian yang beda (selector, path, headers).

---

## 7. Masalah yang sering dihadapi

### 7.1 Badge chapter kosong di Latest / Search

**Gejala:** cover & judul oke, angka chapter tidak muncul.

**Sebab umum:** teks `第12話` / `Ch. 12` berada di **sibling** cover link (mis. di dalam `<li>`), bukan di dalam `<a>` cover.

**Perbaikan:** parse dari parent card:

```ts
$('li').each((_, li) => {
  const $li = $(li);
  const $cover = $li.find('a[href*="/manga/"]').first();
  const $ch = $li.find('a[href*="read?id="]').first();
  const n = this.parseChapterNumber($ch.text());
  // latestChapter = n > 0 ? n : undefined
});
```

Jangan hanya `$a.find('[class*="chapter"]')` pada link cover.

---

### 7.2 Next / Prev mati + history "Chapter 0"

**Gejala:**

- Reader: `1/13` atau tombol next/prev tidak jalan
- History: `Chapter 0`
- Series: tanda sudah dibaca tidak muncul

**Sebab:** `resolveMangaId` di frontend mengembalikan chapter ID sebagai manga ID → `getMangaDetails` gagal → `chapters = []` → index = -1, number = 0.

**Perbaikan (dua sisi):**

1. Adapter: implement `resolveMangaIdFromChapter`
2. Frontend: masukkan `sourceId` ke `NEEDS_REMOTE_MANGA_RESOLVE`

```ts
const NEEDS_REMOTE_MANGA_RESOLVE = new Set([
  'weloma',
  'zonatmo',
  // ...
  'contohsite', // ← tambahkan
]);
```

---

### 7.3 Genre ikut semua (Action, Comedy, Cooking, … +29)

**Sebab:** selector `a[href*="genres="]` menangkap **filter sidebar**, bukan badge genre manga.

**Perbaikan:** batasi ke container info manga saja, misalnya:

```ts
$('div.flex.flex-wrap.gap-2 a[href*="genres="]').each(...)
```

atau area di bawah `h1` / blok metadata series. Hindari dropdown / grid filter global.

---

### 7.4 Cover kosong / gambar tidak muncul

- Site lazy-load: baca `data-src` / `data-lazy-src` sebelum `src` (sering `src` = placeholder 1×1 gif)
- Selalu absolutkan URL (`https:` + path)
- Di chapter: filter keyword `logo|icon|avatar|banner|ads|pixel|favicon`

---

### 7.5 Chapter number salah / sort acak

- Parse dari `第12話`, `Chapter 12`, `Ch.12`, bukan dari view count di badge cover
- Jangan pakai `chapters.length + 1` kecuali benar-benar tidak ada angka
- Reader sort **ascending** by `number`; next = index+1, prev = index-1

---

### 7.6 Cloudflare / 403 / HTML kosong

- Pakai `fetchWithCf` lewat `BaseSource.fetchHtml` (sudah default)
- Set `Referer`, `Accept-Language` yang masuk akal untuk site (mis. `ja` untuk raw JP)
- Encode path Unicode dengan benar (`encodeURIComponent` per segment)

---

### 7.7 Duplikat card di listing

Beberapa link menuju manga yang sama (cover + judul). Gunakan `Set` pada `id` yang sudah di-normalize.

---

### 7.8 Source “jalan” di local tapi ID beda di production

- Jangan hardcode host CDN yang sering ganti tanpa fallback
- Jangan andalkan class name acak hasil CSS-in-JS tanpa fallback text/href

---

### 7.9 Worker source vs scraper source

Kalau source didaftarkan sebagai Worker source, perubahan di `scraper/src/...` **tidak** dipakai.
Edit adapter di `scraper-worker/src/sources/impl/manga/` dan ID di
`frontend/src/lib/server/workerSourceIds.ts`. Untuk memakai scraper Node, hapus source tersebut
dari set Worker dan pastikan terdaftar di `scraper/src/sources/manga/index.ts`.

---

## 8. Debug cepat

### Cek HTML mentah

```bash
curl -sL -A "Mozilla/5.0" -H "Accept-Language: ja" \
  "https://example.com/browse?sort=latest" -o /tmp/latest.html
```

Lalu inspeksi dengan browser atau script kecil (BeautifulSoup / Cheerio).

### Cek response adapter (scraper jalan lokal)

```http
GET http://localhost:PORT/contohsite/latest
GET http://localhost:PORT/contohsite/search?q=one
GET http://localhost:PORT/contohsite/series/manga%2Fslug%2F123
GET http://localhost:PORT/contohsite/chapter/457980
GET http://localhost:PORT/contohsite/manga-from-chapter?chapter=457980
```

Pastikan JSON:

- `latestChapter` terisi di list
- `genres` tidak berisi puluhan item filter
- `chapters[].id` & `chapters[].number` konsisten
- `manga-from-chapter` mengembalikan `{ "mangaId": "/manga/..." }`

### Di UI

- Network tab: request series saat buka reader — status 200 + body chapters?
- History "Chapter 0" = hampir pasti resolve manga ID gagal

---

## 9. Checklist sebelum PR / merge

- [ ] `id` unik, lowercase, cocok dengan key di `manga/index.ts`
- [ ] Latest + search mengembalikan cover absolut + `latestChapter` bila tersedia
- [ ] Detail: title bersih (buang "Raw Free", dll. jika perlu), description, status
- [ ] Genre hanya milik manga
- [ ] Chapter list lengkap, `number` benar, `id` stabil
- [ ] `getChapterPages` mengembalikan ≥ 1 gambar valid
- [ ] `resolveMangaIdFromChapter` diimplementasi jika chapter ID tidak mengandung series path
- [ ] Frontend: `NEEDS_REMOTE_MANGA_RESOLVE` / `ROOT_CHAPTER_PREFIX` di-update bila perlu
- [ ] Next/prev di reader berfungsi
- [ ] Read marker muncul di chapter list setelah baca
- [ ] Tidak ada typo template string / `throw new Error(...)` 

---

## Referensi path penting

```
scraper/src/sources/BaseSource.ts          # fetchHtml, headers
scraper/src/sources/types-manga.ts         # Manga, Chapter, MangaDetails
scraper/src/sources/impl/manga/*.ts        # adapter per site
scraper/src/sources/manga/index.ts         # registry
scraper/src/sources/family/                # Madara, Themesia, ...
frontend/src/routes/manga-reader/[source]/[...id]/+page.server.ts
  → resolveMangaId, NEEDS_REMOTE_MANGA_RESOLVE, findChapterIndex
frontend/src/lib/server/scraperClient.ts
  → remoteMangaFromChapter, remoteMangaDetails, remoteChapterPages
```

---

## Contoh kasus nyata: Mangarw

| Masalah | Root cause | Fix |
|---------|------------|-----|
| Badge chapter kosong | `第N話` di sibling `<a href="/read?id=">`, bukan di cover link | Parse dari parent `li` |
| Genre +29 | `a[href*="genres="]` mengambil sidebar | Batasi ke `div.flex.flex-wrap` |
| Next/prev + Chapter 0 | Chapter ID numerik; series tidak ter-resolve | `resolveMangaIdFromChapter` + `'mangarw'` di `NEEDS_REMOTE_MANGA_RESOLVE` |
| Read marker hilang | Turunan dari chapters list kosong di reader | Sama seperti baris di atas |

Pola ini berulang di banyak site raw / aggregator Jepang: listing card “cantik”, chapter ID numerik, dan filter genre global di halaman yang sama.

---

Selamat menambah source. Kalau site berubah struktur, utamakan perbaiki selector di satu method (`parseMangaCards` / `getMangaDetails`) daripada menambal di frontend.
