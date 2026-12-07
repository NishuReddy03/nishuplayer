import { getTimeOfDayMood } from "./taste.js";
import { classifyTrackEras, dedupeTracks, getTrackDedupeKey, upsertCatalogTracks } from "./utils/catalogPool.js";
import { extractSafeHostname, logPlaybackDiagnostic } from "./utils/audioDiagnostics.js";

const JAMENDO_BASE = "https://api.jamendo.com/v3.0";
const JAMENDO_CLIENT_ID = import.meta.env.VITE_JAMENDO_CLIENT_ID || "56d30c95";
const AUDIUS_DISCOVERY_URL = "https://api.audius.co";
const MUSICBRAINZ_BASE = "https://musicbrainz.org/ws/2";
const AUDIUS_APP_NAME = "NishuPlayer";
const ARCHIVE_BASE = "https://archive.org";
const ITUNES_SEARCH_BASE = "https://itunes.apple.com/search";
// Browsers control User-Agent; deployments needing this identity require a server-side proxy.
const MUSICBRAINZ_USER_AGENT = "NishuPlayer/1.0.0 (https://github.com/NishuReddy03/nishuplayer)";
const PLACEHOLDER_IMAGE = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'%3E%3C/svg%3E";

const padDatePart = (value) => String(value).padStart(2, "0");

export const getFeedDateKey = (date = new Date()) => (
  `${date.getFullYear()}-${padDatePart(date.getMonth() + 1)}-${padDatePart(date.getDate())}`
);

const getRollingReleaseWindow = (date = new Date()) => {
  const start = new Date(date);
  start.setDate(start.getDate() - 30);
  return {
    start: getFeedDateKey(start),
    end: getFeedDateKey(date),
  };
};

const isInReleaseWindow = (song, window) => {
  const releaseDate = String(song.releaseDate || "").slice(0, 10);
  return releaseDate >= window.start && releaseDate <= window.end;
};

const languageQueries = {
  english: { search: "english", matches: ["english"] },
  hindi: { search: "hindi", matches: ["hindi", "bollywood", "hindustani"] },
  telugu: { search: "telugu", matches: ["telugu", "tollywood"] },
  punjabi: { search: "punjabi", matches: ["punjabi"] },
  tamil: { search: "tamil", matches: ["tamil", "kollywood"] },
  kannada: { search: "kannada", matches: ["kannada", "sandalwood"] },
  malayalam: { search: "malayalam", matches: ["malayalam", "mollywood"] },
};

const styleTags = [
  "ambient", "bass", "calm", "chill", "classical", "dance", "electronic",
  "focus", "happy", "hip-hop", "instrumental", "jazz", "lo-fi", "meditation",
  "pop", "relaxing", "rock", "sad", "sleep", "workout",
];

const JAMENDO_SUSPENDED_TTL_MS = 5 * 60 * 1000;

const providerHealth = {
  jamendo: { status: "unknown", reason: "", code: null, checkedAt: 0 },
  audius: { status: "unknown", reason: "", checkedAt: 0 },
  archive: { status: "unknown", reason: "", checkedAt: 0 },
  itunes: { status: "unknown", reason: "", checkedAt: 0 },
  radio: { status: "unknown", reason: "", checkedAt: 0 },
};

const updateProviderHealth = (provider, status, details = {}) => {
  if (!providerHealth[provider]) return;
  const previousStatus = providerHealth[provider].status;
  providerHealth[provider] = {
    ...providerHealth[provider],
    status,
    reason: details.reason || "",
    code: details.code ?? null,
    checkedAt: Date.now(),
  };
  if (status === "suspended" && previousStatus !== "suspended") {
    logPlaybackDiagnostic("provider_suspended", {
      provider,
      httpStatus: details.httpStatus ?? 200,
      rejectionReason: details.reason || "Provider API suspended",
    }, "warn");
  }
};

const isJamendoCircuitOpen = () => (
  providerHealth.jamendo.status === "suspended"
  && (Date.now() - providerHealth.jamendo.checkedAt) < JAMENDO_SUSPENDED_TTL_MS
);

export const getProviderHealthStatus = () => Object.fromEntries(
  Object.entries(providerHealth).map(([key, value]) => [key, { ...value }]),
);

export const resetProviderHealthStatus = () => {
  Object.keys(providerHealth).forEach((key) => {
    providerHealth[key] = { status: "unknown", reason: "", code: null, checkedAt: 0 };
  });
};

const inferProviderFromUrl = (url = "") => {
  const host = extractSafeHostname(url);
  if (host.includes("jamendo.com")) return "jamendo";
  if (host.includes("audius")) return "audius";
  if (host.includes("archive.org")) return "archive";
  if (host.includes("itunes.apple.com")) return "itunes";
  if (host.includes("radio-browser.info")) return "radio";
  return "";
};

const MAX_AUDIUS_CONCURRENCY = 3;
let activeAudiusRequests = 0;
const audiusWaitQueue = [];

const withAudiusSlot = async (fn) => {
  if (activeAudiusRequests >= MAX_AUDIUS_CONCURRENCY) {
    await new Promise((resolve) => audiusWaitQueue.push(resolve));
  }
  activeAudiusRequests += 1;
  try {
    return await fn();
  } finally {
    activeAudiusRequests -= 1;
    const next = audiusWaitQueue.shift();
    if (next) next();
  }
};

const fetchJson = async (url, timeout = 10000, options = {}, retryAttempt = 0) => {
  const provider = inferProviderFromUrl(url);
  if (provider === "jamendo" && isJamendoCircuitOpen()) {
    return null;
  }
  try {
    const response = await fetch(url, {
      ...options,
      signal: AbortSignal.timeout(timeout),
      cache: "no-store",
    });
    if (response.status === 429 && provider === "audius" && retryAttempt < 1) {
      const waitMs = 600 + Math.floor(Math.random() * 400);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      return fetchJson(url, timeout, options, retryAttempt + 1);
    }
    if (!response.ok) {
      if (provider) {
        updateProviderHealth(provider, "error", {
          reason: `HTTP ${response.status}`,
          httpStatus: response.status,
        });
      }
      logPlaybackDiagnostic("api_http_error", {
        provider: provider || "catalog-api",
        url,
        httpStatus: response.status,
        rejectionReason: `HTTP ${response.status}`,
      }, "warn");
      return null;
    }
    const payload = await response.json();
    if (provider === "jamendo" && payload?.headers?.status && payload.headers.status !== "success") {
      const code = payload.headers.code;
      const reason = payload.headers.error_message || "Jamendo API error";
      if (code === 11 || /suspended/i.test(reason)) {
        updateProviderHealth("jamendo", "suspended", { code, reason });
      } else {
        updateProviderHealth("jamendo", "error", { code, reason });
      }
    } else if (provider) {
      updateProviderHealth(provider, "ok");
    }
    return payload;
  } catch (error) {
    if (provider) {
      updateProviderHealth(provider, "error", { reason: error?.message || "Network timeout" });
    }
    logPlaybackDiagnostic("api_network_error", {
      provider: provider || "catalog-api",
      url,
      rejectionReason: `${error?.name || "Error"}: ${error?.message || "Request failed"}`,
    }, "warn");
    return null;
  }
};

const mapJamendoTrack = (track) => ({
  id: `jam-${track.id}`,
  sourceId: String(track.id || ""),
  albumId: track.album_id ? `jam-${track.album_id}` : "",
  artistId: track.artist_id ? `jam-${track.artist_id}` : "",
  title: track.name || "Unknown Title",
  artist: track.artist_name || "Unknown Artist",
  album: track.album_name || "Single",
  tags: track.musicinfo?.tags?.genres || [],
  duration: Number.parseInt(track.duration, 10) || 0,
  releaseDate: track.releasedate || track.date || "",
  image: track.album_image || track.image || PLACEHOLDER_IMAGE,
  url: track.audio || "",
  audioQuality: { bitrate: 320, format: "MP3", lossless: false },
  source: "Jamendo",
  licenseUrl: track.license_ccurl || "",
  royaltyFree: /^https?:\/\/creativecommons\.org\/(?:licenses|publicdomain)\//i.test(track.license_ccurl || ""),
  language: track.lang || "global",
});

const normalizeAudiusArtwork = (artwork) => {
  if (!artwork) return PLACEHOLDER_IMAGE;
  try {
    return new URL(artwork).href;
  } catch {
    return PLACEHOLDER_IMAGE;
  }
};

const getJamendoTracks = async ({
  search = "",
  fuzzytags = [],
  language = "",
  order = "popularity_total",
  datebetween = "",
  type = "single albumtrack",
  limit = 200,
  page = 0,
  offset,
} = {}) => {
  const resolvedLimit = Math.min(200, Math.max(1, Number(limit) || 200));
  const resolvedOffset = offset !== undefined ? Number(offset) || 0 : page * resolvedLimit;
  const params = new URLSearchParams({
    client_id: JAMENDO_CLIENT_ID,
    format: "json",
    order,
    limit: String(resolvedLimit),
    offset: String(resolvedOffset),
    type: type || "single albumtrack",
    audioformat: "mp32",
    audiodlformat: "mp32",
    imagesize: "500",
  });
  if (search) params.set("search", search);
  if (language) params.set("lang", language);
  if (fuzzytags.length) params.set("fuzzytags", fuzzytags.join(" "));
  if (datebetween) params.set("datebetween", datebetween);

  const data = await fetchJson(`${JAMENDO_BASE}/tracks/?${params}`);
  if (data?.headers?.status !== "success") {
    return [];
  }
  return (data.results || []).map(mapJamendoTrack).filter((song) => song.url);
};

