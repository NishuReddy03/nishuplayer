import {
  getFeaturedAlbums,
  getMovieSoundtracksByLanguage,
  getMultiSourceNewReleases,
} from "../api.js";
import {
  dedupeTracks,
  extractReleaseYear,
  getTrackDedupeKey,
  normalizePoolText,
  upsertCatalogTracks,
} from "./catalogPool.js";

export const DISCOVERY_PREFS_STORAGE_KEY = "nishu_discovery_preferences_v1";
export const DISCOVERY_CACHE_STORAGE_KEY = "nishu_discovery_cache_v1";
export const DISCOVERY_CACHE_VERSION = 2;
export const SYNC_INTERVAL_MS = 30 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

const PLACEHOLDER_IMAGE = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'%3E%3C/svg%3E";

export const DISCOVERY_LANGUAGES = [
  { id: "telugu", label: "Telugu" },
  { id: "tamil", label: "Tamil" },
  { id: "hindi", label: "Hindi" },
  { id: "kannada", label: "Kannada" },
  { id: "malayalam", label: "Malayalam" },
  { id: "english", label: "English" },
];

export const DISCOVERY_LANGUAGE_LABELS = Object.fromEntries(
  DISCOVERY_LANGUAGES.map((entry) => [entry.id, entry.label]),
);

export const MOVIE_COLLECTIONS = [
  { id: "telugu-movies", label: "Latest Telugu Movie Songs", language: "telugu" },
  { id: "tamil-movies", label: "Latest Tamil Movie Songs", language: "tamil" },
  { id: "hindi-movies", label: "Latest Hindi Movie Songs", language: "hindi" },
  { id: "kannada-movies", label: "Latest Kannada Movie Songs", language: "kannada" },
  { id: "malayalam-movies", label: "Latest Malayalam Movie Songs", language: "malayalam" },
  { id: "indian-soundtracks", label: "Latest Indian Movie Soundtracks", language: "indian" },
  { id: "international-soundtracks", label: "Latest International Movie Soundtracks", language: "english" },
];

export const MOVIE_COLLECTION_LABELS = Object.fromEntries(
  MOVIE_COLLECTIONS.map((entry) => [entry.id, entry.label]),
);

const DEFAULT_PREFERENCES = {
  languages: DISCOVERY_LANGUAGES.map((entry) => entry.id),
  genres: [],
  releaseNotificationsEnabled: true,
};

const EMPTY_CACHE_STATE = {
  lastSyncAt: null,
  lastSyncLanguages: [],
  newReleasesToday: [],
  recentlyReleased: [],
  movieSoundtracks: [],
  trendingMovieSongs: [],
  latestSingles: [],
  latestAlbums: [],
  independentReleases: [],
  movieCollections: {},
  notifications: [],
};

const KNOWN_COMPOSERS = [
  "A. R. Rahman",
  "AR Rahman",
  "Anirudh Ravichander",
  "Devi Sri Prasad",
  "DSP",
  "Thaman S",
  "S. Thaman",
  "M. M. Keeravani",
  "Ilaiyaraaja",
  "Yuvan Shankar Raja",
  "Harris Jayaraj",
  "G. V. Prakash Kumar",
  "Santhosh Narayanan",
  "Hiphop Tamizha",
  "D. Imman",
  "Pritam",
  "Vishal-Shekhar",
  "Amit Trivedi",
  "Shankar-Ehsaan-Loy",
  "Mithoon",
  "Sachin-Jigar",
  "Sushin Shyam",
  "Gopi Sundar",
  "Hesham Abdul Wahab",
  "Ravi Basrur",
  "B. Ajaneesh Loknath",
  "Ajaneesh Loknath",
  "Arjun Janya",
  "V. Harikrishna",
  "Mani Sharma",
  "Mickey J Meyer",
  "Vivek Sagar",
  "Bheems Ceciroleo",
  "Hans Zimmer",
  "John Williams",
  "Ludwig Göransson",
  "Ramin Djawadi",
  "Alan Silvestri",
  "Howard Shore",
  "Joe Hisaishi",
  "Michael Giacchino",
  "Trent Reznor",
  "Atticus Ross",
];

