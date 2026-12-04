const DB_NAME = "nishu_catalog_pool_v1";
const STORE_NAME = "tracks";
const DB_VERSION = 1;
export const MAX_CATALOG_TRACKS = 2500;

export const ERA_FILTERS = [
  { id: "all", label: "All" },
  { id: "latest", label: "Latest 2025–2026" },
  { id: "2010s", label: "2010s Hits" },
  { id: "classics", label: "90s & Classic Oldies" },
  { id: "instrumental", label: "Instrumental / Remix" },
];

export const normalizePoolText = (value) => String(value || "")
  .normalize("NFKD")
  .toLowerCase()
  .replace(/\p{M}/gu, "")
  .replace(/[^\p{L}\p{N}]+/gu, " ")
  .trim();

export const getTrackDedupeKey = (song) => {
  const title = normalizePoolText(song?.title);
  const artist = normalizePoolText(song?.artist);
  if (!title && !artist) return "";
  return `${title}|${artist}`;
};

export const extractReleaseYear = (releaseDate) => {
  const match = String(releaseDate || "").match(/\b(19\d{2}|20\d{2})\b/);
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  return year >= 1900 && year <= 2030 ? year : null;
};

const CLASSIC_TEXT_RE = /\b(19[5-9]\d|200\d|90s|80s|70s|60s|classic|oldies|old|retro|vintage|evergreen|golden|nostalgia|archive|live)\b/i;
const INSTRUMENTAL_TEXT_RE = /\b(instrumental|remix|lofi|lo-fi|acoustic|ambient|karaoke|mashup|edit|mix|beat|edm|dj|synthwave|chillhop|chillstep)\b/i;

export const classifyTrackEras = (song, eraHint = "") => {
  const eras = new Set(Array.isArray(song?.eraTags) ? song.eraTags : []);
  if (eraHint && eraHint !== "all") eras.add(eraHint);

  const year = extractReleaseYear(song?.releaseDate);
  const text = [
    song?.title,
    song?.album,
    song?.artist,
    Array.isArray(song?.tags) ? song.tags.join(" ") : song?.tags,
  ].filter(Boolean).join(" ");

  if (year !== null) {
    if (year >= 2025) eras.add("latest");
    else if (year >= 2010 && year <= 2019) eras.add("2010s");
    else if (year <= 2009) eras.add("classics");
  }

  if (CLASSIC_TEXT_RE.test(text) || song?.source === "Internet Archive") {
    if (year === null || year <= 2022) eras.add("classics");
  }
  if (INSTRUMENTAL_TEXT_RE.test(text)) {
    eras.add("instrumental");
  }
  if (!eras.size && song?.source === "Audius") {
    eras.add("latest");
  }
  return [...eras];
};

const trackQualityScore = (song) => {
  let score = 0;
  if (song?.image && !String(song.image).startsWith("data:image/svg+xml")) score += 4;
  if (song?.releaseDate) score += 2;
  if (Array.isArray(song?.tags) && song.tags.length) score += 2;
  if (song?.duration > 0) score += 1;
  if (song?.album && song.album !== "Single") score += 1;
  return score;
};

const mergeTrackObjects = (existing, incoming) => {
  if (!existing) return incoming;
  const preferIncoming = trackQualityScore(incoming) > trackQualityScore(existing);
  const base = preferIncoming ? incoming : existing;
  const secondary = preferIncoming ? existing : incoming;
  const eraTags = [...new Set([...(existing.eraTags || []), ...(incoming.eraTags || [])])];
  const tags = [...new Set([
    ...(Array.isArray(base.tags) ? base.tags : []),
    ...(Array.isArray(secondary.tags) ? secondary.tags : []),
  ])].filter(Boolean);

  return {
    ...secondary,
    ...base,
    tags,
    eraTags,
    releaseDate: base.releaseDate || secondary.releaseDate || "",
    image: (base.image && !String(base.image).startsWith("data:image/svg+xml"))
      ? base.image
      : secondary.image || base.image || "",
  };
};

