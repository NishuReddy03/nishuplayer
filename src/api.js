import { getTimeOfDayMood } from "./taste.js";

const JAMENDO_BASE = "https://api.jamendo.com/v3.0";
const JAMENDO_CLIENT_ID = import.meta.env.VITE_JAMENDO_CLIENT_ID || "56d30c95";
const AUDIUS_DISCOVERY_URL = "https://api.audius.co";
const MUSICBRAINZ_BASE = "https://musicbrainz.org/ws/2";
const AUDIUS_APP_NAME = "NishuPlayer";
const ARCHIVE_BASE = "https://archive.org";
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
  telugu: { search: "telugu", matches: ["telugu"] },
  punjabi: { search: "punjabi", matches: ["punjabi"] },
  tamil: { search: "tamil", matches: ["tamil"] },
};

const styleTags = [
  "ambient", "bass", "calm", "chill", "classical", "dance", "electronic",
  "focus", "happy", "hip-hop", "instrumental", "jazz", "lo-fi", "meditation",
  "pop", "relaxing", "rock", "sad", "sleep", "workout",
];

const fetchJson = async (url, timeout = 10000, options = {}) => {
  try {
    const response = await fetch(url, {
      ...options,
      signal: AbortSignal.timeout(timeout),
      cache: "no-store",
    });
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
  order = "popularity_total_desc",
  datebetween = "",
  type = "",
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
  if (datebetween) params.set("datebetween", datebetween);
  if (type) params.set("type", type);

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
  if (time) params.set("time", time);
  const data = await fetchJson(`${host}${endpoint}?${params}`);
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

export const getLatestReleases = async ({ limit = 24, filter = "All" } = {}) => {
  const selectedFilter = String(filter || "All").trim();
  const language = selectedFilter.toLowerCase();
  const isAll = language === "all";
  const isEnglish = language === "english";
  const targetCount = Math.min(20, limit);
  const [weeklyAudius, latestJamendo] = await Promise.all([
    getAudiusTracks({
      endpoint: "/v1/tracks/trending",
      time: "week",
      limit: 25,
    }),
    getJamendoTracks({
      search: isAll || isEnglish ? "" : selectedFilter,
      fuzzytags: isAll || isEnglish ? [] : [selectedFilter],
      language: isEnglish ? "en" : "",
      order: "releasedate_desc",
      type: "single albumtrack",
      limit: 25,
    }),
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
    };
    return terms.some((term) => (` ${content} `).includes(` ${normalize(term)} `))
      || (languageCodes[language] || []).includes(languageCode);
  };
  let songs = combineSongs([weeklyAudius, latestJamendo], limit, language, true);
  if (!isAll) songs = songs.filter(matchesFilter);

  if (!isAll && songs.length < 12) {
    const searchTerm = selectedFilter;
    const [audiusResults, jamendoSongs, archiveSongs] = await Promise.all([
      Promise.all(["songs", "music"].map((term) => getAudiusTracks({
        endpoint: "/v1/tracks/search",
        query: `${searchTerm} ${term}`,
        sortMethod: "recent",
        limit: 25,
      }))),
      getJamendoTracks({
        search: searchTerm,
        language: isEnglish ? "en" : "",
        order: "releasedate_desc",
        type: "single albumtrack",
        limit: 25,
      }),
      getArchiveTracks({
        query: archiveLanguageQuery(searchTerm),
        limit: 25,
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
        limit: 25,
      }),
      getJamendoTracks({
        order: "releasedate_desc",
        type: "single albumtrack",
        limit: 25,
      }),
      getArchiveTracks({
        query: "mediatype:(audio) AND format:(MP3)",
        limit: 25,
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

  return songs;
};

export const getFeaturedAlbums = async ({ top = false, limit = 20, filter = "All" } = {}) => {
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
  if (source === "mb" && sourceId) {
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
      const params = new URLSearchParams({ app_name: AUDIUS_APP_NAME });
      const data = await fetchJson(`${host}/v1/playlists/${encodeURIComponent(sourceId)}/tracks?${params}`);
      tracks = (data?.data || []).map((track) => mapAudiusTrack(track, host)).filter((song) => song.url);
    }
  }
  return { ...value, tracks };
};

export const getFeaturedMusicians = async ({ limit = 20, filter = "All" } = {}) => combineById(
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
    const albums = releaseGroupsData
      .map((releaseGroup) => ({
        id: `mb-${releaseGroup.id}`,
        sourceId: String(releaseGroup.id || ""),
        title: releaseGroup.title || "Untitled release",
        artist: profile.name,
        artistId: profile.id,
        image: `https://coverartarchive.org/release-group/${encodeURIComponent(releaseGroup.id)}/front-500`,
        releaseDate: releaseGroup["first-release-date"] || "",
        releaseType: releaseGroup["primary-type"] || "Release",
        source: "MusicBrainz",
      }));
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
    return {
      ...value,
      albums: (albumsData?.results || []).map(mapJamendoAlbum),
      tracks: (tracksData?.headers?.status === "success" ? tracksData.results || [] : [])
        .map(mapJamendoTrack).filter((song) => song.url),
    };
  }
  if (source === "aud" && sourceId) {
    const host = await getAudiusHost();
    if (host) {
      const params = new URLSearchParams({ app_name: AUDIUS_APP_NAME });
      const data = await fetchJson(`${host}/v1/users/${encodeURIComponent(sourceId)}/tracks?${params}`);
      const tracks = (data?.data || []).map((track) => mapAudiusTrack(track, host)).filter((song) => song.url);
      return { ...value, tracks, albums: [] };
    }
  }
  const matchingArtists = await getAudiusArtists({ limit: 10, query: value.name || "" });
  const match = matchingArtists[0];
  return match ? getMusicianProfile(match) : { ...value, albums: [], tracks: [] };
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
  params.set(
    "q",
    query || "mediatype:(audio) AND format:(MP3) AND (licenseurl:(*publicdomain*) OR title:(live))",
  );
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

const getWeeklyRiserRequests = ({ language = "", limit = 20, page = 0 } = {}) => [
  getAudiusTracks({
    endpoint: "/v1/tracks/trending",
    time: "week",
    limit,
    page,
  }),
  getJamendoTracks({ language, order: "listens_week_desc", limit, page }),
  getJamendoTracks({ language, order: "buzzrate_desc", limit, page }),
];

const getLanguageTracks = async (language, { newest = false, limit = 20, page = 0 } = {}) => {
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
    return combineSongs(await Promise.all(weeklyRequests), limit);
  }

  if (languageKey === "electronic" || languageKey === "hip-hop") {
    const query = languageKey === "hip-hop" ? "hip hop" : languageKey;
    return combineSongs(await Promise.all([
      getAudiusTracks({
        endpoint: "/v1/tracks/search",
        query: `${query} music`,
        sortMethod: audiusSortMethod,
        limit,
        page,
      }),
      getJamendoTracks({
        search: query,
        fuzzytags: [query],
        order,
        limit,
        page,
        ...releaseOptions,
      }),
    ]), limit);
  }

  const requests = languageKey === "english"
    ? [
      getAudiusTracks({
        endpoint: "/v1/tracks/search",
        query: "english music",
        sortMethod: audiusSortMethod,
        limit,
        page,
      }),
      getJamendoTracks({ language: "en", order, limit, page, ...releaseOptions }),
    ]
    : (() => {
      if (languageKey === "all") {
        return [
          getJamendoTracks({ order, limit, page, ...releaseOptions }),
          getAudiusTracks({
            endpoint: "/v1/tracks/search",
            query: newest ? "music" : "",
            sortMethod: audiusSortMethod,
            limit,
            page,
          }),
        ];
      }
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
        getJamendoTracks({ search, order, limit, page, ...releaseOptions }),
        getJamendoTracks({ fuzzytags: [search, "indian"], order, limit, page, ...releaseOptions }),
        getArchiveTracks({ query: archiveLanguageQuery(search), limit: 8, page, newest }),
      ];
    })();

  const songs = combineSongs(
    await Promise.all([...requests, ...weeklyRequests]),
    limit,
    languageKey,
    newest,
  );
  return newest ? songs.filter((song) => isInReleaseWindow(song, releaseWindow)) : songs;
};

const getProviderTracks = async ({ query = "", limit = 20, page = 0, newest = false }) => {
  const releaseWindow = getRollingReleaseWindow();
  const releaseOptions = newest
    ? {
      datebetween: `${releaseWindow.start}_${releaseWindow.end}`,
      type: "single albumtrack",
    }
    : {};
  const [jamendo, audius, archive] = await Promise.all([
    getJamendoTracks({
      search: query,
      fuzzytags: styleTags.filter((tag) => query.toLowerCase().includes(tag)),
      order: newest ? "releasedate_desc" : "popularity_total_desc",
      ...releaseOptions,
      limit,
      page,
    }),
    getAudiusTracks({
      endpoint: query || newest ? "/v1/tracks/search" : "/v1/tracks/trending",
      query: query || (newest ? "music" : ""),
      sortMethod: newest ? "recent" : "",
      time: newest || query ? "" : "week",
      limit,
      page,
    }),
    newest && !query
      ? Promise.resolve([])
      : getArchiveTracks({
        query: query
          ? `${query} AND mediatype:(audio) AND format:(MP3)`
          : "mediatype:(audio) AND format:(MP3) AND (licenseurl:(*publicdomain*) OR title:(live))",
        limit: 8,
        page,
        newest,
      }),
  ]);
  const songs = combineSongs([jamendo, audius, archive], limit, "", newest);
  return newest
    ? songs.filter((song) => isInReleaseWindow(song, releaseWindow))
    : songs;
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
  const data = await fetchJson(`${MUSICBRAINZ_BASE}/artist/?${params}`, 7000);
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

export const getTopCharts = async (language = "hindi") => {
  const key = catalogLanguage(language);
  let songs = await getLanguageTracks(key, { limit: 25 });

  if (!songs.length && key === "all") songs = await getProviderTracks({ limit: 25 });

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
  const currentRanks = {};
  const rankedSongs = songs.slice(0, 25).map((song, index) => {
    const rank = index + 1;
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
  return rankedSongs;
};

export const getLanguageRadioStations = (language = "hindi") => {
  const key = catalogLanguage(language);
  const catalog = radioStationCatalog[key] || radioStationCatalog.all;
  const languageLabel = key === "all" ? "" : key;
  return catalog.map((station) => ({
    ...station,
    id: `${key}-${station.id}`,
    language: key,
    image: PLACEHOLDER_IMAGE,
  }));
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
      limit: 30,
    }),
    getAudiusTracks({
      endpoint: "/v1/tracks/search",
      query: [languageQuery, year, "music"].filter(Boolean).join(" "),
      sortMethod: "recent",
      limit: 30,
    }),
  ]);
  const yearSongs = combineSongs([jamendo, audius], 20, key)
    .filter((song) => String(song.releaseDate || "").slice(0, 4) === String(year));
  return yearSongs;
};

export const getFreeMusic = (limit = 30) => getProviderTracks({
  limit,
});

export const searchSongs = (query, page = 0, limit = 20) => {
  const search = query.trim();
  if (!search) return Promise.resolve({ tracks: [], albums: [], musicians: [] });
  return Promise.all([
    getProviderTracks({ query: search, limit, page }),
    getJamendoAlbums({ query: search, limit: 12 }),
    searchMusicians(search, 12),
  ]).then(([tracks, jamendoAlbums, musicians]) => ({
    tracks,
    albums: combineById([jamendoAlbums], 12),
    musicians,
  }));
};

export const getTrending = (language = "hindi") => getLanguageTracks(language, { limit: 20 });

export const getNewReleases = (language = "hindi") => getLanguageTracks(language, { newest: true, limit: 20 });

export const getSongSuggestions = async (songId) => {
  const songs = await getProviderTracks({ limit: 10 });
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
  const requests = normalizedQueries.flatMap((query) => {
    const matchingTags = styleTags.filter((tag) => query.toLowerCase().includes(tag));
    return [
      getAudiusTracks({ endpoint: "/v1/tracks/search", query, limit }),
      getJamendoTracks({ search: query, language: jamendoLanguage, limit }),
      ...(matchingTags.length
        ? [getJamendoTracks({ fuzzytags: matchingTags, language: jamendoLanguage, limit })]
        : []),
    ];
  });
  const collections = await Promise.all(requests);
  return filterFreshRecommendations(collections.flat(), profile, limit);
};

export const getMadeForYou = async (profile = {}, limit = 20) => {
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

export const getBecauseYouListened = async (profile = {}, limit = 20) => {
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