const INDIAN_LANGUAGES = new Set(["telugu", "tamil", "hindi", "kannada", "malayalam", "punjabi", "indian"]);

const LANGUAGE_PATTERNS = {
  telugu: /\b(telugu|tollywood)\b/i,
  tamil: /\b(tamil|kollywood)\b/i,
  hindi: /\b(hindi|bollywood|hindustani)\b/i,
  kannada: /\b(kannada|sandalwood)\b/i,
  malayalam: /\b(malayalam|mollywood)\b/i,
  english: /\b(english|hollywood|pop|rock|cinematic|score)\b/i,
};

let activeSyncPromise = null;

const readLocalJson = (key, fallback) => {
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : fallback;
  } catch {
    return fallback;
  }
};

const writeLocalJson = (key, value) => {
  if (typeof localStorage === "undefined") return false;
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
};

const normalizeLanguageList = (languages) => {
  if (!Array.isArray(languages)) return [...DEFAULT_PREFERENCES.languages];
  const validIds = new Set(DISCOVERY_LANGUAGES.map((entry) => entry.id));
  const normalized = [...new Set(
    languages
      .map((lang) => String(lang || "").trim().toLowerCase())
      .filter((lang) => validIds.has(lang)),
  )];
  return normalized.length ? normalized : [...DEFAULT_PREFERENCES.languages];
};

const normalizeGenreList = (genres) => {
  if (!Array.isArray(genres)) return [];
  return [...new Set(
    genres
      .map((genre) => String(genre || "").trim())
      .filter(Boolean),
  )].slice(0, 24);
};

/**
 * Returns persisted user discovery preferences (languages, genres, release notifications).
 */
export const getDiscoveryPreferences = () => {
  const saved = readLocalJson(DISCOVERY_PREFS_STORAGE_KEY, null);
  if (!saved || Array.isArray(saved)) {
    return { ...DEFAULT_PREFERENCES, languages: [...DEFAULT_PREFERENCES.languages], genres: [] };
  }
  return {
    languages: Array.isArray(saved.languages)
      ? normalizeLanguageList(saved.languages)
      : [...DEFAULT_PREFERENCES.languages],
    genres: normalizeGenreList(saved.genres),
    releaseNotificationsEnabled: typeof saved.releaseNotificationsEnabled === "boolean"
      ? saved.releaseNotificationsEnabled
      : DEFAULT_PREFERENCES.releaseNotificationsEnabled,
  };
};

/**
 * Persists user discovery preferences in localStorage and returns the normalized preferences object.
 */
export const setDiscoveryPreferences = ({
  languages,
  genres,
  releaseNotificationsEnabled,
} = {}) => {
  const current = getDiscoveryPreferences();
  const next = {
    languages: languages !== undefined ? normalizeLanguageList(languages) : current.languages,
    genres: genres !== undefined ? normalizeGenreList(genres) : current.genres,
    releaseNotificationsEnabled: typeof releaseNotificationsEnabled === "boolean"
      ? releaseNotificationsEnabled
      : current.releaseNotificationsEnabled,
  };
  writeLocalJson(DISCOVERY_PREFS_STORAGE_KEY, next);
  return next;
};

/**
 * Safely returns the cached discovery state from localStorage for offline and instant startup rendering.
 */
export const getCachedDiscoveryState = () => {
  const saved = readLocalJson(DISCOVERY_CACHE_STORAGE_KEY, null);
  if (!saved || Array.isArray(saved) || saved.version !== DISCOVERY_CACHE_VERSION) {
    return {
      ...EMPTY_CACHE_STATE,
      movieCollections: {},
    };
  }
  return {
    lastSyncAt: typeof saved.lastSyncAt === "number" && Number.isFinite(saved.lastSyncAt)
      ? saved.lastSyncAt
      : null,
    lastSyncLanguages: Array.isArray(saved.lastSyncLanguages) ? saved.lastSyncLanguages : [],
    newReleasesToday: Array.isArray(saved.newReleasesToday) ? saved.newReleasesToday : [],
    recentlyReleased: Array.isArray(saved.recentlyReleased) ? saved.recentlyReleased : [],
    movieSoundtracks: Array.isArray(saved.movieSoundtracks) ? saved.movieSoundtracks : [],
    trendingMovieSongs: Array.isArray(saved.trendingMovieSongs) ? saved.trendingMovieSongs : [],
    latestSingles: Array.isArray(saved.latestSingles) ? saved.latestSingles : [],
    latestAlbums: Array.isArray(saved.latestAlbums) ? saved.latestAlbums : [],
    independentReleases: Array.isArray(saved.independentReleases) ? saved.independentReleases : [],
    movieCollections: saved.movieCollections && typeof saved.movieCollections === "object" && !Array.isArray(saved.movieCollections)
      ? saved.movieCollections
      : {},
    notifications: Array.isArray(saved.notifications) ? saved.notifications : [],
  };
};