export const dedupeTracks = (tracks = []) => {
  const byId = new Map();
  const idByKey = new Map();

  for (const song of tracks) {
    if (!song?.id || !song?.url) continue;
    const key = getTrackDedupeKey(song);
    const existingById = byId.get(song.id);
    const existingKeyId = key ? idByKey.get(key) : null;
    const existingByKey = existingKeyId ? byId.get(existingKeyId) : null;

    if (existingById) {
      byId.set(song.id, mergeTrackObjects(existingById, song));
    } else if (existingByKey) {
      byId.set(existingKeyId, mergeTrackObjects(existingByKey, song));
    } else {
      byId.set(song.id, song);
      if (key) idByKey.set(key, song.id);
    }
  }

  return [...byId.values()];
};

// In-memory index for <10ms synchronous search & filtering
const poolById = new Map();
const idByDedupeKey = new Map();
const searchTextById = new Map();
let poolList = [];
let dbPromise = null;
let initialized = false;
let initPromise = null;
let notifyTimer = null;
const listeners = new Set();

const buildSearchText = (song) => normalizePoolText([
  song.title,
  song.artist,
  song.album,
  Array.isArray(song.tags) ? song.tags.join(" ") : song.tags,
  song.language,
  song.source,
  (song.eraTags || []).join(" "),
  song.releaseDate,
].filter(Boolean).join(" "));

const rebuildPoolList = () => {
  poolList = [...poolById.values()].sort((left, right) => {
    const updatedDiff = (right.updatedAt || 0) - (left.updatedAt || 0);
    if (updatedDiff !== 0) return updatedDiff;
    return (Date.parse(right.releaseDate || "") || 0) - (Date.parse(left.releaseDate || "") || 0);
  });
};

const emitChange = () => {
  if (notifyTimer) return;
  notifyTimer = setTimeout(() => {
    notifyTimer = null;
    const stats = getCatalogPoolStats();
    listeners.forEach((listener) => {
      try {
        listener(stats);
      } catch (error) {
        console.warn("Catalog pool listener failed:", error);
      }
    });
  }, 40);
};

const openDatabase = () => {
  if (typeof indexedDB === "undefined") {
    return Promise.resolve(null);
  }
  if (!dbPromise) {
    dbPromise = new Promise((resolve) => {
      try {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
            store.createIndex("updatedAt", "updatedAt");
            store.createIndex("language", "language");
            store.createIndex("source", "source");
          }
        };
        request.onsuccess = () => {
          const db = request.result;
          if (db.objectStoreNames.contains(STORE_NAME)) {
            resolve(db);
            return;
          }
          const nextVersion = db.version + 1;
          db.close();
          const upgradeReq = indexedDB.open(DB_NAME, nextVersion);
          upgradeReq.onupgradeneeded = () => {
            const upgraded = upgradeReq.result;
            if (!upgraded.objectStoreNames.contains(STORE_NAME)) {
              const store = upgraded.createObjectStore(STORE_NAME, { keyPath: "id" });
              store.createIndex("updatedAt", "updatedAt");
              store.createIndex("language", "language");
              store.createIndex("source", "source");
            }
          };
          upgradeReq.onsuccess = () => resolve(upgradeReq.result);
          upgradeReq.onerror = () => resolve(null);
        };
        request.onerror = () => {
          console.warn("Could not open catalog pool IndexedDB:", request.error);
          resolve(null);
        };
      } catch (error) {
        console.warn("IndexedDB unavailable for catalog pool:", error);
        resolve(null);
      }
    });
  }
  return dbPromise;
};

