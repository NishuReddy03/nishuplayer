const JAMENDO_BASE = "https://api.jamendo.com/v3.0";
const JAMENDO_CLIENT_ID = import.meta.env.VITE_JAMENDO_CLIENT_ID || "56d30c95";
const AUDIUS_DISCOVERY_URL = "https://api.audius.co";
const AUDIUS_APP_NAME = "NishuPlayer";
const ARCHIVE_BASE = "https://archive.org";
const PLACEHOLDER_IMAGE = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'%3E%3C/svg%3E";

const languageTags = {
  hindi: ["indian", "bollywood"],
  telugu: ["indian", "telugu"],
  punjabi: ["indian", "punjabi"],
  tamil: ["indian", "tamil"],
};

const styleTags = [
  "ambient", "calm", "chill", "classical", "dance", "focus", "happy",
  "hip-hop", "instrumental", "jazz", "meditation", "pop", "relaxing",
  "rock", "sad", "sleep", "workout",
];

const fetchJson = async (url) => {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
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

const getJamendoTags = (query = "", language = "") => {
  const terms = `${query} ${language}`.toLowerCase();
  return [
    ...(languageTags[language.toLowerCase()] || []),
    ...styleTags.filter((tag) => terms.includes(tag)),
  ];
};

const mapJamendoTrack = (track) => ({
  id: `jam-${track.id}`,
  title: track.name || "Unknown Title",
  artist: track.artist_name || "Unknown Artist",
  album: track.album_name || "Single",
  duration: Number.parseInt(track.duration, 10) || 0,
  image: track.album_image || track.image || PLACEHOLDER_IMAGE,
  url: track.audio || "",
  audioQuality: { bitrate: 320, format: "MP3", lossless: false },
  source: "Jamendo",
  licenseUrl: track.license_ccurl || "",
  royaltyFree: /^https?:\/\/creativecommons\.org\/(?:licenses|publicdomain)\//i.test(track.license_ccurl || ""),
  language: "global",
});

const getJamendoTracks = async ({
  query = "",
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
    imagesize: "500",
  });
  if (query) params.set("search", query);
  const tags = getJamendoTags(query, language);
  if (tags.length) params.set("fuzzytags", tags.join("+"));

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
    audiusHostPromise = fetchJson(`${AUDIUS_DISCOVERY_URL}?${params}`)
      .then((data) => {
        const hosts = Array.isArray(data?.data)
          ? data.data.filter((host) => typeof host === "string" && /^https?:\/\//i.test(host))
          : [];
        return hosts.length ? hosts[Math.floor(Math.random() * hosts.length)] : null;
      })
      .catch((error) => {
        audiusHostPromise = null;
        throw error;
      });
  }
  return audiusHostPromise;
};

const mapAudiusTrack = (track) => {
  const trackId = track.id || track.track_id;
  const params = new URLSearchParams({
    app_name: AUDIUS_APP_NAME,
    quality: "high",
  });
  const artwork = track.artwork?.["480x480"] || track.artwork?.["1000x1000"];

  return {
    id: `aud-${trackId}`,
    title: track.title || "Unknown Title",
    artist: track.user?.name || track.user?.handle || "Unknown Artist",
    album: track.album_backlink?.playlist_name || "Single",
    duration: Number.parseInt(track.duration, 10) || 0,
    image: artwork || PLACEHOLDER_IMAGE,
    url: trackId ? `${track.audiusHost}/v1/tracks/${encodeURIComponent(trackId)}/stream?${params}` : "",
    audioQuality: { bitrate: 320, format: "MP3", lossless: false },
    source: "Audius",
    language: "global",
  };
};

