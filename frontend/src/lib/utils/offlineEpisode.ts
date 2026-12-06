export interface DownloadVideoOptions {
  streamUrl: string;
  targetDirHandle: FileSystemDirectoryHandle;
  fileName: string;
  concurrency?: number;
  signal?: AbortSignal;

  onProgress?: (progress: {
    percent: number;
    loadedBytes: number;
    totalBytes?: number;
  }) => void;
}

export async function downloadEpisodeToDisk(
  options: DownloadVideoOptions,
): Promise<FileSystemFileHandle> {
  const {
    streamUrl,
    targetDirHandle,
    fileName,
    concurrency = 4,
    signal,
    onProgress,
  } = options;
  const safeName = sanitizeFileName(fileName);
  if (!safeName) throw new Error("Invalid episode file name.");
  throwIfAborted(signal);

  let existedBefore = false;
  try {
    await targetDirHandle.getFileHandle(safeName);
    existedBefore = true;
  } catch (error) {
    if (getErrorName(error) !== "NotFoundError") throw error;
  }

  const fileHandle = await targetDirHandle.getFileHandle(safeName, {
    create: true,
  });
  let writable: FileSystemWritableFileStream | null = null;

  try {
    writable = await fileHandle.createWritable();
    const response = await fetch(streamUrl, { signal });
    const contentType =
      response.headers.get("content-type")?.toLowerCase() || "";
    const isHls = isHlsUrl(streamUrl) || /mpegurl|m3u8/.test(contentType);

    if (isHls) {
      await downloadHlsToWritable({
        m3u8Url: response.url || streamUrl,
        playlistResponse: response,
        writable,
        concurrency,
        signal,
        onProgress,
      });
    } else {
      await downloadDirectStreamToWritable({
        response,
        writable,
        signal,
        onProgress,
      });
    }

    await writable.close();
    return fileHandle;
  } catch (error) {
    const cleanupErrors: unknown[] = [];
    if (writable) {
      try {
        await writable.abort();
      } catch (cleanupError) {
        cleanupErrors.push(cleanupError);
      }
    }
    if (!existedBefore) {
      try {
        await targetDirHandle.removeEntry(safeName);
      } catch (cleanupError) {
        if (getErrorName(cleanupError) !== "NotFoundError") {
          cleanupErrors.push(cleanupError);
        }
      }
    }

    if (cleanupErrors.length) {
      throw new AggregateError(
        [error, ...cleanupErrors],
        "Download failed and file cleanup was incomplete.",
      );
    }
    throw error;
  }
}

async function downloadDirectStreamToWritable(params: {
  response: Response;
  writable: FileSystemWritableFileStream;
  signal?: AbortSignal;
  onProgress?: DownloadVideoOptions["onProgress"];
}): Promise<void> {
  const { response, writable, signal, onProgress } = params;
  if (!response.ok || !response.body) {
    throw new Error(`Failed to download video stream: HTTP ${response.status}`);
  }

  const contentLength = Number(response.headers.get("content-length"));
  const totalBytes =
    Number.isFinite(contentLength) && contentLength > 0 ? contentLength : 0;
  let loadedBytes = 0;
  const reader = response.body.getReader();

  try {
    while (true) {
      throwIfAborted(signal);
      const { done, value } = await reader.read();
      if (done) break;

      await writable.write(value);
      loadedBytes += value.byteLength;
      onProgress?.({
        percent:
          totalBytes > 0
            ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100))
            : 0,
        loadedBytes,
        totalBytes: totalBytes || undefined,
      });
    }
  } finally {
    reader.releaseLock();
  }
}

async function downloadHlsToWritable(params: {
  m3u8Url: string;
  playlistResponse: Response;
  writable: FileSystemWritableFileStream;
  concurrency: number;
  signal?: AbortSignal;
  onProgress?: DownloadVideoOptions["onProgress"];
}): Promise<void> {
  const {
    m3u8Url,
    playlistResponse,
    writable,
    concurrency,
    signal,
    onProgress,
  } = params;
  if (!playlistResponse.ok) {
    throw new Error(
      `Failed to fetch m3u8 playlist: HTTP ${playlistResponse.status}`,
    );
  }

  const playlistText = await playlistResponse.text();
  const segmentUrls = await resolveHlsSegments(m3u8Url, playlistText, signal);
  if (!segmentUrls.length) {
    throw new Error("No video segments found in m3u8 playlist.");
  }

  const workerCount = Math.min(
    segmentUrls.length,
    16,
    Math.max(1, Math.floor(Number.isFinite(concurrency) ? concurrency : 4)),
  );
  const controller = new AbortController();
  const abortFromCaller = () => controller.abort(signal?.reason);
  if (signal?.aborted) abortFromCaller();
  else signal?.addEventListener("abort", abortFromCaller, { once: true });

  let nextIndexToFetch = 0;
  let nextIndexToWrite = 0;
  let loadedBytes = 0;
  let completedSegments = 0;
  const waitingWriters = new Map<
    number,
    { resolve: () => void; reject: (reason: unknown) => void }
  >();
  const rejectWaitingWriters = () => {
    const reason = controller.signal.reason || createAbortError();
    for (const waiter of waitingWriters.values()) waiter.reject(reason);
    waitingWriters.clear();
  };
  controller.signal.addEventListener("abort", rejectWaitingWriters, {
    once: true,
  });

  const waitForWriteTurn = (index: number): Promise<void> => {
    if (controller.signal.aborted) {
      return Promise.reject(controller.signal.reason || createAbortError());
    }
    if (index === nextIndexToWrite) return Promise.resolve();
    return new Promise((resolve, reject) => {
      waitingWriters.set(index, { resolve, reject });
    });
  };

  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      throwIfAborted(controller.signal);
      const index = nextIndexToFetch++;
      if (index >= segmentUrls.length) return;

      try {
        const response = await fetch(segmentUrls[index], {
          signal: controller.signal,
        });
        if (!response.ok || !response.body) {
          throw new Error(
            `Failed to download segment #${index + 1}: HTTP ${response.status}`,
          );
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        await waitForWriteTurn(index);
        throwIfAborted(controller.signal);
        await writable.write(bytes);

        loadedBytes += bytes.byteLength;
        completedSegments++;
        onProgress?.({
          percent: Math.round((completedSegments / segmentUrls.length) * 100),
          loadedBytes,
        });
        nextIndexToWrite++;
        waitingWriters.get(nextIndexToWrite)?.resolve();
        waitingWriters.delete(nextIndexToWrite);
      } catch (error) {
        if (!controller.signal.aborted) controller.abort(error);
        throw error;
      }
    }
  });

  try {
    const results = await Promise.allSettled(workers);
    const failure = results.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (failure) throw failure.reason;
    throwIfAborted(signal);
  } finally {
    signal?.removeEventListener("abort", abortFromCaller);
    controller.signal.removeEventListener("abort", rejectWaitingWriters);
  }
}