const isUsableUrl = (value) => {
  const str = String(value || "").trim();
  if (!str || str === "undefined" || str === "null") return false;
  return /^(https?:|blob:|capacitor:|file:|\/)/i.test(str);
};

/**
 * Classifies track playability into:
 * - "full": Audius, Jamendo, Internet Archive, Live Radio, Local with valid stream URL
 * - "preview": iTunes preview or explicit preview-only track with valid preview URL
 * - "external": No playable audio URL, but has an external reference URL
 * - "unavailable": Neither playable URL nor external URL
 */
export const classifyTrackPlayability = (track) => {
  if (!track || typeof track !== "object") return "unavailable";
  const hasUrl = isUsableUrl(track.url);
  const hasExternal = isUsableUrl(track.externalUrl || track.trackViewUrl);
  const source = String(track.source || "").toLowerCase();
  const isPreviewSource = Boolean(
    track.isPreviewOnly
    || track.playability === "preview"
    || source.includes("itunes")
    || source.includes("preview"),
  );

  if (isPreviewSource) {
    if (hasUrl) return "preview";
    return hasExternal ? "external" : "unavailable";
  }

  if (hasUrl) return "full";
  if (hasExternal) return "external";
  return "unavailable";
};

/**
 * Returns true only for tracks that can be played directly in the audio engine ("full" or "preview").
 */
export const isPlayableTrack = (track) => {
  const playability = classifyTrackPlayability(track);
  return playability === "full" || playability === "preview";
};

/**
 * Accurately checks whether a releaseDate timestamp falls within the last 24 hours (86,400,000 ms).
 */
export const isPublishedWithinLast24Hours = (releaseDate, referenceNow = Date.now()) => {
  if (!releaseDate) return false;
  if (typeof releaseDate === "string" && /^\d{4}$/.test(releaseDate.trim())) {
    return false;
  }

  const timestamp = releaseDate instanceof Date
    ? releaseDate.getTime()
    : typeof releaseDate === "number"
      ? releaseDate
      : Date.parse(String(releaseDate).trim());

  if (!Number.isFinite(timestamp)) return false;
  const now = Number.isFinite(referenceNow) ? referenceNow : Date.now();
  const elapsed = now - timestamp;
  return elapsed >= 0 && elapsed <= ONE_DAY_MS;
};

const annotateTrackForDiscovery = (track, referenceNow = Date.now()) => {
  if (!track || typeof track !== "object" || !track.id) return null;
  const playability = classifyTrackPlayability(track);
  const isPlayable = playability === "full" || playability === "preview";
  const isNewToday = isPublishedWithinLast24Hours(track.releaseDate, referenceNow);
  return {
    ...track,
    playability,
    isPreviewOnly: playability === "preview",
    isPlayable,
    isNewToday,
    externalUrl: track.externalUrl || track.trackViewUrl || "",
  };
};

