const JAMENDO_BASE = "https://api.jamendo.com/v3.0";
const JAMENDO_CLIENT_ID = import.meta.env.VITE_JAMENDO_CLIENT_ID || "56d30c95";
const AUDIUS_DISCOVERY_URL = "https://api.audius.co";
const AUDIUS_APP_NAME = "NishuPlayer";
const AUDIUS_CONTENT_HOST = "https://v.monophonic.digital";
const ARCHIVE_BASE = "https://archive.org";
const PLACEHOLDER_IMAGE = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'%3E%3C/svg%3E";

const languageQueries = {
  hindi: { search: "hindi", matches: ["hindi", "bollywood", "hindustani"] },
  telugu: { search: "telugu", matches: ["telugu"] },
  punjabi: { search: "punjabi", matches: ["punjabi"] },
  tamil: { search: "tamil", matches: ["tamil"] },
};

const styleTags = [
  "ambient", "bass", "calm", "chill", "classical", "dance", "electronic",
  "focus", "happy", "hip-hop", "instrumental", "jazz", "lo-fi", "meditation",
  "pop", "relaxing", "rock", "sad", "sleep", "workout",
];

const fetchJson = async (url, timeout = 10000) => {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeout) });
    if (!response.ok) {
      console.warn(`Music API request failed (${response.status}): ${url}`);
      return null;
    }
    return await response.json();
  } catch (error) {
    console.warn("Music API request failed:", error);
    return null;
  }
};

const mapJamendoTrack = (track) => ({
  id: `jam-${track.id}`,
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
    const url = new URL(artwork);
    return url.pathname.startsWith("/content/") ? `${AUDIUS_CONTENT_HOST}${url.pathname}` : artwork;
  } catch {
    return PLACEHOLDER_IMAGE;
  }
};

