// Music Player Store with Zustand-like pattern
import React from "react";
import { buildTasteProfile, normalizeTastePreferences } from "./taste.js";
import {
  clearUnpinnedCache,
  getOfflineStorageLimit,
  getWifiOnlyAutoCache,
  pinTrackOffline,
  setOfflineStorageLimit as persistOfflineStorageLimit,
  setWifiOnlyAutoCache as persistWifiOnlyAutoCache,
} from "./utils/offlineCache.js";
import {
  getCachedDiscoveryState,
  getDiscoveryPreferences,
  setDiscoveryPreferences as persistDiscoveryPreferences,
  syncDailyReleases,
} from "./utils/discoveryEngine.js";
import {
  ACCENT_THEME_PRESETS,
  CROSSFADE_OPTIONS,
  MINI_PLAYER_LAYOUTS,
  OFFLINE_LIMIT_OPTIONS,
  applyPinnedVersion,
  buildMeldUpNextQueue,
  initMeldPins,
  pinTrackVersion,
} from "./utils/meldEngine.js";
import {
  dedupeTracks,
  getCatalogPoolStats,
  getCatalogPoolTracks,
  initCatalogPool,
  queryCatalogPool,
  recordTrackTelemetryPlay,
  subscribeCatalogPool,
  upsertCatalogTracks,
} from "./utils/catalogPool.js";

let trendingRequestId = 0;
let newReleasesRequestId = 0;
let personalizedRequestId = 0;
let languageRemixRequestId = 0;
let radioRefillPromise = null;
let latestRequestId = 0;
let albumsRequestId = 0;
let musiciansRequestId = 0;
let exploreRequestId = 0;
let chartsRequestId = 0;
const hydratedLanguages = new Set();
const activeHydrations = new Map();

const readStoredValue = (key, fallback) => {
  try {
    const stored = localStorage.getItem(key);
    return stored ? JSON.parse(stored) : fallback;
  } catch (error) {
    console.warn(`Could not read local music preference "${key}":`, error);
    return fallback;
  }
};

const readStoredArray = (key) => {
  const value = readStoredValue(key, []);
  return Array.isArray(value) ? value : [];
};

const readStoredObject = (key) => {
  const value = readStoredValue(key, {});
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
};

const createStore = (initializer) => {
  let state = undefined;
  const listeners = new Set();

  const setState = (updater, replace = false) => {
    const nextState = typeof updater === "function" ? updater(state) : updater;
    if (!Object.is(nextState, state)) {
      const previousState = state;
      state = replace ? nextState : (typeof nextState === "object" && nextState !== null ? { ...state, ...nextState } : nextState);
      listeners.forEach((listener) => listener(state, previousState));
    }
  };

  const getState = () => state;

  const subscribe = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  const store = { setState, getState, subscribe };
  state = initializer(setState, getState, store);
  return store;
};

