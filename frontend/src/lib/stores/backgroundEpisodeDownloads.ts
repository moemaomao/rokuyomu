import { writable, type Readable } from "svelte/store";
import type {
  AnimeDetails,
  AnimeEpisode,
  AnimeStreamSource,
} from "$lib/server/sources/types-anime";
import { fetchCoverBlob } from "$lib/utils/cacheCover";
import {
  getLibraryDir,
  sanitizePathSegment,
  saveAnimeMetaToDisk,
  saveCoverToDisk,
} from "$lib/utils/localFs";
import {
  listOfflineAnimeEpisodes,
  saveOfflineAnimeEpisode,
} from "$lib/utils/offlineChapter";
import { downloadEpisodeToDisk } from "$lib/utils/offlineEpisode";

type DownloadStatus = "downloading" | "completed" | "failed";

export interface BackgroundEpisodeDownload {
  id: string;
  sourceId: string;
  animeId: string;
  animeTitle: string;
  episodeId: string;
  episodeNumber: number;
  progress: number;
  status: DownloadStatus;
  error?: string;
}

type AnimeDownloadMetadata = Pick<
  AnimeDetails,
  | "id"
  | "title"
  | "cover"
  | "description"
  | "genres"
  | "status"
  | "type"
  | "year"
  | "latestEpisode"
  | "updatedAt"
>;

export interface BackgroundEpisodeDownloadRequest {
  rootHandle: FileSystemDirectoryHandle;
  sourceId: string;
  contentType: "anime" | "movie";
  anime: AnimeDownloadMetadata;
  episode: AnimeEpisode;
  stream: AnimeStreamSource;
}

const state = writable<BackgroundEpisodeDownload[]>([]);
const activeDownloads = new Set<string>();

export const backgroundEpisodeDownloads: Readable<BackgroundEpisodeDownload[]> =
  {
    subscribe: state.subscribe,
  };

function makeDownloadId(request: BackgroundEpisodeDownloadRequest): string {
  return JSON.stringify([
    request.sourceId,
    request.anime.id,
    request.episode.id,
  ]);
}

function updateDownload(
  id: string,
  update: Partial<BackgroundEpisodeDownload>,
): void {
  state.update((downloads) =>
    downloads.map((download) =>
      download.id === id ? { ...download, ...update } : download,
    ),
  );
}

export function dismissBackgroundEpisodeDownload(id: string): void {
  if (activeDownloads.has(id)) return;
  state.update((downloads) =>
    downloads.filter((download) => download.id !== id),
  );
}

export function startBackgroundEpisodeDownload(
  request: BackgroundEpisodeDownloadRequest,
): string {
  if (typeof window === "undefined") {
    throw new Error("Episode downloads can only start in the browser.");
  }

  const snapshot: BackgroundEpisodeDownloadRequest = {
    ...request,
    anime: { ...request.anime, genres: [...request.anime.genres] },
    episode: { ...request.episode },
    stream: {
      ...request.stream,
      headers: request.stream.headers
        ? { ...request.stream.headers }
        : undefined,
    },
  };
  const id = makeDownloadId(snapshot);
  if (activeDownloads.has(id)) return id;

  activeDownloads.add(id);
  state.update((downloads) => [
    ...downloads.filter((download) => download.id !== id),
    {
      id,
      sourceId: snapshot.sourceId,
      animeId: snapshot.anime.id,
      animeTitle: snapshot.anime.title,
      episodeId: snapshot.episode.id,
      episodeNumber: snapshot.episode.number,
      progress: 0,
      status: "downloading",
    },
  ]);

  void runDownload(id, snapshot);
  return id;
}

function toStreamProxy(url: string, referer?: string): string {
  if (/^(blob:|data:)/i.test(url) || /^\/api\/stream-proxy(?:\?|$)/i.test(url))
    return url;
  const params = new URLSearchParams({ url });
  if (referer) params.set("referer", referer);
  return `/api/stream-proxy?${params.toString()}`;
}

