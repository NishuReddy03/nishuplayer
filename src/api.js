// JioSaavn API service
const API_MIRRORS = [
  "https://saavn.dev",
  "https://jio-saavn-api.vercel.app",
  "https://jiosaavn-api-privatecvc2.vercel.app",
  "https://jiosaavn-api-nishu.vercel.app",
  "https://jiosaavn-api-beta.vercel.app",
  "https://jiosaavn.vercel.app",
  "https://jiosaavn-api.vercel.app",
  "https://jio-saavn.vercel.app"
];

const JAMENDO_BASE = "https://api.jamendo.com/v3.0";
const JAMENDO_CLIENT_ID = "56d30c95"; // Public client ID for Jamendo

const decodeHtml = (html) => {
  const txt = document.createElement("textarea");
  txt.innerHTML = html;
  return txt.value;
};

const getAudioBitrate = (stream) => {
  const bitrate = stream.bitrate ?? stream.quality;
  const match = String(bitrate || "").match(/\d+/);
  return match ? Number(match[0]) : 0;
};

const getStreamFormat = (stream) => {
  const description = [
    stream.format,
    stream.type,
    stream.mimeType,
    stream.link,
    stream.url,
  ].filter(Boolean).join(" ").toLowerCase();

  if (/flac/.test(description)) return "FLAC";
  if (/wav/.test(description)) return "WAV";
  if (/aac|mp4|m4a/.test(description)) return "AAC";
  if (/mp3/.test(description)) return "MP3";
  return "";
};

const getBestImage = (images) => {
  if (!Array.isArray(images)) return typeof images === "string" ? images : "";
  const rankedImages = images
    .map((image) => {
      const link = image.link || image.url || "";
      const dimensions = String(image.quality || "").match(/(\d+)\s*x\s*(\d+)/i);
      const width = Number(dimensions?.[1] || image.width || 0);
      const height = Number(dimensions?.[2] || image.height || 0);
      return { link, width, height };
    })
    .filter((image) => image.link)
    .sort((a, b) => (b.width * b.height) - (a.width * a.height));

  return rankedImages.find(({ width, height }) => width === 500 && height === 500)?.link
    || rankedImages[0]?.link
    || "";
};

const fetchWithFallback = async (endpoint) => {
  let lastError = null;
  for (const base of API_MIRRORS) {
    try {
      const response = await fetch(`${base}${endpoint}`, {
        // Increased timeout slightly for slower mirrors
        signal: AbortSignal.timeout(8000) 
      });

      if (response.status === 402) {
        console.warn(`Mirror ${base} reached usage limits (402). Trying next...`);
        continue;
      }

      if (response.ok) {
        const data = await response.json();
        if (data.status === "SUCCESS") return data;
      }
    } catch (e) {
      lastError = e;
      console.warn(`Mirror ${base} failed (${e.name}): ${e.message}`);
      // If it's a CORS error or Network error, it will catch here and continue
    }
  }
  throw lastError || new Error("All API mirrors failed");
};

const mapSongData = (song) => {
  const streams = Array.isArray(song.downloadUrl)
    ? song.downloadUrl
        .filter((stream) => stream.link || stream.url)
        .map((stream) => ({
          ...stream,
          bitrate: getAudioBitrate(stream),
        }))
        .sort((a, b) => b.bitrate - a.bitrate)
    : [];
  const bestStream = streams[0];
  const audioUrl = bestStream?.link || bestStream?.url || song.url || "";
  const bitrate = bestStream?.bitrate || Number(song.bitrate) || 0;
  const imageUrl = getBestImage(song.image);

  // Handle artist mapping (can be string, array of strings, or array of objects)
  let artist = "Unknown Artist";
  if (song.primaryArtists) {
    if (typeof song.primaryArtists === "string") {
      artist = song.primaryArtists;
    } else if (Array.isArray(song.primaryArtists)) {
      artist = song.primaryArtists
        .map((a) => (typeof a === "object" ? a.name : a))
        .join(", ");
    }
  } else if (song.subtitle) {
    artist = song.subtitle;
  }

  return {
    id: song.id || song.songId || `${song.name}-${song.album?.name || ""}-${Math.random()}`,
    title: decodeHtml(song.name || song.title || "Unknown Title"),
    artist: decodeHtml(artist),
    album: decodeHtml(song.album?.name || song.album || "Unknown Album"),
    duration: parseInt(song.duration, 10) || 0,
    image: imageUrl || "https://via.placeholder.com/150",
    url: audioUrl,
    audioQuality: {
      bitrate,
      format: bestStream ? getStreamFormat(bestStream) : getStreamFormat(song),
      lossless: false,
    },
    source: "JioSaavn",
    language: song.language || "unknown",
  };
};

