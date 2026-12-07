import { dedupeTracks, normalizePoolText, queryCatalogPool } from "./catalogPool.js";
import { scoreMeldCandidate } from "./meldEngine.js";
import { getTimeOfDayMood } from "../taste.js";

export const AI_PROXY_STORAGE_KEY = "nishu_ai_proxy_url";
const AI_REQUEST_TIMEOUT_MS = 8000;
const AI_MIN_COOLDOWN_MS = 600;
const AI_BURST_WINDOW_MS = 10000;
const AI_MAX_BURST_REQUESTS = 8;

export const SUGGESTED_PROMPTS = [
  "Discover New Songs",
  "Create a Playlist",
  "Find Similar Music",
  "Play Something for My Mood",
  "Explore Latest Movie Songs",
];

export const ASSISTANT_ACTIONS = Object.freeze({
  PLAY: "PLAY",
  PAUSE: "PAUSE",
  RESUME: "RESUME",
  SKIP: "SKIP",
  PREVIOUS: "PREVIOUS",
  SET_VOLUME: "SET_VOLUME",
  TOGGLE_SHUFFLE: "TOGGLE_SHUFFLE",
  TOGGLE_REPEAT: "TOGGLE_REPEAT",
  ADD_TO_QUEUE: "ADD_TO_QUEUE",
  CLEAR_QUEUE: "CLEAR_QUEUE",
  PLAY_ARTIST: "PLAY_ARTIST",
  PLAY_ALBUM: "PLAY_ALBUM",
  SET_TEMPO_PRESET: "SET_TEMPO_PRESET",
  TOGGLE_EQ: "TOGGLE_EQ",
  SEARCH_NEW_RELEASES: "SEARCH_NEW_RELEASES",
  GENERATE_PLAYLIST: "GENERATE_PLAYLIST",
  SAVE_PLAYLIST: "SAVE_PLAYLIST",
});

const VALID_TEMPO_PRESETS = new Set(["original", "slowed", "lofi", "nightcore"]);
const EQ_PRESET_ALIASES = new Map([
  ["flat", "Flat"],
  ["extreme bass", "Extreme Bass"],
  ["bass boost", "Extreme Bass"],
  ["bass", "Extreme Bass"],
  ["club", "Club / EDM"],
  ["edm", "Club / EDM"],
  ["club / edm", "Club / EDM"],
  ["vocal", "Vocal Clarity"],
  ["vocal clarity", "Vocal Clarity"],
  ["vocals", "Vocal Clarity"],
  ["studio", "Studio Hi-Fi"],
  ["hi-fi", "Studio Hi-Fi"],
  ["hifi", "Studio Hi-Fi"],
  ["studio hi-fi", "Studio Hi-Fi"],
]);

const KNOWN_LANGUAGES = ["telugu", "hindi", "tamil", "punjabi", "english"];

const MOOD_KEYWORDS = {
  energetic: ["energetic", "energy", "upbeat", "hype", "pump", "fast", "party", "dance", "edm", "electronic", "bass", "club"],
  workout: ["workout", "gym", "running", "cardio", "fitness", "hiit", "training", "beast", "power"],
  chill: ["chill", "relax", "relaxing", "calm", "soft", "peaceful", "soothing", "unwind", "mellow", "ambient", "sleep"],
  study: ["study", "focus", "concentration", "reading", "coding", "work", "instrumental", "lofi", "lo-fi", "piano"],
  melody: ["melody", "melodic", "romantic", "love", "heart", "soulful", "acoustic", "duet", "feel good"],
  drive: ["drive", "road trip", "highway", "night drive", "late night", "night", "cruising", "synthwave"],
  sad: ["sad", "heartbreak", "lonely", "melancholy", "emotional", "rain"],
  indie: ["indie", "underrated", "independent", "underground", "alternative", "folk", "singer songwriter"],
  movie: ["movie", "soundtrack", "ost", "film", "cinema", "tollywood", "bollywood", "kollywood", "bgm", "score"],
  classic: ["classic", "oldies", "90s", "80s", "retro", "vintage", "evergreen", "golden"],
  latest: ["latest", "new", "fresh", "recent", "2025", "2026", "trending", "now"],
};

let lastProxyCallAt = 0;
const recentProxyTimestamps = [];

const isValidHttpUrl = (value) => {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
};

export const isValidTrackUrl = (url) => {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("blob:")) return true;
  if (/^data:audio\//i.test(trimmed)) return true;
  return isValidHttpUrl(trimmed);
};

const isValidTrack = (track) => {
  if (!track || typeof track !== "object" || Array.isArray(track)) return false;
  const hasId = typeof track.id === "string"
    ? track.id.trim().length > 0
    : typeof track.id === "number" && Number.isFinite(track.id);
  return hasId && isValidTrackUrl(track.url);
};

const sanitizeTrackList = (tracks) => {
  if (!Array.isArray(tracks)) return [];
  const valid = tracks.filter(isValidTrack);
  return dedupeTracks(valid);
};

export const getAiProxyUrl = () => {
  try {
    const stored = typeof localStorage !== "undefined" ? localStorage.getItem(AI_PROXY_STORAGE_KEY) : "";
    if (stored && isValidHttpUrl(stored)) return stored.trim();
  } catch {
    // Ignore storage access errors in restricted contexts.
  }
  const envUrl = typeof import.meta !== "undefined" ? import.meta.env?.VITE_AI_PROXY_URL : "";
  return isValidHttpUrl(envUrl) ? envUrl.trim() : "";
};

export const setAiProxyUrl = (url) => {
  const trimmed = String(url || "").trim();
  try {
    if (!trimmed) {
      localStorage.removeItem(AI_PROXY_STORAGE_KEY);
      return "";
    }
    if (!isValidHttpUrl(trimmed)) return "";
    localStorage.setItem(AI_PROXY_STORAGE_KEY, trimmed);
    return trimmed;
  } catch {
    return "";
  }
};

export const isAssistantOffline = () => (
  typeof navigator !== "undefined" && navigator.onLine === false
);

const inferTempoPresetFromState = (storeState = {}) => {
  if (storeState.tempoPreset && VALID_TEMPO_PRESETS.has(String(storeState.tempoPreset).toLowerCase())) {
    return String(storeState.tempoPreset).toLowerCase();
  }
  const rate = Number(storeState.playbackRate);
  if (Number.isFinite(rate)) {
    if (rate <= 0.9) return "slowed";
    if (rate >= 1.15) return "nightcore";
  }
  return "original";
};

/**
 * Privacy-conscious context builder: shares only current playback metadata,
 * active settings, offline count, and Smart Mix titles — never full history.
 */
