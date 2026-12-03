const LANGUAGE_LABELS = {
  en: "English",
  english: "English",
  hi: "Hindi",
  hindi: "Hindi",
  te: "Telugu",
  telugu: "Telugu",
  pa: "Punjabi",
  punjabi: "Punjabi",
  ta: "Tamil",
  tamil: "Tamil",
};

const TASTE_LANGUAGES = ["English", "Hindi", "Telugu", "Punjabi", "Tamil"];
const TASTE_VIBES = ["Electronic", "Hip-Hop", "Chill", "Instrumental", "Workout", "Focus"];

export const normalizeTastePreferences = (preferences = {}) => {
  const saved = preferences && typeof preferences === "object" ? preferences : {};
  const languages = [...new Set((Array.isArray(saved.languages) ? saved.languages : [])
    .map((language) => LANGUAGE_LABELS[String(language).toLowerCase()] || String(language))
    .filter((language) => TASTE_LANGUAGES.includes(language)))];
  const vibes = [...new Set((Array.isArray(saved.vibes) ? saved.vibes : [])
    .map((vibe) => TASTE_VIBES.find((option) => option.toLowerCase() === String(vibe).toLowerCase()))
    .filter(Boolean))];
  const selections = [
    ...languages.map((value) => ({ kind: "language", value })),
    ...vibes.map((value) => ({ kind: "vibe", value })),
  ].slice(0, 3);
  return {
    languages: selections.filter(({ kind }) => kind === "language").map(({ value }) => value),
    vibes: selections.filter(({ kind }) => kind === "vibe").map(({ value }) => value),
  };
};

export const getTimeOfDayMood = (date = new Date()) => {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) return "Morning Energy";
  if (hour >= 12 && hour < 17) return "Afternoon Focus";
  if (hour >= 17 && hour < 22) return "Evening Unwind";
  return "Late Night Bass";
};

const createRanker = () => {
  const scores = new Map();
  return {
    add(name, score) {
      if (!name || !score) return;
      const cleanName = String(name).trim();
      if (!cleanName || /^(single|unknown|internet archive)$/i.test(cleanName)) return;
      scores.set(cleanName, (scores.get(cleanName) || 0) + score);
    },
    top(limit = 3) {
      return [...scores.entries()]
        .sort((left, right) => right[1] - left[1])
        .slice(0, limit)
        .map(([name, count]) => ({ name, count }));
    },
  };
};

const getSongTags = (song) => {
  const tags = Array.isArray(song.tags) ? song.tags : [song.tags];
  return tags
    .flatMap((tag) => typeof tag === "string" ? tag.split(/[;,/]/) : [])
    .map((tag) => tag.trim())
    .filter(Boolean);
};

const getSongLanguage = (song) => LANGUAGE_LABELS[String(song.language || "").toLowerCase()] || "";

const getSeedTrack = (song) => song ? ({
  id: song.id,
  title: song.title,
  artist: song.artist,
  album: song.album,
  tags: getSongTags(song),
  language: getSongLanguage(song),
}) : null;

export const buildTasteProfile = ({
  favoriteSongs = [],
  history = [],
  skippedTracks = [],
  playCounts = {},
  recentPlayIds = [],
  preferences = {},
} = {}) => {
  const normalizedPreferences = normalizeTastePreferences(preferences);
  const tracks = new Map();
  history.forEach((song) => tracks.set(song.id, { song, inHistory: true }));
  favoriteSongs.forEach((song) => {
    const record = tracks.get(song.id) || { song };
    record.isFavorite = true;
    tracks.set(song.id, record);
  });
  skippedTracks.forEach((song) => {
    const record = tracks.get(song.id) || { song };
    record.isSkipped = true;
    tracks.set(song.id, record);
  });

  const artists = createRanker();
  const genres = createRanker();
  const albums = createRanker();
  const languages = createRanker();
  const rankedTracks = [];
  tracks.forEach(({ song, inHistory, isFavorite, isSkipped }) => {
    const plays = Math.max(1, Number(playCounts[song.id]) || 0);
    const score = plays + (isFavorite ? 3 : 0) + (inHistory ? 1 : 0) - (isSkipped ? 2 : 0);
    if (song.artist) artists.add(song.artist, Math.max(0, score));
    getSongTags(song).forEach((tag) => genres.add(tag, Math.max(0, score)));
    albums.add(song.album, Math.max(0, score));
    const language = getSongLanguage(song);
    if (language) languages.add(language, Math.max(0, score));
    rankedTracks.push({ song, plays, isFavorite });
  });

  const topArtists = artists.top(3);
  const topGenres = genres.top(5);
  const topAlbums = albums.top(5);
  const preferredLanguage = normalizedPreferences.languages[0];
  const dominantLanguage = languages.top(1)[0]?.name || preferredLanguage || "";
  const latestFavorite = favoriteSongs[favoriteSongs.length - 1];
  const mostPlayed = rankedTracks
    .filter(({ song }) => !skippedTracks.some((skipped) => skipped.id === song.id))
    .sort((left, right) => right.plays - left.plays)[0]?.song;
  const skippedArtists = [...new Set(skippedTracks.map((song) => song.artist).filter(Boolean))];

  return {
    preferences: normalizedPreferences,
    topArtists,
    topGenres,
    topAlbums,
    preferredArtists: topArtists.map(({ name }) => name),
    preferredLanguages: normalizedPreferences.languages,
    dominantLanguage,
    mood: getTimeOfDayMood(),
    seedTrack: getSeedTrack(latestFavorite || mostPlayed),
    recentPlayIds: recentPlayIds.slice(0, 10),
    skippedTrackIds: skippedTracks.map((song) => song.id),
    skippedArtists,
  };
};