const persistRecordsToIndexedDb = async (records, deleteIds = []) => {
  const db = await openDatabase();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      for (const id of deleteIds) {
        store.delete(id);
      }
      for (const record of records) {
        store.put(record);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
};

export const initCatalogPool = () => {
  if (initialized) return Promise.resolve(poolList);
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const db = await openDatabase();
    if (!db) {
      initialized = true;
      return poolList;
    }

    const records = await new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readonly");
        const request = tx.objectStore(STORE_NAME).getAll();
        request.onsuccess = () => resolve(request.result || []);
        request.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });

    for (const record of records) {
      if (!record?.id || !record?.url) continue;
      const key = getTrackDedupeKey(record);
      const existingById = poolById.get(record.id);
      const existingKeyId = key ? idByDedupeKey.get(key) : null;
      const targetId = existingById ? record.id : existingKeyId;

      if (targetId && poolById.has(targetId)) {
        const merged = mergeTrackObjects(poolById.get(targetId), record);
        poolById.set(targetId, merged);
        searchTextById.set(targetId, buildSearchText(merged));
      } else {
        const enriched = {
          ...record,
          eraTags: classifyTrackEras(record),
        };
        poolById.set(enriched.id, enriched);
        if (key) idByDedupeKey.set(key, enriched.id);
        searchTextById.set(enriched.id, buildSearchText(enriched));
      }
    }

    rebuildPoolList();
    initialized = true;
    emitChange();
    return poolList;
  })();

  return initPromise;
};

export const upsertCatalogTracks = (tracks = [], { eraHint = "", languageHint = "" } = {}) => {
  if (!Array.isArray(tracks) || !tracks.length) return [];

  const now = Date.now();
  const changedRecords = [];
  const normalizedLanguageHint = languageHint && languageHint !== "all" ? String(languageHint).toLowerCase() : "";

  for (let index = 0; index < tracks.length; index += 1) {
    const raw = tracks[index];
    if (!raw?.id || !raw?.url || raw.local) continue;

    const prepared = {
      ...raw,
      language: raw.language && raw.language !== "global"
        ? raw.language
        : (normalizedLanguageHint || raw.language || "global"),
      eraTags: classifyTrackEras(raw, eraHint),
      updatedAt: raw.updatedAt || (now - index),
    };

    const key = getTrackDedupeKey(prepared);
    const existingById = poolById.get(prepared.id);
    const existingKeyId = key ? idByDedupeKey.get(key) : null;
    const targetId = existingById ? prepared.id : existingKeyId;

    let finalRecord;
    if (targetId && poolById.has(targetId)) {
      finalRecord = mergeTrackObjects(poolById.get(targetId), prepared);
      finalRecord.updatedAt = Math.max(poolById.get(targetId).updatedAt || 0, prepared.updatedAt);
    } else {
      finalRecord = prepared;
      if (key) idByDedupeKey.set(key, finalRecord.id);
    }

    poolById.set(finalRecord.id, finalRecord);
    searchTextById.set(finalRecord.id, buildSearchText(finalRecord));
    changedRecords.push(finalRecord);
  }

  if (!changedRecords.length) return [];

  rebuildPoolList();

  const deletedIds = [];
  if (poolList.length > MAX_CATALOG_TRACKS) {
    const evicted = poolList.slice(MAX_CATALOG_TRACKS);
    poolList = poolList.slice(0, MAX_CATALOG_TRACKS);
    for (const old of evicted) {
      poolById.delete(old.id);
      searchTextById.delete(old.id);
      const oldKey = getTrackDedupeKey(old);
      if (oldKey && idByDedupeKey.get(oldKey) === old.id) {
        idByDedupeKey.delete(oldKey);
      }
      deletedIds.push(old.id);
    }
  }

  emitChange();

  // Persist cleanly in the background without blocking UI rendering
  const changedSet = new Set(deletedIds);
  const toPersist = changedRecords.filter((record) => !changedSet.has(record.id));
  if (toPersist.length || deletedIds.length) {
    void persistRecordsToIndexedDb(toPersist, deletedIds);
  }

  return changedRecords;
};

const LANGUAGE_MATCH_MAP = {
  english: ["english", "en"],
  hindi: ["hindi", "hi", "bollywood", "hindustani"],
  telugu: ["telugu", "te", "tollywood"],
  tamil: ["tamil", "ta", "kollywood"],
  punjabi: ["punjabi", "pa", "bhangra"],
  electronic: ["electronic", "edm", "dance", "synth", "techno", "house"],
  "hip-hop": ["hip hop", "hip-hop", "rap", "trap"],
};