let audiusHostPromise;
const getAudiusHost = () => {
  if (!audiusHostPromise) {
    const params = new URLSearchParams({ app_name: AUDIUS_APP_NAME });
    audiusHostPromise = fetchJson(`${AUDIUS_DISCOVERY_URL}?${params}`, 5000)
      .then(async (data) => {
        const hosts = Array.isArray(data?.data)
          ? data.data.filter((host) => typeof host === "string" && /^https?:\/\//i.test(host))
          : [];
        if (hosts.includes(AUDIUS_DISCOVERY_URL)) return AUDIUS_DISCOVERY_URL;
        const candidates = hosts.slice(0, 6);
        if (!candidates.length) {
          audiusHostPromise = null;
          return null;
        }
        try {
          return await Promise.any(candidates.map(async (host) => {
            const health = await fetchJson(
              `${host}/health_check?app_name=${encodeURIComponent(AUDIUS_APP_NAME)}`,
              3500,
            );
            if (!health) throw new Error("Unhealthy Audius node");
            return host;
          }));
        } catch {
          audiusHostPromise = null;
          return null;
        }
      })
      .catch((error) => {
        audiusHostPromise = null;
        console.warn("Audius node discovery failed:", error);
        return null;
      });
  }
  return audiusHostPromise;
};

const mapAudiusTrack = (track, host) => {
  const trackId = track.id || track.track_id;
  const artwork = track.artwork?.["480x480"] || track.artwork?.["1000x1000"];
  const albumId = track.album_backlink?.playlist_id || track.playlist_id;
  const params = new URLSearchParams({
    app_name: AUDIUS_APP_NAME,
    quality: "high",
  });

  return {
    id: `aud-${trackId}`,
    sourceId: String(trackId || ""),
    albumId: albumId ? `aud-${albumId}` : "",
    artistId: track.user?.id ? `aud-${track.user.id}` : "",
    title: track.title || "Unknown Title",
    artist: track.user?.name || track.user?.handle || "Unknown Artist",
    album: track.album_backlink?.playlist_name || "Single",
    tags: [track.genre, track.mood, track.tags].filter(Boolean).flat(),
    duration: Number.parseInt(track.duration, 10) || 0,
    releaseDate: track.release_date || track.created_at || track.updated_at || "",
    image: normalizeAudiusArtwork(artwork),
    url: trackId ? `${host}/v1/tracks/${encodeURIComponent(trackId)}/stream?${params}` : "",
    audioQuality: { bitrate: 320, format: "MP3", lossless: false },
    source: "Audius",
    language: track.language || "global",
  };
};

const getAudiusTracks = async ({
  endpoint = "/v1/tracks/trending",
  query = "",
  sortMethod = "",
  time = "",
  limit = 100,
  page = 0,
  offset,
} = {}) => {
  const host = await getAudiusHost();
  if (!host) return [];

  const resolvedLimit = Math.min(100, Math.max(1, Number(limit) || 100));
  const resolvedOffset = offset !== undefined ? Number(offset) || 0 : page * resolvedLimit;
  const isTrendingEndpoint = endpoint === "/v1/tracks/trending";
  const effectiveEndpoint = isTrendingEndpoint && resolvedOffset > 200
    ? "/v1/tracks/search"
    : endpoint;
  const effectiveQuery = isTrendingEndpoint && resolvedOffset > 200 && !query
    ? (time === "allTime" ? "classic" : "music")
    : query;
  const params = new URLSearchParams({
    app_name: AUDIUS_APP_NAME,
    limit: String(resolvedLimit),
    offset: String(resolvedOffset),
  });
  if (effectiveQuery) params.set("query", effectiveQuery);
  if (sortMethod) params.set("sort_method", sortMethod);
  if (time && effectiveEndpoint === "/v1/tracks/trending") params.set("time", time);
  const data = await withAudiusSlot(() => fetchJson(`${host}${effectiveEndpoint}?${params}`));
  return (data?.data || [])
    .map((track) => mapAudiusTrack(track, host))
    .filter((song) => song.url);
};

const mapJamendoAlbum = (album) => ({
  id: `jam-${album.id}`,
  sourceId: String(album.id || ""),
  title: album.name || album.title || "Untitled album",
  artist: album.artist_name || "Unknown Artist",
  artistId: album.artist_id ? `jam-${album.artist_id}` : "",
  image: album.image || album.album_image || PLACEHOLDER_IMAGE,
  releaseDate: album.releasedate || album.date || "",
  source: "Jamendo",
});

const mapAudiusAlbum = (album) => {
  const id = album.id || album.playlist_id;
  return {
    id: `aud-${id}`,
    sourceId: String(id || ""),
    title: album.playlist_name || album.name || album.title || "Untitled album",
    artist: album.user?.name || album.user?.handle || "Unknown Artist",
    artistId: album.user?.id ? `aud-${album.user.id}` : "",
    image: normalizeAudiusArtwork(album.artwork?.["480x480"] || album.artwork?.["1000x1000"]),
    releaseDate: album.created_at || album.updated_at || "",
    source: "Audius",
  };
};

const getJamendoAlbums = async ({ order = "releasedate_desc", limit = 20, query = "" } = {}) => {
  const params = new URLSearchParams({
    client_id: JAMENDO_CLIENT_ID,
    format: "json",
    order,
    imagesize: "500",
    limit: String(limit),
  });
  if (query) params.set("search", query);
  const data = await fetchJson(`${JAMENDO_BASE}/albums/?${params}`);
  if (data?.headers?.status !== "success") return [];
  return (data.results || []).map(mapJamendoAlbum);
};

const getAudiusAlbums = async ({ limit = 20, query = "" } = {}) => {
  const host = await getAudiusHost();
  if (!host) return [];
  const params = new URLSearchParams({ app_name: AUDIUS_APP_NAME, limit: String(limit) });
  if (query) params.set("query", query);
  else params.set("type", "album");
  const endpoint = query ? "/v1/playlists/search" : "/v1/playlists/trending";
  const data = await fetchJson(`${host}${endpoint}?${params}`);
  return (data?.data || []).map(mapAudiusAlbum);
};

const mapJamendoArtist = (artist) => {
  const genres = artist.musicinfo?.tags?.genres;
  return {
    id: `jam-${artist.id}`,
    sourceId: String(artist.id || ""),
    name: artist.name || "Unknown Artist",
    image: artist.image || artist.artist_image || PLACEHOLDER_IMAGE,
    genre: (Array.isArray(genres) ? genres[0] : genres) || "Independent",
    source: "Jamendo",
    verified: Boolean(artist.verified),
  };
};

const mapAudiusArtist = (artist) => ({
  id: `aud-${artist.id}`,
  sourceId: String(artist.id || ""),
  name: artist.name || artist.handle || "Unknown Artist",
  image: normalizeAudiusArtwork(artist.profile_picture?.["480x480"] || artist.profile_picture?.["150x150"]),
  genre: artist.track_count ? "Audius creator" : "Independent",
  source: "Audius",
  verified: Boolean(artist.is_verified),
});

const mapMusicBrainzArtist = (artist) => {
  const bioTags = (artist.tags || artist.bioTags || [])
    .slice()
    .sort((left, right) => (right.count || 0) - (left.count || 0))
    .map((tag) => typeof tag === "string" ? tag : tag.name)
    .filter(Boolean);
  return {
    id: `mb-${artist.id}`,
    sourceId: String(artist.id || ""),
    name: artist.name || "Unknown Artist",
    image: "",
    genre: bioTags[0] || artist.type || artist.genre || "MusicBrainz artist",
    bioTags,
    area: artist.area?.name || artist["begin-area"]?.name || "",
    disambiguation: artist.disambiguation || "",
    artistType: artist.type || "",
    source: "MusicBrainz",
    verified: false,
  };
};

let musicBrainzRequestQueue = Promise.resolve();
let lastMusicBrainzRequestAt = 0;
const fetchMusicBrainzJson = (url) => {
  const request = musicBrainzRequestQueue.then(async () => {
    const delay = Math.max(0, 1000 - (Date.now() - lastMusicBrainzRequestAt));
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    lastMusicBrainzRequestAt = Date.now();
    return fetchJson(url, 10000, { headers: { "User-Agent": MUSICBRAINZ_USER_AGENT } });
  });
  musicBrainzRequestQueue = request.then(() => undefined, () => undefined);
  return request;
};

const getMusicBrainzArtists = async (query, limit = 12) => {
  if (!query.trim()) return [];
  const params = new URLSearchParams({
    query,
    fmt: "json",
    limit: String(limit),
  });
  const data = await fetchMusicBrainzJson(`${MUSICBRAINZ_BASE}/artist/?${params}`);
  return (data?.artists || []).map(mapMusicBrainzArtist);
};

const getCoverArtArchiveUrl = (releaseGroupId) => (
  `https://coverartarchive.org/release-group/${encodeURIComponent(releaseGroupId)}/front-500`
);

const mapMusicBrainzReleaseGroup = (releaseGroup, artistName, artistId = "") => ({
  id: `mb-${releaseGroup.id}`,
  sourceId: String(releaseGroup.id || ""),
  title: releaseGroup.title || "Untitled release",
  artist: artistName || "Unknown Artist",
  artistId,
  image: getCoverArtArchiveUrl(releaseGroup.id),
  releaseDate: releaseGroup["first-release-date"] || "",
  releaseType: releaseGroup["primary-type"] || "Release",
  source: "MusicBrainz",
});

const searchMusicBrainzReleaseGroups = async ({ artist = "", title = "", limit = 12 } = {}) => {
  const artistName = String(artist || "").trim();
  const releaseTitle = String(title || "").trim();
  if (!artistName && !releaseTitle) return [];
  const clauses = [];
  if (releaseTitle) clauses.push(`releasegroup:"${releaseTitle.replace(/"/g, "")}"`);
  if (artistName) clauses.push(`artist:"${artistName.replace(/"/g, "")}"`);
  const params = new URLSearchParams({
    query: clauses.join(" AND "),
    fmt: "json",
    limit: String(limit),
  });
  const data = await fetchMusicBrainzJson(`${MUSICBRAINZ_BASE}/release-group/?${params}`);
  const groups = data?.["release-groups"] || [];
  if (!artistName) return groups;
  const normalizedArtist = normalize(artistName);
  return groups.filter((group) => {
    const credits = group["artist-credit"] || [];
    if (!credits.length) return true;
    return credits.some((credit) => {
      const creditName = normalize(credit.name || credit.artist?.name || "");
      return creditName && (
        creditName === normalizedArtist
        || creditName.includes(normalizedArtist)
        || normalizedArtist.includes(creditName)
      );
    });
  });
};

const enrichAlbumsWithCoverArt = async (albums, artistName, artistId = "") => {
  const hasMissingCover = albums.some((album) => !album.image || album.image === PLACEHOLDER_IMAGE);
  if (albums.length && !hasMissingCover) return albums;
  const releaseGroups = await searchMusicBrainzReleaseGroups({ artist: artistName, limit: 20 });
  if (!releaseGroups.length) return albums;
  if (!albums.length) {
    return releaseGroups.map((group) => mapMusicBrainzReleaseGroup(group, artistName, artistId));
  }
  const coverByTitle = new Map(
    releaseGroups
      .filter((group) => group.id && group.title)
      .map((group) => [normalize(group.title), getCoverArtArchiveUrl(group.id)]),
  );
  return albums.map((album) => {
    if (album.image && album.image !== PLACEHOLDER_IMAGE) return album;
    const matchedCover = coverByTitle.get(normalize(album.title));
    return matchedCover ? { ...album, image: matchedCover } : album;
  });
};

const getMusicBrainzReleaseGroups = async (artistId) => {
  const releaseGroups = [];
  let offset = 0;
  while (true) {
    const params = new URLSearchParams({
      artist: artistId,
      fmt: "json",
      limit: "100",
      offset: String(offset),
      type: "album|single",
    });
    const data = await fetchMusicBrainzJson(`${MUSICBRAINZ_BASE}/release-group/?${params}`);
    const page = data?.["release-groups"] || [];
    releaseGroups.push(...page);
    const count = Number(data?.count);
    if (!page.length || page.length < 100 || (count > 0 && offset + page.length >= count)) break;
    offset += page.length;
  }
  return releaseGroups;
};

const getJamendoArtists = async ({ limit = 20, query = "" } = {}) => {
  const params = new URLSearchParams({
    client_id: JAMENDO_CLIENT_ID,
    format: "json",
    order: "popularity_week",
    hasimage: "1",
    limit: String(limit),
  });
  if (query) params.set("namesearch", query);
  const data = await fetchJson(`${JAMENDO_BASE}/artists/?${params}`);
  if (data?.headers?.status !== "success") return [];
  return (data.results || []).map(mapJamendoArtist);
};

const getAudiusArtists = async ({ limit = 20, query = "" } = {}) => {
  const host = await getAudiusHost();
  if (!host) return [];
  const params = new URLSearchParams({ app_name: AUDIUS_APP_NAME, limit: String(limit) });
  if (query) params.set("query", query);
  const endpoint = query ? "/v1/users/search" : "/v1/tracks/trending";
  const data = await fetchJson(`${host}${endpoint}?${params}`);
  const users = query
    ? data?.data || []
    : [...new Map((data?.data || []).map((track) => [track.user?.id, track.user]).filter(([id, user]) => id && user)).values()];
  return users.map(mapAudiusArtist);
};

const combineById = (collections, limit = 24) => [...new Map(
  collections.flat().filter((item) => item?.id).map((item) => [item.id, item]),
).values()].slice(0, limit);

const parseProviderId = (id = "") => {
  const separator = String(id).indexOf("-");
  return separator < 0
    ? ["", ""]
    : [String(id).slice(0, separator), String(id).slice(separator + 1)];
};

const CHART_FEED_CACHE_TTL_MS = 5 * 60 * 1000;
const chartFeedCache = new Map();

const upscaleChartArtwork = (artworkUrl) => {
  if (!artworkUrl || typeof artworkUrl !== "string") return PLACEHOLDER_IMAGE;
  return artworkUrl.replace(/\/\d+x\d+(bb)?(?=\.[^/?#]+|$)/gi, "/500x500$1");
};

const inferChartLanguage = (entry, fallback = "global") => {
  const category = entry?.category?.attributes?.term || entry?.category?.attributes?.label || "";
  const title = entry?.["im:name"]?.label || "";
  const collection = entry?.["im:collection"]?.["im:name"]?.label || "";
  const rights = entry?.rights?.label || "";
  const haystack = `${category} ${title} ${collection} ${rights}`;
  if (/\b(telugu|tollywood)\b/i.test(haystack)) return "telugu";
  if (/\b(tamil|kollywood)\b/i.test(haystack)) return "tamil";
  if (/\b(hindi|bollywood|hindustani)\b/i.test(haystack)) return "hindi";
  if (/\b(kannada|sandalwood)\b/i.test(haystack)) return "kannada";
  if (/\b(malayalam|mollywood)\b/i.test(haystack)) return "malayalam";
  if (/\b(punjabi|bhangra)\b/i.test(haystack)) return "punjabi";
  if (/\b(english|pop|rock|country|hip[- ]?hop|r&b)\b/i.test(haystack)) return "english";
  return fallback || "global";
};

const mapItunesRssEntry = (entry, { language = "", rankIndex = 0 } = {}) => {
  const trackId = entry?.id?.attributes?.["im:id"] || "";
  if (!trackId) return null;
  const links = Array.isArray(entry.link) ? entry.link : [entry.link].filter(Boolean);
  const enclosure = links.find((item) => item?.attributes?.rel === "enclosure");
  const alternate = links.find((item) => item?.attributes?.rel === "alternate");
  const previewUrl = String(enclosure?.attributes?.href || "").trim();
  const externalUrl = String(alternate?.attributes?.href || entry?.id?.label || "").trim();
  const images = Array.isArray(entry["im:image"]) ? entry["im:image"] : [];
  const rawImage = images[images.length - 1]?.label || images[0]?.label || "";
  const durationMs = Number(enclosure?.["im:duration"]?.label || 30000);
  const genre = entry?.category?.attributes?.term || entry?.category?.attributes?.label || "";
  const playability = previewUrl ? "preview" : (externalUrl ? "external" : "unavailable");

  return {
    id: `itn-${trackId}`,
    sourceId: String(trackId),
    albumId: "",
    artistId: "",
    source: "iTunes Preview",
    url: previewUrl,
    isPreviewOnly: Boolean(previewUrl),
    playability,
    externalUrl,
    isPlayable: Boolean(previewUrl),
    chartRank: rankIndex + 1,
    title: entry?.["im:name"]?.label || "Unknown Title",
    artist: entry?.["im:artist"]?.label || "Unknown Artist",
    album: entry?.["im:collection"]?.["im:name"]?.label || "Single",
    releaseDate: entry?.["im:releaseDate"]?.label || "",
    duration: Math.max(30, Math.round(durationMs / 1000)),
    image: upscaleChartArtwork(rawImage),
    tags: [genre].filter(Boolean),
    language: language || inferChartLanguage(entry, "global"),
    audioQuality: previewUrl
      ? { bitrate: 256, format: "AAC Preview", lossless: false }
      : { bitrate: 0, format: "", lossless: false },
  };
};

export const getItunesChartFeed = async ({
  country = "in",
  genre = "",
  limit = 40,
  language = "",
} = {}) => {
  const resolvedLimit = Math.min(100, Math.max(1, Number(limit) || 40));
  const cacheKey = `${country}:${genre}:${resolvedLimit}:${language}`;
  const cached = chartFeedCache.get(cacheKey);
  if (cached && (Date.now() - cached.ts) < CHART_FEED_CACHE_TTL_MS) {
    return cached.tracks;
  }

  const genreSegment = genre ? `/genre=${encodeURIComponent(genre)}` : "";
  const url = `https://itunes.apple.com/${encodeURIComponent(country)}/rss/topsongs/limit=${resolvedLimit}${genreSegment}/json`;
  const data = await fetchJson(url, 8000);
  const entries = Array.isArray(data?.feed?.entry) ? data.feed.entry : [];
  const tracks = entries
    .map((entry, idx) => mapItunesRssEntry(entry, { language, rankIndex: idx }))
    .filter((track) => track && track.url);

  if (tracks.length) {
    chartFeedCache.set(cacheKey, { ts: Date.now(), tracks });
  }
  return tracks;
};

const withSoftDeadline = (promise, ms = 3200, fallback = []) => Promise.race([
  promise.catch(() => fallback),
  new Promise((resolve) => setTimeout(() => resolve(fallback), ms)),
]);

export const getLatestReleases = async ({ limit = 200, filter = "All", page = 0 } = {}) => {
  const selectedFilter = String(filter || "All").trim();
  const language = selectedFilter.toLowerCase();
  const isAll = language === "all";
  const isEnglish = language === "english";
  const targetCount = Math.min(80, limit);
  const chartAndDiscoveryPromises = page === 0
    ? (isAll
      ? [
        getItunesChartFeed({ country: "in", genre: "1262", limit: 35 }),
        getItunesChartFeed({ country: "in", limit: 35 }),
        getItunesChartFeed({ country: "us", limit: 25 }),
      ]
      : isEnglish
        ? [
          getItunesChartFeed({ country: "us", limit: 40, language: "english" }),
          getItunesDiscoveryTracks({ term: "new english pop hits 2025 2026", limit: 25, country: "US", language: "english" }),
        ]
        : [
          getItunesDiscoveryTracks({ term: `${selectedFilter} latest movie songs 2025 2026`, limit: 25, country: "IN", language }),
          getItunesDiscoveryTracks({ term: `${selectedFilter} new songs 2026`, limit: 25, country: "IN", language }),
          getItunesChartFeed({ country: "in", genre: "1262", limit: 35 }),
        ])
    : [];

  const [weeklyAudius, latestJamendo, archiveLatest, ...chartCollections] = await Promise.all([
    withSoftDeadline(getAudiusTracks({
      endpoint: "/v1/tracks/trending",
      time: "week",
      limit: 100,
      page,
    }), 3800, []),
    getJamendoTracks({
      search: isAll || isEnglish ? "" : selectedFilter,
      fuzzytags: isAll || isEnglish ? [] : [selectedFilter],
      language: isEnglish ? "en" : "",
      order: "releasedate_desc",
      type: "single albumtrack",
      limit: 200,
      page,
    }),
    withSoftDeadline(getArchiveTracks({
      query: isAll || isEnglish
        ? "mediatype:(audio) AND format:(MP3)"
        : archiveLanguageQuery(selectedFilter),
      limit: 24,
      page,
      newest: true,
    }), 2800, []),
    ...chartAndDiscoveryPromises,
  ]);
  const matchesFilter = (song) => {
    const terms = languageQueries[language]?.matches || [language.replace(/-/g, " ")];
    const content = normalize([
      song.title,
      song.artist,
      song.album,
      song.tags,
      song.language,
    ].flat().join(" "));
    const languageCode = normalize(song.language);
    const languageCodes = {
      english: ["en"],
      hindi: ["hi"],
      telugu: ["te"],
      tamil: ["ta"],
      punjabi: ["pa"],
      kannada: ["kn"],
      malayalam: ["ml"],
    };
    return terms.some((term) => (` ${content} `).includes(` ${normalize(term)} `))
      || (languageCodes[language] || []).includes(languageCode);
  };
  let songs = combineSongs([...chartCollections, weeklyAudius, latestJamendo, archiveLatest], limit, language, true);
  if (!isAll) songs = songs.filter(matchesFilter);

  if (!isAll && songs.length < 40) {
    const searchTerm = selectedFilter;
    const [audiusResults, jamendoSongs, archiveSongs] = await Promise.all([
      Promise.all(["songs", "music"].map((term) => getAudiusTracks({
        endpoint: "/v1/tracks/search",
        query: `${searchTerm} ${term}`,
        sortMethod: "recent",
        limit: 100,
        page,
      }))),
      getJamendoTracks({
        search: searchTerm,
        language: isEnglish ? "en" : "",
        order: "releasedate_desc",
        type: "single albumtrack",
        limit: 200,
        page,
      }),
      getArchiveTracks({
        query: archiveLanguageQuery(searchTerm),
        limit: 24,
        page,
        newest: true,
      }),
    ]);
    songs = combineSongs([songs, ...audiusResults, jamendoSongs, archiveSongs], limit, language, true);
  }

  if (songs.length < targetCount) {
    const [globalAudius, globalJamendo, globalArchive] = await Promise.all([
      getAudiusTracks({
        endpoint: "/v1/tracks/trending",
        time: "week",
        limit: 100,
        page,
      }),
      getJamendoTracks({
        order: "releasedate_desc",
        type: "single albumtrack",
        limit: 200,
        page,
      }),
      getArchiveTracks({
        query: "mediatype:(audio) AND format:(MP3)",
        limit: 24,
        page,
        newest: true,
      }),
    ]);
    songs = combineSongs(
      [songs, globalAudius, globalJamendo, globalArchive],
      limit,
      language,
      true,
    );
  }

  upsertCatalogTracks(songs, { eraHint: "latest", languageHint: language });
  return songs;
};

export const getFeaturedAlbums = async ({ top = false, limit = 40, filter = "All" } = {}) => {
  const order = top ? "popularity_week" : "releasedate_desc";
  const query = filter === "All" ? "" : filter;
  const collections = await Promise.all([
    getJamendoAlbums({ order, limit, query }),
    getAudiusAlbums({ limit, query }),
  ]);
  return combineById(collections, limit);
};

export const getAlbumDetails = async (album) => {
  const value = typeof album === "string" ? { id: album } : album || {};
  const [source, sourceId] = parseProviderId(value.id || "");
  if (!sourceId && value.title) {
    const matches = await getJamendoAlbums({ query: value.title, limit: 10 });
    const match = matches.find((candidate) => (
      normalize(candidate.title) === normalize(value.title)
      && (!value.artist || normalize(candidate.artist) === normalize(value.artist))
    ));
    if (match) return getAlbumDetails({ ...value, ...match });
  }
  let tracks = [];
  let image = value.image || "";
  if (source === "mb" && sourceId) {
    if (!image || image === PLACEHOLDER_IMAGE) {
      image = getCoverArtArchiveUrl(sourceId);
    }
    const query = [value.artist, value.title].filter(Boolean).join(" ");
    const matchingTracks = await getProviderTracks({ query, limit: 40 });
    const normalizedArtist = normalize(value.artist || "");
    tracks = matchingTracks.filter((track) => {
      const normalizedTrackArtist = normalize(track.artist);
      return normalizedTrackArtist && (
        !normalizedArtist
        || normalizedTrackArtist.includes(normalizedArtist)
        || normalizedArtist.includes(normalizedTrackArtist)
      );
    });
  } else if (source === "jam" && sourceId) {
    const params = new URLSearchParams({
      client_id: JAMENDO_CLIENT_ID,
      format: "json",
      album_id: sourceId,
      audioformat: "mp32",
      imagesize: "500",
    });
    const data = await fetchJson(`${JAMENDO_BASE}/tracks/?${params}`);
    tracks = data?.headers?.status === "success"
      ? (data.results || []).map(mapJamendoTrack).filter((song) => song.url)
      : [];
  } else if (source === "aud" && sourceId) {
    const host = await getAudiusHost();
    if (host) {
      const params = new URLSearchParams({ app_name: AUDIUS_APP_NAME, limit: "100" });
      const data = await fetchJson(`${host}/v1/playlists/${encodeURIComponent(sourceId)}/tracks?${params}`);
      tracks = (data?.data || []).map((track) => mapAudiusTrack(track, host)).filter((song) => song.url);
    }
  }
  if ((!image || image === PLACEHOLDER_IMAGE) && value.title) {
    const matchingGroups = await searchMusicBrainzReleaseGroups({
      artist: value.artist || "",
      title: value.title,
      limit: 5,
    });
    const matchedGroup = matchingGroups.find((group) => (
      normalize(group.title) === normalize(value.title)
    )) || matchingGroups[0];
    if (matchedGroup?.id) {
      image = getCoverArtArchiveUrl(matchedGroup.id);
    }
  }
  if (tracks.length) upsertCatalogTracks(tracks);
  return { ...value, ...(image ? { image } : {}), tracks };
};

export const getFeaturedMusicians = async ({ limit = 40, filter = "All" } = {}) => combineById(
  await Promise.all([
    getJamendoArtists({ limit, query: filter === "All" ? "" : filter }),
    getAudiusArtists({ limit, query: filter === "All" ? "" : filter }),
  ]),
  limit,
);

export const searchMusicians = async (query, limit = 12) => {
  const search = String(query || "").trim();
  if (!search) return [];
  return combineById(await Promise.all([
    getMusicBrainzArtists(search, limit),
    getJamendoArtists({ limit, query: search }),
    getAudiusArtists({ limit, query: search }),
  ]), limit * 3);
};

export const getMusicianProfile = async (musician) => {
  const value = typeof musician === "string" ? { id: musician, name: musician } : musician || {};
  const [source, sourceId] = parseProviderId(value.id || "");
  if (source === "mb" && sourceId) {
    const artistUrl = `${MUSICBRAINZ_BASE}/artist/${encodeURIComponent(sourceId)}?${new URLSearchParams({
      inc: "tags",
      fmt: "json",
    })}`;
    const [artistData, releaseGroupsData, matchedTracks, jamendoArtists, audiusArtists] = await Promise.all([
      fetchMusicBrainzJson(artistUrl),
      getMusicBrainzReleaseGroups(sourceId),
      getProviderTracks({ query: value.name || "", limit: 40 }),
      getJamendoArtists({ query: value.name || "", limit: 10 }),
      getAudiusArtists({ query: value.name || "", limit: 10 }),
    ]);
    const artist = artistData?.id ? artistData : value;
    const profile = mapMusicBrainzArtist(artist);
    const providerArtist = [...jamendoArtists, ...audiusArtists].find((candidate) => (
      normalize(candidate.name) === normalize(profile.name)
    ));
    if (providerArtist?.image) profile.image = providerArtist.image;
    const normalizedArtist = normalize(profile.name);
    const tracks = matchedTracks.filter((track) => {
      const normalizedTrackArtist = normalize(track.artist);
      return normalizedTrackArtist && (
        normalizedTrackArtist.includes(normalizedArtist)
        || normalizedArtist.includes(normalizedTrackArtist)
      );
    });
    const albums = releaseGroupsData.length
      ? releaseGroupsData.map((releaseGroup) => mapMusicBrainzReleaseGroup(releaseGroup, profile.name, profile.id))
      : await enrichAlbumsWithCoverArt([], profile.name, profile.id);
    return {
      ...value,
      ...profile,
      verified: false,
      tracks,
      albums,
    };
  }
  if (source === "jam" && sourceId) {
    const albumsParams = new URLSearchParams({
      client_id: JAMENDO_CLIENT_ID,
      format: "json",
      id: sourceId,
      imagesize: "500",
    });
    const tracksParams = new URLSearchParams({
      client_id: JAMENDO_CLIENT_ID,
      format: "json",
      id: sourceId,
      audioformat: "mp32",
      imagesize: "500",
    });
    const [albumsData, tracksData] = await Promise.all([
      fetchJson(`${JAMENDO_BASE}/artists/albums/?${albumsParams}`),
      fetchJson(`${JAMENDO_BASE}/artists/tracks/?${tracksParams}`),
    ]);
    const tracks = (tracksData?.headers?.status === "success" ? tracksData.results || [] : [])
      .map(mapJamendoTrack).filter((song) => song.url);
    if (tracks.length) upsertCatalogTracks(tracks);
    const rawAlbums = (albumsData?.results || []).map(mapJamendoAlbum);
    const albums = await enrichAlbumsWithCoverArt(
      rawAlbums,
      value.name || tracks[0]?.artist || "",
      value.id || "",
    );
    return {
      ...value,
      albums,
      tracks,
    };
  }
  if (source === "aud" && sourceId) {
    const host = await getAudiusHost();
    if (host) {
      const params = new URLSearchParams({ app_name: AUDIUS_APP_NAME, limit: "100" });
      const data = await fetchJson(`${host}/v1/users/${encodeURIComponent(sourceId)}/tracks?${params}`);
      const tracks = (data?.data || []).map((track) => mapAudiusTrack(track, host)).filter((song) => song.url);
      if (tracks.length) upsertCatalogTracks(tracks);
      const albums = await enrichAlbumsWithCoverArt(
        [],
        value.name || tracks[0]?.artist || "",
        value.id || "",
      );
      return { ...value, tracks, albums };
    }
  }
  const matchingArtists = await getAudiusArtists({ limit: 10, query: value.name || "" });
  const match = matchingArtists[0];
  if (match) return getMusicianProfile(match);
  const albums = value.name ? await enrichAlbumsWithCoverArt([], value.name, value.id || "") : [];
  return { ...value, albums, tracks: [] };
};

const isPublicDomain = (metadata) => {
  const license = [metadata.licenseurl, metadata.rights]
    .flat()
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return license.includes("publicdomain")
    || license.includes("public domain")
    || license.includes("creativecommons.org/publicdomain");
};

const mapArchiveItem = (item, metadata, mp3) => {
  const creator = metadata.creator || item.creator;
  const metadataTags = metadata.subject || [];
  return {
    id: `ia-${item.identifier}`,
    title: metadata.title || item.title || item.identifier,
    artist: Array.isArray(creator) ? creator.join(", ") : creator || "Internet Archive",
    album: metadata.album || "Internet Archive",
    tags: Array.isArray(metadataTags) ? metadataTags : [metadataTags],
    duration: Number.parseInt(mp3.length, 10) || 0,
    releaseDate: item.publicdate || metadata.date || "",
    image: `${ARCHIVE_BASE}/services/img/${encodeURIComponent(item.identifier)}`,
    url: `${ARCHIVE_BASE}/download/${encodeURIComponent(item.identifier)}/${encodeURIComponent(mp3.name)}`,
    audioQuality: { bitrate: 0, format: "MP3", lossless: false },
    source: "Internet Archive",
    licenseUrl: metadata.licenseurl || "",
    royaltyFree: isPublicDomain(metadata),
    language: metadata.language || "global",
  };
};

const archiveMetadataCache = new Map();
const MAX_ARCHIVE_CONCURRENCY = 4;
let archiveActiveRequests = 0;
const archiveWaiters = [];

const withArchiveSlot = async (fn) => {
  if (archiveActiveRequests >= MAX_ARCHIVE_CONCURRENCY) {
    await new Promise((resolve) => archiveWaiters.push(resolve));
  }
  archiveActiveRequests += 1;
  try {
    return await fn();
  } finally {
    archiveActiveRequests -= 1;
    const next = archiveWaiters.shift();
    if (next) next();
  }
};

const mapWithConcurrency = async (items, concurrency, worker) => {
  const results = new Array(items.length);
  let cursor = 0;
  const runWorker = async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, runWorker));
  return results;
};

const getArchiveTracks = async ({
  query,
  limit = 12,
  page = 0,
  newest = false,
  sortBy = "",
} = {}) => {
  const OPEN_ARCHIVE_FILTER = "-access-restricted-item:true AND -collection:stream_only";
  const baseQuery = query || "mediatype:(audio) AND format:(MP3) AND (collection:opensource_audio OR collection:netlabels)";
  const sanitizedQuery = /access-restricted-item/i.test(baseQuery)
    ? baseQuery
    : `(${baseQuery}) AND ${OPEN_ARCHIVE_FILTER}`;

  const params = new URLSearchParams();
  params.set("q", sanitizedQuery);
  ["identifier", "title", "creator", "publicdate", "date", "downloads"].forEach((field) => params.append("fl[]", field));
  params.set("rows", "25");
  params.set("page", String(page + 1));
  params.set("output", "json");
  if (sortBy === "downloads" || (!newest && !sortBy)) {
    params.append("sort[]", "downloads desc");
  } else if (newest || sortBy === "publicdate") {
    params.append("sort[]", "publicdate desc");
  }

  const data = await withArchiveSlot(() => fetchJson(`${ARCHIVE_BASE}/advancedsearch.php?${params}`, 11000));
  const items = data?.response?.docs || [];
  const resolveCap = Math.min(items.length, Math.max(8, Math.min(limit, 12)));
  const itemsWithMetadata = await mapWithConcurrency(
    items.slice(0, resolveCap),
    MAX_ARCHIVE_CONCURRENCY,
    async (item) => {
      if (!item?.identifier) return null;
      let metadata = archiveMetadataCache.get(item.identifier);
      if (!metadata) {
        metadata = await withArchiveSlot(() => fetchJson(`${ARCHIVE_BASE}/metadata/${encodeURIComponent(item.identifier)}`, 7500));
        if (metadata) archiveMetadataCache.set(item.identifier, metadata);
      }
      if (!metadata) return null;
      const meta = metadata.metadata || {};
      if (meta["access-restricted-item"] === "true" || meta.access_restricted_item === "true") {
        return null;
      }
      const mp3 = metadata?.files?.find(
        (file) => file?.name?.toLowerCase().endsWith(".mp3") && file?.private !== "true" && file?.private !== true,
      );
      if (!mp3) return null;
      return mapArchiveItem(item, meta, mp3);
    },
  );
  return itemsWithMetadata.filter(Boolean).slice(0, limit);
};

const normalize = (value) => String(value || "")
  .normalize("NFKD")
  .toLowerCase()
  .replace(/\p{M}/gu, "")
  .replace(/[^\p{L}\p{N}]+/gu, " ")
  .trim();

const relevanceScore = (song, language) => {
  const matches = languageQueries[language]?.matches || [];
  if (!matches.length) return 0;
  const fields = [
    { value: normalize(song.title), score: 4 },
    { value: normalize(song.artist), score: 3 },
    { value: normalize(song.album), score: 2 },
    { value: normalize([song.tags, song.language].flat().join(" ")), score: 2 },
  ];
  return fields.reduce((score, field) => (
    score + (matches.some((match) => (` ${field.value} `).includes(` ${match} `)) ? field.score : 0)
  ), 0);
};

const combineSongs = (collections, limit = 400, language = "", newest = false) => {
  const raw = collections.flat().filter(Boolean);
  const fullFirst = [
    ...raw.filter((song) => !song.isPreviewOnly && song.playability !== "preview"),
    ...raw.filter((song) => song.isPreviewOnly || song.playability === "preview"),
  ];
  const deduped = dedupeTracks(fullFirst);
  const ranked = deduped.map((song, index) => ({
    song,
    index,
    isPreview: Boolean(song.isPreviewOnly || song.playability === "preview"),
    dateMs: Date.parse(song.releaseDate || "") || 0,
    score: relevanceScore(song, language),
  }));
  return ranked
    .sort((left, right) => {
      if (newest) {
        // Prioritize actual recent 2025/2026 releases (chart + stream) first so latest songs lead cleanly.
        if (left.dateMs !== right.dateMs) return right.dateMs - left.dateMs;
        if (left.isPreview !== right.isPreview) return Number(left.isPreview) - Number(right.isPreview);
        return right.score - left.score || left.index - right.index;
      }
      if (right.score !== left.score) return right.score - left.score;
      const leftChartBoost = left.song.chartRank ? Math.max(0, 40 - left.song.chartRank) : 0;
      const rightChartBoost = right.song.chartRank ? Math.max(0, 40 - right.song.chartRank) : 0;
      if (leftChartBoost !== rightChartBoost) return rightChartBoost - leftChartBoost;
      if (left.dateMs !== right.dateMs && (left.dateMs >= Date.parse("2025-01-01") || right.dateMs >= Date.parse("2025-01-01"))) {
        return right.dateMs - left.dateMs;
      }
      if (left.isPreview !== right.isPreview) return Number(left.isPreview) - Number(right.isPreview);
      return left.index - right.index;
    })
    .slice(0, limit)
    .map(({ song }) => song);
};

const archiveLanguageQuery = (language) => (
  `(${language} songs OR ${language} music) AND mediatype:(audio) AND format:(MP3)`
);

const archiveClassicLanguageQuery = (language) => (
  `(${language} classic OR ${language} old OR ${language} retro OR ${language} songs) AND mediatype:(audio) AND format:(MP3)`
);

const getWeeklyRiserRequests = ({ language = "", limit = 200, page = 0 } = {}) => [
  ...(page === 0
    ? [
      getItunesChartFeed({ country: "in", genre: "1262", limit: 35 }),
      getItunesChartFeed({ country: "in", limit: 35 }),
      getItunesChartFeed({ country: "us", limit: 25 }),
    ]
    : []),
  getAudiusTracks({
    endpoint: "/v1/tracks/trending",
    time: "week",
    limit: Math.min(100, limit),
    page,
  }),
  getJamendoTracks({ language, order: "listens_week_desc", limit: Math.min(200, limit), page }),
  getJamendoTracks({ language, order: "buzzrate_desc", limit: Math.min(200, limit), page }),
];

const getLanguageTracks = async (language, { newest = false, limit = 160, page = 0 } = {}) => {
  const languageKey = language.toLowerCase();
  const releaseWindow = getRollingReleaseWindow();
  const releaseOptions = newest
    ? {
      datebetween: `${releaseWindow.start}_${releaseWindow.end}`,
      type: "single albumtrack",
    }
    : {};
  const order = newest ? "releasedate_desc" : "popularity_week";
  const audiusSortMethod = newest ? "recent" : "";
  const weeklyRequests = newest
    ? []
    : getWeeklyRiserRequests({
      language: languageKey === "english" ? "en" : "",
      limit,
      page,
    });

  if (languageKey === "all" && !newest) {
    const songs = combineSongs(await Promise.all(weeklyRequests), limit);
    upsertCatalogTracks(songs, { eraHint: "latest" });
    return songs;
  }

  if (languageKey === "electronic" || languageKey === "hip-hop") {
    const query = languageKey === "hip-hop" ? "hip hop" : languageKey;
    const songs = combineSongs(await Promise.all([
      getAudiusTracks({
        endpoint: "/v1/tracks/search",
        query: `${query} music`,
        sortMethod: audiusSortMethod,
        limit: 100,
        page,
      }),
      getJamendoTracks({
        search: query,
        fuzzytags: [query],
        order,
        limit: 200,
        page,
        ...releaseOptions,
      }),
    ]), limit);
    upsertCatalogTracks(songs, { eraHint: newest ? "latest" : "", languageHint: languageKey });
    return songs;
  }

  const requests = languageKey === "english"
    ? [
      ...(page === 0
        ? [
          getItunesChartFeed({ country: "us", limit: 35, language: "english" }),
          getItunesDiscoveryTracks({ term: "english hits 2025 2026", media: "music", limit: 25, country: "US", language: "english" }),
        ]
        : []),
      getAudiusTracks({
        endpoint: "/v1/tracks/search",
        query: "english music",
        sortMethod: audiusSortMethod,
        limit: 100,
        page,
      }),
      getJamendoTracks({ language: "en", order, limit: 200, page, ...releaseOptions }),
    ]
    : (() => {
      if (languageKey === "all") {
        return [
          ...(page === 0
            ? [
              getItunesChartFeed({ country: "in", genre: "1262", limit: 35 }),
              getItunesChartFeed({ country: "in", limit: 35 }),
              getItunesChartFeed({ country: "us", limit: 25 }),
              getItunesDiscoveryTracks({ term: "latest indian hits 2025 2026", media: "music", limit: 25, country: "IN", language: "global" }),
            ]
            : []),
          getJamendoTracks({ order, limit: 200, page, ...releaseOptions }),
          getAudiusTracks({
            endpoint: "/v1/tracks/search",
            query: newest ? "music" : "",
            sortMethod: audiusSortMethod,
            limit: 100,
            page,
          }),
        ];
      }
      const { search } = languageQueries[languageKey] || languageQueries.hindi;
      return [
        ...(page === 0
          ? [
            getItunesDiscoveryTracks({
              term: `${search} latest songs 2025 2026`,
              media: "music",
              limit: 25,
              country: "IN",
              language: languageKey,
            }),
            getItunesDiscoveryTracks({
              term: `${search} songs`,
              media: "music",
              limit: 25,
              country: "IN",
              language: languageKey,
            }),
          ]
          : []),
        getAudiusTracks({
          endpoint: "/v1/tracks/search",
          query: `${search} music`,
          sortMethod: audiusSortMethod,
          limit: 100,
          page,
        }),
        getAudiusTracks({
          endpoint: "/v1/tracks/search",
          query: `${search} songs`,
          sortMethod: audiusSortMethod,
          limit: 100,
          page,
        }),
        getJamendoTracks({ search, order, limit: 200, page, ...releaseOptions }),
        getJamendoTracks({ fuzzytags: [search, "indian"], order, limit: 200, page, ...releaseOptions }),
        getArchiveTracks({ query: archiveLanguageQuery(search), limit: 24, page, newest }),
      ];
    })();

  const songs = combineSongs(
    await Promise.all([...requests, ...weeklyRequests]),
    limit,
    languageKey,
    newest,
  );
  const filtered = newest ? songs.filter((song) => isInReleaseWindow(song, releaseWindow)) : songs;
  const result = newest && filtered.length < 20 ? songs.slice(0, limit) : filtered;
  upsertCatalogTracks(result, { eraHint: newest ? "latest" : "", languageHint: languageKey });
  return result;
};

const getProviderTracks = async ({ query = "", limit = 200, page = 0, newest = false, era = "all" } = {}) => {
  const releaseWindow = getRollingReleaseWindow();
  const eraKey = String(era || "all").toLowerCase();
  const datebetween = eraKey === "latest"
    ? "2025-01-01_2026-12-31"
    : eraKey === "2010s"
      ? "2010-01-01_2019-12-31"
      : eraKey === "classics"
        ? "1990-01-01_2009-12-31"
        : newest
          ? `${releaseWindow.start}_${releaseWindow.end}`
          : "";
  const extraFuzzyTags = eraKey === "instrumental"
    ? ["instrumental", "remix", "lofi"]
    : styleTags.filter((tag) => query.toLowerCase().includes(tag));
  const [jamendo, audius, archive] = await Promise.all([
    getJamendoTracks({
      search: query,
      fuzzytags: extraFuzzyTags,
      order: newest || eraKey === "latest" ? "releasedate_desc" : "popularity_total",
      datebetween,
      type: "single albumtrack",
      limit: 200,
      page,
    }),
    getAudiusTracks({
      endpoint: query || newest ? "/v1/tracks/search" : "/v1/tracks/trending",
      query: query || (newest ? "music" : ""),
      sortMethod: newest || eraKey === "latest" ? "recent" : "",
      time: newest || query ? "" : (eraKey === "classics" ? "allTime" : "week"),
      limit: 100,
      page,
    }),
    newest && !query
      ? Promise.resolve([])
      : getArchiveTracks({
        query: query
          ? `${query} AND mediatype:(audio) AND format:(MP3)`
          : "mediatype:(audio) AND format:(MP3)",
        limit: 24,
        page,
        newest: newest || eraKey === "latest",
        sortBy: eraKey === "latest" ? "publicdate" : "downloads",
      }),
  ]);
  const songs = combineSongs([jamendo, audius, archive], limit, "", newest || eraKey === "latest");
  const result = newest && songs.some((song) => isInReleaseWindow(song, releaseWindow))
    ? songs.filter((song) => isInReleaseWindow(song, releaseWindow))
    : songs;
  upsertCatalogTracks(result, { eraHint: eraKey !== "all" ? eraKey : (newest ? "latest" : "") });
  return result;
};

export const fetchDeepSongPool = async ({
  language = "all",
  page = 0,
  era = "all",
  limit = 600,
  onBatch,
} = {}) => {
  const languageKey = String(language || "all").trim().toLowerCase();
  const eraKey = String(era || "all").trim().toLowerCase();
  const isAllLang = languageKey === "all";
  const isEnglish = languageKey === "english" || languageKey === "en";
  const searchTerm = isAllLang ? "" : (languageQueries[languageKey]?.search || languageKey);

  const tasks = [];
  const enqueue = (promise, eraHint) => {
    tasks.push(
      promise
        .then((tracks) => {
          const tagged = (tracks || []).map((track) => ({
            ...track,
            eraTags: classifyTrackEras(track, eraHint),
          }));
          if (tagged.length) {
            upsertCatalogTracks(tagged, { eraHint, languageHint: languageKey });
          }
          return tagged;
        })
        .catch(() => []),
    );
  };

  if (eraKey === "all" || eraKey === "latest" || eraKey === "2025-2026") {
    enqueue(getJamendoTracks({
      search: isAllLang || isEnglish ? "" : searchTerm,
      fuzzytags: isAllLang || isEnglish ? [] : [searchTerm],
      language: isEnglish ? "en" : "",
      order: "releasedate_desc",
      type: "single albumtrack",
      limit: 200,
      page,
    }), "latest");

    enqueue(getAudiusTracks({
      endpoint: "/v1/tracks/trending",
      time: "week",
      limit: 100,
      page,
    }), "latest");

    if (!isAllLang) {
      enqueue(getAudiusTracks({
        endpoint: "/v1/tracks/search",
        query: `${searchTerm} music`,
        sortMethod: "recent",
        limit: 100,
        page,
      }), "latest");
    }

    enqueue(getArchiveTracks({
      query: searchTerm ? archiveLanguageQuery(searchTerm) : "mediatype:(audio) AND format:(MP3)",
      limit: 24,
      page,
      newest: true,
      sortBy: "publicdate",
    }), "latest");
  }

  if (eraKey === "all" || eraKey === "classics" || eraKey === "2010s") {
    const classicWindow = eraKey === "2010s"
      ? "2010-01-01_2019-12-31"
      : eraKey === "classics"
        ? "1990-01-01_2009-12-31"
        : "1990-01-01_2022-12-31";
    const classicHint = eraKey === "2010s" ? "2010s" : "classics";

    enqueue(getJamendoTracks({
      search: isAllLang || isEnglish ? "" : searchTerm,
      language: isEnglish ? "en" : "",
      order: "popularity_total",
      type: "single albumtrack",
      limit: 200,
      page,
    }), classicHint);

    enqueue(getJamendoTracks({
      search: isAllLang || isEnglish ? "" : searchTerm,
      language: isEnglish ? "en" : "",
      datebetween: classicWindow,
      order: "listens_total",
      type: "single albumtrack",
      limit: 200,
      page,
    }), classicHint);

    enqueue(getAudiusTracks({
      endpoint: "/v1/tracks/trending",
      time: "allTime",
      limit: 100,
      page,
    }), classicHint);

    if (eraKey === "all" || eraKey === "2010s") {
      enqueue(getAudiusTracks({
        endpoint: "/v1/tracks/trending",
        time: "month",
        limit: 100,
        page,
      }), eraKey === "2010s" ? "2010s" : "");
    }

    if (!isAllLang) {
      enqueue(getAudiusTracks({
        endpoint: "/v1/tracks/search",
        query: `${searchTerm} classic hits`,
        limit: 100,
        page,
      }), classicHint);
    }

    enqueue(getArchiveTracks({
      query: searchTerm ? archiveClassicLanguageQuery(searchTerm) : "mediatype:(audio) AND format:(MP3)",
      limit: 24,
      page,
      newest: false,
      sortBy: "downloads",
    }), classicHint);
  }

  if (eraKey === "instrumental") {
    enqueue(getJamendoTracks({
      search: searchTerm,
      fuzzytags: ["instrumental", "electronic", "lofi", "ambient"],
      order: "popularity_total",
      type: "single albumtrack",
      limit: 200,
      page,
    }), "instrumental");

    enqueue(getJamendoTracks({
      search: searchTerm,
      fuzzytags: ["remix", "acoustic", "chill"],
      order: "releasedate_desc",
      type: "single albumtrack",
      limit: 200,
      page,
    }), "instrumental");

    enqueue(getAudiusTracks({
      endpoint: "/v1/tracks/search",
      query: [searchTerm, "instrumental remix lofi"].filter(Boolean).join(" "),
      limit: 100,
      page,
    }), "instrumental");

    enqueue(getArchiveTracks({
      query: `${searchTerm ? `${searchTerm} AND ` : ""}(instrumental OR remix OR acoustic) AND mediatype:(audio) AND format:(MP3)`,
      limit: 24,
      page,
      newest: false,
      sortBy: "downloads",
    }), "instrumental");
  }

  const collected = [];
  if (onBatch) {
    await Promise.all(tasks.map((task) => task.then((batch) => {
      if (batch.length) {
        collected.push(batch);
        onBatch(dedupeTracks(collected.flat()).slice(0, limit));
      }
      return batch;
    })));
  } else {
    const results = await Promise.all(tasks);
    collected.push(...results);
  }

  const tracks = dedupeTracks(collected.flat()).slice(0, limit);
  return {
    tracks,
    page,
    hasMore: tracks.length >= 25,
  };
};

const catalogLanguage = (language = "hindi") => {
  const key = String(language || "hindi").trim().toLowerCase();
  return key === "en" ? "english" : key;
};

const getMusicBrainzArtistsByLanguage = async (language) => {
  if (language === "all") return [];
  const languageTag = languageQueries[language]?.search || language;
  const params = new URLSearchParams({
    query: language === "english" ? `tag:${languageTag}` : `area:India AND tag:${languageTag}`,
    fmt: "json",
    limit: "20",
  });
  const data = await fetchMusicBrainzJson(`${MUSICBRAINZ_BASE}/artist/?${params}`);
  return (data?.artists || []).map((artist) => ({
    id: artist.id ? `mb-${artist.id}` : "",
    name: artist.name || "",
    image: PLACEHOLDER_IMAGE,
    region: artist.area?.name || artist.begin_area?.name || "",
  })).filter((artist) => artist.name);
};

const getAudiusUsersByLanguage = async (language) => {
  if (language === "all") return [];
  const host = await getAudiusHost();
  if (!host) return [];

  const query = languageQueries[language]?.search || language;
  const params = new URLSearchParams({
    app_name: AUDIUS_APP_NAME,
    query,
    limit: "20",
  });
  const data = await fetchJson(`${host}/v1/users/search?${params}`);
  return (data?.data || []).map((user) => {
    const artwork = user.profile_picture?.["480x480"] || user.profile_picture?.["150x150"];
    return {
      id: user.id ? `aud-user-${user.id}` : "",
      name: user.name || user.handle || "",
      image: normalizeAudiusArtwork(artwork),
      region: user.location || "",
    };
  }).filter((artist) => artist.name);
};

const getJamendoArtistsByLanguage = async (language) => {
  if (language === "all") return [];
  const tag = languageQueries[language]?.search || language;
  const params = new URLSearchParams({
    client_id: JAMENDO_CLIENT_ID,
    format: "json",
    order: "popularity_total_desc",
    limit: "20",
    imagesize: "300",
    tags: tag,
  });
  const data = await fetchJson(`${JAMENDO_BASE}/artists/musicinfo/?${params}`);
  if (data?.headers?.status !== "success") {
    if (data?.headers?.error_message) console.warn("Jamendo artist API:", data.headers.error_message);
    return [];
  }
  return (data.results || []).map((artist) => ({
    id: artist.id ? `jam-artist-${artist.id}` : "",
    name: artist.name || "",
    image: artist.image || PLACEHOLDER_IMAGE,
    region: "",
  })).filter((artist) => artist.name);
};

const fallbackArtists = {
  hindi: ["Arijit Singh", "Shreya Ghoshal", "A. R. Rahman", "Sunidhi Chauhan"],
  telugu: ["S. P. Balasubrahmanyam", "Sid Sriram", "Devi Sri Prasad", "M. M. Keeravani"],
  punjabi: ["Diljit Dosanjh", "Sidhu Moose Wala", "Gurdas Maan", "Amrinder Gill"],
  tamil: ["Anirudh Ravichander", "A. R. Rahman", "Ilaiyaraaja", "Sid Sriram"],
  english: ["Taylor Swift", "The Weeknd", "Adele", "Ed Sheeran"],
  all: ["A. R. Rahman", "Arijit Singh", "Taylor Swift", "The Weeknd"],
};

const radioStationCatalog = {
  hindi: [
    { id: "chill-indie", name: "Hindi Chill & Indie Radio", description: "Soft Hindi favorites and independent discoveries.", query: "hindi chill indie" },
    { id: "melody-mass", name: "Hindi Melody & Mass Radio", description: "Bollywood melodies and high-energy crowd favorites.", query: "hindi bollywood melody dance" },
    { id: "late-night", name: "Late Night Lo-Fi Radio", description: "Laid-back Hindi and global lo-fi for the late hours.", query: "hindi lofi chill" },
  ],
  english: [
    { id: "global-hits", name: "Global 320kbps Hit Radio", description: "Popular global tracks and new discoveries.", query: "english pop global hits" },
    { id: "chill-indie", name: "English Chill & Indie Radio", description: "New indie finds and relaxed alternative sounds.", query: "english chill indie" },
    { id: "late-night", name: "Late Night Lo-Fi Radio", description: "A mellow mix for winding down.", query: "english lofi chill" },
  ],
  telugu: [
    { id: "melody-mass", name: "Telugu Melody & Mass Radio", description: "Telugu melodies alongside dance-floor favorites.", query: "telugu melody mass songs" },
    { id: "hits", name: "Telugu Hits Radio", description: "Popular Telugu music and fresh releases.", query: "telugu hits music" },
    { id: "late-night", name: "Telugu Late Night Lo-Fi", description: "Chill Telugu-inspired sounds for the night.", query: "telugu lofi chill" },
  ],
  tamil: [
    { id: "beats", name: "Tamil Beats Radio", description: "Tamil hits, film melodies, and upbeat beats.", query: "tamil beats hits" },
    { id: "melody", name: "Tamil Melody Radio", description: "A flowing selection of Tamil melodies.", query: "tamil melody songs" },
    { id: "late-night", name: "Tamil Late Night Lo-Fi", description: "Mellow Tamil and lo-fi sounds.", query: "tamil lofi chill" },
  ],
  punjabi: [
    { id: "bass", name: "Punjabi Bass Radio", description: "Punjabi bass, bhangra, and high-energy tracks.", query: "punjabi bass bhangra" },
    { id: "hits", name: "Punjabi Hits Radio", description: "Popular Punjabi artists and new favorites.", query: "punjabi hits music" },
    { id: "late-night", name: "Punjabi Late Night Lo-Fi", description: "Relaxed Punjabi and global lo-fi.", query: "punjabi lofi chill" },
  ],
  electronic: [
    { id: "dance", name: "Electronic Dance Remix Radio", description: "Club-ready remixes and energetic electronic tracks.", query: "electronic dance remix" },
    { id: "bass", name: "Electronic Bass Radio", description: "Deep bass and high-energy electronic sounds.", query: "electronic bass dance" },
    { id: "late-night", name: "Electronic Late Night Lo-Fi", description: "Mellow electronic and lo-fi textures.", query: "electronic lofi chill" },
  ],
  "hip-hop": [
    { id: "global-rap", name: "Global Hip-Hop Radio", description: "Hip-hop tracks and independent rap discoveries.", query: "hip-hop rap" },
    { id: "chill-rap", name: "Chill Rap & Lo-Fi Radio", description: "Low-key rap and laid-back beats.", query: "hip-hop chill lofi" },
    { id: "energy", name: "Hip-Hop Energy Radio", description: "Upbeat tracks to keep you moving.", query: "hip-hop upbeat" },
  ],
  all: [
    { id: "global-hits", name: "Global 320kbps Hit Radio", description: "Popular global tracks and rising favorites.", query: "global pop hits" },
    { id: "late-night", name: "Late Night Lo-Fi Radio", description: "Relaxed sounds for a quieter moment.", query: "lofi chill ambient" },
    { id: "indie", name: "Global Indie Discovery", description: "Independent artists and fresh discoveries.", query: "indie alternative" },
  ],
};

export const getArtistsByLanguage = async (language = "hindi") => {
  const key = catalogLanguage(language);
  const results = await Promise.allSettled([
    getLanguageTracks(key, { limit: 30 }),
    getMusicBrainzArtistsByLanguage(key),
    getAudiusUsersByLanguage(key),
    getJamendoArtistsByLanguage(key),
  ]);
  const [tracks = [], musicBrainzArtists = [], audiusArtists = [], jamendoArtists = []] = results
    .map((result) => result.status === "fulfilled" ? result.value : []);
  const imagesByName = new Map(
    tracks
      .filter((song) => song.artist && song.image && song.image !== PLACEHOLDER_IMAGE)
      .map((song) => [normalize(song.artist), song.image]),
  );
  const seen = new Set();
  const artists = [...tracks.map((song) => ({
    id: `artist-${normalize(song.artist).replace(/\s+/g, "-")}`,
    name: song.artist,
    image: song.image || PLACEHOLDER_IMAGE,
    region: "",
  })), ...audiusArtists, ...jamendoArtists, ...musicBrainzArtists].filter((artist) => {
    const nameKey = normalize(artist.name);
    if (!nameKey || seen.has(nameKey)) return false;
    seen.add(nameKey);
    return true;
  }).map((artist) => ({
    ...artist,
    image: imagesByName.get(normalize(artist.name)) || artist.image || PLACEHOLDER_IMAGE,
  }));
  const fallback = fallbackArtists[key] || fallbackArtists.all;
  return (artists.length ? artists : fallback.map((name, index) => ({
    id: `artist-${key}-${index + 1}`,
    name,
    image: PLACEHOLDER_IMAGE,
    region: "",
  }))).slice(0, 20);
};

export const getTopCharts = async (language = "hindi", { page = 0, limit = 100 } = {}) => {
  const key = catalogLanguage(language);
  let songs = await getLanguageTracks(key, { limit, page });

  if (!songs.length && key === "all") songs = await getProviderTracks({ limit, page });
  if (songs.length < limit) {
    const deep = await fetchDeepSongPool({ language: key, page, era: "all", limit });
    songs = dedupeTracks([...songs, ...deep.tracks]);
  }

  const storageKey = `nishu_charts_${key}`;
  let previousRanks = {};
  if (typeof localStorage !== "undefined") {
    try {
      const savedRanks = JSON.parse(localStorage.getItem(storageKey) || "{}");
      previousRanks = savedRanks && typeof savedRanks === "object" && !Array.isArray(savedRanks)
        ? savedRanks
        : {};
    } catch (error) {
      console.warn("Could not read previous chart ranks:", error);
    }
  }
  const rankOffset = page * limit;
  const currentRanks = page === 0 ? {} : { ...previousRanks };
  const rankedSongs = songs.slice(0, limit).map((song, index) => {
    const rank = rankOffset + index + 1;
    const oldRank = previousRanks[song.id];
    currentRanks[song.id] = rank;
    const rankMovement = oldRank === undefined
      ? "NEW"
      : oldRank > rank ? "▲" : oldRank < rank ? "▼" : "•";
    return { ...song, rank, rankMovement };
  });
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(storageKey, JSON.stringify(currentRanks));
    } catch (error) {
      console.warn("Could not save chart ranks:", error);
    }
  }
  upsertCatalogTracks(rankedSongs, { languageHint: key });
  return rankedSongs;
};

