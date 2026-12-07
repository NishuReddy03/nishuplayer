const AUDIO_CACHE_NAME = "nishu-offline-audio-v1";
const DATABASE_NAME = "nishu-offline-metadata-v1";
const STORE_NAME = "tracks";
const LIMIT_STORAGE_KEY = "nishu_offline_limit";
const WIFI_ONLY_STORAGE_KEY = "nishu_wifi_only_auto_cache";
const ALLOWED_OFFLINE_LIMITS = [25, 50, 100];
const DEFAULT_MAX_TRACKS = 50;
const CHANGE_EVENT = "nishu-offline-cache-change";

export const DEFAULT_PREFETCH_POLICY = {
  timeoutMs: 15000,
  maxBytes: 24 * 1024 * 1024,
  probeWithRange: false,
  probeRangeBytes: 262144,
  allowedContentTypes: ["audio/", "application/octet-stream", "application/ogg", "binary/octet-stream"],
};

let activeOfflineTrackId = null;
const inFlightPrefetches = new Map();

export const setActiveOfflineTrackId = (id) => {
  activeOfflineTrackId = id ? String(id) : null;
  return activeOfflineTrackId;
};

export const getActiveOfflineTrackId = () => activeOfflineTrackId;

const getNetworkConnection = () => {
  if (typeof navigator === "undefined") return null;
  return navigator.connection || navigator.mozConnection || navigator.webkitConnection || null;
};

export const isCellularConnection = () => {
  const conn = getNetworkConnection();
  if (!conn) return false;
  if (typeof conn.type === "string" && conn.type.length > 0) {
    return conn.type.toLowerCase() === "cellular";
  }
  if (typeof conn.effectiveType === "string" && conn.effectiveType.length > 0) {
    return ["slow-2g", "2g", "3g"].includes(conn.effectiveType.toLowerCase());
  }
  return false;
};

export const isSaveDataEnabled = () => Boolean(getNetworkConnection()?.saveData);

export const hasExplicitWifiOnlyPreference = () => {
  try {
    const raw = localStorage.getItem(WIFI_ONLY_STORAGE_KEY);
    return raw === "true" || raw === "false";
  } catch {
    return false;
  }
};

export const getWifiOnlyAutoCache = () => {
  try {
    const raw = localStorage.getItem(WIFI_ONLY_STORAGE_KEY);
    if (raw === "true") return true;
    if (raw === "false") return false;
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      if (typeof parsed === "boolean") return parsed;
    }
  } catch {
    // Ignore storage read errors in restricted environments.
  }
  return isCellularConnection();
};

export const setWifiOnlyAutoCache = (enabled) => {
  const nextValue = Boolean(enabled);
  try {
    localStorage.setItem(WIFI_ONLY_STORAGE_KEY, JSON.stringify(nextValue));
  } catch {
    // Ignore storage write errors in restricted environments.
  }
  notifyChanged();
  return nextValue;
};

export const canPrefetchOnCurrentNetwork = (wifiOnlyOverride) => {
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return { allowed: false, reason: "Device is offline" };
  }
  if (isSaveDataEnabled()) {
    return { allowed: false, reason: "Data Saver is enabled" };
  }
  const wifiOnly = typeof wifiOnlyOverride === "boolean"
    ? wifiOnlyOverride
    : getWifiOnlyAutoCache();

  if (!wifiOnly) {
    return { allowed: true, reason: "Network policy allows prefetching" };
  }

  if (isCellularConnection()) {
    return { allowed: false, reason: "Cellular connection blocked by Wi-Fi Only Auto-Cache" };
  }

  const conn = getNetworkConnection();
  const connType = typeof conn?.type === "string" ? conn.type.toLowerCase() : "";
  if (!conn || !connType || connType === "unknown" || connType === "other") {
    return { allowed: false, reason: "Network type unknown while Wi-Fi Only is enabled" };
  }
  if (connType === "none") {
    return { allowed: false, reason: "Device is offline" };
  }
  if (!["wifi", "ethernet"].includes(connType)) {
    return { allowed: false, reason: `Connection type "${connType}" is not Wi-Fi` };
  }
  return { allowed: true, reason: "Wi-Fi connection verified" };
};