export const buildAssistantContext = (storeState = {}, smartMixes = []) => {
  const song = storeState?.currentSong;
  const currentSong = song && typeof song === "object"
    ? {
      title: String(song.title || "").slice(0, 140),
      artist: String(song.artist || "").slice(0, 120),
      album: String(song.album || "").slice(0, 120),
      tags: Array.isArray(song.tags)
        ? song.tags.map((t) => String(t)).filter(Boolean).slice(0, 8)
        : (song.tags ? [String(song.tags)] : []),
      language: String(song.language || "global"),
    }
    : null;

  const queueLength = Array.isArray(storeState?.queue)
    ? storeState.queue.length
    : Math.max(0, Number(storeState?.queueLength) || 0);

  const offlineCount = Number.isFinite(Number(storeState?.offlineCount))
    ? Math.max(0, Number(storeState.offlineCount))
    : Array.isArray(storeState?.offlineTracks)
      ? storeState.offlineTracks.length
      : Array.isArray(storeState?.offlineSongs)
        ? storeState.offlineSongs.length
        : 0;

  const smartMixTitles = (Array.isArray(smartMixes) ? smartMixes : [])
    .map((mix) => String(mix?.title || mix?.name || "").trim())
    .filter(Boolean)
    .slice(0, 12);

  return {
    currentSong,
    isPlaying: Boolean(storeState?.isPlaying),
    queueLength,
    activeLanguage: String(storeState?.activeLanguage || "all"),
    tempoPreset: inferTempoPresetFromState(storeState),
    offlineCount,
    smartMixTitles,
  };
};

/**
 * Strictly validates assistant actions, clamps numbers, verifies track URLs,
 * and rejects any unknown or malformed action payload.
 */
export const validateAssistantAction = (action) => {
  if (!action || typeof action !== "object" || Array.isArray(action)) return null;
  const type = typeof action.type === "string" ? action.type.trim().toUpperCase() : "";
  if (!Object.prototype.hasOwnProperty.call(ASSISTANT_ACTIONS, type)) return null;

  switch (type) {
    case ASSISTANT_ACTIONS.PAUSE:
    case ASSISTANT_ACTIONS.RESUME:
    case ASSISTANT_ACTIONS.SKIP:
    case ASSISTANT_ACTIONS.PREVIOUS:
      return { type };

    case ASSISTANT_ACTIONS.PLAY: {
      const result = { type };
      if (action.track !== undefined) {
        if (!isValidTrack(action.track)) return null;
        result.track = action.track;
      }
      if (action.tracks !== undefined) {
        const tracks = sanitizeTrackList(action.tracks);
        if (!tracks.length) return null;
        result.tracks = tracks;
      }
      return result;
    }

    case ASSISTANT_ACTIONS.SET_VOLUME: {
      const numeric = Number(action.volume);
      if (!Number.isFinite(numeric)) return null;
      return {
        type,
        volume: Math.round(Math.max(0, Math.min(1, numeric)) * 1000) / 1000,
      };
    }

    case ASSISTANT_ACTIONS.TOGGLE_SHUFFLE:
    case ASSISTANT_ACTIONS.TOGGLE_REPEAT: {
      if (action.enabled !== undefined && typeof action.enabled !== "boolean") return null;
      return typeof action.enabled === "boolean" ? { type, enabled: action.enabled } : { type };
    }

    case ASSISTANT_ACTIONS.ADD_TO_QUEUE: {
      const tracks = sanitizeTrackList(action.tracks);
      if (!tracks.length) return null;
      return { type, tracks };
    }

    case ASSISTANT_ACTIONS.CLEAR_QUEUE: {
      if (action.requiresConfirmation !== undefined && typeof action.requiresConfirmation !== "boolean") {
        return null;
      }
      return {
        type,
        requiresConfirmation: Boolean(action.requiresConfirmation),
      };
    }

    case ASSISTANT_ACTIONS.PLAY_ARTIST: {
      const artistName = typeof action.artistName === "string" ? action.artistName.trim() : "";
      const tracks = sanitizeTrackList(action.tracks);
      if (!artistName || !tracks.length) return null;
      return { type, artistName: artistName.slice(0, 120), tracks };
    }

    case ASSISTANT_ACTIONS.PLAY_ALBUM: {
      const albumTitle = typeof action.albumTitle === "string" ? action.albumTitle.trim() : "";
      const tracks = sanitizeTrackList(action.tracks);
      if (!albumTitle || !tracks.length) return null;
      return { type, albumTitle: albumTitle.slice(0, 140), tracks };
    }

    case ASSISTANT_ACTIONS.SET_TEMPO_PRESET: {
      const preset = typeof action.preset === "string" ? action.preset.trim().toLowerCase() : "";
      if (!VALID_TEMPO_PRESETS.has(preset)) return null;
      return { type, preset };
    }

    case ASSISTANT_ACTIONS.TOGGLE_EQ: {
      if (typeof action.enabled !== "boolean") return null;
      const result = { type, enabled: action.enabled };
      if (action.preset !== undefined) {
        if (typeof action.preset !== "string" || !action.preset.trim()) return null;
        const normalized = EQ_PRESET_ALIASES.get(action.preset.trim().toLowerCase());
        result.preset = normalized || action.preset.trim().slice(0, 60);
      }
      return result;
    }

    case ASSISTANT_ACTIONS.SEARCH_NEW_RELEASES: {
      if (action.tracks !== undefined && !Array.isArray(action.tracks)) return null;
      const tracks = sanitizeTrackList(action.tracks || []);
      const result = { type, tracks };
      if (typeof action.language === "string" && action.language.trim()) {
        result.language = action.language.trim().toLowerCase().slice(0, 40);
      }
      if (typeof action.query === "string" && action.query.trim()) {
        result.query = action.query.trim().slice(0, 120);
      }
      return result;
    }

    case ASSISTANT_ACTIONS.GENERATE_PLAYLIST: {
      const title = typeof action.title === "string" ? action.title.trim() : "";
      const tracks = sanitizeTrackList(action.tracks);
      if (!title || !tracks.length) return null;
      const description = typeof action.description === "string" ? action.description.trim().slice(0, 280) : "";
      const criteria = action.criteria && typeof action.criteria === "object" && !Array.isArray(action.criteria)
        ? action.criteria
        : {};
      return {
        type,
        title: title.slice(0, 120),
        description,
        tracks,
        criteria,
      };
    }

    case ASSISTANT_ACTIONS.SAVE_PLAYLIST: {
      const title = typeof action.title === "string" ? action.title.trim() : "";
      const tracks = sanitizeTrackList(action.tracks);
      if (!title || !tracks.length) return null;
      return {
        type,
        title: title.slice(0, 120),
        tracks,
      };
    }

    default:
      return null;
  }
};

const createTimeoutController = (timeoutMs, externalSignal) => {
  const controller = new AbortController();
  let timer = null;
  const onExternalAbort = () => controller.abort(externalSignal?.reason);

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
      return { signal: controller.signal, cleanup: () => {} };
    }
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  let timeoutSignal = null;
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    timeoutSignal = AbortSignal.timeout(timeoutMs);
    timeoutSignal.addEventListener("abort", () => controller.abort(timeoutSignal.reason), { once: true });
  } else {
    timer = setTimeout(() => controller.abort(new Error("AI request timed out")), timeoutMs);
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener("abort", onExternalAbort);
    },
  };
};

const checkProxyRateLimit = () => {
  const now = Date.now();
  if (now - lastProxyCallAt < AI_MIN_COOLDOWN_MS) {
    return { allowed: false, reason: "Please wait a moment before sending another request." };
  }
  while (recentProxyTimestamps.length && now - recentProxyTimestamps[0] > AI_BURST_WINDOW_MS) {
    recentProxyTimestamps.shift();
  }
  if (recentProxyTimestamps.length >= AI_MAX_BURST_REQUESTS) {
    return { allowed: false, reason: "Rate limit reached. Using local catalog assistant." };
  }
  lastProxyCallAt = now;
  recentProxyTimestamps.push(now);
  return { allowed: true };
};