function getOfflineVideoFormat(stream: AnimeStreamSource) {
  if (stream.type === "hls" || /\.m3u8(?:[?#]|$)/i.test(stream.url)) {
    return { extension: "ts", mimeType: "video/mp2t" };
  }

  let candidate = stream.url;
  for (let depth = 0; depth < 4; depth++) {
    try {
      const parsed = new URL(candidate, "https://rokuyomu.invalid");
      const nestedUrl =
        parsed.searchParams.get("url") ||
        parsed.searchParams.get("file") ||
        parsed.searchParams.get("src");
      if (nestedUrl) {
        candidate = nestedUrl;
        continue;
      }

      const fileName = parsed.searchParams.get("filename") || parsed.pathname;
      const extension = fileName.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase();
      if (extension === "webm") return { extension, mimeType: "video/webm" };
      if (extension === "mkv")
        return { extension, mimeType: "video/x-matroska" };
      if (extension === "ts") return { extension, mimeType: "video/mp2t" };
      break;
    } catch {
      break;
    }
  }

  const contentType =
    stream.headers?.["Content-Type"] || stream.headers?.["content-type"] || "";
  if (contentType.toLowerCase().includes("webm")) {
    return { extension: "webm", mimeType: "video/webm" };
  }
  if (contentType.toLowerCase().includes("matroska")) {
    return { extension: "mkv", mimeType: "video/x-matroska" };
  }

  return { extension: "mp4", mimeType: "video/mp4" };
}

async function runDownload(
  id: string,
  request: BackgroundEpisodeDownloadRequest,
): Promise<void> {
  const { anime, contentType, episode, rootHandle, sourceId, stream } = request;
  try {
    const sourceReferers: Record<string, string> = {
      anisail: "https://anisail.com/",
      samehadaku: "https://v2.samehadaku.how/",
    };
    const referer =
      stream.headers?.Referer ||
      stream.headers?.referer ||
      sourceReferers[sourceId];
    const libraryDir = await getLibraryDir(rootHandle);
    if (!libraryDir)
      throw new Error("Unable to access the library download folder.");

    const mediaFolder = contentType === "movie" ? "Movie" : "Anime";
    const mediaRootDir = await libraryDir.getDirectoryHandle(mediaFolder, {
      create: true,
    });
    const mediaDir = await mediaRootDir.getDirectoryHandle(
      sanitizePathSegment(anime.title),
      { create: true },
    );
    const format = getOfflineVideoFormat(stream);
    const fileName = `Episode ${episode.number}.${format.extension}`;
    const fileHandle = await downloadEpisodeToDisk({
      streamUrl: toStreamProxy(stream.url, referer),
      targetDirHandle: mediaDir,
      fileName,
      concurrency: sourceId === "hentaihaven" ? 2 : 4,
      onProgress: ({ percent }) => updateDownload(id, { progress: percent }),
    });

    const savedAt = Date.now();
    if (anime.cover) {
      const coverBlob = await fetchCoverBlob(anime.cover, sourceId);
      if (coverBlob) {
        await saveCoverToDisk({
          root: rootHandle,
          kind: mediaFolder,
          title: anime.title,
          coverBlob,
        });
      }
    }

    const existingEpisodes = await listOfflineAnimeEpisodes(sourceId, anime.id);
    await saveAnimeMetaToDisk({
      directory: mediaDir,
      contentType,
      anime: {
        sourceId,
        animeId: anime.id,
        animeTitle: anime.title,
        coverUrl: anime.cover || "",
        synopsis: anime.description || "",
        genres: anime.genres || [],
        status: anime.status,
        type: anime.type,
        year: anime.year,
        latestEpisode: anime.latestEpisode,
        updatedAt: anime.updatedAt,
      },
      episodes: [
        ...existingEpisodes
          .filter(
            (savedEpisode) =>
              (savedEpisode.contentType ?? "anime") === contentType &&
              savedEpisode.episodeId !== episode.id,
          )
          .map((savedEpisode) => ({
            episodeId: savedEpisode.episodeId,
            episodeTitle: savedEpisode.episodeTitle,
            episodeNumber: savedEpisode.episodeNumber,
            date: savedEpisode.date,
            streamLabel: savedEpisode.streamLabel,
            mimeType: savedEpisode.mimeType,
            fileName: savedEpisode.fileName || "",
            savedAt: savedEpisode.savedAt,
          })),
        {
          episodeId: episode.id,
          episodeTitle: episode.title || `Episode ${episode.number}`,
          episodeNumber: episode.number,
          date: episode.date,
          streamLabel: stream.label,
          mimeType: format.mimeType,
          fileName,
          savedAt,
        },
      ],
    });
    await saveOfflineAnimeEpisode({
      sourceId,
      animeId: anime.id,
      episodeId: episode.id,
      animeTitle: anime.title,
      contentType,
      cover: anime.cover || "",
      episodeTitle: episode.title || `Episode ${episode.number}`,
      episodeNumber: episode.number,
      date: episode.date,
      streamLabel: stream.label,
      mimeType: format.mimeType,
      fileHandle,
      targetDirHandle: mediaDir,
      fileName,
    });

    updateDownload(id, { progress: 100, status: "completed" });
    window.setTimeout(() => dismissBackgroundEpisodeDownload(id), 8000);
  } catch (error) {
    console.error("[background episode download]", sourceId, episode.id, error);
    updateDownload(id, {
      status: "failed",
      error:
        error instanceof Error
          ? error.message
          : "Unable to save this episode offline.",
    });
  } finally {
    activeDownloads.delete(id);
  }
}
