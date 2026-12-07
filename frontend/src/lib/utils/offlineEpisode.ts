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
    const response = await fetchWithRetry(streamUrl, signal);
    const contentType =
      response.headers.get("content-type")?.toLowerCase() || "";
    const isHls = isHlsUrl(streamUrl) || /mpegurl|m3u8/.test(contentType);
    const expectedExtension =
      safeName.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() || "";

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
        expectedExtension,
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

export async function isLikelyVideoFile(
  file: Blob,
  fileName: string,
  mimeType: string,
): Promise<boolean> {
  if (file.size < 8) return false;

  const prefix = new Uint8Array(await file.slice(0, 64).arrayBuffer());
  return !getInvalidVideoPayloadReason(
    prefix,
    mimeType,
    fileName.match(/\.([a-z0-9]+)$/i)?.[1]?.toLowerCase() ||
      getVideoExtensionFromMimeType(mimeType),
  );
}

async function downloadDirectStreamToWritable(params: {
  response: Response;
  writable: FileSystemWritableFileStream;
  signal?: AbortSignal;
  onProgress?: DownloadVideoOptions["onProgress"];
  expectedExtension: string;
}): Promise<void> {
  const { response, writable, signal, onProgress, expectedExtension } = params;
  if (!response.ok || !response.body) {
    throw new Error(`Failed to download video stream: HTTP ${response.status}`);
  }

  const contentLength = Number(response.headers.get("content-length"));
  const totalBytes =
    Number.isFinite(contentLength) && contentLength > 0 ? contentLength : 0;
  let loadedBytes = 0;
  const reader = response.body.getReader();

  try {
    const initialChunks: Uint8Array[] = [];
    let prefixLength = 0;
    while (prefixLength < 64) {
      throwIfAborted(signal);
      const { done, value } = await reader.read();
      if (done) break;
      initialChunks.push(value);
      prefixLength += value.byteLength;
    }

    const prefix = new Uint8Array(Math.min(prefixLength, 64));
    let prefixOffset = 0;
    for (const chunk of initialChunks) {
      const length = Math.min(
        chunk.byteLength,
        prefix.byteLength - prefixOffset,
      );
      prefix.set(chunk.subarray(0, length), prefixOffset);
      prefixOffset += length;
      if (prefixOffset === prefix.byteLength) break;
    }

    const validationError = getInvalidVideoPayloadReason(
      prefix,
      response.headers.get("content-type") || "",
      expectedExtension,
    );
    if (validationError) throw new Error(validationError);

    const writeChunk = async (value: Uint8Array) => {
      const buffer = new ArrayBuffer(value.byteLength);
      new Uint8Array(buffer).set(value);
      await writable.write(buffer);
      loadedBytes += value.byteLength;
      onProgress?.({
        percent:
          totalBytes > 0
            ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100))
            : 0,
        loadedBytes,
        totalBytes: totalBytes || undefined,
      });
    };

    for (const chunk of initialChunks) {
      await writeChunk(chunk);
    }

    while (true) {
      throwIfAborted(signal);
      const { done, value } = await reader.read();
      if (done) break;

      await writeChunk(value);
    }
  } finally {
    reader.releaseLock();
  }
}

function getInvalidVideoPayloadReason(
  prefix: Uint8Array,
  mimeType: string,
  expectedExtension: string,
): string | null {
  const contentType = mimeType.split(";", 1)[0].trim().toLowerCase();
  if (
    /^(?:text\/html|application\/(?:json|problem\+json|xml)|text\/xml)$/.test(
      contentType,
    )
  ) {
    return "The source returned a web page or error response instead of a video.";
  }

  const textPrefix = new TextDecoder()
    .decode(prefix.subarray(0, 256))
    .replace(/^\uFEFF/, "")
    .trimStart();
  if (
    /^(?:<!doctype\s+html\b|<html\b|<head\b|<body\b|<\?xml\b|\{\s*["'](?:error|message|status)["']\s*:)/i.test(
      textPrefix,
    )
  ) {
    return "The source returned a web page or error response instead of a video.";
  }

  const extension = expectedExtension.toLowerCase();
  if (extension === "mp4" && !hasMp4Signature(prefix)) {
    return "The source did not return a valid MP4 video.";
  }
  if (
    (extension === "webm" || extension === "mkv") &&
    !hasEbmlSignature(prefix)
  ) {
    return `The source did not return a valid ${extension.toUpperCase()} video.`;
  }
  if (
    extension === "ts" &&
    prefix[0] !== 0x47 &&
    !startsWithAscii(prefix, "ID3")
  ) {
    return "The source did not return a valid MPEG-TS video.";
  }

  return null;
}

function getVideoExtensionFromMimeType(mimeType: string): string {
  const contentType = mimeType.toLowerCase();
  if (contentType.includes("webm")) return "webm";
  if (contentType.includes("matroska")) return "mkv";
  if (contentType.includes("mp2t")) return "ts";
  if (contentType.includes("mp4")) return "mp4";
  return "";
}

function hasMp4Signature(bytes: Uint8Array): boolean {
  for (let offset = 4; offset + 4 <= Math.min(bytes.length, 64); offset++) {
    if (
      startsWithAscii(bytes.subarray(offset, offset + 4), "ftyp") ||
      startsWithAscii(bytes.subarray(offset, offset + 4), "styp")
    ) {
      return true;
    }
  }
  return false;
}

function hasEbmlSignature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  );
}

function startsWithAscii(bytes: Uint8Array, value: string): boolean {
  if (bytes.length < value.length) return false;
  for (let index = 0; index < value.length; index++) {
    if (bytes[index] !== value.charCodeAt(index)) return false;
  }
  return true;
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
        const response = await fetchWithRetry(
          segmentUrls[index],
          controller.signal,
        );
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
  if (depth > 5) throw new Error("HLS playlist has too many variant levels.");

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
    const response = await fetchWithRetry(variantUrl, signal);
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

async function fetchWithRetry(
  url: string,
  signal?: AbortSignal,
): Promise<Response> {
  const maxAttempts = 3;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    throwIfAborted(signal);
    let response: Response;
    try {
      response = await fetch(url, { signal });
    } catch (error) {
      if (signal?.aborted || attempt === maxAttempts - 1) throw error;
      await new Promise((resolve) => setTimeout(resolve, 300 * 2 ** attempt));
      continue;
    }

    if (![408, 425, 429].includes(response.status) && response.status < 500) {
      return response;
    }
    if (attempt === maxAttempts - 1) return response;

    await response.body?.cancel();
    await new Promise((resolve) => setTimeout(resolve, 300 * 2 ** attempt));
  }

  throw new Error("HLS request retry limit exceeded.");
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