const callAiProxy = async ({ proxyUrl, message, conversationHistory = [], context, signal }) => {
  const rate = checkProxyRateLimit();
  if (!rate.allowed) {
    return { ok: false, rateLimited: true, error: rate.reason };
  }

  const sanitizedHistory = (Array.isArray(conversationHistory) ? conversationHistory : [])
    .slice(-8)
    .map((entry) => ({
      role: entry?.role === "assistant" ? "assistant" : "user",
      content: String(entry?.content || "").slice(0, 600),
    }))
    .filter((entry) => entry.content);

  const { signal: combinedSignal, cleanup } = createTimeoutController(AI_REQUEST_TIMEOUT_MS, signal);
  try {
    const response = await fetch(proxyUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: String(message || "").slice(0, 1000),
        history: sanitizedHistory,
        context,
      }),
      signal: combinedSignal,
    });

    if (!response.ok) {
      return { ok: false, error: `Proxy responded with ${response.status}` };
    }
    const payload = await response.json();
    if (!payload || typeof payload !== "object") {
      return { ok: false, error: "Invalid proxy response" };
    }
    return { ok: true, data: payload };
  } catch (error) {
    return { ok: false, error: error?.message || "AI proxy unavailable", aborted: error?.name === "AbortError" };
  } finally {
    cleanup();
  }
};

const loadApiModule = async () => {
  try {
    return await import("../api.js");
  } catch {
    return null;
  }
};

const pickPlaylistArtwork = (tracks = []) => {
  for (const track of tracks) {
    if (track?.image && !String(track.image).startsWith("data:image/svg+xml")) {
      return track.image;
    }
  }
  return tracks[0]?.image || "";
};