export const musicStore = createStore((setState, getState) => {
  const favoriteSongs = readStoredArray("nishu_favorites");
  const history = readStoredArray("nishu_history");
  const skippedTracks = readStoredArray("nishu_skipped_tracks");
  const playCounts = readStoredObject("nishu_play_counts");
  const recentPlayIds = readStoredArray("nishu_recent_play_ids");
  const savedTasteProfile = readStoredObject("nishu_taste_profile");
  const tastePreferences = normalizeTastePreferences(savedTasteProfile.preferences);
  const persistTasteProfile = (values) => {
    const profile = buildTasteProfile({
      favoriteSongs: (values.favoriteSongs || []).filter((song) => !song.local),
      history: (values.history || []).filter((song) => !song.local),
      skippedTracks: (values.skippedTracks || []).filter((song) => !song.local),
      playCounts: values.playCounts || {},
      recentPlayIds: values.recentPlayIds || [],
      preferences: values.tastePreferences || {},
    });
    localStorage.setItem("nishu_taste_profile", JSON.stringify(profile));
    return profile;
  };
  const tasteProfile = persistTasteProfile({
    favoriteSongs,
    history,
    skippedTracks,
    playCounts,
    recentPlayIds,
    tastePreferences,
  });

  const savedAccent = readStoredValue("nishu_accent_preset", "emerald");
  const accentPreset = ACCENT_THEME_PRESETS.some((preset) => preset.id === savedAccent)
    ? savedAccent
    : "emerald";
  const savedLayout = readStoredValue("nishu_mini_player_layout", "floating-pill");
  const miniPlayerLayout = MINI_PLAYER_LAYOUTS.some((layout) => layout.id === savedLayout)
    ? savedLayout
    : "floating-pill";
  const savedAutoCache = readStoredValue("nishu_auto_cache_liked", true);
  const autoCacheLiked = typeof savedAutoCache === "boolean" ? savedAutoCache : true;
  const offlineStorageLimit = getOfflineStorageLimit();
  const wifiOnlyAutoCache = getWifiOnlyAutoCache();
  const savedAutoSkip = readStoredValue("nishu_auto_skip_on_failure", false);
  const autoSkipOnFailure = Boolean(savedAutoSkip);
  const savedPlaylists = readStoredArray("nishu_playlists");
  const discoveryPreferences = getDiscoveryPreferences();
  const discoveryState = getCachedDiscoveryState();
  const savedCrossfade = Number(readStoredValue("nishu_crossfade_seconds", 0));
  const crossfadeSeconds = CROSSFADE_OPTIONS.includes(savedCrossfade) ? savedCrossfade : 0;

  return {
    currentSong: null,
    activeAudioQuality: null,
    queue: [],
    playbackSessionToken: 0,
    isPlaying: false,
    desiredPlaying: false,
    playbackState: "idle",
    playbackError: "",
    volume: 1,
    lastVolumeBeforeMute: 1,
    isMuted: false,
    playbackRate: 1,
    progress: 0,
    isShuffle: false,
    isRepeat: false,
    autoplay: true,
    accentPreset,
    miniPlayerLayout,
    autoCacheLiked,
    wifiOnlyAutoCache,
    autoSkipOnFailure,
    offlineStorageLimit,
    crossfadeSeconds,
    discoveryPreferences,
    discoveryState,
    isDiscoverySyncing: false,
    favoriteSongs: Array.isArray(favoriteSongs) ? favoriteSongs : [],
    history: Array.isArray(history) ? history : [],
    skippedTracks,
    playCounts,
    recentPlayIds,
    tastePreferences,
    tasteProfile,
    trendingSongs: [],
    newReleases: [],
    latestReleases: [],
    latestPage: 0,
    latestHasMore: true,
    isLatestLoadingMore: false,
    chartsSongs: [],
    chartsPage: 0,
    chartsHasMore: true,
    isChartsLoading: false,
    isChartsLoadingMore: false,
    exploreTracks: [],
    explorePage: 0,
    exploreEra: "all",
    exploreHasMore: true,
    isExploreLoading: false,
    isExploreLoadingMore: false,
    catalogPoolTracks: [],
    catalogPoolCount: 0,
    catalogStats: { total: 0, latestCount: 0, classicCount: 0, decade2010sCount: 0, instrumentalCount: 0, sources: {} },
    isPoolHydrating: false,
    featuredAlbums: [],
    featuredMusicians: [],
    madeForYouSongs: [],
    becauseYouListenedSongs: [],
    isTrendingLoading: false,
    isNewReleasesLoading: false,
    isLatestReleasesLoading: false,
    isAlbumsLoading: false,
    isMusiciansLoading: false,
    isMadeForYouLoading: false,
    isBecauseYouListenedLoading: false,
    languageRefreshKey: 0,
    freeMusicSongs: [],
    activeLanguage: "all",
    languageStation: null,
    isRemixMode: false,
    radioStation: null,
    remixOverlap: crossfadeSeconds > 0 ? crossfadeSeconds : 8,
    crossfadeStyle: "equal-power",
    searchPage: 0,
    playlists: savedPlaylists,

    // Action: Play a song (applies pinned Meld stream and builds Meld-scored Up Next queue)
    playSong: (song, queue = null, initialProgress = 0, options = {}) => {
      if (!song) return;

      setState((state) => {
        const resolvedSong = options?.skipPinLookup ? song : applyPinnedVersion(song);
        const hasPlayableUrl = Boolean(resolvedSong?.url)
          && resolvedSong?.playability !== "unavailable"
          && resolvedSong?.playability !== "external";
        const nextQueue = resolvedSong.isLive
          ? (queue || state.queue)
          : buildMeldUpNextQueue(resolvedSong, queue || state.queue, state);

        // Add to history only for valid tracks
        const newHistory = [resolvedSong, ...state.history.filter((s) => s.id !== resolvedSong.id)].slice(0, 50);
        const nextPlayCounts = resolvedSong.local
          ? state.playCounts
          : { ...state.playCounts, [resolvedSong.id]: (state.playCounts[resolvedSong.id] || 0) + 1 };
        const nextRecentPlayIds = resolvedSong.local
          ? state.recentPlayIds
          : [resolvedSong.id, ...state.recentPlayIds].slice(0, 50);
        localStorage.setItem("nishu_history", JSON.stringify(newHistory.filter((item) => !item.local)));
        localStorage.setItem("nishu_play_counts", JSON.stringify(nextPlayCounts));
        localStorage.setItem("nishu_recent_play_ids", JSON.stringify(nextRecentPlayIds));
        const tasteProfile = persistTasteProfile({
          ...state,
          history: newHistory,
          playCounts: nextPlayCounts,
          recentPlayIds: nextRecentPlayIds,
        });

        return {
          currentSong: resolvedSong,
          activeAudioQuality: resolvedSong.audioQuality || null,
          queue: nextQueue,
          playbackSessionToken: (state.playbackSessionToken || 0) + 1,
          isPlaying: false,
          desiredPlaying: hasPlayableUrl,
          playbackState: hasPlayableUrl ? "loading" : "error",
          playbackError: hasPlayableUrl
            ? ""
            : (resolvedSong?.playability === "external"
              ? "External provider playback is not available directly inside NishuPlayer."
              : "Track has no playable stream URL."),
          progress: Math.max(0, Math.min(1, Number(initialProgress) || 0)),
          history: newHistory,
          playCounts: nextPlayCounts,
          recentPlayIds: nextRecentPlayIds,
          tasteProfile,
        };
      });
    },

    addToQueue: (items) => {
      const incoming = (Array.isArray(items) ? items : [items]).filter((item) => item?.id && item?.url);
      if (!incoming.length) return;
      setState((state) => {
        const existingIds = new Set(state.queue.map((track) => track.id));
        const toAdd = incoming.filter((track) => !existingIds.has(track.id));
        if (!toAdd.length) return state;
        return { queue: [...state.queue, ...toAdd] };
      });
    },

    clearQueue: () => setState((state) => ({
      queue: state.currentSong ? [state.currentSong] : [],
    })),

    savePlaylist: ({ title, description = "", tracks = [], artwork = "" } = {}) => {
      const validTracks = dedupeTracks(tracks.filter((track) => track?.id && track?.url));
      if (!validTracks.length) return null;
      const playlist = {
        id: `pl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        title: String(title || "AI Curated Mix").trim(),
        description: String(description || `${validTracks.length} tracks`).trim(),
        artwork: artwork || validTracks.find((t) => t.image && !String(t.image).startsWith("data:image/svg+xml"))?.image || validTracks[0]?.image || "",
        tracks: validTracks,
        createdAt: Date.now(),
      };
      setState((state) => {
        const nextPlaylists = [playlist, ...state.playlists].slice(0, 30);
        try {
          localStorage.setItem("nishu_playlists", JSON.stringify(nextPlaylists));
        } catch {
          // Ignore storage quota errors
        }
        return { playlists: nextPlaylists };
      });
      return playlist;
    },

    deletePlaylist: (playlistId) => setState((state) => {
      const nextPlaylists = state.playlists.filter((item) => item.id !== playlistId);
      try {
        localStorage.setItem("nishu_playlists", JSON.stringify(nextPlaylists));
      } catch {
        // Ignore storage quota errors
      }
      return { playlists: nextPlaylists };
    }),

    recordTelemetryPlay: (song, sessionToken) => {
      if (!song?.id || !song?.url || song.local) return null;
      return recordTrackTelemetryPlay(song, { sessionToken });
    },

    switchTrackVersion: async (originalSong, alternative) => {
      if (!alternative?.url) return null;
      const baseSong = originalSong || getState().currentSong;
      await pinTrackVersion(baseSong, alternative);
      const pinnedTrack = {
        ...alternative,
        meldPinned: true,
        pinnedFromId: baseSong?.id || alternative.id,
        image: alternative.image && !String(alternative.image).startsWith("data:image/svg+xml")
          ? alternative.image
          : (baseSong?.image || alternative.image || ""),
      };
      const cleanedQueue = getState().queue.filter(
        (item) => item.id !== baseSong?.id && item.id !== pinnedTrack.id,
      );
      getState().playSong(pinnedTrack, [pinnedTrack, ...cleanedQueue], 0, { skipPinLookup: true });
      return pinnedTrack;
    },

    // Queue items are identified by their stable track IDs.
    removeFromQueue: (songId) => setState((state) => ({
      queue: state.queue.filter((song) => song.id !== songId || song.id === state.currentSong?.id),
    })),

    reorderQueue: (songId, beforeSongId) => setState((state) => {
      const fromIndex = state.queue.findIndex((song) => song.id === songId);
      const toIndex = state.queue.findIndex((song) => song.id === beforeSongId);
      if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return state;
      const queue = [...state.queue];
      const [song] = queue.splice(fromIndex, 1);
      queue.splice(toIndex, 0, song);
      return { queue };
    }),

    setRemixMode: (isRemixMode) => {
      const enabled = Boolean(isRemixMode);
      if (!enabled) languageRemixRequestId += 1;
      setState((state) => {
        const nextCrossfade = enabled
          ? (state.crossfadeSeconds > 0 ? state.crossfadeSeconds : 8)
          : 0;
        localStorage.setItem("nishu_crossfade_seconds", JSON.stringify(nextCrossfade));
        return {
          isRemixMode: enabled,
          crossfadeSeconds: nextCrossfade,
          remixOverlap: nextCrossfade > 0 ? nextCrossfade : state.remixOverlap,
        };
      });
    },

    setRemixOverlap: (remixOverlap) => {
      const overlap = Number(remixOverlap);
      if ([4, 6, 8, 10, 12, 14].includes(overlap)) setState({ remixOverlap: overlap });
    },

    setCrossfadeStyle: (crossfadeStyle) => {
      if (["equal-power", "beat-drop"].includes(crossfadeStyle)) setState({ crossfadeStyle });
    },

    setAccentPreset: (accentPreset) => {
      if (!ACCENT_THEME_PRESETS.some((preset) => preset.id === accentPreset)) return;
      localStorage.setItem("nishu_accent_preset", JSON.stringify(accentPreset));
      setState({ accentPreset });
    },

    setMiniPlayerLayout: (miniPlayerLayout) => {
      if (!MINI_PLAYER_LAYOUTS.some((layout) => layout.id === miniPlayerLayout)) return;
      localStorage.setItem("nishu_mini_player_layout", JSON.stringify(miniPlayerLayout));
      setState({ miniPlayerLayout });
    },

    setAutoCacheLiked: (enabled) => {
      const nextValue = Boolean(enabled);
      localStorage.setItem("nishu_auto_cache_liked", JSON.stringify(nextValue));
      setState({ autoCacheLiked: nextValue });
    },

    setWifiOnlyAutoCache: (enabled) => {
      const persisted = persistWifiOnlyAutoCache(Boolean(enabled));
      setState({ wifiOnlyAutoCache: persisted });
    },

    setAutoSkipOnFailure: (enabled) => {
      const nextValue = Boolean(enabled);
      localStorage.setItem("nishu_auto_skip_on_failure", JSON.stringify(nextValue));
      setState({ autoSkipOnFailure: nextValue });
    },

    syncDailyDiscovery: async ({ languages, force = false } = {}) => {
      setState({ isDiscoverySyncing: true });
      try {
        const prefs = getState().discoveryPreferences;
        const nextState = await syncDailyReleases({
          languages: languages || prefs.languages,
          force,
        });
        setState({
          discoveryState: nextState,
          isDiscoverySyncing: false,
        });
        return nextState;
      } catch (error) {
        console.warn("Daily discovery sync failed:", error);
        setState({ isDiscoverySyncing: false });
        return getState().discoveryState;
      }
    },

    updateDiscoveryPreferences: (nextPrefs) => {
      const updated = persistDiscoveryPreferences(nextPrefs);
      setState({ discoveryPreferences: updated });
      return updated;
    },

    dismissReleaseNotification: (notificationId) => setState((state) => ({
      discoveryState: {
        ...state.discoveryState,
        notifications: (state.discoveryState?.notifications || []).filter((n) => n.id !== notificationId),
      },
    })),

    setOfflineStorageLimit: async (limit) => {
      const numeric = Number(limit);
      if (!OFFLINE_LIMIT_OPTIONS.includes(numeric)) return;
      const persisted = await persistOfflineStorageLimit(numeric);
      setState({ offlineStorageLimit: persisted });
    },

    setCrossfadeSeconds: (seconds) => {
      const numeric = Number(seconds);
      if (!CROSSFADE_OPTIONS.includes(numeric)) return;
      localStorage.setItem("nishu_crossfade_seconds", JSON.stringify(numeric));
      setState((state) => ({
        crossfadeSeconds: numeric,
        remixOverlap: numeric > 0 ? numeric : state.remixOverlap,
        isRemixMode: numeric > 0 ? state.isRemixMode : false,
      }));
    },

    clearUnpinnedOfflineCache: () => clearUnpinnedCache(),

    startRadioStation: (station, tracks = []) => {
      if (!station?.query || !Array.isArray(tracks) || !tracks.length) return;
      setState({
        radioStation: {
          id: station.id || station.query,
          name: station.name || "Popular Radio",
          query: station.query,
          page: 0,
          loading: false,
        },
        isRemixMode: false,
        languageStation: null,
      });
      getState().playSong(tracks[0], tracks);
    },

    refillRadioQueue: () => {
      const station = getState().radioStation;
      if (!station) return Promise.resolve(false);
      if (radioRefillPromise?.id === station.id) return radioRefillPromise.promise;

      const promise = (async () => {
        setState((state) => state.radioStation?.id === station.id
          ? { radioStation: { ...state.radioStation, loading: true } }
          : state);
        try {
          const { searchSongs } = await import("./api");
          const nextPage = station.page + 1;
          const result = await searchSongs(station.query, nextPage);
          const tracks = Array.isArray(result) ? result : (result?.tracks || []);
          if (!tracks.length) {
            setState((state) => state.radioStation?.id === station.id ? { radioStation: null } : state);
            return false;
          }
          setState((state) => {
            if (state.radioStation?.id !== station.id) return state;
            const queuedIds = new Set(state.queue.map((song) => song.id));
            const uniqueTracks = tracks.filter((song) => !queuedIds.has(song.id));
            return {
              queue: [...state.queue, ...uniqueTracks],
              radioStation: { ...state.radioStation, page: nextPage, loading: false },
            };
          });
          return true;
        } catch (error) {
          console.error("Could not refill radio station queue:", error);
          setState((state) => state.radioStation?.id === station.id
            ? { radioStation: { ...state.radioStation, loading: false } }
            : state);
          return false;
        } finally {
          if (radioRefillPromise?.id === station.id) radioRefillPromise = null;
        }
      })();
      radioRefillPromise = { id: station.id, promise };
      return promise;
    },

    // Action: Play next song
    playNext: async () => {
      const state = getState();
      const { queue, currentSong, isShuffle, isRepeat, autoplay, radioStation } = state;

      if (!currentSong) return;
      if (queue.length === 0) {
        setState({ isPlaying: false, desiredPlaying: false, playbackState: "idle", progress: 0 });
        return;
      }

      if (isRepeat) {
        // Repeat current song
        setState({
          progress: 0,
          desiredPlaying: true,
          playbackState: "loading",
          playbackError: "",
          playbackSessionToken: (state.playbackSessionToken || 0) + 1,
        });
        return;
      }

      let nextSong = null;
      const currentIndex = queue.findIndex((s) => s.id === currentSong.id);

      if (isShuffle) {
        // Play random song
        const randomIndex = Math.floor(Math.random() * queue.length);
        nextSong = queue[randomIndex];
      } else {
        // Play next song in queue
        const nextIndex = currentIndex + 1;

        if (nextIndex < queue.length) {
          nextSong = queue[nextIndex];
        }
      }

      if (nextSong) {
        // Use playSong to ensure it's added to history
        state.playSong(nextSong, queue);
        if (radioStation && !isShuffle && currentIndex + 2 >= queue.length) {
          getState().refillRadioQueue();
        }
      } else if (radioStation) {
        await getState().refillRadioQueue();
        const refreshed = getState();
        const refreshedIndex = refreshed.queue.findIndex((song) => song.id === currentSong.id);
        const refilledNextSong = refreshed.queue[refreshedIndex + 1];
        if (refilledNextSong) {
          refreshed.playSong(refilledNextSong, refreshed.queue);
        } else {
          setState({ isPlaying: false, desiredPlaying: false, playbackState: "idle", progress: 0 });
        }
      } else if (autoplay) {
        // Queue ended, try autoplay
        try {
          const { getSongSuggestions } = await import("./api");
          const suggestions = await getSongSuggestions(currentSong.id);
          if (suggestions && suggestions.length > 0) {
            state.playSong(suggestions[0], suggestions);
          } else {
            setState({ isPlaying: false, desiredPlaying: false, playbackState: "idle", progress: 0 });
          }
        } catch (error) {
          console.error("Autoplay failed:", error);
          setState({ isPlaying: false, desiredPlaying: false, playbackState: "idle", progress: 0 });
        }
      } else {
        // End of queue
        setState({ isPlaying: false, desiredPlaying: false, playbackState: "idle", progress: 0 });
      }
    },

    // Action: Record an early manual skip before advancing
    skipTrack: () => {
      const state = getState();
      const { currentSong, progress } = state;
      if (currentSong?.duration > 0 && progress * currentSong.duration < 10) {
        const skippedTracks = [
          currentSong,
          ...state.skippedTracks.filter((song) => song.id !== currentSong.id),
        ].slice(0, 50);
        localStorage.setItem(
          "nishu_skipped_tracks",
          JSON.stringify(skippedTracks.filter((song) => !song.local)),
        );
        const tasteProfile = persistTasteProfile({ ...state, skippedTracks });
        setState({ skippedTracks, tasteProfile });
      }
      return getState().playNext();
    },

    skipFailedTrack: () => {
      const state = getState();
      const { queue, currentSong } = state;
      if (!currentSong) return;
      const currentIndex = queue.findIndex((song) => song.id === currentSong.id);
      const nextSong = queue.slice(currentIndex + 1).find((song) => song.id !== currentSong.id)
        || queue.find((song) => song.id !== currentSong.id);
      if (nextSong) {
        state.playSong(nextSong, queue);
      } else {
        setState({ isPlaying: false, desiredPlaying: false, playbackState: "error", progress: 0, isRepeat: false });
      }
    },

    // Action: Play previous song
    playPrevious: () => {
      const state = getState();
      const { queue, history, currentSong, progress } = state;

      if (!currentSong) return;

      // If more than 3 seconds elapsed, reset to beginning
      if ((Number(progress) || 0) * (Number(currentSong.duration) || 0) > 3) {
        setState({ progress: 0 });
        return;
      }

      // Check queue first; if Meld re-centered currentSong at index 0, fall back to history[1].
      const currentIndex = queue.findIndex((s) => s.id === currentSong.id);
      const previousIndex = currentIndex - 1;

      if (previousIndex >= 0 && queue[previousIndex]) {
        state.playSong(queue[previousIndex], queue);
      } else {
        const previousFromHistory = (history || []).find((s) => s?.id && s.id !== currentSong.id && s.url);
        if (previousFromHistory) {
          state.playSong(previousFromHistory, queue);
        } else {
          setState({ progress: 0 });
        }
      }
    },

    // Action: Toggle play/pause
    togglePlayPause: () => {
      const state = getState();
      if (!state.currentSong) return;
      const activelyEngaged = state.isPlaying || state.desiredPlaying || state.playbackState === "loading" || state.playbackState === "buffering";
      if (activelyEngaged) {
        setState({ desiredPlaying: false, isPlaying: false, playbackState: "paused" });
      } else {
        setState({ desiredPlaying: true, playbackState: "loading", playbackError: "" });
      }
    },

    // Action: Stop playback without toggling its current state
    pausePlayback: () => setState((state) => ({
      desiredPlaying: false,
      isPlaying: false,
      playbackState: state.currentSong ? "paused" : "idle",
    })),

    // Action: Synchronize playback state with authoritative media element events
    setPlaybackStatus: (patch = {}) => setState((state) => {
      const next = {};
      if ("isPlaying" in patch) next.isPlaying = Boolean(patch.isPlaying);
      if ("desiredPlaying" in patch) next.desiredPlaying = Boolean(patch.desiredPlaying);
      if ("playbackState" in patch) next.playbackState = patch.playbackState;
      if ("playbackError" in patch) next.playbackError = String(patch.playbackError || "");
      return Object.keys(next).length ? next : state;
    }),

    // Action: Set volume
    setVolume: (volume) => {
      const clamped = Math.max(0, Math.min(1, Number(volume) || 0));
      setState((state) => ({
        volume: clamped,
        isMuted: clamped === 0,
        lastVolumeBeforeMute: clamped > 0 ? clamped : state.lastVolumeBeforeMute,
      }));
    },

    // Action: Toggle mute cleanly without losing preferred volume
    toggleMute: () => setState((state) => {
      if (state.isMuted || state.volume === 0) {
        const restored = state.lastVolumeBeforeMute > 0 ? state.lastVolumeBeforeMute : 1;
        return { isMuted: false, volume: restored };
      }
      return {
        isMuted: true,
        lastVolumeBeforeMute: state.volume > 0 ? state.volume : state.lastVolumeBeforeMute,
      };
    }),

    // Action: Set playback speed
    setPlaybackRate: (playbackRate) => setState({ playbackRate }),

    // Action: Set progress
    setProgress: (progress) => setState({ progress }),

    // Action: Seek to position
    seekTo: (progress) => setState({ progress }),

    // Action: Toggle shuffle
    toggleShuffle: () => setState((state) => ({ isShuffle: !state.isShuffle })),

    // Action: Toggle repeat
    toggleRepeat: () => setState((state) => ({ isRepeat: !state.isRepeat })),

    // Action: Toggle favorite
    toggleFavorite: (song) => {
      if (!song) return;
      let shouldAutoCache = false;
      setState((state) => {
        const isFavorite = state.favoriteSongs.some((s) => s.id === song.id);
        shouldAutoCache = !isFavorite;
        const newFavorites = isFavorite
          ? state.favoriteSongs.filter((s) => s.id !== song.id)
          : [...state.favoriteSongs, song];

        localStorage.setItem("nishu_favorites", JSON.stringify(newFavorites.filter((item) => !item.local)));
        const tasteProfile = persistTasteProfile({ ...state, favoriteSongs: newFavorites });
        return { favoriteSongs: newFavorites, tasteProfile };
      });
      if (shouldAutoCache && getState().autoCacheLiked) {
        pinTrackOffline(song).catch((error) => {
          console.warn("Could not cache favorited track for offline listening:", error);
        });
      }
    },

    // Action: Toggle autoplay
    toggleAutoplay: () => setState((state) => ({ autoplay: !state.autoplay })),

    // Action: Fetch trending
    fetchTrending: async (language) => {
      const requestId = ++trendingRequestId;
      setState({ trendingSongs: [], isTrendingLoading: true });
      try {
        const { getTrending } = await import("./api");
        const songs = await getTrending(language);
        if (requestId === trendingRequestId) {
          setState({ trendingSongs: songs, isTrendingLoading: false });
        }
      } catch (error) {
        console.error("Fetch trending failed:", error);
        if (requestId === trendingRequestId) {
          setState({ trendingSongs: [], isTrendingLoading: false });
        }
      }
    },

    // Action: Fetch new releases
    fetchNewReleases: async (language) => {
      const requestId = ++newReleasesRequestId;
      setState({ newReleases: [], isNewReleasesLoading: true });
      try {
        const { getNewReleases } = await import("./api");
        const songs = await getNewReleases(language);
        if (requestId === newReleasesRequestId) {
          setState({ newReleases: songs, isNewReleasesLoading: false });
        }
      } catch (error) {
        console.error("Fetch new releases failed:", error);
        if (requestId === newReleasesRequestId) {
          setState({ newReleases: [], isNewReleasesLoading: false });
        }
      }
    },

    fetchLatestReleases: async (filter = "All", { page = 0, append = false } = {}) => {
      const requestId = ++latestRequestId;
      if (append) {
        setState({ isLatestLoadingMore: true });
      } else {
        setState({ isLatestReleasesLoading: true, latestPage: 0, latestHasMore: true });
      }
      try {
        const { getLatestReleases } = await import("./api");
        const songs = await getLatestReleases({ filter, page, limit: 200 });
        if (requestId === latestRequestId) {
          setState((state) => {
            const combined = append
              ? dedupeTracks([...state.latestReleases, ...songs])
              : dedupeTracks(songs);
            const addedCount = append ? Math.max(0, combined.length - state.latestReleases.length) : combined.length;
            return {
              latestReleases: combined,
              latestPage: page,
              latestHasMore: songs.length >= 20 && (append ? addedCount > 0 : true),
              isLatestReleasesLoading: false,
              isLatestLoadingMore: false,
            };
          });
        }
      } catch (error) {
        console.error("Fetch latest releases failed:", error);
        if (requestId === latestRequestId) {
          setState((state) => ({
            latestReleases: append ? state.latestReleases : [],
            isLatestReleasesLoading: false,
            isLatestLoadingMore: false,
          }));
        }
      }
    },

    loadMoreLatestReleases: async (filter = "All") => {
      const state = getState();
      if (state.isLatestLoadingMore || state.isLatestReleasesLoading || !state.latestHasMore) return;
      await state.fetchLatestReleases(filter, { page: state.latestPage + 1, append: true });
    },

    fetchExploreTracks: async ({ language, era, page = 0, append = false } = {}) => {
      const state = getState();
      const targetLanguage = language ?? state.activeLanguage ?? "all";
      const targetEra = era ?? state.exploreEra ?? "all";
      const requestId = ++exploreRequestId;

      if (append) {
        setState({ isExploreLoadingMore: true });
      } else {
        const local = queryCatalogPool({ language: targetLanguage, era: targetEra, limit: 400 });
        setState({
          exploreEra: targetEra,
          explorePage: 0,
          exploreHasMore: true,
          exploreTracks: local.tracks,
          isExploreLoading: local.tracks.length === 0,
        });
      }

      try {
        const { fetchDeepSongPool } = await import("./api");
        const result = await fetchDeepSongPool({
          language: targetLanguage,
          era: targetEra,
          page,
          limit: 400,
          onBatch: !append
            ? () => {
              if (requestId !== exploreRequestId) return;
              const liveLocal = queryCatalogPool({ language: targetLanguage, era: targetEra, limit: 600 });
              if (liveLocal.tracks.length) {
                setState({ exploreTracks: liveLocal.tracks, isExploreLoading: false });
              }
            }
            : undefined,
        });
        if (requestId !== exploreRequestId) return;
        setState((current) => {
          const localNow = queryCatalogPool({ language: targetLanguage, era: targetEra, limit: 800 });
          const merged = append
            ? dedupeTracks([...current.exploreTracks, ...result.tracks])
            : dedupeTracks([...result.tracks, ...localNow.tracks]);
          const addedCount = append ? Math.max(0, merged.length - current.exploreTracks.length) : merged.length;
          return {
            exploreTracks: merged,
            explorePage: page,
            exploreHasMore: result.tracks.length > 0 && (!append || addedCount > 0 || page < 4),
            isExploreLoading: false,
            isExploreLoadingMore: false,
          };
        });
      } catch (error) {
        console.error("Fetch explore tracks failed:", error);
        if (requestId === exploreRequestId) {
          setState({ isExploreLoading: false, isExploreLoadingMore: false });
        }
      }
    },

    loadMoreExploreTracks: async () => {
      const state = getState();
      if (state.isExploreLoadingMore || state.isExploreLoading || !state.exploreHasMore) return;
      await state.fetchExploreTracks({
        language: state.activeLanguage,
        era: state.exploreEra,
        page: state.explorePage + 1,
        append: true,
      });
    },

    setExploreEra: (era) => {
      const state = getState();
      state.fetchExploreTracks({ language: state.activeLanguage, era, page: 0, append: false });
    },

    fetchTopCharts: async (language = "all", { page = 0, append = false } = {}) => {
      const requestId = ++chartsRequestId;
      if (append) {
        setState({ isChartsLoadingMore: true });
      } else {
        setState({ isChartsLoading: true, chartsPage: 0, chartsHasMore: true });
      }
      try {
        const { getTopCharts } = await import("./api");
        const ranked = await getTopCharts(language, { page, limit: 100 });
        if (requestId !== chartsRequestId) return;
        setState((state) => {
          const combined = append
            ? dedupeTracks([...state.chartsSongs, ...ranked])
            : dedupeTracks(ranked);
          const reRanked = combined.map((song, idx) => ({
            ...song,
            rank: song.rank || idx + 1,
            rankMovement: song.rankMovement || "NEW",
          }));
          const addedCount = append ? Math.max(0, reRanked.length - state.chartsSongs.length) : reRanked.length;
          return {
            chartsSongs: reRanked,
            chartsPage: page,
            chartsHasMore: ranked.length >= 15 && (!append || addedCount > 0),
            isChartsLoading: false,
            isChartsLoadingMore: false,
          };
        });
      } catch (error) {
        console.error("Fetch top charts failed:", error);
        if (requestId === chartsRequestId) {
          setState({ isChartsLoading: false, isChartsLoadingMore: false });
        }
      }
    },

    loadMoreTopCharts: async (language) => {
      const state = getState();
      const targetLang = language ?? state.activeLanguage ?? "all";
      if (state.isChartsLoadingMore || state.isChartsLoading || !state.chartsHasMore) return;
      await state.fetchTopCharts(targetLang, { page: state.chartsPage + 1, append: true });
    },

    startBackgroundPoolHydration: async (language = "all") => {
      const langKey = String(language || "all").toLowerCase();
      if (hydratedLanguages.has(langKey)) return;
      if (activeHydrations.has(langKey)) return activeHydrations.get(langKey);

      const job = (async () => {
        setState({ isPoolHydrating: true });
        try {
          await initCatalogPool();
          const { fetchDeepSongPool } = await import("./api");
          await fetchDeepSongPool({ language: langKey, page: 0, era: "all", limit: 600 });
          setState({
            catalogPoolTracks: getCatalogPoolTracks(),
            catalogPoolCount: getCatalogPoolStats().total,
            catalogStats: getCatalogPoolStats(),
          });
          await fetchDeepSongPool({ language: langKey, page: 1, era: "all", limit: 600 });
          hydratedLanguages.add(langKey);
        } catch (error) {
          console.warn("Background catalog hydration failed:", error);
        } finally {
          activeHydrations.delete(langKey);
          setState({
            isPoolHydrating: activeHydrations.size > 0,
            catalogPoolTracks: getCatalogPoolTracks(),
            catalogPoolCount: getCatalogPoolStats().total,
            catalogStats: getCatalogPoolStats(),
          });
        }
      })();

      activeHydrations.set(langKey, job);
      return job;
    },

    fetchFeaturedAlbums: async (filter = "All") => {
      const requestId = ++albumsRequestId;
      setState({ isAlbumsLoading: true });
      try {
        const { getFeaturedAlbums } = await import("./api");
        const albums = await getFeaturedAlbums({ filter });
        if (requestId === albumsRequestId) setState({ featuredAlbums: albums, isAlbumsLoading: false });
      } catch (error) {
        console.error("Fetch featured albums failed:", error);
        if (requestId === albumsRequestId) setState({ featuredAlbums: [], isAlbumsLoading: false });
      }
    },

    fetchFeaturedMusicians: async (filter = "All") => {
      const requestId = ++musiciansRequestId;
      setState({ isMusiciansLoading: true });
      try {
        const { getFeaturedMusicians } = await import("./api");
        const musicians = await getFeaturedMusicians({ filter });
        if (requestId === musiciansRequestId) setState({ featuredMusicians: musicians, isMusiciansLoading: false });
      } catch (error) {
        console.error("Fetch featured musicians failed:", error);
        if (requestId === musiciansRequestId) setState({ featuredMusicians: [], isMusiciansLoading: false });
      }
    },

    // Action: Fetch both personal recommendation shelves
    fetchPersonalizedFeeds: async () => {
      const requestId = ++personalizedRequestId;
      const profile = getState().tasteProfile;
      setState({
        madeForYouSongs: [],
        becauseYouListenedSongs: [],
        isMadeForYouLoading: true,
        isBecauseYouListenedLoading: true,
      });
      try {
        const { getMadeForYou, getBecauseYouListened } = await import("./api");
        const [madeForYouSongs, becauseYouListenedSongs] = await Promise.all([
          getMadeForYou(profile),
          getBecauseYouListened(profile),
        ]);
        if (requestId === personalizedRequestId) {
          setState({
            madeForYouSongs,
            becauseYouListenedSongs,
            isMadeForYouLoading: false,
            isBecauseYouListenedLoading: false,
          });
        }
      } catch (error) {
        console.error("Fetch personalized music failed:", error);
        if (requestId === personalizedRequestId) {
          setState({
            madeForYouSongs: [],
            becauseYouListenedSongs: [],
            isMadeForYouLoading: false,
            isBecauseYouListenedLoading: false,
          });
        }
      }
    },

    // Action: Fetch free music (Jamendo + Deep Pool)
    fetchFreeMusic: async (page = 0, append = false) => {
      try {
        const { getFreeMusic } = await import("./api");
        const songs = await getFreeMusic(200, page);
        upsertCatalogTracks(songs);
        setState((state) => ({
          freeMusicSongs: append ? dedupeTracks([...state.freeMusicSongs, ...songs]) : songs,
        }));
      } catch (error) {
        console.error("Fetch free music failed:", error);
      }
    },

    // Action: Set active language
    setLanguage: (lang, activeNav) => {
      trendingRequestId += 1;
      newReleasesRequestId += 1;
      languageRemixRequestId += 1;
      const state = getState();
      const languageLabels = {
        english: "English",
        hindi: "Hindi",
        telugu: "Telugu",
        punjabi: "Punjabi",
        tamil: "Tamil",
      };
      const selectedLanguage = languageLabels[String(lang).toLowerCase()];
      const nextTastePreferences = selectedLanguage
        ? normalizeTastePreferences({
          ...state.tastePreferences,
          languages: [
            selectedLanguage,
            ...state.tastePreferences.languages.filter((language) => language !== selectedLanguage),
          ],
        })
        : state.tastePreferences;
      const tasteProfile = persistTasteProfile({
        ...state,
        tastePreferences: nextTastePreferences,
      });
      setState((state) => ({
        activeLanguage: lang,
        languageStation: null,
        isRemixMode: false,
        radioStation: null,
        languageRefreshKey: state.languageRefreshKey + 1,
        tastePreferences: nextTastePreferences,
        tasteProfile,
        trendingSongs: [],
        newReleases: [],
        latestPage: 0,
        latestHasMore: true,
        chartsPage: 0,
        chartsHasMore: true,
        explorePage: 0,
        exploreHasMore: true,
        isTrendingLoading: activeNav === "home" || activeNav === "trending",
        isNewReleasesLoading: activeNav === "new-releases" || activeNav === "latest",
      }));
      void getState().startBackgroundPoolHydration(lang);
    },

    startLanguageRemix: async (lang, tracks = []) => {
      const language = String(lang || "all").toLowerCase();
      getState().setLanguage(language, "home");
      const requestId = ++languageRemixRequestId;
      const suppliedTracks = Array.isArray(tracks) ? tracks : [];
      setState({
        isRemixMode: true,
        radioStation: null,
        languageStation: { language, songs: suppliedTracks, startedAt: Date.now() },
      });
      try {
        let songs = suppliedTracks;
        if (!songs.length) {
          const { getLatestReleases, getTrending } = await import("./api");
          const [latest, trending] = await Promise.all([
            getLatestReleases({ filter: language === "all" ? "All" : language, limit: 60 }).catch(() => []),
            getTrending(language, { limit: 60 }).catch(() => []),
          ]);
          songs = dedupeTracks([...(latest || []), ...(trending || [])]);
        }
        if (requestId !== languageRemixRequestId) return;
        setState({ languageStation: { language, songs: songs || [], startedAt: Date.now() } });
        if (!songs?.length) return;
        getState().playSong(songs[0], songs);
      } catch (error) {
        if (requestId === languageRemixRequestId) console.error("Could not start language remix:", error);
      }
    },

    activateLanguageStation: (lang, tracks = []) => getState().startLanguageRemix(lang, tracks),

    // Action: Save local, privacy-first language and vibe choices
    setTastePreferences: (preferences) => {
      const state = getState();
      const tastePreferences = normalizeTastePreferences(preferences);
      const tasteProfile = persistTasteProfile({ ...state, tastePreferences });
      setState({
        tastePreferences,
        tasteProfile,
        madeForYouSongs: [],
        becauseYouListenedSongs: [],
      });
    },

    // Action: Load more search results
    loadMoreSearchResults: async (query) => {
      const state = getState();
      const nextPage = state.searchPage + 1;
      try {
        const { searchSongs } = await import("./api");
        const moreResults = await searchSongs(query, nextPage);
        if (moreResults.tracks.length > 0) {
          setState({
            queue: dedupeTracks([...state.queue, ...moreResults.tracks]),
            searchPage: nextPage,
          });
        }
      } catch (error) {
        console.error("Load more failed:", error);
      }
    },

    // Action: Reset search page
    resetSearchPage: () => setState({ searchPage: 0 }),
  };
});

// Initialize persistent IndexedDB catalog pool & Meld pinned streams
void initMeldPins();

initCatalogPool().then(() => {
  const stats = getCatalogPoolStats();
  musicStore.setState({
    catalogPoolTracks: getCatalogPoolTracks(),
    catalogPoolCount: stats.total,
    catalogStats: stats,
  });
});

subscribeCatalogPool((stats) => {
  musicStore.setState({
    catalogPoolTracks: getCatalogPoolTracks(),
    catalogPoolCount: stats.total,
    catalogStats: stats,
  });
});

// Hook to use store
export const useMusicStore = (selector = (state) => state) => {
  const store = musicStore;
  const [state, setState] = React.useState(() => selector(store.getState()));

  React.useEffect(() => {
    const unsubscribe = store.subscribe(() => {
      setState(selector(store.getState()));
    });
    return unsubscribe;
  }, []);

  return state;
};

// Merge actions with state selector
export const useMusicStoreWithActions = () => {
  const state = useMusicStore();
  const actions = useMusicStore((s) => ({
    playSong: s.playSong,
    addToQueue: s.addToQueue,
    clearQueue: s.clearQueue,
    savePlaylist: s.savePlaylist,
    deletePlaylist: s.deletePlaylist,
    recordTelemetryPlay: s.recordTelemetryPlay,
    playLocalFiles: s.playLocalFiles,
    removeFromQueue: s.removeFromQueue,
    reorderQueue: s.reorderQueue,
    playNext: s.playNext,
    skipTrack: s.skipTrack,
    skipFailedTrack: s.skipFailedTrack,
    playPrevious: s.playPrevious,
    togglePlayPause: s.togglePlayPause,
    pausePlayback: s.pausePlayback,
    setPlaybackStatus: s.setPlaybackStatus,
    setVolume: s.setVolume,
    toggleMute: s.toggleMute,
    setPlaybackRate: s.setPlaybackRate,
    setProgress: s.setProgress,
    seekTo: s.seekTo,
    toggleShuffle: s.toggleShuffle,
    toggleRepeat: s.toggleRepeat,
    toggleAutoplay: s.toggleAutoplay,
    toggleFavorite: s.toggleFavorite,
    fetchTrending: s.fetchTrending,
    fetchNewReleases: s.fetchNewReleases,
    fetchLatestReleases: s.fetchLatestReleases,
    loadMoreLatestReleases: s.loadMoreLatestReleases,
    fetchExploreTracks: s.fetchExploreTracks,
    loadMoreExploreTracks: s.loadMoreExploreTracks,
    setExploreEra: s.setExploreEra,
    fetchTopCharts: s.fetchTopCharts,
    loadMoreTopCharts: s.loadMoreTopCharts,
    startBackgroundPoolHydration: s.startBackgroundPoolHydration,
    fetchFeaturedAlbums: s.fetchFeaturedAlbums,
    fetchFeaturedMusicians: s.fetchFeaturedMusicians,
    fetchPersonalizedFeeds: s.fetchPersonalizedFeeds,
    fetchFreeMusic: s.fetchFreeMusic,
    setLanguage: s.setLanguage,
    startRadioStation: s.startRadioStation,
    refillRadioQueue: s.refillRadioQueue,
    activateLanguageStation: s.activateLanguageStation,
    startLanguageRemix: s.startLanguageRemix,
    setRemixMode: s.setRemixMode,
    setRemixOverlap: s.setRemixOverlap,
    setCrossfadeStyle: s.setCrossfadeStyle,
    setAccentPreset: s.setAccentPreset,
    setMiniPlayerLayout: s.setMiniPlayerLayout,
    setAutoCacheLiked: s.setAutoCacheLiked,
    setWifiOnlyAutoCache: s.setWifiOnlyAutoCache,
    setAutoSkipOnFailure: s.setAutoSkipOnFailure,
    syncDailyDiscovery: s.syncDailyDiscovery,
    updateDiscoveryPreferences: s.updateDiscoveryPreferences,
    dismissReleaseNotification: s.dismissReleaseNotification,
    setOfflineStorageLimit: s.setOfflineStorageLimit,
    setCrossfadeSeconds: s.setCrossfadeSeconds,
    clearUnpinnedOfflineCache: s.clearUnpinnedOfflineCache,
    switchTrackVersion: s.switchTrackVersion,
    setTastePreferences: s.setTastePreferences,
    loadMoreSearchResults: s.loadMoreSearchResults,
    resetSearchPage: s.resetSearchPage,
  }));

  return { ...state, ...actions };
};