const dedupeDiscoveryTracks = (tracks = [], referenceNow = Date.now()) => {
  const annotated = tracks
    .map((track) => annotateTrackForDiscovery(track, referenceNow))
    .filter((track) => track && track.playability !== "unavailable");

  const fullTracks = [];
  const previewTracks = [];
  const externalTracks = [];

  for (const track of annotated) {
    if (track.playability === "full") fullTracks.push(track);
    else if (track.playability === "preview") previewTracks.push(track);
    else if (track.playability === "external") externalTracks.push(track);
  }

  const dedupedFull = dedupeTracks(fullTracks);
  const seenIds = new Set(dedupedFull.map((track) => track.id));
  const seenKeys = new Set(dedupedFull.map(getTrackDedupeKey).filter(Boolean));

  const uniquePreviewCandidates = previewTracks.filter((track) => {
    const key = getTrackDedupeKey(track);
    if (seenIds.has(track.id)) return false;
    if (key && seenKeys.has(key)) return false;
    return true;
  });
  const dedupedPreview = dedupeTracks(uniquePreviewCandidates);
  for (const track of dedupedPreview) {
    seenIds.add(track.id);
    const key = getTrackDedupeKey(track);
    if (key) seenKeys.add(key);
  }

  const dedupedExternal = [];
  for (const track of externalTracks) {
    const key = getTrackDedupeKey(track);
    if (seenIds.has(track.id) || (key && seenKeys.has(key))) continue;
    seenIds.add(track.id);
    if (key) seenKeys.add(key);
    dedupedExternal.push(track);
  }

  return [...dedupedFull, ...dedupedPreview, ...dedupedExternal];
};

const sortTracksByRecency = (tracks = []) => tracks.slice().sort((left, right) => {
  const leftPlayable = left.isPlayable ? 1 : 0;
  const rightPlayable = right.isPlayable ? 1 : 0;
  if (leftPlayable !== rightPlayable) return rightPlayable - leftPlayable;

  const leftDate = Date.parse(left.releaseDate || "") || 0;
  const rightDate = Date.parse(right.releaseDate || "") || 0;
  if (leftDate !== rightDate) return rightDate - leftDate;

  const tier = { full: 3, preview: 2, external: 1, unavailable: 0 };
  return (tier[right.playability] || 0) - (tier[left.playability] || 0);
});

const cleanMovieTitle = (rawAlbum = "", fallbackTitle = "") => {
  const base = String(rawAlbum || "").trim();
  const isGenericAlbum = !base || /^(single|unknown|internet archive|live radio)$/i.test(base);
  const raw = isGenericAlbum ? String(fallbackTitle || "Soundtrack").trim() : base;
  const cleaned = raw
    .replace(/\((?:original\s+motion\s+picture\s+soundtrack|original\s+soundtrack|soundtrack|ost|deluxe\s+edition|expanded\s+edition|telugu|tamil|hindi|kannada|malayalam)[^)]*\)/gi, "")
    .replace(/\[(?:ost|soundtrack|deluxe[^\]]*)\]/gi, "")
    .replace(/\s*[-–—]\s*(?:ost|ep|single|original\s+soundtrack|motion\s+picture\s+soundtrack)\s*$/i, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned || raw;
};

const detectTrackLanguage = (track, fallback = "global") => {
  const explicit = String(track?.language || "").trim().toLowerCase();
  if (explicit && explicit !== "global" && explicit !== "all") {
    if (explicit === "en") return "english";
    if (explicit === "hi") return "hindi";
    if (explicit === "te") return "telugu";
    if (explicit === "ta") return "tamil";
    if (explicit === "kn") return "kannada";
    if (explicit === "ml") return "malayalam";
    return explicit;
  }
  const haystack = [
    track?.title,
    track?.album,
    track?.artist,
    Array.isArray(track?.tags) ? track.tags.join(" ") : track?.tags,
  ].filter(Boolean).join(" ");
  for (const [lang, pattern] of Object.entries(LANGUAGE_PATTERNS)) {
    if (pattern.test(haystack)) return lang;
  }
  return fallback || "global";
};

const extractSingersFromTrack = (track) => {
  const rawList = Array.isArray(track?.singers) && track.singers.length
    ? track.singers
    : String(track?.artist || "")
      .split(/\s*(?:,|&|feat\.?|ft\.?|featuring|with|\/|\+)\s*/i);
  return rawList
    .map((name) => String(name || "").trim())
    .filter((name) => name && !/^(unknown artist|various artists|internet archive)$/i.test(name));
};