export const getOfflineStorageLimit = () => {
  try {
    const raw = Number(localStorage.getItem(LIMIT_STORAGE_KEY));
    return ALLOWED_OFFLINE_LIMITS.includes(raw) ? raw : DEFAULT_MAX_TRACKS;
  } catch {
    return DEFAULT_MAX_TRACKS;
  }
};

let databasePromise;
let limitEnforcement = Promise.resolve();
const objectUrls = new Map();

const openDatabase = () => {
  if (!("indexedDB" in globalThis)) {
    return Promise.reject(new Error("Offline metadata storage is unavailable in this browser."));
  }
  if (!databasePromise) {
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE_NAME, 1);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(STORE_NAME)) {
          const store = database.createObjectStore(STORE_NAME, { keyPath: "id" });
          store.createIndex("lastAccessed", "lastAccessed");
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Could not open offline metadata storage."));
    });
  }
  return databasePromise;
};

const withTrackStore = async (mode, operation) => {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(STORE_NAME, mode);
    const store = transaction.objectStore(STORE_NAME);
    let result;
    try {
      result = operation(store);
    } catch (error) {
      reject(error);
      return;
    }
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error || new Error("Offline metadata transaction failed."));
    transaction.onabort = () => reject(transaction.error || new Error("Offline metadata transaction was aborted."));
  });
};

const notifyChanged = () => {
  globalThis.dispatchEvent?.(new CustomEvent(CHANGE_EVENT));
};

const cacheResponse = async (cache, url, { expectAudio = true } = {}) => {
  if (!url || url.startsWith("data:") || url.startsWith("blob:")) return false;
  const existing = await cache.match(url, { ignoreVary: true });
  if (existing) {
    const existingOk = existing.ok || (existing.status === 206 && isFullRange206(existing));
    const existingType = existing.headers?.get?.("content-type") || "";
    const validType = !expectAudio || isAllowedPrefetchContentType(existingType, DEFAULT_PREFETCH_POLICY.allowedContentTypes);
    if (existingOk && validType) return true;
    await cache.delete(url, { ignoreVary: true }).catch(() => {});
  }
  const response = await fetch(url, { mode: "cors", credentials: "omit" });
  if (response.type === "opaque" || (!response.ok && response.status !== 206)) {
    response.body?.cancel?.().catch(() => {});
    throw new Error(`This provider does not allow offline caching (${response.status || response.type}).`);
  }
  if (response.status === 206 && !isFullRange206(response)) {
    response.body?.cancel?.().catch(() => {});
    throw new Error("Partial 206 stream response cannot be cached as a full offline track.");
  }
  const contentType = response.headers?.get?.("content-type") || "";
  if (expectAudio && !isAllowedPrefetchContentType(contentType, DEFAULT_PREFETCH_POLICY.allowedContentTypes)) {
    response.body?.cancel?.().catch(() => {});
    throw new Error(`Provider returned non-audio content (${contentType || "unknown"}).`);
  }
  const cloned = response.clone();
  const blob = await response.blob();
  if (!blob || blob.size === 0) {
    throw new Error("Provider returned an empty audio file.");
  }
  try {
    await cache.put(url, cloned);
  } catch (error) {
    if (error?.name === "QuotaExceededError") {
      throw new Error("Offline storage quota exceeded. Clear unpinned cache and retry.");
    }
    throw error;
  }
  return true;
};

const readAllRecords = async () => withTrackStore("readonly", (store) => new Promise((resolve, reject) => {
  const request = store.getAll();
  request.onsuccess = () => resolve(request.result || []);
  request.onerror = () => reject(request.error || new Error("Could not read offline tracks."));
}));