const mapJamendoData = (track) => {
  const licenseUrl = track.license_ccurl || "";
  const royaltyFree = /^https?:\/\/creativecommons\.org\/(?:licenses|publicdomain)\//i.test(licenseUrl);

  return {
    id: `jam-${track.id}`,
    title: track.name,
    artist: track.artist_name,
    album: track.album_name || "Single",
    duration: parseInt(track.duration, 10) || 0,
    image: track.album_image || track.image || "https://via.placeholder.com/150",
    url: track.audio,
    audioQuality: {
      bitrate: 320,
      format: "MP3",
      lossless: false,
    },
    source: "Jamendo",
    licenseUrl,
    royaltyFree,
    language: "global",
  };
};

const searchJamendo = async (query, limit = 10) => {
  try {
    const response = await fetch(
      `${JAMENDO_BASE}/tracks/?client_id=${JAMENDO_CLIENT_ID}&format=jsonsearch&search=${encodeURIComponent(query)}&limit=${limit}&audioformat=mp32&imagesize=500`
    );
    if (!response.ok) return [];
    const data = await response.json();
    return data.results ? data.results.map(mapJamendoData) : [];
  } catch (e) {
    console.warn("Jamendo search failed:", e);
    return [];
  }
};

export const getFreeMusic = async (limit = 30) => {
  try {
    const response = await fetch(
      `${JAMENDO_BASE}/tracks/?client_id=${JAMENDO_CLIENT_ID}&format=jsonsearch&order=buzzrate_desc&limit=${limit}&audioformat=mp32&imagesize=500`
    );
    if (!response.ok) return [];
    const data = await response.json();
    return data.results ? data.results.map(mapJamendoData) : [];
  } catch (e) {
    console.warn("Jamendo top tracks fetch failed:", e);
    return [];
  }
};

export const searchSongs = async (query, page = 0, limit = 20) => {
  if (!query.trim()) return [];

  try {
    const [saavnData, jamendoResults] = await Promise.all([
      fetchWithFallback(`/search/songs?query=${encodeURIComponent(query)}&page=${page}&limit=${limit}`).catch(() => ({ data: { results: [] } })),
      searchJamendo(query, 10)
    ]);

    const saavnResults = (saavnData.data?.results || [])
      .map(mapSongData)
      .filter((song) => song.url && song.url.trim() !== "");

    return [...saavnResults, ...jamendoResults];
  } catch (error) {
    console.error("Search failed:", error);
    return [];
  }
};

export const getTrending = async (language = "hindi") => {
  try {
    // If language is English or global, try Jamendo charts too
    if (language.toLowerCase() === "english") {
      const jamResponse = await fetch(`${JAMENDO_BASE}/tracks/?client_id=${JAMENDO_CLIENT_ID}&format=jsonsearch&order=ratingweek_desc&limit=20&audioformat=mp32&imagesize=500`);
      if (jamResponse.ok) {
        const jamData = await jamResponse.json();
        if (jamData.results) return jamData.results.map(mapJamendoData);
      }
    }

    const data = await fetchWithFallback(`/modules?language=${language.toLowerCase()}`);
    if (!data.data) return [];
    const trendingList = data.data?.trending?.songs || data.data?.charts?.[0]?.songs || [];
    return trendingList.map(mapSongData).filter(s => s.url);
  } catch (error) {
    console.warn("JioSaavn mirrors failed, falling back to Jamendo trending...", error);
    try {
      // Global fallback to Jamendo hits if JioSaavn mirrors are down/limited
      return await getFreeMusic(20);
    } catch (e) {
      return [];
    }
  }
};

export const getNewReleases = async (language = "hindi") => {
  try {
    const data = await fetchWithFallback(`/modules?language=${language.toLowerCase()}`);
    if (!data.data) return [];
    const newSongs = data.data?.new_trending?.songs || [];
    if (newSongs.length > 0) {
      return newSongs.map(mapSongData).filter(s => s.url);
    }

    // Fallback search
    return await searchSongs(`latest ${language}`, 0, 20);
  } catch (error) {
    console.error("Error fetching new releases:", error);
    // Fallback to Jamendo for New Releases as well if mirrors are down
    return await getFreeMusic(20);
  }
};

export const getSongSuggestions = async (songId) => {
  try {
    const data = await fetchWithFallback(`/songs/${songId}/suggestions`);
    if (!data.data) return [];
    return data.data
      .map(mapSongData)
      .filter((song) => song.url && song.url.trim() !== "");
  } catch (error) {
    console.error("Fetch suggestions failed:", error);
    return [];
  }
};