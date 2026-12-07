const AUDIO_CACHE_NAME = "nishu-offline-audio-v1";
const DATABASE_NAME = "nishu-offline-metadata-v1";
const STORE_NAME = "tracks";
const LIMIT_STORAGE_KEY = "nishu_offline_limit";
const ALLOWED_OFFLINE_LIMITS = [25, 50, 100];
const DEFAULT_MAX_TRACKS = 50;
const CHANGE_EVENT = "nishu-offline-cache-change";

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

const cacheResponse = async (cache, url) => {
  if (!url || url.startsWith("data:") || url.startsWith("blob:")) return false;
  const existing = await cache.match(url, { ignoreVary: true });
  if (existing) return true;
  const response = await fetch(url, { mode: "cors", credentials: "omit" });
  if (!response.ok || response.type === "opaque") {
    throw new Error(`This provider does not allow offline caching (${response.status || response.type}).`);
  }
  await cache.put(url, response.clone());
  return true;
};

const readAllRecords = async () => withTrackStore("readonly", (store) => new Promise((resolve, reject) => {
  const request = store.getAll();
  request.onsuccess = () => resolve(request.result || []);
  request.onerror = () => reject(request.error || new Error("Could not read offline tracks."));
}));

const removeRecordAndResponses = async (record) => {
  const cache = await caches.open(AUDIO_CACHE_NAME);
  if (record.audioUrl) await cache.delete(record.audioUrl, { ignoreVary: true });
  if (record.imageUrl) await cache.delete(record.imageUrl, { ignoreVary: true });
  await withTrackStore("readwrite", (store) => store.delete(record.id));
};

const enforceLimit = () => {
  const maxTracks = getOfflineStorageLimit();
  const task = limitEnforcement.then(async () => {
    const records = await readAllRecords();
    if (records.length <= maxTracks) return;
    const leastRecentlyUsed = records.sort((left, right) => (
      Number(Boolean(left.pinned)) - Number(Boolean(right.pinned))
      || left.lastAccessed - right.lastAccessed
    ));
    const removeCount = records.length - maxTracks;
    for (const record of leastRecentlyUsed.slice(0, removeCount)) {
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
  const response = await caches.match(url, { ignoreVary: true });
  if (!response) return null;
  const existingUrl = objectUrls.get(url);
  if (existingUrl) return existingUrl;
  const objectUrl = URL.createObjectURL(await response.blob());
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
  await cacheResponse(cache, song.url);
  if (song.image) {
    try {
      await cacheResponse(cache, song.image);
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

export const getOfflineAudioObjectUrl = async (url, trackId) => {
  const cachedUrl = await getCachedAudioObjectUrl(url);
  if (cachedUrl && trackId) await touchOfflineTrack(trackId);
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