const removeRecordAndResponses = async (record) => {
  const cache = await caches.open(AUDIO_CACHE_NAME);
  if (record.audioUrl) {
    releaseOfflineAudioObjectUrl(record.audioUrl);
    await cache.delete(record.audioUrl, { ignoreVary: true });
  }
  if (record.imageUrl) await cache.delete(record.imageUrl, { ignoreVary: true });
  await withTrackStore("readwrite", (store) => store.delete(record.id));
};

const enforceLimit = () => {
  const maxTracks = getOfflineStorageLimit();
  const task = limitEnforcement.then(async () => {
    const records = await readAllRecords();
    if (records.length <= maxTracks) return;
    // Never evict the actively playing track even if its lastAccessed timestamp is older.
    const evictable = records
      .filter((record) => record.id !== activeOfflineTrackId)
      .sort((left, right) => (
        Number(Boolean(left.pinned)) - Number(Boolean(right.pinned))
        || left.lastAccessed - right.lastAccessed
      ));
    const removeCount = Math.max(0, records.length - maxTracks);
    for (const record of evictable.slice(0, removeCount)) {
      await removeRecordAndResponses(record);
    }
  });
  limitEnforcement = task.catch(() => undefined);
  return task;
};

export const setOfflineStorageLimit = async (limit) => {
  const numeric = Number(limit);
  const resolved = ALLOWED_OFFLINE_LIMITS.includes(numeric) ? numeric : DEFAULT_MAX_TRACKS;
  try {
    localStorage.setItem(LIMIT_STORAGE_KEY, String(resolved));
  } catch {
    // Ignore storage write errors in restricted environments.
  }
  await enforceLimit();
  notifyChanged();
  return resolved;
};

export const clearUnpinnedCache = async () => {
  if (!("indexedDB" in globalThis)) return 0;
  const records = await readAllRecords();
  const unpinned = records.filter((record) => !record.pinned);
  for (const record of unpinned) {
    await removeRecordAndResponses(record);
  }
  notifyChanged();
  return unpinned.length;
};

export const getOfflineCacheStats = async () => {
  if (!("indexedDB" in globalThis)) return { total: 0, pinned: 0, unpinned: 0 };
  try {
    const records = await readAllRecords();
    const pinned = records.filter((record) => Boolean(record.pinned)).length;
    return {
      total: records.length,
      pinned,
      unpinned: records.length - pinned,
    };
  } catch {
    return { total: 0, pinned: 0, unpinned: 0 };
  }
};

export const getCachedAudioObjectUrl = async (url) => {
  if (!url || !("caches" in globalThis)) return null;
  const existingUrl = objectUrls.get(url);
  if (existingUrl) return existingUrl;

  let cache = null;
  let response = null;
  try {
    cache = await caches.open(AUDIO_CACHE_NAME);
    response = await cache.match(url, { ignoreVary: true });
    if (!response && /^http:\/\//i.test(url)) {
      response = await cache.match(url.replace(/^http:\/\//i, "https://"), { ignoreVary: true });
    }
  } catch {
    response = null;
  }
  if (!response) {
    response = await caches.match(url, { ignoreVary: true });
  }
  if (!response) return null;

  const isPartial = response.status === 206 && !isFullRange206(response);
  const contentType = response.headers?.get?.("content-type") || "";
  const validType = isAllowedPrefetchContentType(contentType, DEFAULT_PREFETCH_POLICY.allowedContentTypes);
  if (response.type === "opaque" || (!response.ok && response.status !== 206) || isPartial || !validType) {
    await cache?.delete(url, { ignoreVary: true }).catch(() => {});
    return null;
  }

  const blob = await response.blob();
  if (!blob || blob.size === 0) {
    await cache?.delete(url, { ignoreVary: true }).catch(() => {});
    return null;
  }

  const objectUrl = URL.createObjectURL(blob);
  objectUrls.set(url, objectUrl);
  return objectUrl;
};

export const isTrackOfflineReady = async (id) => {
  if (!id || !("indexedDB" in globalThis)) return false;
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = database.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(id);
    request.onsuccess = () => resolve(Boolean(request.result));
    request.onerror = () => reject(request.error || new Error("Could not check offline track state."));
  });
};