async function resolveHlsSegments(
  playlistUrl: string,
  playlistText: string,
  signal?: AbortSignal,
  depth = 0,
): Promise<string[]> {
  if (depth > 5)
    throw new Error("HLS playlist has too many variant levels.");

  const lines = playlistText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const isMasterPlaylist = lines.some((line) =>
    line.startsWith("#EXT-X-STREAM-INF"),
  );

  if (isMasterPlaylist) {
    let bestBandwidth = -1;
    let bestVariantUri = "";
    let pendingBandwidth: number | null = null;

    for (const line of lines) {
      if (line.startsWith("#EXT-X-STREAM-INF")) {
        const bandwidth = line.match(/[:,]BANDWIDTH=(\d+)/i);
        pendingBandwidth = bandwidth ? Number(bandwidth[1]) : 0;
      } else if (pendingBandwidth !== null && !line.startsWith("#")) {
        if (pendingBandwidth >= bestBandwidth) {
          bestBandwidth = pendingBandwidth;
          bestVariantUri = line;
        }
        pendingBandwidth = null;
      }
    }

    if (!bestVariantUri) {
      throw new Error(
        "HLS master playlist does not contain a valid media variant.",
      );
    }

    const variantUrl = new URL(bestVariantUri, playlistUrl).toString();
    const response = await fetch(variantUrl, { signal });
    if (!response.ok) {
      throw new Error(
        `Failed to fetch m3u8 variant playlist: HTTP ${response.status}`,
      );
    }
    return resolveHlsSegments(
      variantUrl,
      await response.text(),
      signal,
      depth + 1,
    );
  }

  const segments: string[] = [];
  for (const line of lines) {
    if (/^#EXT-X-KEY:/i.test(line)) {
      const method = line
        .match(/[:,]METHOD=([^,]+)/i)?.[1]
        ?.replaceAll('"', "");
      if (method && method.toUpperCase() !== "NONE") {
        throw new Error(
          "Encrypted HLS playlists are not supported for offline downloads.",
        );
      }
    } else if (/^#EXT-X-BYTERANGE:/i.test(line)) {
      throw new Error("Byte-range HLS playlists are not supported.");
    } else if (/^#EXT-X-MAP:/i.test(line)) {
      if (/\bBYTERANGE=/i.test(line)) {
        throw new Error("Byte-range HLS playlists are not supported.");
      }
      const uri = line.match(/URI="([^"]+)"/i)?.[1];
      if (!uri)
        throw new Error(
          "HLS playlist contains an invalid initialization segment.",
        );
      segments.push(new URL(uri, playlistUrl).toString());
    } else if (!line.startsWith("#")) {
      segments.push(new URL(line, playlistUrl).toString());
    }
  }

  return segments;
}

function isHlsUrl(rawUrl: string): boolean {
  let candidate = rawUrl;
  for (let depth = 0; depth < 4; depth++) {
    try {
      const parsed = new URL(candidate, "https://rokuyomu.invalid/");
      if (
        /\.m3u8$/i.test(parsed.pathname) ||
        /\/m3u8(?:\/|$)/i.test(parsed.pathname)
      ) {
        return true;
      }
      const nestedUrl =
        parsed.searchParams.get("url") || parsed.searchParams.get("src");
      if (!nestedUrl || nestedUrl === candidate) return false;
      candidate = nestedUrl;
    } catch {
      return /\.m3u8(?:$|[?#])/i.test(candidate);
    }
  }
  return /\.m3u8(?:$|[?#])/i.test(candidate);
}

function sanitizeFileName(name: string): string {
  return Array.from(
    String(name ?? "").replace(/[<>:"/\\|?*]/g, "_"),
    (character) => {
      const code = character.charCodeAt(0);
      return code <= 0x1f || code === 0x7f ? "_" : character;
    },
  )
    .join("")
    .trim()
    .replace(/[. ]+$/g, "");
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  if (signal.reason instanceof Error) throw signal.reason;
  throw createAbortError();
}

function createAbortError(): DOMException {
  return new DOMException("Download aborted.", "AbortError");
}

function getErrorName(error: unknown): string {
  if (error instanceof Error) return error.name;
  return "";
}