export const getLanguageRadioStations = (language = "hindi") => {
  const key = catalogLanguage(language);
  const catalog = radioStationCatalog[key] || radioStationCatalog.all;
  return catalog.map((station) => ({
    ...station,
    id: `${key}-${station.id}`,
    language: key,
    image: PLACEHOLDER_IMAGE,
  }));
};

const RADIO_BROWSER_SERVERS = [
  "https://de1.api.radio-browser.info",
  "https://nl1.api.radio-browser.info",
  "https://fr1.api.radio-browser.info",
];

const radioBrowserFilters = {
  hindi: { tag: "hindi" },
  telugu: { tag: "telugu" },
  tamil: { tag: "tamil" },
  punjabi: { tag: "punjabi" },
  english: { language: "english", tag: "pop" },
  electronic: { tag: "electronic" },
  "hip-hop": { tag: "hiphop" },
  all: { tag: "music" },
};

const isPlayableRadioStream = (station) => {
  const url = String(station?.url_resolved || "").trim();
  if (!/^https?:\/\//i.test(url)) return false;
  try {
    new URL(url);
  } catch {
    return false;
  }
  if (Number(station?.hls) === 1) return false;
  if (/\.(pls|m3u|m3u8|asx|xspf)(\?|#|$)/i.test(url)) return false;
  const codec = String(station?.codec || "").trim().toLowerCase();
  if (!codec || codec === "unknown") return true;
  return /^(mp3|aac|aac\+|ogg|opus|flac|vorbis|mpeg|mp4)/.test(codec);
};

const mapRadioBrowserStation = (station, language) => {
  const tags = station.tags
    ? station.tags.split(",").map((t) => t.trim()).filter(Boolean)
    : [];
  const tagSummary = tags.slice(0, 3).join(", ");
  const title = station.name?.trim() || "Live Radio";
  const bitrate = Number(station.bitrate) || 128;
  const codec = station.codec || "MP3";
  const favicon = String(station.favicon || "").trim();
  return {
    id: `rb-${station.stationuuid}`,
    stationuuid: station.stationuuid,
    title,
    name: title,
    artist: [station.country, station.language].filter(Boolean).join(" · ") || "Live Broadcast",
    album: tagSummary || "Live Radio",
    description: [
      tagSummary,
      station.bitrate ? `${station.bitrate}kbps ${station.codec || ""}`.trim() : "",
    ].filter(Boolean).join(" • ") || "Live radio stream",
    country: station.country || "",
    language: station.language || language,
    tags,
    bitrate,
    codec,
    url: String(station.url_resolved || "").trim(),
    image: /^https:\/\//i.test(favicon) ? favicon : PLACEHOLDER_IMAGE,
    audioQuality: {
      bitrate,
      format: station.codec || "LIVE",
      lossless: false,
    },
    source: "Live Radio",
    isLive: true,
    live: true,
    streamType: "live",
  };
};

export const getLiveRadioStations = async (language = "all") => {
  const key = catalogLanguage(language || "all");
  const filter = radioBrowserFilters[key] || { tag: key || "music" };
  const params = new URLSearchParams({
    hidebroken: "true",
    order: "votes",
    reverse: "true",
    limit: "30",
    ...filter,
  });

  const isHttpsContext = typeof window !== "undefined" && window.location?.protocol === "https:";
  for (const server of RADIO_BROWSER_SERVERS) {
    const data = await fetchJson(`${server}/json/stations/search?${params}`, 8000);
    if (!Array.isArray(data) || !data.length) continue;
    const playable = data.filter(isPlayableRadioStream);
    const httpsStations = playable.filter((station) => /^https:\/\//i.test(String(station.url_resolved || "").trim()));
    const preferred = httpsStations.length
      ? httpsStations
      : (isHttpsContext ? [] : playable);
    if (preferred.length) {
      return preferred.map((station) => mapRadioBrowserStation(station, key));
    }
  }

  return getLanguageRadioStations(key).map((station) => ({
    ...station,
    title: station.title || station.name || "Live Radio",
    source: "Live Radio",
    isLive: Boolean(station.url),
    live: Boolean(station.url),
  }));
};

const LRCLIB_BASE = "https://lrclib.net/api";

const parseLrcLines = (lrc = "") => {
  if (!lrc || typeof lrc !== "string") return [];
  const lines = [];
  const timestampRegex = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  for (const rawLine of lrc.split(/\r?\n/)) {
    const matches = [...rawLine.matchAll(timestampRegex)];
    if (!matches.length) continue;
    const text = rawLine.replace(timestampRegex, "").trim();
    if (!text) continue;
    for (const match of matches) {
      const minutes = Number.parseInt(match[1], 10) || 0;
      const seconds = Number.parseInt(match[2], 10) || 0;
      const fracRaw = match[3] || "";
      const frac = fracRaw
        ? Number.parseInt(fracRaw, 10) / (10 ** fracRaw.length)
        : 0;
      lines.push({
        time: Math.round((minutes * 60 + seconds + frac) * 1000) / 1000,
        text,
      });
    }
  }
  return lines.sort((left, right) => left.time - right.time);
};

const parsePlainLyricsLines = (plain = "") => {
  if (!plain || typeof plain !== "string") return [];
  return plain
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((text) => ({ time: null, text }));
};

const fetchLyricsJson = async (url, signal, timeout = 8000) => {
  if (signal?.aborted) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      cache: "no-store",
    });
    if (response.status === 404 || !response.ok) return null;
    return await response.json();
  } catch (error) {
    if (error?.name !== "AbortError") {
      console.warn("Lyrics API request failed:", error);
    }
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
};

export const getSyncedLyrics = async (
  { title = "", artist = "", album = "", duration = 0 } = {},
  { signal } = {},
) => {
  const emptyResult = { syncedLines: [], plainLines: [], lines: [], isSynced: false };
  const trackName = String(title || "").trim();
  const artistName = String(artist || "").trim();
  const albumName = String(album || "").trim();
  const roundedDuration = Math.round(Number(duration) || 0);

  if (!trackName && !artistName) return emptyResult;
  if (signal?.aborted) return emptyResult;

  let record = null;
  const ignoreAlbum = !albumName || /^(single|internet archive|open music|live radio|unknown)$/i.test(albumName);
  if (trackName && artistName) {
    const params = new URLSearchParams({
      track_name: trackName,
      artist_name: artistName,
    });
    if (!ignoreAlbum) params.set("album_name", albumName);
    if (roundedDuration > 0) params.set("duration", String(roundedDuration));
    const direct = await fetchLyricsJson(`${LRCLIB_BASE}/get?${params}`, signal);
    if (direct && (direct.syncedLyrics || direct.plainLyrics)) {
      record = direct;
    }
  }

  if (!record && !signal?.aborted) {
    const searchQuery = [trackName, artistName].filter(Boolean).join(" ");
    if (searchQuery) {
      const results = await fetchLyricsJson(
        `${LRCLIB_BASE}/search?q=${encodeURIComponent(searchQuery)}`,
        signal,
      );
      if (Array.isArray(results)) {
        record = results.find((item) => item?.syncedLyrics?.trim() || item?.plainLyrics?.trim()) || null;
      }
    }
  }

  if (!record) return emptyResult;

  const syncedLines = parseLrcLines(record.syncedLyrics);
  const plainLines = parsePlainLyricsLines(record.plainLyrics);
  return {
    syncedLines,
    plainLines,
    lines: syncedLines.length ? syncedLines : plainLines,
    isSynced: syncedLines.length > 0,
  };
};

export const getBestOfYear = async (year = 2026, language = "hindi") => {
  const key = catalogLanguage(language);
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const languageQuery = languageQueries[key]?.search || (key === "all" ? "" : key);
  const [jamendo, audius] = await Promise.all([
    getJamendoTracks({
      search: key === "english" || key === "all" ? "" : languageQuery,
      language: key === "english" ? "en" : "",
      order: "popularity_total",
      datebetween: `${yearStart}_${yearEnd}`,
      type: "single albumtrack",
      limit: 200,
    }),
    getAudiusTracks({
      endpoint: "/v1/tracks/search",
      query: [languageQuery, year, "music"].filter(Boolean).join(" "),
      sortMethod: "recent",
      limit: 100,
    }),
  ]);
  const yearSongs = combineSongs([jamendo, audius], 100, key)
    .filter((song) => String(song.releaseDate || "").slice(0, 4) === String(year));
  upsertCatalogTracks(yearSongs, { eraHint: year >= 2025 ? "latest" : "", languageHint: key });
  return yearSongs;
};

export const getFreeMusic = (limit = 200, page = 0) => getProviderTracks({
  limit,
  page,
});

export const searchDeepSongs = async ({
  query = "",
  era = "all",
  page = 0,
  limit = 300,
  onBatch,
} = {}) => {
  const search = String(query || "").trim();
  const eraKey = String(era || "all").toLowerCase();

  if (!search) {
    const deep = await fetchDeepSongPool({
      language: "all",
      page,
      era: eraKey,
      limit,
      onBatch: (tracks) => onBatch?.({ tracks, albums: [], musicians: [] }),
    });
    return { tracks: deep.tracks, albums: [], musicians: [] };
  }

  const eraSuffix = eraKey === "classics"
    ? "classic"
    : eraKey === "2010s"
      ? "2010s"
      : eraKey === "instrumental"
        ? "instrumental remix"
        : "";
  const effectiveQuery = eraSuffix && !search.toLowerCase().includes(eraSuffix)
    ? `${search} ${eraSuffix}`
    : search;

  const datebetween = eraKey === "latest"
    ? "2025-01-01_2026-12-31"
    : eraKey === "2010s"
      ? "2010-01-01_2019-12-31"
      : eraKey === "classics"
        ? "1990-01-01_2009-12-31"
        : "";
  const matchedStyleTags = styleTags.filter((tag) => search.toLowerCase().includes(tag));
  const fuzzytags = eraKey === "instrumental"
    ? [...new Set([...matchedStyleTags, "instrumental", "remix", "lofi"])]
    : matchedStyleTags;

  let streamedTracks = [];
  let streamedAlbums = [];
  let streamedMusicians = [];

  const emitProgress = () => {
    onBatch?.({
      tracks: dedupeTracks(streamedTracks).slice(0, limit),
      albums: combineById([streamedAlbums], 24),
      musicians: combineById([streamedMusicians], 24),
    });
  };

  const trackPromises = [
    getAudiusTracks({
      endpoint: "/v1/tracks/search",
      query: effectiveQuery,
      sortMethod: eraKey === "latest" ? "recent" : "",
      limit: 100,
      page,
    }).then((tracks) => {
      const tagged = tracks.map((track) => ({ ...track, eraTags: classifyTrackEras(track, eraKey) }));
      upsertCatalogTracks(tagged, { eraHint: eraKey });
      streamedTracks = dedupeTracks([...streamedTracks, ...tagged]);
      emitProgress();
      return tagged;
    }),
    getJamendoTracks({
      search,
      fuzzytags,
      order: eraKey === "latest" ? "releasedate_desc" : "popularity_total",
      datebetween,
      type: "single albumtrack",
      limit: 200,
      page,
    }).then((tracks) => {
      const tagged = tracks.map((track) => ({ ...track, eraTags: classifyTrackEras(track, eraKey) }));
      upsertCatalogTracks(tagged, { eraHint: eraKey });
      streamedTracks = dedupeTracks([...streamedTracks, ...tagged]);
      emitProgress();
      return tagged;
    }),
    getArchiveTracks({
      query: `${effectiveQuery} AND mediatype:(audio) AND format:(MP3)`,
      limit: 28,
      page,
      newest: eraKey === "latest",
      sortBy: eraKey === "latest" ? "publicdate" : "downloads",
    }).then((tracks) => {
      const tagged = tracks.map((track) => ({ ...track, eraTags: classifyTrackEras(track, eraKey) }));
      upsertCatalogTracks(tagged, { eraHint: eraKey });
      streamedTracks = dedupeTracks([...streamedTracks, ...tagged]);
      emitProgress();
      return tagged;
    }),
    ...(page === 0
      ? [getItunesDiscoveryTracks({
        term: effectiveQuery,
        media: "music",
        limit: 25,
        country: "IN",
      }).then((tracks) => {
        const playable = tracks
          .filter((track) => track?.url)
          .map((track) => ({ ...track, eraTags: classifyTrackEras(track, eraKey) }));
        streamedTracks = dedupeTracks([...streamedTracks, ...playable]);
        emitProgress();
        return playable;
      })]
      : []),
  ];

  const metaPromises = page === 0
    ? [
      Promise.all([
        getJamendoAlbums({ query: search, limit: 20 }),
        getAudiusAlbums({ query: search, limit: 20 }),
      ]).then((collections) => {
        streamedAlbums = combineById(collections, 24);
        emitProgress();
        return streamedAlbums;
      }),
      searchMusicians(search, 12).then((musicians) => {
        streamedMusicians = musicians;
        emitProgress();
        return musicians;
      }),
    ]
    : [];

  await Promise.allSettled([...trackPromises, ...metaPromises]);

  const dedupedAll = dedupeTracks([
    ...streamedTracks.filter((track) => track && !track.isPreviewOnly && track.playability !== "preview"),
    ...streamedTracks.filter((track) => track && (track.isPreviewOnly || track.playability === "preview")),
  ]);

  return {
    tracks: dedupedAll.slice(0, limit),
    albums: streamedAlbums,
    musicians: streamedMusicians,
  };
};

export const searchSongs = (query, page = 0, limit = 200) => {
  const search = String(query || "").trim();
  if (!search) return Promise.resolve({ tracks: [], albums: [], musicians: [] });
  return searchDeepSongs({ query: search, page, limit });
};

export const searchStreamAlternatives = async (song, limitPerSource = 8) => {
  const title = String(song?.title || "").trim();
  const artist = String(song?.artist || "").trim();
  const cleanArtist = /^(unknown artist|internet archive|various artists)$/i.test(artist) ? "" : artist;
  const fullQuery = [title, cleanArtist].filter(Boolean).join(" ").trim();
  if (!fullQuery) return [];

  const [audius, jamendo, archive] = await Promise.allSettled([
    getAudiusTracks({
      endpoint: "/v1/tracks/search",
      query: fullQuery,
      limit: Math.max(limitPerSource, 12),
      page: 0,
    }),
    getJamendoTracks({
      search: fullQuery,
      order: "popularity_total",
      type: "single albumtrack",
      limit: Math.max(limitPerSource, 15),
      page: 0,
    }),
    getArchiveTracks({
      query: `${fullQuery} AND mediatype:(audio) AND format:(MP3)`,
      limit: Math.max(limitPerSource, 10),
      page: 0,
      sortBy: "downloads",
    }),
  ]);

  const results = [
    ...(audius.status === "fulfilled" ? audius.value : []),
    ...(jamendo.status === "fulfilled" ? jamendo.value : []),
    ...(archive.status === "fulfilled" ? archive.value : []),
  ];

  if (results.length < 3 && title && cleanArtist) {
    const fallback = await Promise.allSettled([
      getAudiusTracks({ endpoint: "/v1/tracks/search", query: title, limit: 8, page: 0 }),
      getJamendoTracks({ search: title, order: "popularity_total", limit: 10, page: 0 }),
    ]);
    for (const entry of fallback) {
      if (entry.status === "fulfilled" && Array.isArray(entry.value)) {
        results.push(...entry.value);
      }
    }
  }

  return results.filter((track) => track?.url);
};

export const getTrending = (language = "hindi", { limit = 120, page = 0 } = {}) => (
  getLanguageTracks(language, { limit, page })
);

export const getNewReleases = (language = "hindi", { limit = 120, page = 0 } = {}) => (
  getLanguageTracks(language, { newest: true, limit, page })
);

export const getSongSuggestions = async (songId) => {
  const songs = await getProviderTracks({ limit: 80 });
  return songs.filter((song) => song.id !== songId);
};

const moodSearchTerms = {
  "Morning Energy": "upbeat energy pop",
  "Afternoon Focus": "instrumental focus",
  "Evening Unwind": "chill ambient relaxing",
  "Late Night Bass": "deep bass electronic",
};

const getProfileNames = (entries = [], limit = 3) => entries
  .slice(0, limit)
  .map((entry) => typeof entry === "string" ? entry : entry?.name)
  .filter(Boolean);

const filterFreshRecommendations = (songs, profile, limit) => {
  const excludedIds = new Set([
    ...(profile.recentPlayIds || []).slice(0, 10),
    ...(profile.skippedTrackIds || []),
  ]);
  return combineSongs([songs], songs.length)
    .filter((song) => !excludedIds.has(song.id))
    .slice(0, limit);
};

const getTasteQueryTracks = async (queries, profile, limit) => {
  const language = String(profile.dominantLanguage || profile.preferences?.languages?.[0] || "").toLowerCase();
  const jamendoLanguage = language === "english" || language === "en" ? "en" : "";
  const normalizedQueries = [...new Set(queries.map((query) => query.trim()).filter(Boolean))].slice(0, 3);
  const requests = [
    getItunesChartFeed({ country: language === "english" ? "us" : "in", limit: 25 }),
    ...normalizedQueries.flatMap((query) => {
      const matchingTags = styleTags.filter((tag) => query.toLowerCase().includes(tag));
      return [
        getItunesDiscoveryTracks({
          term: `${query} 2025 2026`,
          media: "music",
          limit: 15,
          country: language === "english" ? "US" : "IN",
          language: language || "global",
        }),
        getAudiusTracks({ endpoint: "/v1/tracks/search", query, sortMethod: "recent", limit: Math.max(limit, 50) }),
        getJamendoTracks({ search: query, language: jamendoLanguage, limit: Math.max(limit, 100) }),
        ...(matchingTags.length
          ? [getJamendoTracks({ fuzzytags: matchingTags, language: jamendoLanguage, limit: Math.max(limit, 100) })]
          : []),
      ];
    }),
  ];
  const collections = await Promise.all(requests);
  const allTracks = collections.flat().sort(
    (left, right) => (Date.parse(right?.releaseDate || "") || 0) - (Date.parse(left?.releaseDate || "") || 0),
  );
  upsertCatalogTracks(allTracks, { languageHint: language });
  return filterFreshRecommendations(allTracks, profile, limit);
};

export const getMadeForYou = async (profile = {}, limit = 50) => {
  const mood = getTimeOfDayMood();
  const artists = getProfileNames(profile.topArtists, 2);
  const genres = getProfileNames(profile.topGenres, 2);
  const vibes = profile.preferences?.vibes || [];
  const languages = profile.preferences?.languages || [];
  const languageQuery = languages[0] ? `${languages[0]} music` : "";
  const moodQuery = [moodSearchTerms[mood], vibes[0]].filter(Boolean).join(" ");
  const queries = [
    moodQuery || moodSearchTerms[mood] || moodSearchTerms["Evening Unwind"],
    [artists[0], genres[0] || languageQuery].filter(Boolean).join(" "),
    [artists[1], genres[1] || vibes[1] || languageQuery].filter(Boolean).join(" "),
  ];
  return getTasteQueryTracks(queries, profile, limit);
};

export const getBecauseYouListened = async (profile = {}, limit = 50) => {
  const seed = profile.seedTrack;
  if (!seed) {
    const fallback = await getTrending(profile.dominantLanguage || "all");
    return filterFreshRecommendations(fallback, profile, limit);
  }

  const tags = Array.isArray(seed.tags) ? seed.tags : [];
  const queries = [seed.artist, ...tags.slice(0, 2), seed.album].filter(Boolean);
  const tracks = await getTasteQueryTracks(queries, profile, limit);
  if (tracks.length) return tracks;

  const fallback = await getTrending(profile.dominantLanguage || "all");
  return filterFreshRecommendations(fallback, profile, limit);
};

const ITUNES_LANGUAGE_HINTS = [
  { key: "telugu", pattern: /\b(telugu|tollywood)\b/i },
  { key: "tamil", pattern: /\b(tamil|kollywood)\b/i },
  { key: "hindi", pattern: /\b(hindi|bollywood|hindustani)\b/i },
  { key: "kannada", pattern: /\b(kannada|sandalwood)\b/i },
  { key: "malayalam", pattern: /\b(malayalam|mollywood)\b/i },
  { key: "punjabi", pattern: /\b(punjabi|bhangra)\b/i },
  { key: "english", pattern: /\b(english|hollywood|pop|rock|hip[- ]?hop)\b/i },
];

const upscaleItunesArtwork = (artworkUrl) => {
  if (!artworkUrl || typeof artworkUrl !== "string") return PLACEHOLDER_IMAGE;
  return artworkUrl
    .replace(/\/100x100([^/?#]*)$/i, "/500x500$1")
    .replace(/100x100(bb)?/gi, "500x500$1");
};

const inferDiscoveryLanguage = (text = "", fallback = "global") => {
  const haystack = String(text || "");
  for (const entry of ITUNES_LANGUAGE_HINTS) {
    if (entry.pattern.test(haystack)) return entry.key;
  }
  return fallback || "global";
};

const mapItunesTrack = (track, { term = "", language = "" } = {}) => {
  const previewUrl = typeof track?.previewUrl === "string" ? track.previewUrl.trim() : "";
  const externalUrl = typeof track?.trackViewUrl === "string" ? track.trackViewUrl.trim() : "";
  const playability = previewUrl
    ? "preview"
    : (externalUrl ? "external" : "unavailable");
  const tags = [track?.primaryGenreName].filter(Boolean);
  const resolvedLanguage = (language && language !== "all" && language !== "global")
    ? String(language).toLowerCase()
    : inferDiscoveryLanguage(
      [term, track?.primaryGenreName, track?.collectionName, track?.trackName].filter(Boolean).join(" "),
      "global",
    );

  return {
    id: `itn-${track.trackId}`,
    sourceId: String(track.trackId),
    albumId: track.collectionId ? `itn-${track.collectionId}` : "",
    artistId: track.artistId ? `itn-${track.artistId}` : "",
    source: "iTunes Preview",
    url: previewUrl,
    isPreviewOnly: Boolean(previewUrl),
    playability,
    externalUrl,
    isPlayable: Boolean(previewUrl),
    title: track.trackName || track.collectionName || "Unknown Title",
    artist: track.artistName || "Unknown Artist",
    album: track.collectionName || "Single",
    releaseDate: track.releaseDate || "",
    duration: Math.round((track.trackTimeMillis || 0) / 1000),
    image: track.artworkUrl100 ? upscaleItunesArtwork(track.artworkUrl100) : PLACEHOLDER_IMAGE,
    tags,
    language: resolvedLanguage,
    audioQuality: previewUrl
      ? { bitrate: 256, format: "AAC Preview", lossless: false }
      : { bitrate: 0, format: "", lossless: false },
  };
};

/**
 * Queries iTunes Search API for discovery tracks with official 30s previews or external metadata.
 * Never invents streaming URLs; only sets `url` when `track.previewUrl` exists.
 */
export const getItunesDiscoveryTracks = async ({
  term = "",
  media = "music",
  limit = 25,
  country = "IN",
  language = "",
} = {}) => {
  const query = String(term || "").trim();
  if (!query) return [];

  const resolvedLimit = Math.min(200, Math.max(1, Number(limit) || 25));
  const params = new URLSearchParams({
    term: query,
    media: media || "music",
    limit: String(resolvedLimit),
    country: String(country || "IN"),
  });
  if ((media || "music") === "music") {
    params.set("entity", "song");
  }

  const data = await fetchJson(`${ITUNES_SEARCH_BASE}?${params}`, 9000);
  if (!Array.isArray(data?.results)) return [];

  return data.results
    .filter((track) => track && track.trackId && (track.trackName || track.collectionName))
    .map((track) => mapItunesTrack(track, { term: query, language }))
    .slice(0, resolvedLimit);
};

const annotateDiscoveryTrack = (track, { languageHint = "", isSoundtrack = false } = {}) => {
  if (!track || typeof track !== "object") return null;
  const url = String(track.url || "").trim();
  const externalUrl = String(track.externalUrl || "").trim();
  const isPreview = Boolean(track.isPreviewOnly || track.playability === "preview" || track.source === "iTunes Preview");
  let playability = track.playability;
  if (!playability) {
    if (isPreview && url) playability = "preview";
    else if (url) playability = "full";
    else if (externalUrl) playability = "external";
    else playability = "unavailable";
  }

  const normalizedHint = languageHint && languageHint !== "all" ? String(languageHint).toLowerCase() : "";
  const trackLang = track.language && track.language !== "global"
    ? String(track.language).toLowerCase()
    : inferDiscoveryLanguage(
      [track.title, track.album, Array.isArray(track.tags) ? track.tags.join(" ") : track.tags].filter(Boolean).join(" "),
      normalizedHint || "global",
    );

  return {
    ...track,
    url,
    externalUrl,
    playability,
    isPreviewOnly: playability === "preview",
    isPlayable: playability === "full" || playability === "preview",
    language: trackLang,
    ...(isSoundtrack ? { isSoundtrack: true } : {}),
  };
};

const combineMultiSourceTracks = (collections, limit = 120, { languageHint = "", isSoundtrack = false } = {}) => {
  const annotated = collections
    .flat()
    .map((track) => annotateDiscoveryTrack(track, { languageHint, isSoundtrack }))
    .filter((track) => track && track.id && track.playability !== "unavailable");

  const fullCandidates = [];
  const previewCandidates = [];
  const externalCandidates = [];

  for (const track of annotated) {
    if (track.playability === "full") fullCandidates.push(track);
    else if (track.playability === "preview") previewCandidates.push(track);
    else if (track.playability === "external") externalCandidates.push(track);
  }

  // Deduplicate full tracks first so a 30s preview never overwrites a full stream
  const dedupedFull = dedupeTracks(fullCandidates);
  const seenIds = new Set(dedupedFull.map((track) => track.id));
  const seenKeys = new Set(dedupedFull.map(getTrackDedupeKey).filter(Boolean));

  const uniquePreviewCandidates = previewCandidates.filter((track) => {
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
  for (const track of externalCandidates) {
    const key = getTrackDedupeKey(track);
    if (seenIds.has(track.id) || (key && seenKeys.has(key))) continue;
    seenIds.add(track.id);
    if (key) seenKeys.add(key);
    dedupedExternal.push(track);
  }

  const sortByReleaseAndPlayability = (left, right) => {
    const leftPlayable = left.isPlayable ? 1 : 0;
    const rightPlayable = right.isPlayable ? 1 : 0;
    if (leftPlayable !== rightPlayable) return rightPlayable - leftPlayable;
    const leftDate = Date.parse(left.releaseDate || "") || 0;
    const rightDate = Date.parse(right.releaseDate || "") || 0;
    if (leftDate !== rightDate) return rightDate - leftDate;
    const tier = { full: 3, preview: 2, external: 1 };
    return (tier[right.playability] || 0) - (tier[left.playability] || 0);
  };

  return [...dedupedFull, ...dedupedPreview, ...dedupedExternal]
    .sort(sortByReleaseAndPlayability)
    .slice(0, limit);
};

const MULTI_SOURCE_ITUNES_QUERIES = {
  telugu: [{ term: "telugu latest movie songs 2025 2026", country: "IN" }, { term: "telugu latest songs", country: "IN" }],
  tamil: [{ term: "tamil latest movie songs 2025 2026", country: "IN" }, { term: "tamil latest songs", country: "IN" }],
  hindi: [{ term: "hindi bollywood latest songs 2025 2026", country: "IN" }, { term: "hindi bollywood latest songs", country: "IN" }],
  kannada: [{ term: "kannada latest songs 2025 2026", country: "IN" }],
  malayalam: [{ term: "malayalam latest songs 2025 2026", country: "IN" }],
  punjabi: [{ term: "punjabi latest songs 2025 2026", country: "IN" }],
  english: [{ term: "english pop hits 2025 2026", country: "US" }],
  all: [
    { term: "latest indian songs 2025 2026", country: "IN" },
    { term: "new pop music hits 2026", country: "US" },
  ],
};

/**
 * Fetches daily/recent releases across Audius, Jamendo, Internet Archive, and iTunes Charts/Search API,
 * clearly distinguishing "full" vs "preview" vs "external" tracks.
 */
export const getMultiSourceNewReleases = async ({ language = "all", limit = 120 } = {}) => {
  const languageKey = catalogLanguage(language || "all");
  const isAll = languageKey === "all";
  const isEnglish = languageKey === "english";
  const searchTerm = isAll ? "" : (languageQueries[languageKey]?.search || languageKey);
  const itunesSpecs = MULTI_SOURCE_ITUNES_QUERIES[languageKey]
    || [{ term: `${searchTerm} latest songs 2025 2026`, country: "IN" }];

  const chartFeeds = isAll
    ? [
      getItunesChartFeed({ country: "in", genre: "1262", limit: 35 }),
      getItunesChartFeed({ country: "in", limit: 35 }),
      getItunesChartFeed({ country: "us", limit: 25 }),
    ]
    : isEnglish
      ? [getItunesChartFeed({ country: "us", limit: 30, language: "english" })]
      : [getItunesChartFeed({ country: "in", genre: "1262", limit: 25 })];

  const providerRequests = [
    ...chartFeeds,
    ...itunesSpecs.map((spec) => getItunesDiscoveryTracks({
      term: spec.term,
      media: "music",
      limit: 25,
      country: spec.country,
      language: isAll ? "" : languageKey,
    })),
    getAudiusTracks({
      endpoint: isAll ? "/v1/tracks/trending" : "/v1/tracks/search",
      query: isAll ? "" : `${searchTerm} music`,
      sortMethod: isAll ? "" : "recent",
      time: isAll ? "week" : "",
      limit: 80,
    }),
    ...(isAll
      ? [getAudiusTracks({ endpoint: "/v1/tracks/search", query: "new release", sortMethod: "recent", limit: 60 })]
      : [getAudiusTracks({ endpoint: "/v1/tracks/search", query: `${searchTerm} songs`, sortMethod: "recent", limit: 60 })]),
    getJamendoTracks({
      search: isAll || isEnglish ? "" : searchTerm,
      fuzzytags: isAll || isEnglish ? [] : [searchTerm],
      language: isEnglish ? "en" : "",
      order: "releasedate_desc",
      type: "single albumtrack",
      limit: 120,
    }),
    withSoftDeadline(getArchiveTracks({
      query: isAll || isEnglish
        ? "mediatype:(audio) AND format:(MP3)"
        : archiveLanguageQuery(searchTerm),
      limit: 16,
      newest: true,
      sortBy: "publicdate",
    }), 2800, []),
  ];

  const settled = await Promise.allSettled(providerRequests);
  const collections = settled.map((entry) => (entry.status === "fulfilled" && Array.isArray(entry.value) ? entry.value : []));
  const combined = combineMultiSourceTracks(collections, limit, {
    languageHint: isAll ? "" : languageKey,
  });

  const fullPlayable = combined.filter((track) => track.playability === "full");
  if (fullPlayable.length) {
    upsertCatalogTracks(fullPlayable, { eraHint: "latest", languageHint: languageKey });
  }
  return combined;
};

const MOVIE_SOUNDTRACK_QUERIES = {
  telugu: {
    languageHint: "telugu",
    audius: ["telugu movie songs", "tollywood soundtrack"],
    jamendo: ["telugu soundtrack", "indian film"],
    archive: "telugu movie OR telugu soundtrack OR tollywood",
    itunes: [
      { term: "telugu movie soundtrack", country: "IN" },
      { term: "telugu original motion picture soundtrack", country: "IN" },
    ],
  },
  tamil: {
    languageHint: "tamil",
    audius: ["tamil movie songs", "kollywood soundtrack"],
    jamendo: ["tamil soundtrack", "indian film"],
    archive: "tamil movie OR tamil soundtrack OR kollywood",
    itunes: [
      { term: "tamil movie soundtrack", country: "IN" },
      { term: "tamil original motion picture soundtrack", country: "IN" },
    ],
  },
  hindi: {
    languageHint: "hindi",
    audius: ["bollywood movie songs", "hindi soundtrack"],
    jamendo: ["bollywood soundtrack", "hindi film"],
    archive: "hindi movie OR bollywood soundtrack",
    itunes: [
      { term: "hindi movie soundtrack", country: "IN" },
      { term: "bollywood original motion picture soundtrack", country: "IN" },
    ],
  },
  kannada: {
    languageHint: "kannada",
    audius: ["kannada movie songs", "sandalwood soundtrack"],
    jamendo: ["kannada soundtrack", "indian film"],
    archive: "kannada movie OR kannada soundtrack OR sandalwood",
    itunes: [
      { term: "kannada movie soundtrack", country: "IN" },
      { term: "kannada original motion picture soundtrack", country: "IN" },
    ],
  },
  malayalam: {
    languageHint: "malayalam",
    audius: ["malayalam movie songs", "mollywood soundtrack"],
    jamendo: ["malayalam soundtrack", "indian film"],
    archive: "malayalam movie OR malayalam soundtrack OR mollywood",
    itunes: [
      { term: "malayalam movie soundtrack", country: "IN" },
      { term: "malayalam original motion picture soundtrack", country: "IN" },
    ],
  },
  english: {
    languageHint: "english",
    audius: ["movie soundtrack ost", "film score soundtrack"],
    jamendo: ["soundtrack", "filmscore"],
    archive: "motion picture soundtrack OR film score",
    itunes: [
      { term: "original motion picture soundtrack", country: "US" },
      { term: "movie soundtrack ost", country: "US" },
    ],
  },
  "indian-soundtracks": {
    languageHint: "",
    audius: ["indian movie soundtrack", "bollywood tollywood kollywood"],
    jamendo: ["indian soundtrack", "bollywood"],
    archive: "indian movie soundtrack OR bollywood OR tollywood OR kollywood",
    itunes: [
      { term: "indian original motion picture soundtrack", country: "IN" },
      { term: "telugu hindi tamil movie soundtrack", country: "IN" },
    ],
  },
  "international-soundtracks": {
    languageHint: "english",
    audius: ["hollywood soundtrack ost", "film score"],
    jamendo: ["soundtrack", "cinematic"],
    archive: "original motion picture soundtrack OR film score",
    itunes: [
      { term: "original motion picture soundtrack", country: "US" },
      { term: "hollywood movie soundtrack", country: "US" },
    ],
  },
};

/**
 * Discovers movie soundtrack & film song tracks by language or collection across
 * Audius, Jamendo, Internet Archive, and iTunes Search API.
 */
export const getMovieSoundtracksByLanguage = async (language = "all", limit = 40) => {
  const rawKey = String(language || "all").trim().toLowerCase();
  const normalizedKey = rawKey.endsWith("-movies")
    ? rawKey.replace(/-movies$/, "")
    : rawKey;

  const selectedSpecs = normalizedKey === "all"
    ? [
      MOVIE_SOUNDTRACK_QUERIES["indian-soundtracks"],
      MOVIE_SOUNDTRACK_QUERIES["international-soundtracks"],
    ]
    : [
      MOVIE_SOUNDTRACK_QUERIES[normalizedKey] || {
        languageHint: normalizedKey,
        audius: [`${normalizedKey} movie songs`, `${normalizedKey} soundtrack`],
        jamendo: [`${normalizedKey} soundtrack`],
        archive: `${normalizedKey} movie OR ${normalizedKey} soundtrack`,
        itunes: [{ term: `${normalizedKey} movie soundtrack`, country: "IN" }],
      },
    ];

  const requests = [];
  for (const spec of selectedSpecs) {
    for (const query of spec.audius) {
      requests.push(getAudiusTracks({
        endpoint: "/v1/tracks/search",
        query,
        sortMethod: "recent",
        limit: 40,
      }));
    }
    requests.push(getJamendoTracks({
      search: spec.jamendo[0] || "soundtrack",
      fuzzytags: ["soundtrack", "filmscore", spec.languageHint].filter(Boolean),
      order: "releasedate_desc",
      type: "single albumtrack",
      limit: 60,
    }));
    requests.push(getArchiveTracks({
      query: `(${spec.archive}) AND mediatype:(audio) AND format:(MP3)`,
      limit: 12,
      newest: true,
      sortBy: "publicdate",
    }));
    for (const itunesSpec of spec.itunes) {
      requests.push(getItunesDiscoveryTracks({
        term: itunesSpec.term,
        media: "music",
        limit: 25,
        country: itunesSpec.country,
        language: spec.languageHint || "",
      }));
    }
  }

  const settled = await Promise.allSettled(requests);
  const collections = settled.map((entry) => (entry.status === "fulfilled" && Array.isArray(entry.value) ? entry.value : []));
  const languageHint = normalizedKey === "all" || normalizedKey === "indian-soundtracks"
    ? ""
    : (normalizedKey === "international-soundtracks" ? "english" : normalizedKey);

  const combined = combineMultiSourceTracks(collections, limit, {
    languageHint,
    isSoundtrack: true,
  });

  const fullPlayable = combined.filter((track) => track.playability === "full");
  if (fullPlayable.length) {
    upsertCatalogTracks(fullPlayable, { eraHint: "latest", languageHint });
  }
  return combined;
};