export const pinTrackOffline = async (song) => {
  if (!song?.id || !song.url || !("caches" in globalThis)) {
    throw new Error("This track cannot be saved for offline listening.");
  }
  const cache = await caches.open(AUDIO_CACHE_NAME);
  await cacheResponse(cache, song.url, { expectAudio: true });
  if (song.image) {
    try {
      await cacheResponse(cache, song.image, { expectAudio: false });
    } catch (error) {
      console.warn("Could not cache offline cover art:", error);
    }
  }
  const record = {
    id: song.id,
    song: { ...song },
    audioUrl: song.url,
    imageUrl: song.image || "",
    lastAccessed: Date.now(),
    pinned: true,
  };
  await withTrackStore("readwrite", (store) => store.put(record));
  await enforceLimit();
  notifyChanged();
  return record;
};

export const cacheTrackForOffline = async (song) => {
  if (!song?.id || !song.url || !("caches" in globalThis)) return;
  const cache = await caches.open(AUDIO_CACHE_NAME);
  await cacheResponse(cache, song.url);
  if (song.image) {
    try {
      await cacheResponse(cache, song.image);
    } catch (error) {
      console.warn("Could not cache listened track cover art:", error);
    }
  }
  const database = await openDatabase();
  const existing = await new Promise((resolve, reject) => {
    const request = database.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(song.id);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Could not read offline track state."));
  });
  await withTrackStore("readwrite", (store) => store.put({
    id: song.id,
    song: { ...song },
    audioUrl: song.url,
    imageUrl: song.image || "",
    lastAccessed: Date.now(),
    pinned: existing?.pinned || false,
  }));
  await enforceLimit();
  notifyChanged();
};

export const unpinTrackOffline = async (id) => {
  const database = await openDatabase();
  const record = await new Promise((resolve, reject) => {
    const request = database.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(id);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Could not read offline track state."));
  });
  if (record) {
    record.pinned = false;
    record.lastAccessed = Date.now();
    await withTrackStore("readwrite", (store) => store.put(record));
    notifyChanged();
  }
};

export const getOfflineTracks = async () => (await readAllRecords())
  .sort((left, right) => right.lastAccessed - left.lastAccessed)
  .map((record) => ({ ...record.song, offlinePinned: Boolean(record.pinned) }));

export const getOfflineTrack = async (id) => {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = database.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(id);
    request.onsuccess = () => resolve(request.result
      ? { ...request.result.song, offlinePinned: Boolean(request.result.pinned) }
      : null);
    request.onerror = () => reject(request.error || new Error("Could not read offline track state."));
  });
};

const isAllowedPrefetchContentType = (contentType, allowedTypes) => {
  if (!contentType) return true;
  const normalized = contentType.toLowerCase().split(";")[0].trim();
  if (!normalized) return true;
  return allowedTypes.some((prefix) => normalized.startsWith(prefix));
};

const isFullRange206 = (response) => {
  const contentRange = response.headers?.get?.("content-range");
  if (!contentRange) return false;
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(contentRange.trim());
  if (!match) return false;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = Number(match[3]);
  return start === 0 && total > 0 && end === total - 1;
};

/**
 * Prefetch the next track stream into `nishu-offline-audio-v1` (pinned: false)
 * respecting network policy, AbortSignal, CORS, content-type, and size limits.
 */