const createPlaylistObject = ({ title, description, tracks, criteria = {} }) => {
  const cleanTracks = sanitizeTrackList(tracks);
  return {
    id: `ai-pl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title: String(title || "AI Mix").trim().slice(0, 120),
    description: String(description || "").trim().slice(0, 280),
    tracks: cleanTracks,
    artwork: pickPlaylistArtwork(cleanTracks),
    criteria,
  };
};

const gatherLocalCandidates = ({ appState = {}, smartMixes = [], discoveryState = {}, offlineTracks = [] }) => {
  const mixTracks = (Array.isArray(smartMixes) ? smartMixes : []).flatMap((mix) => mix?.tracks || []);
  const discoveryTracks = [
    ...(Array.isArray(discoveryState?.tracks) ? discoveryState.tracks : []),
    ...(Array.isArray(discoveryState?.trendingSongs) ? discoveryState.trendingSongs : []),
    ...(Array.isArray(discoveryState?.newReleases) ? discoveryState.newReleases : []),
    ...(Array.isArray(discoveryState?.latestReleases) ? discoveryState.latestReleases : []),
    ...(Array.isArray(discoveryState?.exploreTracks) ? discoveryState.exploreTracks : []),
    ...(Array.isArray(discoveryState?.chartsSongs) ? discoveryState.chartsSongs : []),
  ];
  const poolSnapshot = queryCatalogPool({ language: "all", limit: 400 }).tracks;

  return dedupeTracks([
    ...(Array.isArray(offlineTracks) ? offlineTracks : []),
    ...(Array.isArray(appState?.trendingSongs) ? appState.trendingSongs : []),
    ...(Array.isArray(appState?.latestReleases) ? appState.latestReleases : []),
    ...(Array.isArray(appState?.newReleases) ? appState.newReleases : []),
    ...(Array.isArray(appState?.chartsSongs) ? appState.chartsSongs : []),
    ...(Array.isArray(appState?.exploreTracks) ? appState.exploreTracks : []),
    ...(Array.isArray(appState?.madeForYouSongs) ? appState.madeForYouSongs : []),
    ...(Array.isArray(appState?.becauseYouListenedSongs) ? appState.becauseYouListenedSongs : []),
    ...(Array.isArray(appState?.freeMusicSongs) ? appState.freeMusicSongs : []),
    ...(Array.isArray(appState?.favoriteSongs) ? appState.favoriteSongs : []),
    ...(Array.isArray(appState?.catalogPoolTracks) ? appState.catalogPoolTracks : []),
    ...mixTracks,
    ...discoveryTracks,
    ...poolSnapshot,
  ].filter(isValidTrack));
};

const fetchOnlineCandidates = async ({ queries = [], language = "all", era = "all", includeLatest = false, signal }) => {
  if (isAssistantOffline() || signal?.aborted) return [];
  const api = await loadApiModule();
  if (!api) return [];

  const tasks = [];
  const cleanQueries = [...new Set(queries.map((q) => String(q || "").trim()).filter(Boolean))].slice(0, 3);
  const newReleasesFn = api.getMultiSourceNewReleases || api.getLatestReleases || api.getNewReleases;

  if (includeLatest && typeof newReleasesFn === "function") {
    const filter = language && language !== "all"
      ? language.charAt(0).toUpperCase() + language.slice(1)
      : "All";
    tasks.push(
      newReleasesFn({ filter, limit: 80, page: 0 }).then((res) => (Array.isArray(res) ? res : res?.tracks || [])),
    );
  }

  if (typeof api.searchDeepSongs === "function") {
    for (const q of cleanQueries) {
      tasks.push(
        api.searchDeepSongs({ query: q, era, page: 0, limit: 80 }).then((res) => res?.tracks || []),
      );
    }
  }

  if (!tasks.length) return [];

  let timeoutId;
  const timeoutPromise = new Promise((resolve) => {
    timeoutId = setTimeout(() => resolve([]), 6500);
  });

  try {
    const settled = await Promise.race([
      Promise.allSettled(tasks).then((results) => results.flatMap((r) => (r.status === "fulfilled" ? r.value : []))),
      timeoutPromise,
    ]);
    return sanitizeTrackList(settled);
  } catch {
    return [];
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
};

const extractRequestedCount = (normalizedMsg, defaultCount = 20) => {
  const match = normalizedMsg.match(/\b(\d{1,2})\s*(?:song|songs|track|tracks)\b/i)
    || normalizedMsg.match(/\btop\s*(\d{1,2})\b/i);
  if (match) {
    return Math.max(5, Math.min(50, Number.parseInt(match[1], 10)));
  }
  if (/\b(long|extended|road trip|marathon)\b/.test(normalizedMsg)) return 30;
  if (/\b(short|quick|mini|brief)\b/.test(normalizedMsg)) return 10;
  return defaultCount;
};

const extractLanguage = (normalizedMsg, fallbackLanguage = "all") => {
  for (const lang of KNOWN_LANGUAGES) {
    if (new RegExp(`\\b${lang}\\b`, "i").test(normalizedMsg)) return lang;
  }
  if (/\btollywood\b/i.test(normalizedMsg)) return "telugu";
  if (/\bbollywood\b/i.test(normalizedMsg)) return "hindi";
  if (/\bkollywood\b/i.test(normalizedMsg)) return "tamil";
  if (/\bbhangra\b/i.test(normalizedMsg)) return "punjabi";
  return fallbackLanguage || "all";
};

const extractMoodsAndTags = (normalizedMsg) => {
  const matchedCategories = [];
  const searchTerms = [];
  for (const [category, words] of Object.entries(MOOD_KEYWORDS)) {
    const hits = words.filter((w) => normalizedMsg.includes(w));
    if (hits.length) {
      matchedCategories.push(category);
      searchTerms.push(...hits);
    }
  }
  return {
    categories: matchedCategories,
    terms: [...new Set(searchTerms)],
  };
};

const extractArtistsFromBlendPrompt = (rawMessage) => {
  const mixMatch = rawMessage.match(/(?:mixture|mix|blend|mashup|combo)\s+(?:of\s+)?(.+?)(?:\s+playlist|\s+songs|\s+tracks|\s+music|$)/i);
  if (mixMatch) {
    const parts = mixMatch[1]
      .split(/\s*(?:,|&|\band\b|\+)\s*/i)
      .map((s) => s.replace(/\b(songs?|tracks?|music|playlist)\b/gi, "").trim())
      .filter((s) => s.length >= 2);
    if (parts.length >= 2) return parts.slice(0, 4);
  }
  return [];
};

const extractSingleArtistQuery = (rawMessage) => {
  const patterns = [
    /(?:best|top|greatest|popular|discover|play)\s+([a-z0-9 .'-]{2,45}?)\s+(?:songs?|tracks?|hits?|music)\b/i,
    /(?:songs?|tracks?|music)\s+(?:by|from|of)\s+([a-z0-9 .'-]{2,45})$/i,
    /^play\s+artist\s+([a-z0-9 .'-]{2,45})$/i,
  ];
  for (const pattern of patterns) {
    const match = rawMessage.match(pattern);
    if (match?.[1]) {
      const candidate = match[1].trim();
      const lower = candidate.toLowerCase();
      if (!["my", "the", "some", "good", "new", "latest", "similar", "relaxing", "workout", "study", "offline"].includes(lower)) {
        return candidate;
      }
    }
  }
  return "";
};

const scoreCandidateByCriteria = (track, criteria = {}, offlineIds = new Set(), skippedIds = new Set()) => {
  const text = normalizePoolText([
    track.title,
    track.artist,
    track.album,
    Array.isArray(track.tags) ? track.tags.join(" ") : track.tags,
    track.language,
    (track.eraTags || []).join(" "),
    track.releaseDate,
  ].filter(Boolean).join(" "));

  let score = 5;
  if (track.image && !String(track.image).startsWith("data:image/svg+xml")) score += 3;
  if (offlineIds.has(track.id)) score += criteria.preferOffline ? 25 : 2;
  if (skippedIds.has(track.id)) score -= 35;

  if (criteria.language && criteria.language !== "all") {
    const langNorm = normalizePoolText(track.language);
    if (langNorm === criteria.language || text.includes(criteria.language)) score += 22;
    else if (langNorm && langNorm !== "global") score -= 12;
  }

  if (criteria.era && criteria.era !== "all") {
    if (Array.isArray(track.eraTags) && track.eraTags.includes(criteria.era)) score += 16;
    if (criteria.era === "latest") {
      const yr = Number.parseInt(String(track.releaseDate || "").slice(0, 4), 10);
      if (yr >= 2025) score += 15;
    }
  }

  if (Array.isArray(criteria.artists) && criteria.artists.length) {
    const artistNorm = normalizePoolText(track.artist);
    for (const targetArtist of criteria.artists) {
      const targetNorm = normalizePoolText(targetArtist);
      if (targetNorm && (artistNorm.includes(targetNorm) || text.includes(targetNorm))) {
        score += 45;
      }
    }
  }

  if (Array.isArray(criteria.keywords) && criteria.keywords.length) {
    for (const kw of criteria.keywords) {
      const kwNorm = normalizePoolText(kw);
      if (kwNorm && text.includes(kwNorm)) score += 14;
    }
  }

  if (Array.isArray(criteria.boostTerms) && criteria.boostTerms.length) {
    for (const term of criteria.boostTerms) {
      const termNorm = normalizePoolText(term);
      if (termNorm && text.includes(termNorm)) score += 10;
    }
  }

  return score;
};

const interleaveByArtists = (tracks, artists = [], limit = 20) => {
  if (!artists.length) return tracks.slice(0, limit);
  const buckets = artists.map((artist) => {
    const norm = normalizePoolText(artist);
    return tracks.filter((t) => normalizePoolText(`${t.artist} ${t.title}`).includes(norm));
  });
  const result = [];
  const seen = new Set();
  let index = 0;
  while (result.length < limit && buckets.some((b) => index < b.length)) {
    for (const bucket of buckets) {
      const track = bucket[index];
      if (track && !seen.has(track.id)) {
        result.push(track);
        seen.add(track.id);
        if (result.length >= limit) break;
      }
    }
    index += 1;
  }
  for (const track of tracks) {
    if (result.length >= limit) break;
    if (!seen.has(track.id)) {
      result.push(track);
      seen.add(track.id);
    }
  }
  return result;
};

const parsePlaybackAction = (rawMessage, appState = {}) => {
  const trimmed = String(rawMessage || "").trim();
  const lower = trimmed.toLowerCase();
  const queueLength = Array.isArray(appState?.queue) ? appState.queue.length : 0;

  if (/^(?:pause|stop)(?:\s+(?:music|song|track|playback))?[.!?]*$/i.test(lower)) {
    return {
      action: validateAssistantAction({ type: ASSISTANT_ACTIONS.PAUSE }),
      reply: "Paused playback.",
    };
  }

  if (/^(?:resume|unpause|continue)(?:\s+(?:music|song|track|playback))?[.!?]*$/i.test(lower)
    || /^play[.!?]*$/i.test(lower)) {
    if (!appState?.currentSong) {
      return {
        action: null,
        reply: "Nothing is currently loaded to resume. Try asking me to play a mood, artist, or playlist.",
      };
    }
    return {
      action: validateAssistantAction({ type: ASSISTANT_ACTIONS.RESUME }),
      reply: `Resuming "${appState.currentSong.title}".`,
    };
  }

  if (/^(?:skip|next)(?:\s+(?:song|track))?[.!?]*$/i.test(lower)
    || /\b(?:skip\s+(?:this|song|track)|next\s+(?:song|track))\b/i.test(lower)) {
    return {
      action: validateAssistantAction({ type: ASSISTANT_ACTIONS.SKIP }),
      reply: "Skipped to the next track.",
    };
  }

  if (/^(?:previous|prev|back)(?:\s+(?:song|track))?[.!?]*$/i.test(lower)
    || /\b(?:previous\s+(?:song|track)|go\s+back|last\s+song)\b/i.test(lower)) {
    return {
      action: validateAssistantAction({ type: ASSISTANT_ACTIONS.PREVIOUS }),
      reply: "Playing the previous track.",
    };
  }

  if (/\b(?:mute|silence)\b/i.test(lower)) {
    return {
      action: validateAssistantAction({ type: ASSISTANT_ACTIONS.SET_VOLUME, volume: 0 }),
      reply: "Muted volume (0%).",
    };
  }

  const volMatch = lower.match(/\bvolume(?:\s+(?:to|at))?\s*(\d{1,3}(?:\.\d+)?)\s*(%)?\b/i);
  if (volMatch) {
    let val = Number.parseFloat(volMatch[1]);
    if (volMatch[2] === "%" || val > 1) val = val / 100;
    const clamped = Math.max(0, Math.min(1, val));
    return {
      action: validateAssistantAction({ type: ASSISTANT_ACTIONS.SET_VOLUME, volume: clamped }),
      reply: `Volume set to ${Math.round(clamped * 100)}%.`,
    };
  }

  if (/\b(?:volume\s+up|louder)\b/i.test(lower)) {
    const nextVol = Math.min(1, (Number(appState?.volume ?? 1)) + 0.15);
    return {
      action: validateAssistantAction({ type: ASSISTANT_ACTIONS.SET_VOLUME, volume: nextVol }),
      reply: `Turned volume up to ${Math.round(nextVol * 100)}%.`,
    };
  }

  if (/\b(?:volume\s+down|quieter|softer)\b/i.test(lower) && !/\b(playlist|mix|music|song)\b/i.test(lower)) {
    const nextVol = Math.max(0, (Number(appState?.volume ?? 1)) - 0.15);
    return {
      action: validateAssistantAction({ type: ASSISTANT_ACTIONS.SET_VOLUME, volume: nextVol }),
      reply: `Turned volume down to ${Math.round(nextVol * 100)}%.`,
    };
  }

  if (/\bshuffle\b/i.test(lower) && !/\bplaylist\b/i.test(lower)) {
    const enabled = /\b(off|disable|stop)\b/i.test(lower)
      ? false
      : /\b(on|enable|start)\b/i.test(lower)
        ? true
        : !Boolean(appState?.isShuffle);
    return {
      action: validateAssistantAction({ type: ASSISTANT_ACTIONS.TOGGLE_SHUFFLE, enabled }),
      reply: `Shuffle ${enabled ? "enabled" : "disabled"}.`,
    };
  }

  if (/\brepeat\b/i.test(lower) || /\bloop\s+(?:song|track|this)\b/i.test(lower)) {
    const enabled = /\b(off|disable|stop)\b/i.test(lower)
      ? false
      : /\b(on|enable|start)\b/i.test(lower)
        ? true
        : !Boolean(appState?.isRepeat);
    return {
      action: validateAssistantAction({ type: ASSISTANT_ACTIONS.TOGGLE_REPEAT, enabled }),
      reply: `Repeat ${enabled ? "enabled" : "disabled"}.`,
    };
  }

  if (/\b(?:clear|empty|reset)\s+(?:the\s+)?queue\b/i.test(lower)) {
    const requiresConfirmation = queueLength > 5;
    return {
      action: validateAssistantAction({ type: ASSISTANT_ACTIONS.CLEAR_QUEUE, requiresConfirmation }),
      reply: requiresConfirmation
        ? `Your queue has ${queueLength} tracks. Please confirm if you want to clear it.`
        : "Cleared the queue.",
    };
  }

  // Tempo presets (distinguish lofi tempo mode from lofi playlist requests)
  if (/\b(?:slowed(?:\s*\+\s*reverb)?|slow\s*down|slow\s+tempo)\b/i.test(lower)) {
    return {
      action: validateAssistantAction({ type: ASSISTANT_ACTIONS.SET_TEMPO_PRESET, preset: "slowed" }),
      reply: "Switched tempo preset to Slowed.",
    };
  }
  if (/\b(?:nightcore|speed\s*up|fast\s+tempo)\b/i.test(lower)) {
    return {
      action: validateAssistantAction({ type: ASSISTANT_ACTIONS.SET_TEMPO_PRESET, preset: "nightcore" }),
      reply: "Switched tempo preset to Nightcore.",
    };
  }
  if (/\b(?:original\s+tempo|normal\s+(?:tempo|speed)|reset\s+(?:tempo|speed))\b/i.test(lower)) {
    return {
      action: validateAssistantAction({ type: ASSISTANT_ACTIONS.SET_TEMPO_PRESET, preset: "original" }),
      reply: "Reset tempo preset to Original.",
    };
  }
  if (/\b(?:lo-?fi\s+(?:tempo|mode|preset)|tempo\s+(?:to\s+)?lo-?fi)\b/i.test(lower) || /^lo-?fi$/i.test(lower)) {
    return {
      action: validateAssistantAction({ type: ASSISTANT_ACTIONS.SET_TEMPO_PRESET, preset: "lofi" }),
      reply: "Switched tempo preset to Lo-Fi.",
    };
  }

  // EQ commands
  if (/\b(?:eq|equalizer|bass\s*boost|extreme\s*bass|vocal\s*clarity|studio\s*hi-?fi|club\s*\/?\s*edm|flat\s*eq)\b/i.test(lower)) {
    const disabled = /\b(?:off|disable|reset|flat)\b/i.test(lower);
    let preset = disabled ? "Flat" : "Studio Hi-Fi";
    for (const [alias, canonical] of EQ_PRESET_ALIASES.entries()) {
      if (lower.includes(alias)) {
        preset = canonical;
        break;
      }
    }
    const enabled = !disabled;
    return {
      action: validateAssistantAction({ type: ASSISTANT_ACTIONS.TOGGLE_EQ, enabled, preset }),
      reply: enabled ? `Enabled Equalizer (${preset}).` : "Reset Equalizer to Flat.",
    };
  }

  return null;
};

const handleFollowUpOnLastPlaylist = async ({
  rawMessage,
  lower,
  lastGeneratedPlaylist,
  appState,
  smartMixes,
  discoveryState,
  offlineTracks,
  signal,
}) => {
  if (!lastGeneratedPlaylist?.tracks?.length) return null;

  const isSave = /\b(?:save\s+(?:this\s+)?playlist|save\s+it)\b/i.test(lower);
  if (isSave) {
    const action = validateAssistantAction({
      type: ASSISTANT_ACTIONS.SAVE_PLAYLIST,
      title: lastGeneratedPlaylist.title,
      tracks: lastGeneratedPlaylist.tracks,
    });
    if (action) {
      return {
        reply: `Saved "${action.title}" (${action.tracks.length} tracks) to your playlists.`,
        actions: [action],
        playlist: lastGeneratedPlaylist,
        mode: isAssistantOffline() ? "offline" : "local",
      };
    }
  }

  const isShorter = /\b(?:make\s+it\s+shorter|shorter|fewer|trim|cut\s+it)\b/i.test(lower);
  const isLonger = /\b(?:make\s+it\s+longer|longer|more\s+songs|add\s+more\s+songs|expand)\b/i.test(lower);
  const isMoreOffline = /\b(?:add\s+more\s+offline|more\s+offline|include\s+offline|offline\s+only)\b/i.test(lower);
  const isMoreEnergetic = /\b(?:more\s+energetic|more\s+upbeat|higher\s+energy|faster|more\s+hype)\b/i.test(lower);
  const isCalmer = /\b(?:calmer|more\s+chill|softer|slower|more\s+relaxing)\b/i.test(lower);
  const langOverride = extractLanguage(lower, "");

  const isFollowUp = /\bmake\s+it\b/i.test(lower)
    || isShorter
    || isLonger
    || isMoreOffline
    || isMoreEnergetic
    || isCalmer
    || Boolean(langOverride && /\bmore\b/i.test(lower));

  if (!isFollowUp) return null;

  const baseCriteria = { ...(lastGeneratedPlaylist.criteria || {}) };
  let targetCount = lastGeneratedPlaylist.tracks.length;
  if (isShorter) targetCount = Math.max(5, Math.floor(lastGeneratedPlaylist.tracks.length / 2));
  if (isLonger) targetCount = Math.min(45, lastGeneratedPlaylist.tracks.length + 12);

  if (isMoreEnergetic) {
    baseCriteria.boostTerms = [...new Set([...(baseCriteria.boostTerms || []), ...MOOD_KEYWORDS.energetic])];
  }
  if (isCalmer) {
    baseCriteria.boostTerms = [...new Set([...(baseCriteria.boostTerms || []), ...MOOD_KEYWORDS.chill])];
  }
  if (langOverride) baseCriteria.language = langOverride;
  if (/\boffline\s+only\b/i.test(lower)) baseCriteria.offlineOnly = true;
  if (isMoreOffline) baseCriteria.preferOffline = true;

  const offlineList = sanitizeTrackList(offlineTracks);
  const offlineIds = new Set(offlineList.map((t) => t.id));
  const skippedIds = new Set((appState?.skippedTracks || []).map((t) => t.id));

  let pool = baseCriteria.offlineOnly
    ? offlineList
    : dedupeTracks([
      ...lastGeneratedPlaylist.tracks,
      ...offlineList,
      ...gatherLocalCandidates({ appState, smartMixes, discoveryState, offlineTracks }),
    ]);

  if (!baseCriteria.offlineOnly && !isAssistantOffline() && (isLonger || isMoreEnergetic || isCalmer || langOverride)) {
    const queryBits = [
      langOverride || (baseCriteria.language !== "all" ? baseCriteria.language : ""),
      isMoreEnergetic ? "energetic dance electronic" : isCalmer ? "chill acoustic ambient" : "",
    ].filter(Boolean);
    const online = await fetchOnlineCandidates({
      queries: queryBits.length ? queryBits : [lastGeneratedPlaylist.title],
      language: baseCriteria.language || "all",
      signal,
    });
    pool = dedupeTracks([...pool, ...online]);
  }

  const ranked = pool
    .map((track) => ({
      track,
      score: scoreCandidateByCriteria(track, baseCriteria, offlineIds, skippedIds),
    }))
    .sort((a, b) => b.score - a.score)
    .map((item) => item.track);

  const nextTracks = isMoreOffline
    ? dedupeTracks([...offlineList.slice(0, 10), ...ranked]).slice(0, Math.max(targetCount, 12))
    : ranked.slice(0, targetCount);

  if (!nextTracks.length) {
    return {
      reply: "I couldn't find matching playable tracks to update that playlist right now.",
      actions: [],
      mode: isAssistantOffline() ? "offline" : "local",
    };
  }

  const updatedPlaylist = createPlaylistObject({
    title: lastGeneratedPlaylist.title,
    description: `Updated for "${rawMessage.trim()}" · ${nextTracks.length} tracks`,
    tracks: nextTracks,
    criteria: baseCriteria,
  });

  const action = validateAssistantAction({
    type: ASSISTANT_ACTIONS.GENERATE_PLAYLIST,
    title: updatedPlaylist.title,
    description: updatedPlaylist.description,
    tracks: updatedPlaylist.tracks,
    criteria: updatedPlaylist.criteria,
  });

  return {
    reply: `Updated "${updatedPlaylist.title}" to ${updatedPlaylist.tracks.length} tracks.`,
    actions: action ? [action] : [],
    playlist: updatedPlaylist,
    mode: isAssistantOffline() ? "offline" : "local",
  };
};

const isGeneralReasoningWithoutMusicIntent = (lower) => (
  /\b(explain|why|how\s+does|analyze|history\s+of|music\s+theory|compare|chord|lyrics\s+meaning|write\s+a\s+poem|summarize)\b/i.test(lower)
  && !/\b(play|playlist|mix|queue|pause|resume|skip|volume|shuffle|repeat|tempo|eq|discover|find|explore|similar)\b/i.test(lower)
);

const runLocalHybridEngine = async ({
  message,
  appState = {},
  smartMixes = [],
  discoveryState = {},
  offlineTracks = [],
  lastGeneratedPlaylist = null,
  signal,
}) => {
  const rawMessage = String(message || "").trim();
  const lower = rawMessage.toLowerCase();
  const offline = isAssistantOffline();
  const offlineList = sanitizeTrackList(offlineTracks);
  const offlineIds = new Set(offlineList.map((t) => t.id));
  const skippedIds = new Set((appState?.skippedTracks || []).map((t) => t.id));

  // 1. Direct playback / audio commands
  const playbackMatch = parsePlaybackAction(rawMessage, appState);
  if (playbackMatch) {
    return {
      reply: playbackMatch.reply,
      actions: playbackMatch.action ? [playbackMatch.action] : [],
      mode: offline ? "offline" : "local",
    };
  }

  // 2. Follow-ups on last generated playlist
  const followUp = await handleFollowUpOnLastPlaylist({
    rawMessage,
    lower,
    lastGeneratedPlaylist,
    appState,
    smartMixes,
    discoveryState,
    offlineTracks: offlineList,
    signal,
  });
  if (followUp) return followUp;

  // 3. Offline cloud reasoning explanation
  if (offline && isGeneralReasoningWithoutMusicIntent(lower)) {
    return {
      reply: "Cloud AI reasoning requires an internet connection and an optional AI proxy endpoint (VITE_AI_PROXY_URL). While offline, I can still search your local catalog pool, build playlists from cached offline tracks, open Smart Mixes, and control playback.",
      actions: [],
      mode: "offline",
    };
  }

  // 4. Similarity search ("similar to this", "Find Similar Music")
  if (/\b(?:similar|like\s+this|sounds?\s+like|related\s+(?:songs|music|tracks))\b/i.test(lower)) {
    const seed = appState?.currentSong;
    let pool = gatherLocalCandidates({ appState, smartMixes, discoveryState, offlineTracks: offlineList });
    if (seed && !offline) {
      const seedQueries = [
        [seed.artist, ...(Array.isArray(seed.tags) ? seed.tags.slice(0, 2) : [])].filter(Boolean).join(" "),
        seed.language && seed.language !== "global" ? `${seed.language} music` : "",
      ].filter(Boolean);
      const online = await fetchOnlineCandidates({
        queries: seedQueries,
        language: seed.language || "all",
        signal,
      });
      pool = dedupeTracks([...pool, ...online]);
    }

    if (seed) {
      const context = {
        recentPlayIds: new Set((appState?.recentPlayIds || []).slice(0, 8)),
        skippedTrackIds: skippedIds,
        skippedArtists: new Set((appState?.skippedTracks || []).map((t) => normalizePoolText(t.artist)).filter(Boolean)),
        favoriteArtists: new Set((appState?.favoriteSongs || []).map((t) => normalizePoolText(t.artist)).filter(Boolean)),
        tasteProfile: appState?.tasteProfile || {},
      };
      const similarTracks = pool
        .filter((t) => t.id !== seed.id)
        .map((t) => ({ track: t, score: scoreMeldCandidate(t, seed, context) }))
        .filter((entry) => Number.isFinite(entry.score))
        .sort((a, b) => b.score - a.score)
        .slice(0, 20)
        .map((entry) => entry.track);

      if (similarTracks.length) {
        const playlist = createPlaylistObject({
          title: `Similar to ${seed.title}`,
          description: `Matched to ${seed.artist || "current track"} across ${offline ? "offline & local catalog" : "catalog & discovery sources"}.`,
          tracks: similarTracks,
          criteria: { seedId: seed.id, language: seed.language || "all" },
        });
        const action = validateAssistantAction({
          type: ASSISTANT_ACTIONS.GENERATE_PLAYLIST,
          title: playlist.title,
          description: playlist.description,
          tracks: playlist.tracks,
          criteria: playlist.criteria,
        });
        const shouldAutoPlay = /\bplay\b/i.test(lower);
        return {
          reply: `Found ${playlist.tracks.length} tracks similar to "${seed.title}" by ${seed.artist || "Unknown Artist"}.`,
          actions: action ? [action] : [],
          playlist,
          autoPlay: shouldAutoPlay,
          mode: offline ? "offline" : "local",
        };
      }
    }

    const fallbackMix = (Array.isArray(smartMixes) ? smartMixes : []).find((m) => m?.tracks?.length);
    if (fallbackMix) {
      const playlist = createPlaylistObject({
        title: fallbackMix.title || "Smart Similarity Mix",
        description: fallbackMix.description || "Curated from your Smart Mixes.",
        tracks: fallbackMix.tracks.slice(0, 20),
        criteria: { smartMix: fallbackMix.id || fallbackMix.title },
      });
      const action = validateAssistantAction({
        type: ASSISTANT_ACTIONS.GENERATE_PLAYLIST,
        title: playlist.title,
        description: playlist.description,
        tracks: playlist.tracks,
        criteria: playlist.criteria,
      });
      return {
        reply: seed
          ? `Couldn't find close matches for "${seed.title}" right now, so I pulled "${playlist.title}" from your Smart Mixes.`
          : `No track is currently playing, so I prepared "${playlist.title}" from your Smart Mixes.`,
        actions: action ? [action] : [],
        playlist,
        mode: offline ? "offline" : "local",
      };
    }

    return {
      reply: offline
        ? "Play a track or cache a few songs offline so I can find similar tracks from your local catalog."
        : "Play any song first or tell me an artist or mood you enjoy, and I'll find similar tracks.",
      actions: [],
      mode: offline ? "offline" : "local",
    };
  }

  // 5. Latest / New Releases / Movie Songs discovery
  const isNewReleasesIntent = /\b(?:latest|new\s+releases?|new\s+songs?|fresh\s+tracks?|discover\s+new\s+songs|movie\s+songs?)\b/i.test(lower);
  const offlineOnly = /\b(?:offline\s+only|only\s+offline|cached\s+only|downloaded\s+only)\b/i.test(lower);

  if (isNewReleasesIntent && !/\bplaylist\b/i.test(lower) && !offlineOnly) {
    const language = extractLanguage(lower, appState?.activeLanguage || "all");
    const isMovie = /\b(?:movie|film|soundtrack|ost|cinema)\b/i.test(lower);
    const queryStr = [
      language !== "all" ? language : "",
      isMovie ? "movie soundtrack" : "",
    ].filter(Boolean).join(" ").trim();

    let candidates = queryCatalogPool({
      query: isMovie ? "movie" : "",
      language,
      era: "latest",
      limit: 60,
    }).tracks;

    if (candidates.length < 15) {
      const broader = queryCatalogPool({ language, era: "all", limit: 60 }).tracks;
      candidates = dedupeTracks([
        ...candidates,
        ...(appState?.latestReleases || []),
        ...(appState?.newReleases || []),
        ...broader,
      ]);
    }

    if (!offline) {
      const online = await fetchOnlineCandidates({
        queries: queryStr ? [queryStr, language !== "all" ? `${language} latest` : "latest music"] : ["latest"],
        language,
        era: "latest",
        includeLatest: true,
        signal,
      });
      candidates = dedupeTracks([...online, ...candidates]);
    }

    const scored = candidates
      .filter(isValidTrack)
      .map((t) => ({
        track: t,
        score: scoreCandidateByCriteria(t, {
          language,
          era: "latest",
          keywords: isMovie ? MOOD_KEYWORDS.movie : [],
        }, offlineIds, skippedIds),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 24)
      .map((entry) => entry.track);

    if (!scored.length) {
      return {
        reply: offline
          ? "You're offline and no matching latest tracks are cached in your local catalog yet."
          : "I couldn't find matching new releases right now. Try broadening your language or search terms.",
        actions: [],
        mode: offline ? "offline" : "local",
      };
    }

    const titleBits = [
      "Latest",
      language !== "all" ? language.charAt(0).toUpperCase() + language.slice(1) : "",
      isMovie ? "Movie" : "New",
      "Releases",
    ].filter(Boolean);
    const playlist = createPlaylistObject({
      title: titleBits.join(" "),
      description: `${scored.length} playable tracks from ${offline ? "local catalog" : "catalog & multi-source new releases"}.`,
      tracks: scored,
      criteria: { language, era: "latest", query: queryStr },
    });
    const searchAction = validateAssistantAction({
      type: ASSISTANT_ACTIONS.SEARCH_NEW_RELEASES,
      language,
      query: queryStr || "latest",
      tracks: scored,
    });

    return {
      reply: `Found ${scored.length} ${language !== "all" ? `${language} ` : ""}${isMovie ? "movie & soundtrack " : ""}releases ready to play.`,
      actions: searchAction ? [searchAction] : [],
      playlist,
      mode: offline ? "offline" : "local",
    };
  }

  // 6. Artist blend or single artist request
  const blendArtists = extractArtistsFromBlendPrompt(rawMessage);
  const singleArtist = !blendArtists.length ? extractSingleArtistQuery(rawMessage) : "";

  // 7. Playlist / Mood / Discovery generation
  const targetCount = extractRequestedCount(lower, 20);
  const language = extractLanguage(lower, /\bplaylist\b/i.test(lower) ? "all" : (appState?.activeLanguage || "all"));
  const { categories, terms } = extractMoodsAndTags(lower);
  const isMoodPrompt = /\bmy\s+mood\b/i.test(lower);
  const timeMood = isMoodPrompt ? getTimeOfDayMood() : "";
  const era = categories.includes("classic")
    ? "classics"
    : categories.includes("latest")
      ? "latest"
      : /\binstrumental\b/i.test(lower)
        ? "instrumental"
        : "all";

  if (isMoodPrompt) {
    if (timeMood.includes("Morning")) terms.push(...MOOD_KEYWORDS.energetic);
    else if (timeMood.includes("Afternoon")) terms.push(...MOOD_KEYWORDS.study);
    else if (timeMood.includes("Evening")) terms.push(...MOOD_KEYWORDS.chill);
    else terms.push(...MOOD_KEYWORDS.drive);
  }

  const criteria = {
    language,
    era,
    artists: blendArtists.length ? blendArtists : (singleArtist ? [singleArtist] : []),
    keywords: terms,
    offlineOnly,
    preferOffline: offlineOnly || offline,
  };

  if (offlineOnly && !offlineList.length) {
    return {
      reply: "No tracks are cached offline yet. Pin songs with the offline icon so I can build an offline-only playlist for you.",
      actions: [],
      mode: "offline",
    };
  }

  let candidatePool = offlineOnly
    ? offlineList
    : gatherLocalCandidates({ appState, smartMixes, discoveryState, offlineTracks: offlineList });

  if (!offlineOnly && !offline) {
    const searchQueries = [];
    if (blendArtists.length) {
      searchQueries.push(...blendArtists);
    } else if (singleArtist) {
      searchQueries.push(singleArtist);
    } else {
      const q = [
        language !== "all" ? language : "",
        ...terms.slice(0, 3),
      ].filter(Boolean).join(" ").trim();
      if (q) searchQueries.push(q);
      else if (categories.length) searchQueries.push(categories[0]);
      else searchQueries.push("trending indie chill");
    }

    const online = await fetchOnlineCandidates({
      queries: searchQueries,
      language,
      era,
      includeLatest: era === "latest" || /\bdiscover\b/i.test(lower),
      signal,
    });
    candidatePool = dedupeTracks([...online, ...candidatePool]);
  }

  if (offlineOnly) {
    candidatePool = offlineList;
  }

  const ranked = candidatePool
    .filter(isValidTrack)
    .map((track) => ({
      track,
      score: scoreCandidateByCriteria(track, criteria, offlineIds, skippedIds),
    }))
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.track);

  const selectedTracks = blendArtists.length
    ? interleaveByArtists(ranked, blendArtists, targetCount)
    : ranked.slice(0, targetCount);

  if (!selectedTracks.length) {
    return {
      reply: offline
        ? "I couldn't find matching playable tracks in your offline cache or local catalog. Try clearing filters or connecting to search online."
        : "I couldn't find playable tracks matching that request right now. Try another artist, language, or mood.",
      actions: [],
      mode: offline ? "offline" : "local",
    };
  }

  // If user asked explicitly to play an artist (not creating a playlist), emit PLAY_ARTIST
  if (singleArtist && /^play\b/i.test(lower) && !/\bplaylist\b/i.test(lower)) {
    const artistTracks = selectedTracks.slice(0, 20);
    const playArtistAction = validateAssistantAction({
      type: ASSISTANT_ACTIONS.PLAY_ARTIST,
      artistName: singleArtist,
      tracks: artistTracks,
    });
    const playlist = createPlaylistObject({
      title: `${singleArtist} Mix`,
      description: `${artistTracks.length} playable tracks for ${singleArtist}.`,
      tracks: artistTracks,
      criteria,
    });
    return {
      reply: `Playing ${artistTracks.length} tracks for ${singleArtist}.`,
      actions: playArtistAction ? [playArtistAction] : [],
      playlist,
      mode: offline ? "offline" : "local",
    };
  }

  // Build readable playlist title
  let playlistTitle = "Curated AI Mix";
  if (offlineOnly) {
    playlistTitle = `Offline Ready Mix (${selectedTracks.length})`;
  } else if (blendArtists.length) {
    playlistTitle = `${blendArtists.join(" × ")} Mix`;
  } else if (singleArtist) {
    playlistTitle = `Best of ${singleArtist}`;
  } else if (isMoodPrompt) {
    playlistTitle = `${timeMood} Mix`;
  } else {
    const labelParts = [
      language !== "all" ? language.charAt(0).toUpperCase() + language.slice(1) : "",
      categories.length ? categories[0].charAt(0).toUpperCase() + categories[0].slice(1) : "",
      "Playlist",
    ].filter(Boolean);
    playlistTitle = labelParts.join(" ");
  }

  const playlist = createPlaylistObject({
    title: playlistTitle,
    description: `${selectedTracks.length} playable tracks${offlineOnly ? " · Offline Only" : ""}${language !== "all" ? ` · ${language}` : ""}.`,
    tracks: selectedTracks,
    criteria,
  });

  const action = validateAssistantAction({
    type: ASSISTANT_ACTIONS.GENERATE_PLAYLIST,
    title: playlist.title,
    description: playlist.description,
    tracks: playlist.tracks,
    criteria: playlist.criteria,
  });

  const shouldAutoPlay = /^play\b/i.test(lower) && !/\bplaylist\b/i.test(lower);

  return {
    reply: `Created "${playlist.title}" with ${playlist.tracks.length} playable tracks${offline ? " from your local & offline catalog" : ""}.`,
    actions: action ? [action] : [],
    playlist,
    autoPlay: shouldAutoPlay,
    mode: offline ? "offline" : "local",
  };
};