const detectComposerFromTracks = (tracks = []) => {
  for (const track of tracks) {
    const explicit = String(track?.composer || track?.musicDirector || "").trim();
    if (explicit) return explicit;

    const tagsText = Array.isArray(track?.tags) ? track.tags.join(" | ") : String(track?.tags || "");
    const creditsText = String(track?.credits || "");
    const combinedText = [creditsText, tagsText, track?.artist, track?.album, track?.title]
      .filter(Boolean)
      .join(" | ");

    const taggedMatch = combinedText.match(/(?:music\s*(?:director|by)?|composer|composed\s*by)\s*[:-]\s*([^|,/]+)/i);
    if (taggedMatch?.[1]?.trim()) {
      return taggedMatch[1].trim();
    }

    for (const composer of KNOWN_COMPOSERS) {
      const normalizedHaystack = ` ${normalizePoolText(combinedText)} `;
      const normalizedComposer = ` ${normalizePoolText(composer)} `;
      if (normalizedComposer.trim() && normalizedHaystack.includes(normalizedComposer)) {
        return composer;
      }
    }
  }
  return "";
};

const matchesSoundtrackLanguageFilter = (track, filterKey) => {
  const normalizedFilter = String(filterKey || "all").trim().toLowerCase();
  if (!normalizedFilter || normalizedFilter === "all") return true;

  const trackLang = detectTrackLanguage(track);
  const searchText = normalizePoolText([
    track?.title,
    track?.album,
    track?.artist,
    Array.isArray(track?.tags) ? track.tags.join(" ") : track?.tags,
    trackLang,
  ].filter(Boolean).join(" "));

  if (normalizedFilter === "indian-soundtracks") {
    return INDIAN_LANGUAGES.has(trackLang)
      || /\b(indian|bollywood|tollywood|kollywood|sandalwood|mollywood|telugu|tamil|hindi|kannada|malayalam|punjabi)\b/i.test(searchText);
  }
  if (normalizedFilter === "international-soundtracks") {
    return !INDIAN_LANGUAGES.has(trackLang)
      && (trackLang === "english" || trackLang === "global" || /\b(soundtrack|ost|film|score|motion picture|hollywood)\b/i.test(searchText));
  }

  const cleanLang = normalizedFilter.replace(/-movies$/, "");
  if (trackLang === cleanLang) return true;
  const pattern = LANGUAGE_PATTERNS[cleanLang];
  return pattern ? pattern.test(searchText) : searchText.includes(cleanLang);
};

/**
 * Groups movie/soundtrack tracks by movie title + release year + language.
 * Keeps playable tracks in `tracks` while counting total tracks in `allTracksCount`.
 */
export const groupMovieSoundtracks = (tracks = [], language = "all") => {
  if (!Array.isArray(tracks) || !tracks.length) return [];

  const filtered = tracks
    .map((track) => annotateTrackForDiscovery(track))
    .filter((track) => track && track.playability !== "unavailable")
    .filter((track) => matchesSoundtrackLanguageFilter(track, language));

  const groups = new Map();
  const fallbackLang = language && !["all", "indian-soundtracks", "international-soundtracks"].includes(language)
    ? String(language).toLowerCase().replace(/-movies$/, "")
    : "global";

  for (const track of filtered) {
    const movieTitle = cleanMovieTitle(track.album, track.title);
    const releaseYear = extractReleaseYear(track.releaseDate) || "";
    const trackLang = detectTrackLanguage(track, fallbackLang);
    const groupKey = `${normalizePoolText(movieTitle)}|${releaseYear || "unknown"}|${trackLang}`;
    if (!normalizePoolText(movieTitle)) continue;

    if (!groups.has(groupKey)) {
      groups.set(groupKey, {
        id: `ost-${normalizePoolText(movieTitle).replace(/\s+/g, "-")}-${releaseYear || "latest"}-${trackLang}`,
        movieTitle,
        releaseYear,
        language: trackLang,
        album: track.album && track.album !== "Single" ? track.album : movieTitle,
        allTracks: [],
      });
    }
    groups.get(groupKey).allTracks.push(track);
  }

  const grouped = [];
  for (const group of groups.values()) {
    const dedupedGroupTracks = sortTracksByRecency(dedupeDiscoveryTracks(group.allTracks));
    const playableTracks = dedupedGroupTracks.filter((track) => isPlayableTrack(track));
    const singers = [...new Set(dedupedGroupTracks.flatMap(extractSingersFromTrack))].slice(0, 12);
    const composer = detectComposerFromTracks(dedupedGroupTracks);
    const artworkTrack = dedupedGroupTracks.find((t) => t.image && t.image !== PLACEHOLDER_IMAGE)
      || dedupedGroupTracks[0];
    const sources = [...new Set(dedupedGroupTracks.map((t) => t.source).filter(Boolean))];
    const latestReleaseDate = dedupedGroupTracks
      .map((t) => t.releaseDate)
      .filter(Boolean)
      .sort((a, b) => (Date.parse(b) || 0) - (Date.parse(a) || 0))[0] || "";
    const externalUrl = dedupedGroupTracks.find((t) => t.externalUrl)?.externalUrl || "";

    grouped.push({
      id: group.id,
      movieTitle: group.movieTitle,
      releaseYear: group.releaseYear,
      language: group.language,
      composer,
      singers,
      album: group.album,
      artwork: artworkTrack?.image || PLACEHOLDER_IMAGE,
      tracks: playableTracks,
      allTracksCount: dedupedGroupTracks.length,
      playableCount: playableTracks.length,
      source: sources.join(", ") || "Multi-Source",
      releaseDate: latestReleaseDate,
      externalUrl,
    });
  }

  return grouped.sort((left, right) => {
    const leftPlayable = left.playableCount > 0 ? 1 : 0;
    const rightPlayable = right.playableCount > 0 ? 1 : 0;
    if (leftPlayable !== rightPlayable) return rightPlayable - leftPlayable;

    const leftYear = Number(left.releaseYear) || 0;
    const rightYear = Number(right.releaseYear) || 0;
    if (leftYear !== rightYear) return rightYear - leftYear;

    const leftDate = Date.parse(left.releaseDate || "") || 0;
    const rightDate = Date.parse(right.releaseDate || "") || 0;
    if (leftDate !== rightDate) return rightDate - leftDate;

    return right.playableCount - left.playableCount;
  });
};