const getJamendoTracks = async ({
  search = "",
  fuzzytags = [],
  language = "",
  order = "popularity_total_desc",
  limit = 20,
  page = 0,
} = {}) => {
  const params = new URLSearchParams({
    client_id: JAMENDO_CLIENT_ID,
    format: "json",
    order,
    limit: String(limit),
    offset: String(page * limit),
    audioformat: "mp32",
    audiodlformat: "mp32",
    imagesize: "500",
  });
  if (search) params.set("search", search);
  if (language) params.set("lang", language);
  if (fuzzytags.length) params.set("fuzzytags", fuzzytags.join(" "));

  const data = await fetchJson(`${JAMENDO_BASE}/tracks/?${params}`);
  if (data?.headers?.status !== "success") {
    if (data?.headers?.error_message) console.warn("Jamendo API:", data.headers.error_message);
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
        const healthChecks = await Promise.all(hosts.map(async (host) => {
          const health = await fetchJson(
            `${host}/health_check?app_name=${encodeURIComponent(AUDIUS_APP_NAME)}`,
            5000,
          );
          return health ? host : null;
        }));
        const healthyHost = healthChecks.find(Boolean) || null;
        if (!healthyHost) audiusHostPromise = null;
        return healthyHost;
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
  const params = new URLSearchParams({
    app_name: AUDIUS_APP_NAME,
    quality: "high",
  });

  return {
    id: `aud-${trackId}`,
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
  limit = 20,
  page = 0,
} = {}) => {
  const host = await getAudiusHost();
  if (!host) return [];

  const params = new URLSearchParams({
    app_name: AUDIUS_APP_NAME,
    limit: String(limit),
    offset: String(page * limit),
  });
  if (query) params.set("query", query);
  if (sortMethod) params.set("sort_method", sortMethod);
  const data = await fetchJson(`${host}${endpoint}?${params}`);
  return (data?.data || [])
    .map((track) => mapAudiusTrack(track, host))
    .filter((song) => song.url);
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

const getArchiveTracks = async ({ query, limit = 8, page = 0, newest = false } = {}) => {
  const params = new URLSearchParams();
  params.set("q", query || "mediatype:(audio) AND format:(MP3)");
  ["identifier", "title", "creator", "publicdate"].forEach((field) => params.append("fl[]", field));
  params.set("rows", String(Math.min(limit * 2, 20)));
  params.set("page", String(page + 1));
  params.set("output", "json");
  if (newest) params.append("sort[]", "publicdate desc");

  const data = await fetchJson(`${ARCHIVE_BASE}/advancedsearch.php?${params}`);
  const items = data?.response?.docs || [];
  const itemsWithMetadata = await Promise.all(items.map(async (item) => {
    const metadata = await fetchJson(`${ARCHIVE_BASE}/metadata/${encodeURIComponent(item.identifier)}`);
    const mp3 = metadata?.files?.find((file) => file.name?.toLowerCase().endsWith(".mp3"));
    if (!metadata || !mp3) return null;
    return mapArchiveItem(item, metadata.metadata || {}, mp3);
  }));
  return itemsWithMetadata.filter(Boolean).slice(0, limit);
};

const normalize = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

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

const combineSongs = (collections, limit, language = "", newest = false) => {
  const songsByName = new Map();
  collections.flat().forEach((song, index) => {
    if (!song.url) return;
    const key = `${normalize(song.title)}|${normalize(song.artist)}`;
    if (!key.replace("|", "")) return;
    const candidate = { song, index, score: relevanceScore(song, language) };
    const current = songsByName.get(key);
    if (!current || candidate.score > current.score) songsByName.set(key, candidate);
  });
  return [...songsByName.values()]
    .sort((left, right) => {
      if (newest) {
        const leftDate = Date.parse(left.song.releaseDate || "") || 0;
        const rightDate = Date.parse(right.song.releaseDate || "") || 0;
        if (leftDate !== rightDate) return rightDate - leftDate;
      }
      return right.score - left.score || left.index - right.index;
    })
    .slice(0, limit)
    .map(({ song }) => song);
};

const archiveLanguageQuery = (language) => (
  `(${language} songs OR ${language} music) AND mediatype:(audio) AND format:(MP3)`
);

const getLanguageTracks = async (language, { newest = false, limit = 20, page = 0 } = {}) => {
  const languageKey = language.toLowerCase();
  if (languageKey === "all") {
    return getProviderTracks({ limit, page, newest });
  }

  const order = newest ? "releasedate_desc" : "popularity_week";
  const audiusSortMethod = newest ? "recent" : "";
  const requests = languageKey === "english"
    ? [
      getAudiusTracks({ endpoint: "/v1/tracks/trending", limit, page }),
      getAudiusTracks({
        endpoint: "/v1/tracks/search",
        query: "english music",
        sortMethod: audiusSortMethod,
        limit,
        page,
      }),
      getJamendoTracks({ language: "en", order, limit, page }),
    ]
    : (() => {
      const { search } = languageQueries[languageKey] || languageQueries.hindi;
      return [
        getAudiusTracks({
          endpoint: "/v1/tracks/search",
          query: `${search} music`,
          sortMethod: audiusSortMethod,
          limit,
          page,
        }),
        getAudiusTracks({
          endpoint: "/v1/tracks/search",
          query: `${search} songs`,
          sortMethod: audiusSortMethod,
          limit,
          page,
        }),
        getJamendoTracks({ search, order, limit, page }),
        getJamendoTracks({ fuzzytags: [search, "indian"], order, limit, page }),
        getArchiveTracks({ query: archiveLanguageQuery(search), limit: 8, page, newest }),
      ];
    })();

  return combineSongs(await Promise.all(requests), limit, languageKey, newest);
};

const getProviderTracks = async ({ query = "", limit = 20, page = 0, newest = false }) => {
  const [jamendo, audius, archive] = await Promise.all([
    getJamendoTracks({
      search: query,
      fuzzytags: styleTags.filter((tag) => query.toLowerCase().includes(tag)),
      order: newest ? "releasedate_desc" : "popularity_total_desc",
      limit,
      page,
    }),
    getAudiusTracks({
      endpoint: query || newest ? "/v1/tracks/search" : "/v1/tracks/trending",
      query: query || (newest ? "music" : ""),
      sortMethod: newest ? "recent" : "",
      limit,
      page,
    }),
    newest && !query
      ? Promise.resolve([])
      : getArchiveTracks({
        query: query
          ? `${query} AND mediatype:(audio) AND format:(MP3)`
          : "subject:music AND mediatype:(audio) AND format:(MP3)",
        limit: 8,
        page,
        newest,
      }),
  ]);
  return combineSongs([jamendo, audius, archive], limit, "", newest);
};

export const getFreeMusic = (limit = 30) => getProviderTracks({
  limit,
});

export const searchSongs = (query, page = 0, limit = 20) => {
  if (!query.trim()) return Promise.resolve([]);
  return getProviderTracks({ query: query.trim(), limit, page });
};

export const getTrending = (language = "hindi") => getLanguageTracks(language, { limit: 20 });

export const getNewReleases = (language = "hindi") => getLanguageTracks(language, { newest: true, limit: 20 });

export const getSongSuggestions = async (songId) => {
  const songs = await getProviderTracks({ limit: 10 });
  return songs.filter((song) => song.id !== songId);
};
