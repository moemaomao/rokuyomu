import { writable, type Readable } from "svelte/store";
import { downloadChapter, type DownloadProgress } from "$lib/utils/downloadManga";
import {
  downloadNovelChapterPdf,
  type NovelDownloadProgress,
} from "$lib/utils/downloadNovel";

type DownloadStatus = "downloading" | "completed" | "failed";
export type ChapterDownloadKind = "manga" | "novel";

export interface BackgroundChapterDownload {
  id: string;
  sourceId: string;
  kind: ChapterDownloadKind;
  mangaId: string;
  chapterId: string;
  title: string;
  chapterTitle: string;
  progress: number;
  status: DownloadStatus;
  error?: string;
}

type MangaDownloadOptions = Parameters<typeof downloadChapter>[0];
type NovelDownloadOptions = Parameters<typeof downloadNovelChapterPdf>[0];

const state = writable<BackgroundChapterDownload[]>([]);
const activeDownloads = new Set<string>();

export const backgroundChapterDownloads: Readable<
  BackgroundChapterDownload[]
> = {
  subscribe: state.subscribe,
};

function makeId(
  kind: ChapterDownloadKind,
  sourceId: string,
  mangaId: string,
  chapterId: string,
): string {
  return JSON.stringify([kind, sourceId, mangaId, chapterId]);
}

function updateDownload(
  id: string,
  update: Partial<BackgroundChapterDownload>,
): void {
  state.update((downloads) =>
    downloads.map((download) =>
      download.id === id ? { ...download, ...update } : download,
    ),
  );
}

export function dismissBackgroundChapterDownload(id: string): void {
  if (activeDownloads.has(id)) return;
  state.update((downloads) =>
    downloads.filter((download) => download.id !== id),
  );
}

function mangaProgress(progress: DownloadProgress): number {
  if (progress.phase === "done") return 100;
  if (progress.phase === "zip" || progress.phase === "disk") return 95;
  if (progress.phase === "pages") return 5;
  if (progress.phase === "fetch") return 10;
  if (progress.total > 0) {
    return Math.min(90, Math.round((progress.current / progress.total) * 90));
  }
  return 10;
}

function novelProgress(progress: NovelDownloadProgress): number {
  if (progress.phase === "done") return 100;
  if (progress.phase === "disk") return 90;
  if (progress.phase === "pdf" || progress.phase === "epub") return 60;
  if (progress.phase === "fetch") return 15;
  return 10;
}

export function startBackgroundMangaDownload(
  options: MangaDownloadOptions,
): string {
  if (typeof window === "undefined") {
    throw new Error("Manga downloads can only start in the browser.");
  }

  const sourceId = String(options.source);
  const chapterId = String(options.chapterId);
  const mangaId = String(options.mangaId || chapterId);
  const id = makeId("manga", sourceId, mangaId, chapterId);
  if (activeDownloads.has(id)) return id;

  activeDownloads.add(id);
  state.update((downloads) => [
    ...downloads.filter((download) => download.id !== id),
    {
      id,
      sourceId,
      kind: "manga",
      mangaId,
      chapterId,
      title: options.mangaTitle || "Manga",
      chapterTitle: options.chapterTitle || `Chapter ${chapterId}`,
      progress: 0,
      status: "downloading",
    },
  ]);

  const originalOnProgress = options.onProgress;
  void (async () => {
    try {
      await downloadChapter({
        ...options,
        onProgress: (progress) => {
          originalOnProgress?.(progress);
          updateDownload(id, { progress: mangaProgress(progress) });
        },
      });
      updateDownload(id, { progress: 100, status: "completed" });
    } catch (error) {
      console.error("[background manga download]", sourceId, chapterId, error);
      updateDownload(id, {
        status: "failed",
        error:
          error instanceof Error
            ? error.message
            : "Unable to save this chapter offline.",
      });
    } finally {
      activeDownloads.delete(id);
    }
  })();

  return id;
}

export function startBackgroundNovelDownload(
  options: NovelDownloadOptions,
): string {
  if (typeof window === "undefined") {
    throw new Error("Novel downloads can only start in the browser.");
  }

  const sourceId = String(options.source);
  const chapterId = String(options.chapterId);
  const mangaId = String(options.mangaId || chapterId);
  const id = makeId("novel", sourceId, mangaId, chapterId);
  if (activeDownloads.has(id)) return id;

  activeDownloads.add(id);
  state.update((downloads) => [
    ...downloads.filter((download) => download.id !== id),
    {
      id,
      sourceId,
      kind: "novel",
      mangaId,
      chapterId,
      title: options.novelTitle || "Novel",
      chapterTitle: options.chapterTitle || `Chapter ${chapterId}`,
      progress: 0,
      status: "downloading",
    },
  ]);

  const originalOnProgress = options.onProgress;
  void (async () => {
    try {
      await downloadNovelChapterPdf({
        ...options,
        onProgress: (progress) => {
          originalOnProgress?.(progress);
          updateDownload(id, { progress: novelProgress(progress) });
        },
      });
      updateDownload(id, { progress: 100, status: "completed" });
    } catch (error) {
      console.error("[background novel download]", sourceId, chapterId, error);
      updateDownload(id, {
        status: "failed",
        error:
          error instanceof Error
            ? error.message
            : "Unable to save this chapter offline.",
      });
    } finally {
      activeDownloads.delete(id);
    }
  })();

  return id;
}