const buildLatestAlbums = (featuredAlbums = [], tracks = [], limit = 24) => {
  const byKey = new Map();
  for (const album of featuredAlbums) {
    if (!album?.title) continue;
    const key = `${normalizePoolText(album.title)}|${normalizePoolText(album.artist)}`;
    if (!byKey.has(key)) byKey.set(key, album);
  }

  for (const track of tracks) {
    if (!track?.album || /^(single|internet archive|live radio|unknown)$/i.test(track.album.trim())) {
      continue;
    }
    const key = `${normalizePoolText(track.album)}|${normalizePoolText(track.artist)}`;
    if (byKey.has(key)) continue;
    byKey.set(key, {
      id: track.albumId || `alb-${track.id}`,
      title: track.album,
      artist: track.artist || "Various Artists",
      image: track.image || PLACEHOLDER_IMAGE,
      releaseDate: track.releaseDate || "",
      source: track.source || "Discovery",
      language: track.language || "global",
      playability: track.playability || classifyTrackPlayability(track),
      externalUrl: track.externalUrl || "",
    });
  }

  return [...byKey.values()]
    .sort((left, right) => (Date.parse(right.releaseDate || "") || 0) - (Date.parse(left.releaseDate || "") || 0))
    .slice(0, limit);
};

const buildDiscoveryNotifications = ({
  enabled,
  targetLanguages,
  newReleasesToday,
  movieCollections,
  previousCache,
  now,
}) => {
  if (!enabled) return [];

  const notifications = [];
  const previousTrackIds = new Set(
    (previousCache?.recentlyReleased || []).map((track) => track?.id).filter(Boolean),
  );
  const previousOstIds = new Set(
    (previousCache?.movieSoundtracks || []).map((ost) => ost?.id).filter(Boolean),
  );

  for (const lang of targetLanguages) {
    const label = DISCOVERY_LANGUAGE_LABELS[lang] || lang;
    const collection = movieCollections[`${lang}-movies`] || [];
    const freshOst = collection.find((ost) => ost.playableCount > 0 && !previousOstIds.has(ost.id))
      || collection.find((ost) => ost.playableCount > 0);
    if (freshOst) {
      notifications.push({
        id: `notif-ost-${lang}-${freshOst.id}`,
        type: "soundtrack",
        language: lang,
        title: `New ${label} movie soundtrack available`,
        message: `${freshOst.movieTitle} • ${freshOst.playableCount} playable track${freshOst.playableCount === 1 ? "" : "s"}`,
        createdAt: now,
      });
    }
  }

  const newlyDiscoveredCount = newReleasesToday.filter((track) => !previousTrackIds.has(track.id)).length;
  if (newReleasesToday.length > 0) {
    const count = newlyDiscoveredCount > 0 ? newlyDiscoveredCount : newReleasesToday.length;
    notifications.push({
      id: `notif-daily-${new Date(now).toISOString().slice(0, 10)}`,
      type: "daily-releases",
      language: "all",
      title: "New songs added to your selected language catalog",
      message: `${count} new release${count === 1 ? "" : "s"} published within the last 24 hours`,
      createdAt: now,
    });
  }

  return notifications.slice(0, 10);
};

