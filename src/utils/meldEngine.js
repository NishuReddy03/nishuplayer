import { getTrackDedupeKey, normalizePoolText, queryCatalogPool } from "./catalogPool.js";

const PINS_DB_NAME = "nishu_meld_pins_v1";
const PINS_STORE_NAME = "pinned_versions";
const PINS_DB_VERSION = 1;

export const ACCENT_THEME_PRESETS = [
  {
    id: "emerald",
    label: "Spotify Emerald",
    hex: "#1ED760",
    hoverHex: "#4BE885",
    rgb: "30, 215, 96",
  },
  {
    id: "violet",
    label: "Meld Violet",
    hex: "#8B5CF6",
    hoverHex: "#A78BFA",
    rgb: "139, 92, 246",
  },
  {
    id: "crimson",
    label: "Apple Crimson",
    hex: "#FA2D48",
    hoverHex: "#FB5A6F",
    rgb: "250, 45, 72",
  },
  {
    id: "cyan",
    label: "Cyan Neon",
    hex: "#06B6D4",
    hoverHex: "#22D3EE",
    rgb: "6, 182, 212",
  },
  {
    id: "dynamic",
    label: "Dynamic Album Art Auto-Sync",
    hex: null,
    hoverHex: null,
    rgb: null,
  },
];

export const MINI_PLAYER_LAYOUTS = [
  {
    id: "floating-pill",
    label: "Floating Glass Pill",
    description: "Rounded frosted dock hovering above the bottom bar",
  },
  {
    id: "compact-dock",
    label: "Compact Dock",
    description: "Streamlined low-profile bar with tight spacing",
  },
  {
    id: "full-width",
    label: "Full-Width Bar",
    description: "Edge-to-edge full-bleed player dock",
  },
];

export const OFFLINE_LIMIT_OPTIONS = [25, 50, 100];
export const CROSSFADE_OPTIONS = [0, 4, 8, 12];

const pinsByKey = new Map();
const pinsByOriginalId = new Map();
let pinsDbPromise = null;
let pinsInitPromise = null;