/**
 * Main assistant entry point. Uses optional configured AI proxy when online,
 * validates every returned action, and falls back cleanly to the local/hybrid engine.
 */
export const processAssistantMessage = async ({
  message,
  conversationHistory = [],
  appState = {},
  smartMixes = [],
  discoveryState = {},
  offlineTracks = [],
  lastGeneratedPlaylist = null,
  signal,
} = {}) => {
  const trimmed = String(message || "").trim();
  if (!trimmed) {
    return {
      reply: "Ask me to discover new songs, build a playlist, find similar tracks, or control playback.",
      actions: [],
      mode: isAssistantOffline() ? "offline" : "local",
    };
  }

  const offline = isAssistantOffline();
  const proxyUrl = getAiProxyUrl();

  if (!offline && proxyUrl) {
    const context = buildAssistantContext(appState, smartMixes);
    const proxyRes = await callAiProxy({
      proxyUrl,
      message: trimmed,
      conversationHistory,
      context,
      signal,
    });

    if (proxyRes.ok && proxyRes.data) {
      const rawActions = Array.isArray(proxyRes.data.actions)
        ? proxyRes.data.actions
        : (proxyRes.data.action ? [proxyRes.data.action] : []);
      const validatedActions = rawActions.map(validateAssistantAction).filter(Boolean);

      // If proxy returned text + valid actions (or pure conversational answer), return directly.
      // If proxy requested a playlist/search without real tracks, fall through to local catalog grounding.
      const needsTrackGrounding = rawActions.some((a) => (
        ["GENERATE_PLAYLIST", "SEARCH_NEW_RELEASES", "PLAY_ARTIST", "PLAY_ALBUM"].includes(String(a?.type || "").toUpperCase())
        && (!Array.isArray(a?.tracks) || !a.tracks.some(isValidTrack))
      ));

      if (!needsTrackGrounding && (proxyRes.data.reply || validatedActions.length)) {
        const playlistAction = validatedActions.find((a) => a.type === ASSISTANT_ACTIONS.GENERATE_PLAYLIST);
        return {
          reply: String(proxyRes.data.reply || "Done.").trim(),
          actions: validatedActions,
          playlist: playlistAction ? createPlaylistObject(playlistAction) : undefined,
          mode: "cloud",
        };
      }
    }
  }

  return runLocalHybridEngine({
    message: trimmed,
    appState,
    smartMixes,
    discoveryState,
    offlineTracks,
    lastGeneratedPlaylist,
    signal,
  });
};