const persistDiscoverySnapshot = (snapshot) => {
  const compactSnapshot = {
    ...snapshot,
    newReleasesToday: snapshot.newReleasesToday.slice(0, 50),
    recentlyReleased: snapshot.recentlyReleased.slice(0, 80),
    movieSoundtracks: snapshot.movieSoundtracks.slice(0, 30),
    trendingMovieSongs: snapshot.trendingMovieSongs.slice(0, 50),
    latestSingles: snapshot.latestSingles.slice(0, 50),
    latestAlbums: snapshot.latestAlbums.slice(0, 24),
    independentReleases: snapshot.independentReleases.slice(0, 50),
    movieCollections: Object.fromEntries(
      Object.entries(snapshot.movieCollections || {}).map(([key, list]) => [
        key,
        Array.isArray(list) ? list.slice(0, 16) : [],
      ]),
    ),
    notifications: snapshot.notifications.slice(0, 10),
  };

  if (writeLocalJson(DISCOVERY_CACHE_STORAGE_KEY, compactSnapshot)) {
    return compactSnapshot;
  }

  // Fallback compact persistence if storage quota is tight
  const minimalSnapshot = {
    ...compactSnapshot,
    newReleasesToday: compactSnapshot.newReleasesToday.slice(0, 20),
    recentlyReleased: compactSnapshot.recentlyReleased.slice(0, 30),
    movieSoundtracks: compactSnapshot.movieSoundtracks.slice(0, 15),
    trendingMovieSongs: compactSnapshot.trendingMovieSongs.slice(0, 20),
    latestSingles: compactSnapshot.latestSingles.slice(0, 20),
    latestAlbums: compactSnapshot.latestAlbums.slice(0, 12),
    independentReleases: compactSnapshot.independentReleases.slice(0, 20),
    movieCollections: {},
  };
  writeLocalJson(DISCOVERY_CACHE_STORAGE_KEY, minimalSnapshot);
  return compactSnapshot;
};

const sameLanguages = (left = [], right = []) => {
  if (left.length !== right.length) return false;
  const set = new Set(right);
  return left.every((item) => set.has(item));
};

/**
 * Performs incremental daily release & movie soundtrack synchronization across
 * Audius, Jamendo, Internet Archive, and iTunes Search API.
 * Skips redundant network calls within 30 minutes unless `force` is true, and
 * gracefully returns cached local state when offline or if providers fail.
 */