const openPinsDb = () => {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (!pinsDbPromise) {
    pinsDbPromise = new Promise((resolve) => {
      try {
        const request = indexedDB.open(PINS_DB_NAME, PINS_DB_VERSION);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(PINS_STORE_NAME)) {
            const store = db.createObjectStore(PINS_STORE_NAME, { keyPath: "trackKey" });
            store.createIndex("originalId", "originalId");
            store.createIndex("pinnedAt", "pinnedAt");
          }
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return pinsDbPromise;
};

const buildPinKey = (song) => {
  const dedupeKey = getTrackDedupeKey(song);
  return dedupeKey || (song?.id ? `id:${song.id}` : "");
};

export const initMeldPins = () => {
  if (pinsInitPromise) return pinsInitPromise;
  pinsInitPromise = (async () => {
    const db = await openPinsDb();
    if (!db) return pinsByKey;
    const records = await new Promise((resolve) => {
      try {
        const tx = db.transaction(PINS_STORE_NAME, "readonly");
        const request = tx.objectStore(PINS_STORE_NAME).getAll();
        request.onsuccess = () => resolve(request.result || []);
        request.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
    for (const record of records) {
      if (record?.trackKey && record?.alternative?.url) {
        pinsByKey.set(record.trackKey, record);
        if (record.originalId) pinsByOriginalId.set(record.originalId, record);
      }
    }
    return pinsByKey;
  })();
  return pinsInitPromise;
};

export const getPinnedTrackVersion = (song) => {
  if (!song) return null;
  if (song.id && pinsByOriginalId.has(song.id)) {
    return pinsByOriginalId.get(song.id);
  }
  const key = buildPinKey(song);
  return key && pinsByKey.has(key) ? pinsByKey.get(key) : null;
};

export const applyPinnedVersion = (song) => {
  if (!song || song.local) return song;
  const record = getPinnedTrackVersion(song);
  if (!record?.alternative?.url) return song;
  const alt = record.alternative;
  return {
    ...song,
    ...alt,
    id: alt.id || song.id,
    pinnedFromId: song.id,
    meldPinned: true,
    image: alt.image && !String(alt.image).startsWith("data:image/svg+xml")
      ? alt.image
      : (song.image || alt.image || ""),
  };
};

export const pinTrackVersion = async (originalSong, alternative) => {
  if (!originalSong || !alternative?.url) return null;
  const trackKey = buildPinKey(originalSong) || `id:${originalSong.id || alternative.id}`;
  const cleanAlternative = {
    ...alternative,
    meldPinned: true,
  };
  const record = {
    trackKey,
    originalId: originalSong.id || cleanAlternative.id,
    alternative: cleanAlternative,
    pinnedAt: Date.now(),
  };

  pinsByKey.set(trackKey, record);
  if (record.originalId) pinsByOriginalId.set(record.originalId, record);
  if (cleanAlternative.id) pinsByOriginalId.set(cleanAlternative.id, record);

  const db = await openPinsDb();
  if (db) {
    await new Promise((resolve) => {
      try {
        const tx = db.transaction(PINS_STORE_NAME, "readwrite");
        tx.objectStore(PINS_STORE_NAME).put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }
  return record;
};

export const unpinTrackVersion = async (song) => {
  if (!song) return;
  const trackKey = buildPinKey(song);
  if (trackKey) pinsByKey.delete(trackKey);
  if (song.id) pinsByOriginalId.delete(song.id);
  const db = await openPinsDb();
  if (db && trackKey) {
    await new Promise((resolve) => {
      try {
        const tx = db.transaction(PINS_STORE_NAME, "readwrite");
        tx.objectStore(PINS_STORE_NAME).delete(trackKey);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  }
};

const extractTags = (song) => {
  const raw = Array.isArray(song?.tags) ? song.tags : [song?.tags];
  return new Set(
    raw
      .flatMap((entry) => (typeof entry === "string" ? entry.split(/[;,/]/) : []))
      .map((tag) => normalizePoolText(tag))
      .filter(Boolean),
  );
};

const computeTokenOverlap = (leftText, rightText) => {
  const leftTokens = new Set(normalizePoolText(leftText).split(/\s+/).filter((t) => t.length > 1));
  const rightTokens = new Set(normalizePoolText(rightText).split(/\s+/).filter((t) => t.length > 1));
  if (!leftTokens.size || !rightTokens.size) return 0;
  let shared = 0;
  leftTokens.forEach((token) => {
    if (rightTokens.has(token)) shared += 1;
  });
  return shared / Math.max(leftTokens.size, rightTokens.size);
};

export const scoreMeldCandidate = (candidate, seedSong, context = {}) => {
  if (!candidate?.id || !candidate?.url || !seedSong) return -Infinity;
  if (candidate.id === seedSong.id) return -Infinity;

  const {
    explicitQueueIds = new Set(),
    explicitOrderIndex = new Map(),
    recentPlayIds = new Set(),
    skippedTrackIds = new Set(),
    skippedArtists = new Set(),
    favoriteArtists = new Set(),
    tasteProfile = {},
  } = context;

  let score = 10;

  // Explicit queue context keeps album/playlist continuity while still blending Meld scoring
  if (explicitQueueIds.has(candidate.id)) {
    const orderIdx = explicitOrderIndex.get(candidate.id) ?? 50;
    score += Math.max(25, 65 - orderIdx * 1.5);
  }

  // Artist & title affinity
  const seedArtist = normalizePoolText(seedSong.artist);
  const candArtist = normalizePoolText(candidate.artist);
  if (seedArtist && candArtist && seedArtist === candArtist) {
    score += 22;
  } else if (seedArtist && candArtist && computeTokenOverlap(seedArtist, candArtist) >= 0.5) {
    score += 12;
  }

  // Genre/tag & era overlap
  const seedTags = extractTags(seedSong);
  const candTags = extractTags(candidate);
  let tagMatches = 0;
  candTags.forEach((tag) => {
    if (seedTags.has(tag)) tagMatches += 1;
  });
  score += Math.min(24, tagMatches * 8);

  const seedEras = new Set(Array.isArray(seedSong.eraTags) ? seedSong.eraTags : []);
  const candEras = Array.isArray(candidate.eraTags) ? candidate.eraTags : [];
  const eraMatches = candEras.filter((era) => seedEras.has(era)).length;
  score += Math.min(12, eraMatches * 6);

  // Language continuity
  const seedLang = normalizePoolText(seedSong.language);
  const candLang = normalizePoolText(candidate.language);
  const dominantLang = normalizePoolText(tasteProfile?.dominantLanguage);
  if (seedLang && seedLang !== "global" && candLang === seedLang) {
    score += 14;
  } else if (dominantLang && candLang === dominantLang) {
    score += 8;
  }

  // Duration & audio quality bonus
  const duration = Number(candidate.duration) || 0;
  if (duration >= 90 && duration <= 420) score += 8;
  else if (duration > 0 && duration < 30) score -= 12;

  if (candidate.audioQuality?.lossless) score += 10;
  else if ((candidate.audioQuality?.bitrate || 0) >= 320) score += 7;

  if (candidate.image && !String(candidate.image).startsWith("data:image/svg+xml")) {
    score += 4;
  }

  // Personalization & freshness penalties
  if (favoriteArtists.has(candArtist)) score += 10;
  if (recentPlayIds.has(candidate.id)) score -= 20;
  if (skippedTrackIds.has(candidate.id)) score -= 45;
  if (skippedArtists.has(candArtist)) score -= 18;

  // Source diversity tie-breaker (mild boost if different source to surface multi-source richness)
  if (candidate.source && seedSong.source && candidate.source !== seedSong.source) {
    score += 2;
  }

  return Math.round(score * 10) / 10;
};

export const buildMeldUpNextQueue = (seedSong, explicitQueue = [], state = {}) => {
  if (!seedSong) return [];
  const resolvedSeed = applyPinnedVersion(seedSong);
  const seedKey = getTrackDedupeKey(resolvedSeed);

  const explicitList = Array.isArray(explicitQueue) ? explicitQueue : [];
  const explicitStartIdx = explicitList.findIndex((item) => item?.id === seedSong.id || item?.id === resolvedSeed.id);
  const orderedExplicit = explicitStartIdx >= 0
    ? [...explicitList.slice(explicitStartIdx + 1), ...explicitList.slice(0, explicitStartIdx)]
    : explicitList;

  const explicitQueueIds = new Set();
  const explicitOrderIndex = new Map();
  orderedExplicit.forEach((track, idx) => {
    if (track?.id && track.id !== resolvedSeed.id && track.id !== seedSong.id) {
      explicitQueueIds.add(track.id);
      explicitOrderIndex.set(track.id, idx);
    }
  });

  // Gather candidate pool from explicit queue + catalog pool + trending/latest/explore
  const localPool = queryCatalogPool({
    language: state.activeLanguage || "all",
    limit: 120,
  }).tracks;
  const globalPool = localPool.length < 40
    ? queryCatalogPool({ language: "all", limit: 120 }).tracks
    : [];

  const rawCandidates = [
    ...orderedExplicit,
    ...localPool,
    ...globalPool,
    ...(state.trendingSongs || []),
    ...(state.latestReleases || []),
    ...(state.newReleases || []),
    ...(state.madeForYouSongs || []),
    ...(state.becauseYouListenedSongs || []),
    ...(state.queue || []),
  ];

  const dedupedById = new Map();
  const seenKeys = new Set(seedKey ? [seedKey] : []);

  for (const raw of rawCandidates) {
    if (!raw?.id || !raw?.url) continue;
    const pinned = applyPinnedVersion(raw);
    if (pinned.id === resolvedSeed.id || raw.id === seedSong.id) continue;
    const key = getTrackDedupeKey(pinned);
    if (key && seenKeys.has(key) && !explicitQueueIds.has(raw.id)) continue;
    if (!dedupedById.has(pinned.id)) {
      dedupedById.set(pinned.id, pinned);
      if (key) seenKeys.add(key);
    }
  }

  const context = {
    explicitQueueIds,
    explicitOrderIndex,
    recentPlayIds: new Set((state.recentPlayIds || []).slice(0, 8)),
    skippedTrackIds: new Set((state.skippedTracks || []).map((t) => t.id)),
    skippedArtists: new Set((state.skippedTracks || []).map((t) => normalizePoolText(t.artist)).filter(Boolean)),
    favoriteArtists: new Set((state.favoriteSongs || []).map((t) => normalizePoolText(t.artist)).filter(Boolean)),
    tasteProfile: state.tasteProfile || {},
  };

  const scored = [...dedupedById.values()]
    .map((track) => ({
      track,
      meldScore: scoreMeldCandidate(track, resolvedSeed, context),
    }))
    .filter((entry) => Number.isFinite(entry.meldScore))
    .sort((left, right) => right.meldScore - left.meldScore)
    .slice(0, 39)
    .map((entry) => ({
      ...entry.track,
      meldScore: entry.meldScore,
    }));

  return [resolvedSeed, ...scored];
};

const scoreStreamMatch = (candidate, referenceSong) => {
  const titleSim = computeTokenOverlap(candidate.title, referenceSong.title);
  const artistSim = computeTokenOverlap(candidate.artist, referenceSong.artist);
  let score = titleSim * 60 + artistSim * 35;

  const refDur = Number(referenceSong.duration) || 0;
  const candDur = Number(candidate.duration) || 0;
  if (refDur > 0 && candDur > 0) {
    const diff = Math.abs(refDur - candDur);
    if (diff <= 5) score += 20;
    else if (diff <= 15) score += 12;
    else if (diff <= 40) score += 4;
    else score -= 8;
  }

  if (candidate.audioQuality?.lossless) score += 10;
  else if ((candidate.audioQuality?.bitrate || 0) >= 320) score += 6;
  return Math.round(score);
};

export const formatStreamQualityLabel = (song) => {
  const q = song?.audioQuality;
  if (q?.lossless) return `Lossless${q.format ? ` · ${q.format}` : ""}`;
  if (q?.bitrate) return `${q.bitrate}kbps${q.bitrate >= 320 ? " HQ" : ""} · ${q.format || "MP3"}`;
  if (q?.format) return q.format;
  if (song?.source === "Audius" || song?.source === "Jamendo") return "320kbps · MP3";
  return "MP3 Stream";
};

export const findAlternativeStreams = async (song) => {
  if (!song) return [];
  await initMeldPins();

  const pinnedRecord = getPinnedTrackVersion(song);
  const pinnedId = pinnedRecord?.alternative?.id || "";

  // 1. Gather instant local matches from catalog pool across Audius, Jamendo, Internet Archive
  const localPoolMatches = queryCatalogPool({
    query: song.title || "",
    limit: 30,
  }).tracks;

  // 2. Fetch live alternatives across Audius, Jamendo, and Internet Archive
  let liveMatches = [];
  try {
    const { searchStreamAlternatives } = await import("../api.js");
    liveMatches = await searchStreamAlternatives(song, 8);
  } catch (error) {
    console.warn("Could not search live stream alternatives:", error);
  }

  const combined = [song, ...liveMatches, ...localPoolMatches];
  const byKey = new Map();

  for (const item of combined) {
    if (!item?.url) continue;
    const dedupeKey = item.id || item.url;
    if (!byKey.has(dedupeKey)) {
      const sourceName = item.source || (
        String(item.id || "").startsWith("aud-")
          ? "Audius"
          : String(item.id || "").startsWith("jam-")
            ? "Jamendo"
            : String(item.id || "").startsWith("ia-")
              ? "Internet Archive"
              : "Open Audio"
      );
      byKey.set(dedupeKey, {
        ...item,
        source: sourceName,
        matchScore: item.id === song.id ? 120 : scoreStreamMatch(item, song),
        isCurrent: item.id === song.id || item.url === song.url,
        isPinned: Boolean(pinnedId && item.id === pinnedId) || Boolean(item.meldPinned && item.id === song.id),
      });
    }
  }

  const targetSources = new Set(["Audius", "Jamendo", "Internet Archive"]);
  const filtered = [...byKey.values()]
    .filter((entry) => entry.isCurrent || targetSources.has(entry.source))
    .sort((left, right) => (
      Number(right.isCurrent) - Number(left.isCurrent)
      || Number(right.isPinned) - Number(left.isPinned)
      || right.matchScore - left.matchScore
    ));

  return filtered.slice(0, 24);
};

const SMART_MIX_LIMIT = 25;
const REDISCOVER_RECENT_WINDOW_MS = 30 * 60 * 1000;

const isValidSmartMixArtwork = (image) => Boolean(
  image && !String(image).startsWith("data:image/svg+xml"),
);

const pickSmartMixArtwork = (tracks = []) => {
  const match = tracks.find((track) => isValidSmartMixArtwork(track?.image));
  return match?.image || "";
};

const toPositiveTimestamp = (value) => {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
};

const toNonNegativeCount = (value) => {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return 0;
  const num = Number(value);
  return Number.isFinite(num) ? Math.max(0, num) : 0;
};

const hashSeededValue = (text, seed = 0) => {
  const input = `${seed}::${String(text || "")}`;
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 4294967296;
};

const mergeMixTrackMetadata = (existingTrack, incomingTrack) => {
  const existingHasArt = isValidSmartMixArtwork(existingTrack?.image);
  const incomingHasArt = isValidSmartMixArtwork(incomingTrack?.image);
  const preferIncoming = incomingHasArt && !existingHasArt;
  const base = preferIncoming ? incomingTrack : existingTrack;
  const secondary = preferIncoming ? existingTrack : incomingTrack;
  return {
    ...secondary,
    ...base,
    id: existingTrack.id,
    image: existingHasArt
      ? existingTrack.image
      : (incomingHasArt ? incomingTrack.image : (base.image || secondary.image || "")),
    releaseDate: base.releaseDate || secondary.releaseDate || "",
  };
};

/**
 * Compute zero-network Smart Mixes locally from IndexedDB catalog pool,
 * favorites, listening history, and offline cache membership.
 */
export const generateSmartMixes = ({
  catalogTracks = [],
  latestTracks = [],
  favoriteSongs = [],
  history = [],
  offlineTrackIds = new Set(),
  shuffleSeed = 0,
} = {}) => {
  const now = Date.now();
  const offlineSet = offlineTrackIds instanceof Set
    ? offlineTrackIds
    : new Set(Array.isArray(offlineTrackIds) ? offlineTrackIds : []);
  const latestIds = new Set(
    (Array.isArray(latestTracks) ? latestTracks : []).map((track) => track?.id).filter(Boolean),
  );
  const recentCutoffMs = Date.parse("2025-01-01T00:00:00Z");

  const entriesByKey = new Map();
  const keyById = new Map();

  const ingestTrack = (raw, { isFavorite = false, historyIdx = -1, isLatestFeed = false } = {}) => {
    if (!raw?.id || !raw?.url) return;
    if (raw.playability === "external" || raw.playability === "unavailable") return;
    const dedupeKey = getTrackDedupeKey(raw) || `id:${raw.id}`;
    const resolvedKey = keyById.get(raw.id) || (entriesByKey.has(dedupeKey) ? dedupeKey : dedupeKey);

    const rawPlayCount = toNonNegativeCount(raw.playCount);
    const rawLastPlayedAt = toPositiveTimestamp(raw.lastPlayedAt);
    const rawHistoryPlayedAt = toPositiveTimestamp(raw.playedAt);
    const rawAddedAt = toPositiveTimestamp(raw.addedAt) ?? toPositiveTimestamp(raw.updatedAt);
    const rawReleaseMs = Date.parse(raw.releaseDate || "") || 0;

    const existing = entriesByKey.get(resolvedKey);
    if (existing) {
      existing.track = mergeMixTrackMetadata(existing.track, raw);
      existing.playCount = Math.max(existing.playCount, rawPlayCount);
      existing.lastPlayedAt = Math.max(existing.lastPlayedAt || 0, rawLastPlayedAt || 0) || null;
      existing.historyPlayedAt = Math.max(existing.historyPlayedAt || 0, rawHistoryPlayedAt || 0) || null;
      existing.releaseDateMs = Math.max(existing.releaseDateMs || 0, rawReleaseMs);
      existing.isLatest = existing.isLatest || isLatestFeed || latestIds.has(raw.id);
      if (rawAddedAt !== null) {
        existing.addedAt = existing.addedAt !== null ? Math.min(existing.addedAt, rawAddedAt) : rawAddedAt;
      }
      existing.isFavorite = existing.isFavorite || isFavorite;
      if (historyIdx >= 0) {
        existing.inHistory = true;
        existing.minHistoryIdx = existing.minHistoryIdx >= 0
          ? Math.min(existing.minHistoryIdx, historyIdx)
          : historyIdx;
      }
      existing.isOffline = existing.isOffline || offlineSet.has(raw.id);
      keyById.set(raw.id, resolvedKey);
      return;
    }

    const entry = {
      key: resolvedKey,
      track: { ...raw },
      playCount: rawPlayCount,
      lastPlayedAt: rawLastPlayedAt,
      historyPlayedAt: rawHistoryPlayedAt,
      releaseDateMs: rawReleaseMs,
      isLatest: Boolean(isLatestFeed || latestIds.has(raw.id)),
      addedAt: rawAddedAt ?? now,
      isFavorite,
      inHistory: historyIdx >= 0,
      minHistoryIdx: historyIdx,
      isOffline: offlineSet.has(raw.id),
      effectiveLastPlayedAt: null,
    };
    entriesByKey.set(resolvedKey, entry);
    keyById.set(raw.id, resolvedKey);
  };

  if (Array.isArray(latestTracks)) {
    for (const track of latestTracks) ingestTrack(track, { isLatestFeed: true });
  }
  if (Array.isArray(catalogTracks)) {
    for (const track of catalogTracks) ingestTrack(track);
  }
  if (Array.isArray(favoriteSongs)) {
    for (const track of favoriteSongs) ingestTrack(track, { isFavorite: true });
  }
  if (Array.isArray(history)) {
    for (let index = 0; index < history.length; index += 1) {
      ingestTrack(history[index], { historyIdx: index });
    }
  }

  const allEntries = [];
  for (const entry of entriesByKey.values()) {
    entry.track = {
      ...entry.track,
      playCount: entry.playCount,
      lastPlayedAt: entry.lastPlayedAt,
      addedAt: entry.addedAt,
    };
    entry.effectiveLastPlayedAt = entry.lastPlayedAt ?? entry.historyPlayedAt ?? null;
    allEntries.push(entry);
  }

  // 1. On Repeat: songs with playCount > 0 ranked by playCount desc, then lastPlayedAt desc
  const onRepeatTracks = allEntries
    .filter((entry) => entry.playCount > 0)
    .sort((left, right) => (
      (right.playCount - left.playCount)
      || ((right.lastPlayedAt || 0) - (left.lastPlayedAt || 0))
      || ((Number(right.track.updatedAt) || 0) - (Number(left.track.updatedAt) || 0))
    ))
    .slice(0, SMART_MIX_LIMIT)
    .map((entry) => entry.track);

  // 2. Rediscover: liked or previously played tracks not played very recently
  const eligibleRediscover = allEntries.filter(
    (entry) => entry.isFavorite || entry.playCount > 0 || entry.inHistory,
  );
  const recentPlayedSorted = eligibleRediscover
    .filter((entry) => entry.effectiveLastPlayedAt !== null || entry.inHistory)
    .sort((left, right) => {
      const tsDiff = (right.effectiveLastPlayedAt || 0) - (left.effectiveLastPlayedAt || 0);
      if (tsDiff !== 0) return tsDiff;
      const leftHist = left.minHistoryIdx >= 0 ? left.minHistoryIdx : Infinity;
      const rightHist = right.minHistoryIdx >= 0 ? right.minHistoryIdx : Infinity;
      return leftHist - rightHist;
    });

  const mostRecentKey = recentPlayedSorted[0]?.key || null;
  const top3RecentKeys = new Set(recentPlayedSorted.slice(0, 3).map((entry) => entry.key));

  let rediscoverCandidates = eligibleRediscover.filter((entry) => (
    !top3RecentKeys.has(entry.key)
    && (entry.effectiveLastPlayedAt === null || (now - entry.effectiveLastPlayedAt) > REDISCOVER_RECENT_WINDOW_MS)
  ));
  if (!rediscoverCandidates.length) {
    rediscoverCandidates = eligibleRediscover.filter((entry) => !top3RecentKeys.has(entry.key));
  }
  if (!rediscoverCandidates.length && eligibleRediscover.length > 1) {
    rediscoverCandidates = eligibleRediscover.filter((entry) => entry.key !== mostRecentKey);
  }

  const rediscoverTracks = rediscoverCandidates
    .sort((left, right) => (
      (Number(right.isFavorite) - Number(left.isFavorite))
      || ((left.effectiveLastPlayedAt || 0) - (right.effectiveLastPlayedAt || 0))
      || ((left.addedAt || 0) - (right.addedAt || 0))
    ))
    .slice(0, SMART_MIX_LIMIT)
    .map((entry) => entry.track);

  // 0. Latest Hot Mix: newest 2025/2026 releases & chart drops ready for instant playback
  const latestMixCandidates = allEntries
    .filter((entry) => entry.isLatest || entry.releaseDateMs >= recentCutoffMs)
    .map((entry) => ({
      entry,
      isRecent: entry.releaseDateMs >= recentCutoffMs ? 1 : 0,
      latestBonus: entry.isLatest ? 1 : 0,
      hasArt: isValidSmartMixArtwork(entry.track.image) ? 1 : 0,
      seedRank: hashSeededValue(entry.track.id, shuffleSeed),
    }))
    .sort((left, right) => (
      (right.isRecent - left.isRecent)
      || (right.latestBonus - left.latestBonus)
      || ((right.entry.releaseDateMs || 0) - (left.entry.releaseDateMs || 0))
      || (right.hasArt - left.hasArt)
      || (left.seedRank - right.seedRank)
    ));
  const topLatestWindow = latestMixCandidates.slice(0, SMART_MIX_LIMIT * 2)
    .sort((left, right) => (
      shuffleSeed
        ? (right.isRecent - left.isRecent) || (left.seedRank - right.seedRank)
        : 0
    ))
    .slice(0, SMART_MIX_LIMIT)
    .map((item) => item.entry.track);

  // 3. Unheard Gems: 0-play tracks excluding recent history, preferring latest releases, cached & artwork
  const unheardTracks = allEntries
    .filter((entry) => entry.playCount === 0 && !entry.inHistory)
    .map((entry) => ({
      entry,
      priority: (entry.isLatest ? 3 : 0)
        + (entry.releaseDateMs >= recentCutoffMs ? 3 : 0)
        + (entry.isOffline ? 2 : 0)
        + (isValidSmartMixArtwork(entry.track.image) ? 1 : 0),
      seedRank: hashSeededValue(entry.track.id, shuffleSeed),
    }))
    .sort((left, right) => (
      (right.priority - left.priority)
      || ((right.entry.releaseDateMs || 0) - (left.entry.releaseDateMs || 0))
      || (left.seedRank - right.seedRank)
    ))
    .slice(0, SMART_MIX_LIMIT)
    .map((item) => item.entry.track);

  return [
    {
      id: "latest-mix",
      title: "Latest Hot Mix",
      subtitle: "Fresh 2025–2026 chart drops",
      description: "Non-stop mix built from current releases and India / Global Top Charts.",
      badge: "Latest Hits",
      tracks: topLatestWindow,
      count: topLatestWindow.length,
      artwork: pickSmartMixArtwork(topLatestWindow),
      emptyMessage: "Syncing latest chart releases...",
    },
    {
      id: "on-repeat",
      title: "On Repeat",
      subtitle: "Your most-played tracks",
      description: "Ranked by your listening frequency and recent replays — generated 100% locally.",
      badge: "Most Played",
      tracks: onRepeatTracks,
      count: onRepeatTracks.length,
      artwork: pickSmartMixArtwork(onRepeatTracks),
      emptyMessage: "Play a few tracks to unlock your On Repeat mix.",
    },
    {
      id: "rediscover",
      title: "Rediscover",
      subtitle: "Liked & forgotten favorites",
      description: "Favorites and past plays you haven't spun recently.",
      badge: "Throwback",
      tracks: rediscoverTracks,
      count: rediscoverTracks.length,
      artwork: pickSmartMixArtwork(rediscoverTracks),
      emptyMessage: "Like tracks or build listening history to unlock Rediscover.",
    },
    {
      id: "unheard-gems",
      title: "Unheard Gems",
      subtitle: "Fresh picks from your pool",
      description: "Zero-play tracks waiting in your offline & cached catalog.",
      badge: "0 Plays",
      tracks: unheardTracks,
      count: unheardTracks.length,
      artwork: pickSmartMixArtwork(unheardTracks),
      emptyMessage: "Browse or explore genres to discover Unheard Gems.",
    },
  ];
};
