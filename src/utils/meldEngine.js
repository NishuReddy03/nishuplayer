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