export const syncDailyReleases = async ({ languages, force = false } = {}) => {
  const prefs = getDiscoveryPreferences();
  const targetLanguages = Array.isArray(languages) && languages.length
    ? normalizeLanguageList(languages)
    : prefs.languages;
  const cached = getCachedDiscoveryState();

  const now = Date.now();
  const hasCachedContent = cached.recentlyReleased.length > 0 || cached.movieSoundtracks.length > 0;
  const syncedRecently = cached.lastSyncAt && (now - cached.lastSyncAt) < SYNC_INTERVAL_MS;
  const matchesCachedLanguages = sameLanguages(targetLanguages, cached.lastSyncLanguages);

  if (!force && syncedRecently && hasCachedContent && matchesCachedLanguages) {
    return cached;
  }

  if (activeSyncPromise && !force) {
    return activeSyncPromise;
  }

  const runSync = async () => {
    const syncStartedAt = Date.now();
    const languageBatches = targetLanguages.slice(0, 6);

    const releaseTasks = [
      getMultiSourceNewReleases({ language: "all", limit: 60 }),
      ...languageBatches.map((lang) => getMultiSourceNewReleases({ language: lang, limit: 45 })),
    ];

    const soundtrackTasks = [
      getMovieSoundtracksByLanguage("indian-soundtracks", 35),
      getMovieSoundtracksByLanguage("international-soundtracks", 35),
      ...languageBatches.map((lang) => getMovieSoundtracksByLanguage(lang, 30)),
    ];

    const [releaseSettled, soundtrackSettled, albumsSettled] = await Promise.all([
      Promise.allSettled(releaseTasks),
      Promise.allSettled(soundtrackTasks),
      Promise.allSettled([getFeaturedAlbums({ top: false, limit: 24 })]),
    ]);

    const releaseTracksRaw = releaseSettled
      .flatMap((entry) => (entry.status === "fulfilled" && Array.isArray(entry.value) ? entry.value : []));
    const soundtrackTracksRaw = soundtrackSettled
      .flatMap((entry) => (entry.status === "fulfilled" && Array.isArray(entry.value) ? entry.value : []));
    const featuredAlbums = albumsSettled[0]?.status === "fulfilled" && Array.isArray(albumsSettled[0].value)
      ? albumsSettled[0].value
      : [];

    if (!releaseTracksRaw.length && !soundtrackTracksRaw.length && hasCachedContent) {
      return cached;
    }

    const allDiscoveredTracks = sortTracksByRecency(
      dedupeDiscoveryTracks([...releaseTracksRaw, ...soundtrackTracksRaw], syncStartedAt),
    );
    const allSoundtrackTracks = sortTracksByRecency(
      dedupeDiscoveryTracks(soundtrackTracksRaw, syncStartedAt),
    );

    // Enrich IndexedDB catalog pool exclusively with full-length playable tracks
    const fullPlayableTracks = allDiscoveredTracks.filter((track) => track.playability === "full");
    if (fullPlayableTracks.length) {
      upsertCatalogTracks(fullPlayableTracks, { eraHint: "latest" });
    }

    const playableTracks = allDiscoveredTracks.filter((track) => isPlayableTrack(track));
    const freshToday = playableTracks.filter((track) => track.isNewToday);
    const newReleasesToday = (freshToday.length >= 12
      ? freshToday
      : playableTracks
    ).slice(0, 60);
    const recentlyReleased = playableTracks.slice(0, 80);

    const movieSoundtracks = groupMovieSoundtracks(allSoundtrackTracks, "all").slice(0, 40);
    const movieCollections = Object.fromEntries(
      MOVIE_COLLECTIONS.map((collection) => [
        collection.id,
        groupMovieSoundtracks(allSoundtrackTracks, collection.id).slice(0, 20),
      ]),
    );

    const trendingMovieSongs = allSoundtrackTracks
      .filter((track) => isPlayableTrack(track))
      .slice(0, 50);

    const latestSingles = playableTracks
      .filter((track) => (
        !track.isSoundtrack
        && (!track.album || /^(single|unknown)$/i.test(track.album.trim()))
      ))
      .slice(0, 50);

    const latestAlbums = buildLatestAlbums(featuredAlbums, allDiscoveredTracks, 24);

    const independentReleases = playableTracks
      .filter((track) => (
        track.playability === "full"
        && ["Audius", "Jamendo", "Internet Archive"].includes(track.source)
      ))
      .slice(0, 50);

    const notifications = buildDiscoveryNotifications({
      enabled: prefs.releaseNotificationsEnabled,
      targetLanguages,
      newReleasesToday,
      movieCollections,
      previousCache: cached,
      now: syncStartedAt,
    });

    const snapshot = {
      version: DISCOVERY_CACHE_VERSION,
      lastSyncAt: syncStartedAt,
      lastSyncLanguages: targetLanguages,
      newReleasesToday,
      recentlyReleased,
      movieSoundtracks,
      trendingMovieSongs,
      latestSingles,
      latestAlbums,
      independentReleases,
      movieCollections,
      notifications,
    };

    persistDiscoverySnapshot(snapshot);
    return snapshot;
  };

  activeSyncPromise = runSync().finally(() => {
    activeSyncPromise = null;
  });
  return activeSyncPromise;
};