export const prefetchTrackToCache = async (song, { signal, wifiOnly, policy } = {}) => {
  if (!song?.id || !song?.url || song.local || song.isLive) {
    return { status: "skipped", reason: "Track cannot be prefetched" };
  }
  if (song.url.startsWith("data:") || song.url.startsWith("blob:") || !("caches" in globalThis)) {
    return { status: "skipped", reason: "Cache storage unavailable for this track URL" };
  }
  if (signal?.aborted) {
    return { status: "aborted", reason: "Prefetch aborted" };
  }

  const networkCheck = canPrefetchOnCurrentNetwork(wifiOnly);
  if (!networkCheck.allowed) {
    return { status: "skipped", reason: networkCheck.reason };
  }

  const mergedPolicy = {
    ...DEFAULT_PREFETCH_POLICY,
    ...(policy || {}),
  };
  const dedupeKey = `${song.id}::${song.url}`;
  if (inFlightPrefetches.has(dedupeKey)) {
    return inFlightPrefetches.get(dedupeKey);
  }

  const task = (async () => {
    const controller = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) {
        return { status: "aborted", reason: "Prefetch aborted" };
      }
      signal.addEventListener("abort", onExternalAbort, { once: true });
    }
    const timeoutId = mergedPolicy.timeoutMs > 0
      ? globalThis.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, mergedPolicy.timeoutMs)
      : null;

    try {
      const cache = await caches.open(AUDIO_CACHE_NAME);
      const existing = await cache.match(song.url, { ignoreVary: true });
      if (existing) {
        return { status: "cached", alreadyCached: true };
      }

      if (mergedPolicy.probeWithRange) {
        try {
          const probeEnd = Math.max(1, (mergedPolicy.probeRangeBytes || 262144) - 1);
          const probeResp = await fetch(song.url, {
            mode: "cors",
            credentials: "omit",
            headers: { Range: `bytes=0-${probeEnd}` },
            signal: controller.signal,
          });
          if (probeResp.type === "opaque" || (!probeResp.ok && probeResp.status !== 206)) {
            probeResp.body?.cancel?.().catch(() => {});
            return {
              status: "unsupported",
              reason: `Provider rejected prefetch probe (${probeResp.status || probeResp.type})`,
            };
          }
          const probeType = probeResp.headers?.get?.("content-type") || "";
          if (!isAllowedPrefetchContentType(probeType, mergedPolicy.allowedContentTypes)) {
            probeResp.body?.cancel?.().catch(() => {});
            return { status: "unsupported", reason: `Unsupported content-type: ${probeType}` };
          }
          const contentRange = probeResp.headers?.get?.("content-range") || "";
          const totalMatch = /\/(\d+)$/.exec(contentRange);
          const totalBytes = totalMatch ? Number(totalMatch[1]) : Number(probeResp.headers?.get?.("content-length") || 0);
          if (mergedPolicy.maxBytes > 0 && totalBytes > mergedPolicy.maxBytes) {
            probeResp.body?.cancel?.().catch(() => {});
            return { status: "skipped", reason: `Track size exceeds maxBytes (${totalBytes})` };
          }
          if (probeResp.status === 200 || (probeResp.status === 206 && isFullRange206(probeResp))) {
            const cloned = typeof probeResp.clone === "function" ? probeResp.clone() : probeResp;
            const blob = await probeResp.blob();
            if (!blob || blob.size === 0) {
              return { status: "unsupported", reason: "Empty audio response" };
            }
            if (mergedPolicy.maxBytes > 0 && blob.size > mergedPolicy.maxBytes) {
              return { status: "skipped", reason: "Prefetched audio exceeds maxBytes limit" };
            }
            await cache.put(song.url, cloned);
            await persistPrefetchMetadata(song, cache);
            return { status: "cached", alreadyCached: false };
          }
          probeResp.body?.cancel?.().catch(() => {});
        } catch (probeError) {
          if (controller.signal.aborted) {
            return { status: "aborted", reason: timedOut ? "Prefetch timed out" : "Prefetch aborted" };
          }
          // Fall back to standard CORS fetch when Range header triggers CORS preflight rejection.
        }
      }

      const response = await fetch(song.url, {
        mode: "cors",
        credentials: "omit",
        signal: controller.signal,
      });

      if (response.type === "opaque" || (!response.ok && response.status !== 206)) {
        response.body?.cancel?.().catch(() => {});
        return {
          status: "unsupported",
          reason: `Provider does not allow CORS prefetch (${response.status || response.type})`,
        };
      }
      if (response.status === 206 && !isFullRange206(response)) {
        response.body?.cancel?.().catch(() => {});
        return { status: "unsupported", reason: "Partial 206 response cannot be safely cached as full track" };
      }

      const contentType = response.headers?.get?.("content-type") || "";
      if (!isAllowedPrefetchContentType(contentType, mergedPolicy.allowedContentTypes)) {
        response.body?.cancel?.().catch(() => {});
        return { status: "unsupported", reason: `Unsupported content-type: ${contentType}` };
      }

      const contentLength = Number(response.headers?.get?.("content-length") || 0);
      if (mergedPolicy.maxBytes > 0 && contentLength > mergedPolicy.maxBytes) {
        response.body?.cancel?.().catch(() => {});
        return { status: "skipped", reason: `Track size exceeds maxBytes (${contentLength})` };
      }

      if (typeof response.clone === "function") {
        const cloned = response.clone();
        const blob = await response.blob();
        if (!blob || blob.size === 0) {
          return { status: "unsupported", reason: "Empty audio response" };
        }
        if (mergedPolicy.maxBytes > 0 && blob.size > mergedPolicy.maxBytes) {
          return { status: "skipped", reason: "Prefetched audio exceeds maxBytes limit" };
        }
        await cache.put(song.url, cloned);
      } else {
        await cache.put(song.url, response);
      }

      await persistPrefetchMetadata(song, cache);
      return { status: "cached", alreadyCached: false };
    } catch (error) {
      if (controller.signal.aborted || error?.name === "AbortError") {
        return { status: "aborted", reason: timedOut ? "Prefetch timed out" : "Prefetch aborted" };
      }
      return { status: "unsupported", reason: error?.message || "Prefetch failed" };
    } finally {
      if (timeoutId !== null) globalThis.clearTimeout(timeoutId);
      if (signal) signal.removeEventListener("abort", onExternalAbort);
      inFlightPrefetches.delete(dedupeKey);
    }
  })();

  inFlightPrefetches.set(dedupeKey, task);
  return task;
};