const getAudiusTracks = async ({
  endpoint = "/v1/tracks/trending",
  query = "",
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
  const data = await fetchJson(`${host}${endpoint}?${params}`);
  return (data?.data || [])
    .map((track) => mapAudiusTrack({ ...track, audiusHost: host }))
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
  return {
    id: `ia-${item.identifier}`,
    title: metadata.title || item.title || item.identifier,
    artist: Array.isArray(creator) ? creator.join(", ") : creator || "Internet Archive",
    album: "Internet Archive",
    duration: Number.parseInt(mp3.length, 10) || 0,
    image: `${ARCHIVE_BASE}/services/img/${encodeURIComponent(item.identifier)}`,
    url: `${ARCHIVE_BASE}/download/${encodeURIComponent(item.identifier)}/${encodeURIComponent(mp3.name)}`,
    audioQuality: { bitrate: 0, format: "MP3", lossless: false },
    source: "Internet Archive",
    licenseUrl: metadata.licenseurl || "",
    royaltyFree: true,
    language: "global",
  };
};

const getArchiveTracks = async ({
  query = "",
  limit = 10,
  page = 0,
  newest = false,
} = {}) => {
  const clauses = ["mediatype:audio", "format:MP3", "publicdomain"];
  const search = query.replace(/["\\]/g, " ").trim();
  if (search) clauses.push(`(title:"${search}" OR creator:"${search}")`);

  const params = new URLSearchParams();
  params.set("q", clauses.join(" AND "));
  ["identifier", "title", "creator"].forEach((field) => params.append("fl[]", field));
  params.set("rows", String(Math.min(limit * 2, 20)));
  params.set("page", String(page + 1));
  params.set("output", "json");
  if (newest) params.append("sort[]", "publicdate desc");

  const data = await fetchJson(`${ARCHIVE_BASE}/advancedsearch.php?${params}`);
  const items = data?.response?.docs || [];
  const itemsWithMetadata = await Promise.all(items.map(async (item) => {
    const metadata = await fetchJson(`${ARCHIVE_BASE}/metadata/${encodeURIComponent(item.identifier)}`);
    const mp3 = metadata?.files?.find((file) => file.name?.toLowerCase().endsWith(".mp3"));
    if (!metadata || !mp3 || !isPublicDomain(metadata.metadata || {})) return null;
    return mapArchiveItem(item, metadata.metadata || {}, mp3);
  }));
  return itemsWithMetadata.filter(Boolean).slice(0, limit);
};

const combineSongs = (collections, limit) => {
  const seen = new Set();
  const songs = [];
  for (let index = 0; songs.length < limit; index += 1) {
    let foundSong = false;
    collections.forEach((collection) => {
      if (songs.length >= limit) return;
      const song = collection[index];
      if (!song) return;
      foundSong = true;
      if (song.url && !seen.has(song.id)) {
        seen.add(song.id);
        songs.push(song);
      }
    });
    if (!foundSong) break;
  }
  return songs;
};

const getProviderTracks = async ({ query = "", language = "", order, limit, page = 0, newest = false }) => {
  const [jamendo, audius, archive] = await Promise.all([
    getJamendoTracks({ query, language, order, limit, page }),
    getAudiusTracks({
      endpoint: query ? "/v1/tracks/search" : "/v1/tracks/trending",
      query,
      limit,
      page,
    }),
    getArchiveTracks({ query, limit: Math.min(limit, 10), page, newest }),
  ]);
  return combineSongs([jamendo, audius, archive], limit);
};

export const getFreeMusic = (limit = 30) => getProviderTracks({
  order: "popularity_total_desc",
  limit,
});

export const searchSongs = (query, page = 0, limit = 20) => {
  if (!query.trim()) return Promise.resolve([]);
  return getProviderTracks({ query: query.trim(), limit, page });
};

export const getTrending = (language = "hindi") => getProviderTracks({
  language,
  order: "popularity_total_desc",
  limit: 20,
});

export const getNewReleases = (language = "hindi") => getProviderTracks({
  query: `latest ${language}`,
  language,
  order: "releasedate_desc",
  limit: 20,
  newest: true,
});

export const getSongSuggestions = async (songId) => {
  const songs = await getProviderTracks({ limit: 10 });
  return songs.filter((song) => song.id !== songId);
};