const matchesLanguageFilter = (song, languageKey, searchText) => {
  if (!languageKey || languageKey === "all") return true;
  const lang = normalizePoolText(song.language);
  const terms = LANGUAGE_MATCH_MAP[languageKey] || [languageKey];
  if (terms.includes(lang)) return true;
  return terms.some((term) => (` ${searchText} `).includes(` ${normalizePoolText(term)} `));
};

const matchesEraFilter = (song, eraKey, searchText) => {
  if (!eraKey || eraKey === "all") return true;
  const eras = Array.isArray(song.eraTags) ? song.eraTags : [];
  if (eras.includes(eraKey)) return true;
  const year = extractReleaseYear(song.releaseDate);
  if (eraKey === "latest") return year !== null && year >= 2025;
  if (eraKey === "2010s") return year !== null && year >= 2010 && year <= 2019;
  if (eraKey === "classics") return (year !== null && year <= 2009) || CLASSIC_TEXT_RE.test(searchText);
  if (eraKey === "instrumental") return INSTRUMENTAL_TEXT_RE.test(searchText);
  return true;
};

export const queryCatalogPool = ({
  query = "",
  era = "all",
  language = "all",
  limit = 200,
  offset = 0,
} = {}) => {
  const startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
  const normalizedQuery = normalizePoolText(query);
  const tokens = normalizedQuery ? normalizedQuery.split(/\s+/).filter(Boolean) : [];
  const eraKey = String(era || "all").toLowerCase();
  const languageKey = String(language || "all").toLowerCase();

  const scored = [];
  for (let index = 0; index < poolList.length; index += 1) {
    const song = poolList[index];
    const searchText = searchTextById.get(song.id) || buildSearchText(song);

    if (!matchesLanguageFilter(song, languageKey, searchText)) continue;
    if (!matchesEraFilter(song, eraKey, searchText)) continue;

    let score = 0;
    if (tokens.length) {
      let allMatched = true;
      for (let t = 0; t < tokens.length; t += 1) {
        if (!searchText.includes(tokens[t])) {
          allMatched = false;
          break;
        }
      }
      if (!allMatched) continue;

      const titleNorm = normalizePoolText(song.title);
      const artistNorm = normalizePoolText(song.artist);
      if (titleNorm === normalizedQuery) score += 120;
      else if (titleNorm.startsWith(normalizedQuery)) score += 80;
      else if (titleNorm.includes(normalizedQuery)) score += 50;
      if (artistNorm.includes(normalizedQuery)) score += 45;
      score += tokens.reduce((acc, token) => acc + (titleNorm.includes(token) ? 15 : 5), 0);
    } else {
      const releaseTs = Date.parse(song.releaseDate || "") || 0;
      if (eraKey === "latest") score = releaseTs;
      else score = (poolList.length - index);
    }

    scored.push({ song, score, index });
  }

  if (tokens.length || eraKey === "latest") {
    scored.sort((left, right) => right.score - left.score || left.index - right.index);
  }

  const end = typeof performance !== "undefined" ? performance.now() : Date.now();
  const tracks = scored.slice(offset, offset + limit).map((entry) => entry.song);

  return {
    tracks,
    totalMatched: scored.length,
    totalPoolSize: poolList.length,
    queryTimeMs: Math.max(0.1, Number((end - startedAt).toFixed(2))),
  };
};

export const getCatalogPoolTracks = (limit = MAX_CATALOG_TRACKS) => poolList.slice(0, limit);

export const getCatalogPoolStats = () => {
  let latestCount = 0;
  let classicCount = 0;
  let decade2010sCount = 0;
  let instrumentalCount = 0;
  const sources = {};

  for (const song of poolList) {
    const eras = song.eraTags || [];
    if (eras.includes("latest")) latestCount += 1;
    if (eras.includes("classics")) classicCount += 1;
    if (eras.includes("2010s")) decade2010sCount += 1;
    if (eras.includes("instrumental")) instrumentalCount += 1;
    const source = song.source || "Open";
    sources[source] = (sources[source] || 0) + 1;
  }

  return {
    total: poolList.length,
    latestCount,
    classicCount,
    decade2010sCount,
    instrumentalCount,
    sources,
  };
};

export const subscribeCatalogPool = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