const persistPrefetchMetadata = async (song, cache) => {
  if (song.image) {
    try {
      await cacheResponse(cache, song.image, { expectAudio: false });
    } catch {
      // Cover art caching is optional for prefetch.
    }
  }
  if ("indexedDB" in globalThis) {
    try {
      const database = await openDatabase();
      const existingRecord = await new Promise((resolve, reject) => {
        const request = database.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(song.id);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("Could not read offline track state."));
      });
      await withTrackStore("readwrite", (store) => store.put({
        id: song.id,
        song: { ...song },
        audioUrl: song.url,
        imageUrl: song.image || "",
        lastAccessed: Date.now(),
        pinned: Boolean(existingRecord?.pinned),
      }));
      await enforceLimit();
      notifyChanged();
    } catch {
      // Cache API entry remains usable even if metadata write fails.
    }
  }
};

export const getOfflineAudioObjectUrl = async (url, trackId) => {
  const cachedUrl = await getCachedAudioObjectUrl(url);
  if (cachedUrl && trackId) {
    try {
      await touchOfflineTrack(trackId);
    } catch {
      // Ignore metadata touch errors if IndexedDB is unavailable.
    }
  }
  return cachedUrl;
};

export const releaseOfflineAudioObjectUrl = (url) => {
  const objectUrl = objectUrls.get(url);
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl);
    objectUrls.delete(url);
  }
};

export const touchOfflineTrack = async (id) => {
  const database = await openDatabase();
  const record = await new Promise((resolve, reject) => {
    const request = database.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(id);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Could not update offline track usage."));
  });
  if (record) {
    record.lastAccessed = Date.now();
    await withTrackStore("readwrite", (store) => store.put(record));
  }
};

export const subscribeOfflineCache = (listener) => {
  globalThis.addEventListener?.(CHANGE_EVENT, listener);
  return () => globalThis.removeEventListener?.(CHANGE_EVENT, listener);
};

export const getOfflineCacheName = () => AUDIO_CACHE_NAME;
