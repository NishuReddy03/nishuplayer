// Music Player Store with Zustand-like pattern
import React from "react";
import { buildTasteProfile, normalizeTastePreferences } from "./taste.js";

let trendingRequestId = 0;
let newReleasesRequestId = 0;
let personalizedRequestId = 0;
let languageRemixRequestId = 0;
let radioRefillPromise = null;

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

  return {
    currentSong: null,
    activeAudioQuality: null,
    queue: [],
    isPlaying: false,
    volume: 1,
    playbackRate: 1,
    progress: 0,
    isShuffle: false,
    isRepeat: false,
    autoplay: true,
    favoriteSongs: Array.isArray(favoriteSongs) ? favoriteSongs : [],
    history: Array.isArray(history) ? history : [],
    skippedTracks,
    playCounts,
    recentPlayIds,
    tastePreferences,
    tasteProfile,
    trendingSongs: [],
    newReleases: [],
    madeForYouSongs: [],
    becauseYouListenedSongs: [],
    isTrendingLoading: false,
    isNewReleasesLoading: false,
    isMadeForYouLoading: false,
    isBecauseYouListenedLoading: false,
    languageRefreshKey: 0,
    freeMusicSongs: [],
    activeLanguage: "all",
    languageStation: null,
    isRemixMode: false,
    radioStation: null,
    remixOverlap: 10,
    crossfadeStyle: "equal-power",
    searchPage: 0,
    playlists: [],

    // Action: Play a song
    playSong: (song, queue = null, initialProgress = 0) => {
      if (!song) return;

      setState((state) => {
        // Add to history
        const newHistory = [song, ...state.history.filter((s) => s.id !== song.id)].slice(0, 50);
        const nextPlayCounts = song.local
          ? state.playCounts
          : { ...state.playCounts, [song.id]: (state.playCounts[song.id] || 0) + 1 };
        const nextRecentPlayIds = song.local
          ? state.recentPlayIds
          : [song.id, ...state.recentPlayIds].slice(0, 50);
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
          currentSong: song,
          activeAudioQuality: song.audioQuality || null,
          queue: queue || state.queue,
          isPlaying: true,
          progress: Math.max(0, Math.min(1, Number(initialProgress) || 0)),
          history: newHistory,
          playCounts: nextPlayCounts,
          recentPlayIds: nextRecentPlayIds,
          tasteProfile,
        };
      });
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
      if (!isRemixMode) languageRemixRequestId += 1;
      setState({ isRemixMode: Boolean(isRemixMode) });
    },

    setRemixOverlap: (remixOverlap) => {
      const overlap = Number(remixOverlap);
      if ([6, 10, 14].includes(overlap)) setState({ remixOverlap: overlap });
    },

    setCrossfadeStyle: (crossfadeStyle) => {
      if (["equal-power", "beat-drop"].includes(crossfadeStyle)) setState({ crossfadeStyle });
    },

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
          const tracks = await searchSongs(station.query, nextPage);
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

      if (!currentSong || queue.length === 0) return;

      if (isRepeat) {
        // Repeat current song
        setState({ progress: 0, isPlaying: true });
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
          setState({ isPlaying: false, progress: 0 });
        }
      } else if (autoplay) {
        // Queue ended, try autoplay
        try {
          const { getSongSuggestions } = await import("./api");
          const suggestions = await getSongSuggestions(currentSong.id);
          if (suggestions && suggestions.length > 0) {
            state.playSong(suggestions[0], suggestions);
          } else {
            setState({ isPlaying: false, progress: 0 });
          }
        } catch (error) {
          console.error("Autoplay failed:", error);
          setState({ isPlaying: false, progress: 0 });
        }
      } else {
        // End of queue
        setState({ isPlaying: false, progress: 0 });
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

    // Action: Play local audio files selected by the user
    playLocalFiles: (files) => {
      const songs = Array.from(files || [])
        .filter((file) => {
          if (typeof File === "undefined" || !(file instanceof File)) return false;
          const extension = file.name.split(".").pop()?.toLowerCase();
          return ["flac", "wav", "mp3"].includes(extension)
            || /audio\/(flac|wav|x-wav|mpeg)/i.test(file.type);
        })
        .map((file, index) => {
          const extension = file.name.split(".").pop()?.toLowerCase();
          const format = ({
            flac: "FLAC",
            wav: "WAV",
            mp3: "MP3",
          })[extension] || (/flac/i.test(file.type) ? "FLAC" : /wav/i.test(file.type) ? "WAV" : "MP3");
          const title = file.name.replace(/\.[^.]+$/, "") || file.name;

          return {
            id: `local-${Date.now()}-${index}-${file.name}`,
            local: true,
            title,
            artist: "Local audio",
            album: "Local files",
            duration: 0,
            image: "https://via.placeholder.com/150",
            url: URL.createObjectURL(file),
            audioQuality: {
              bitrate: 0,
              format,
              lossless: format === "FLAC" || format === "WAV",
            },
            language: "local",
          };
        });

      if (songs.length > 0) getState().playSong(songs[0], songs);
    },

    // Action: Play previous song
    playPrevious: () => {
      const state = getState();
      const { queue, currentSong, progress } = state;

      if (!currentSong || queue.length === 0) return;

      // If more than 3 seconds elapsed, reset to beginning
      if (progress * currentSong.duration > 3) {
        setState({ progress: 0 });
        return;
      }

      // Go to previous song
      const currentIndex = queue.findIndex((s) => s.id === currentSong.id);
      const previousIndex = currentIndex - 1;

      if (previousIndex >= 0) {
        state.playSong(queue[previousIndex], queue);
      } else {
        setState({ progress: 0 });
      }
    },

    // Action: Toggle play/pause
    togglePlayPause: () => {
      const state = getState();
      if (state.currentSong) {
        setState({ isPlaying: !state.isPlaying });
      }
    },

    // Action: Stop playback without toggling its current state
    pausePlayback: () => setState({ isPlaying: false }),

    // Action: Set volume
    setVolume: (volume) => setState({ volume }),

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
      setState((state) => {
        const isFavorite = state.favoriteSongs.some((s) => s.id === song.id);
        const newFavorites = isFavorite
          ? state.favoriteSongs.filter((s) => s.id !== song.id)
          : [...state.favoriteSongs, song];

        localStorage.setItem("nishu_favorites", JSON.stringify(newFavorites.filter((item) => !item.local)));
        const tasteProfile = persistTasteProfile({ ...state, favoriteSongs: newFavorites });
        return { favoriteSongs: newFavorites, tasteProfile };
      });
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

    // Action: Fetch free music (Jamendo)
    fetchFreeMusic: async () => {
      try {
        const { getFreeMusic } = await import("./api");
        const songs = await getFreeMusic();
        setState({ freeMusicSongs: songs });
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
        isTrendingLoading: activeNav === "home" || activeNav === "trending",
        isNewReleasesLoading: activeNav === "new-releases",
      }));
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
          const { getTrending } = await import("./api");
          songs = await getTrending(language);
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
        const moreSongs = await searchSongs(query, nextPage);
        if (moreSongs.length > 0) {
          setState({
            queue: [...state.queue, ...moreSongs],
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
    playLocalFiles: s.playLocalFiles,
    removeFromQueue: s.removeFromQueue,
    reorderQueue: s.reorderQueue,
    playNext: s.playNext,
    skipTrack: s.skipTrack,
    playPrevious: s.playPrevious,
    togglePlayPause: s.togglePlayPause,
    pausePlayback: s.pausePlayback,
    setVolume: s.setVolume,
    setPlaybackRate: s.setPlaybackRate,
    setProgress: s.setProgress,
    seekTo: s.seekTo,
    toggleShuffle: s.toggleShuffle,
    toggleRepeat: s.toggleRepeat,
    toggleAutoplay: s.toggleAutoplay,
    toggleFavorite: s.toggleFavorite,
    fetchTrending: s.fetchTrending,
    fetchNewReleases: s.fetchNewReleases,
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
    setTastePreferences: s.setTastePreferences,
    loadMoreSearchResults: s.loadMoreSearchResults,
    resetSearchPage: s.resetSearchPage,
  }));

  return { ...state, ...actions };
};
