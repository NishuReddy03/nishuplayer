import React from "react";
import Sidebar from "./components/Sidebar.jsx";
import Topbar from "./components/Topbar.jsx";
import SearchArea from "./components/SearchArea.jsx";
import PlayerBar from "./components/PlayerBar.jsx";
import OfflinePinButton from "./components/OfflinePinButton.jsx";
import {
  AlbumDetailModal,
  AlbumShelf,
  CatalogPoolBadge,
  CoverImage,
  EraFilterBar,
  InfiniteTrackSentinel,
  MusicianDetailModal,
  MusicianShelf,
} from "./components/BrowseViews.jsx";
import { useMusicStoreWithActions } from "./store";
import { useAudio } from "./hooks/useAudio.js";
import {
  getArtistsByLanguage,
  getBestOfYear,
  getFeedDateKey,
  getLanguageRadioStations,
  searchSongs,
  getTopCharts,
} from "./api.js";
import { getTimeOfDayMood } from "./taste.js";
import {
  cacheTrackForOffline,
  getOfflineTracks,
  subscribeOfflineCache,
} from "./utils/offlineCache.js";

const App = () => {
  // Theme state
  const [theme, setTheme] = React.useState(() => {
    const savedTheme = localStorage.getItem("nishu_theme");
    return savedTheme === "light" || savedTheme === "dark" ? savedTheme : "dark";
  });

  // Navigation state - handle URL parameters for PWA shortcuts
  const [activeNav, setActiveNav] = React.useState(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const section = urlParams.get('section');
    return section || "home";
  });

  // Mobile audio message state
  const [showMobileAudioMessage, setShowMobileAudioMessage] = React.useState(false);

  // Search state
  const [searchQuery, setSearchQuery] = React.useState("");
  const [activeFilter, setActiveFilter] = React.useState("All");
  const [isTastePickerOpen, setIsTastePickerOpen] = React.useState(false);
  const [selectedAlbum, setSelectedAlbum] = React.useState(null);
  const [selectedMusician, setSelectedMusician] = React.useState(null);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = React.useState(false);
  const [ambientRgb, setAmbientRgb] = React.useState("29, 185, 84");
  const [feedRefreshKey, setFeedRefreshKey] = React.useState(0);
  const [languageArtists, setLanguageArtists] = React.useState([]);
  const [languageCharts, setLanguageCharts] = React.useState([]);
  const [radioStations, setRadioStations] = React.useState([]);
  const [radioError, setRadioError] = React.useState("");
  const [bestOfYear, setBestOfYear] = React.useState([]);
  const [isCatalogLoading, setIsCatalogLoading] = React.useState(true);
  const [isStartingRemix, setIsStartingRemix] = React.useState(false);
  const [remixError, setRemixError] = React.useState("");
  const [librarySection, setLibrarySection] = React.useState("liked");
  const [offlineSongs, setOfflineSongs] = React.useState([]);
  const feedDateRef = React.useRef(localStorage.getItem("nishu_feed_date"));
  const hiddenAtRef = React.useRef(null);
  const failedTrackIdsRef = React.useRef(new Set());
  const autoCachedTrackIdsRef = React.useRef(new Set());

  const refreshHomeFeed = React.useCallback(() => {
    const dateKey = getFeedDateKey();
    localStorage.setItem("nishu_feed_date", dateKey);
    feedDateRef.current = dateKey;
    setFeedRefreshKey((key) => key + 1);
  }, []);

  // Handle PWA installation prompt
  const [deferredPrompt, setDeferredPrompt] = React.useState(null);
  const [showInstallPrompt, setShowInstallPrompt] = React.useState(false);

  // Handle search query changes
  const handleSearchChange = (newQuery) => {
    setSearchQuery(newQuery);
    if (newQuery.trim() && activeNav !== "search") {
      setActiveNav("search");
    } else if (!newQuery.trim() && activeNav === "search") {
      setActiveNav("home");
    }
  };

  // Player state
  const {
    currentSong,
    isPlaying,
    volume,
    playbackRate,
    progress,
    favoriteSongs,
    history,
    trendingSongs,
    newReleases,
    latestReleases,
    latestHasMore,
    isLatestLoadingMore,
    chartsSongs,
    chartsHasMore,
    isChartsLoading,
    isChartsLoadingMore,
    exploreTracks,
    exploreEra,
    exploreHasMore,
    isExploreLoading,
    isExploreLoadingMore,
    catalogPoolCount,
    isPoolHydrating,
    featuredAlbums,
    featuredMusicians,
    isTrendingLoading,
    isNewReleasesLoading,
    isLatestReleasesLoading,
    isAlbumsLoading,
    isMusiciansLoading,
    madeForYouSongs,
    becauseYouListenedSongs,
    isMadeForYouLoading,
    isBecauseYouListenedLoading,
    tastePreferences,
    tasteProfile,
    languageRefreshKey,
    freeMusicSongs,
    activeLanguage,
    playNext,
    playPrevious,
    togglePlayPause,
    pausePlayback,
    skipFailedTrack,
    setProgress,
    setVolume,
    playSong,
    fetchTrending,
    fetchNewReleases,
    fetchLatestReleases,
    loadMoreLatestReleases,
    fetchExploreTracks,
    loadMoreExploreTracks,
    setExploreEra,
    fetchTopCharts,
    loadMoreTopCharts,
    startBackgroundPoolHydration,
    fetchFeaturedAlbums,
    fetchFeaturedMusicians,
    fetchPersonalizedFeeds,
    fetchFreeMusic,
    setLanguage,
    startRadioStation,
    startLanguageRemix,
    setTastePreferences,
  } = useMusicStoreWithActions();

  // Audio functionality
  const {
    audioRef,
    setAudioSource,
    play,
    pause,
    setVolume: setAudioVolume,
    seek,
    isMobile,
    isMobileAudioBlocked,
    userInteracted,
    analyserNode,
    crossfadeProgress,
    eqPreset,
    eqPresets,
    eqGains,
    eqLabels,
    setEqBand,
    setEqPreset,
  } = useAudio();

  React.useEffect(() => {
    const root = document.documentElement;
    const fallback = "29, 185, 84";
    const image = new Image();
    let active = true;
    let animationFrame = 0;
    const applyColor = (rgb) => {
      if (!active) return;
      const start = getComputedStyle(root).getPropertyValue("--ambient-rgb").split(",").map(Number);
      const end = rgb.split(",").map(Number);
      const startedAt = performance.now();
      const animate = (now) => {
        if (!active) return;
        const progress = Math.min(1, (now - startedAt) / 650);
        const eased = 1 - ((1 - progress) ** 3);
        const color = start.map((channel, index) => Math.round(channel + ((end[index] || 0) - channel) * eased));
        root.style.setProperty("--ambient-rgb", color.join(", "));
        if (progress < 1) animationFrame = requestAnimationFrame(animate);
        else setAmbientRgb(rgb);
      };
      animationFrame = requestAnimationFrame(animate);
    };
    image.crossOrigin = "anonymous";
    image.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = 24;
      canvas.height = 24;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) {
        applyColor(fallback);
        return;
      }
      try {
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
        let bestColor = null;
        let bestScore = -1;
        for (let index = 0; index < pixels.length; index += 4) {
          const [red, green, blue, alpha] = pixels.slice(index, index + 4);
          if (alpha < 180) continue;
          const high = Math.max(red, green, blue);
          const low = Math.min(red, green, blue);
          const saturation = high ? (high - low) / high : 0;
          const brightness = (red + green + blue) / 3;
          if (brightness < 45 || brightness > 235) continue;
          const score = saturation * (1 - Math.abs(brightness - 145) / 220);
          if (score > bestScore) {
            bestScore = score;
            bestColor = `${red}, ${green}, ${blue}`;
          }
        }
        applyColor(bestColor || fallback);
      } catch {
        applyColor(fallback);
      }
    };
    image.onerror = () => applyColor(fallback);
    if (currentSong?.image) image.src = currentSong.image;
    else applyColor(fallback);
    return () => {
      active = false;
      cancelAnimationFrame(animationFrame);
    };
  }, [currentSong?.image]);

  // Apply theme
  React.useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("nishu_theme", theme);
  }, [theme]);

  // Handle PWA install prompt
  React.useEffect(() => {
    const handleBeforeInstallPrompt = (e) => {
      e.preventDefault();
      setDeferredPrompt(e);
      // Show install prompt after user has interacted with the app
      setTimeout(() => setShowInstallPrompt(true), 30000); // Show after 30 seconds
    };

    const handleAppInstalled = () => {
      setDeferredPrompt(null);
      setShowInstallPrompt(false);
      console.log('PWA was installed');
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, []);

  React.useEffect(() => {
    const today = getFeedDateKey();
    if (feedDateRef.current !== today) {
      localStorage.setItem("nishu_feed_date", today);
      feedDateRef.current = today;
    }

    const checkDate = () => {
      if (getFeedDateKey() !== feedDateRef.current) refreshHomeFeed();
    };
    const handleVisibilityChange = () => {
      if (document.hidden) {
        hiddenAtRef.current = Date.now();
        return;
      }

      const awayFor = hiddenAtRef.current === null ? 0 : Date.now() - hiddenAtRef.current;
      hiddenAtRef.current = null;
      if (awayFor > 30 * 60 * 1000 || getFeedDateKey() !== feedDateRef.current) {
        refreshHomeFeed();
      }
    };

    const timer = window.setInterval(checkDate, 60 * 1000);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [refreshHomeFeed]);

  React.useEffect(() => {
    let active = true;
    const refreshOfflineTracks = () => {
      getOfflineTracks().then((songs) => {
        if (active) setOfflineSongs(songs);
      }).catch((error) => console.warn("Could not load offline library:", error));
    };
    refreshOfflineTracks();
    const unsubscribe = subscribeOfflineCache(refreshOfflineTracks);
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  // Handle install button click
  const handleInstallClick = async () => {
    if (!deferredPrompt) return;

    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;

    if (outcome === 'accepted') {
      console.log('User accepted the install prompt');
    } else {
      console.log('User dismissed the install prompt');
    }

    setDeferredPrompt(null);
    setShowInstallPrompt(false);
  };

  const handleFilterChange = (filter) => {
    setActiveFilter(filter);
    const language = {
      All: "all",
      English: "english",
      Hindi: "hindi",
      Telugu: "telugu",
      Tamil: "tamil",
      Punjabi: "punjabi",
    }[filter];

    setLanguage(language || "all", activeNav);
  };

  const handleStartLanguageRemix = async (language) => {
    const selectedLanguage = String(language || activeLanguage || "all").toLowerCase();
    const filterLabels = {
      all: "All",
      english: "English",
      hindi: "Hindi",
      telugu: "Telugu",
      tamil: "Tamil",
      punjabi: "Punjabi",
      electronic: "Electronic",
      "hip-hop": "Hip-Hop",
    };
    setActiveFilter(filterLabels[selectedLanguage] || "All");
    setSearchQuery("");
    setActiveNav("home");
    setRemixError("");
    setIsStartingRemix(true);
    try {
      const queryLanguage = selectedLanguage === "all" ? "global" : selectedLanguage;
      let tracks = [];
      try {
        const searchResult = await searchSongs(`${queryLanguage} high energy remix dance`, 0);
        tracks = Array.isArray(searchResult) ? searchResult : (searchResult?.tracks || []);
      } catch (error) {
        console.warn("Remix search failed; falling back to charts:", error);
      }
      if (!tracks.length) tracks = await getTopCharts(selectedLanguage);
      if (!tracks.length) {
        setRemixError("No remix tracks are available for this language yet.");
        return;
      }
      await startLanguageRemix(selectedLanguage, tracks);
    } catch (error) {
      console.error("Could not start language remix:", error);
      setRemixError("The remix station could not start. Please try again.");
    } finally {
      setIsStartingRemix(false);
    }
  };

  // Non-blocking startup background catalog hydration (populates 400+ Latest + Classic tracks)
  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      void startBackgroundPoolHydration(activeLanguage);
    }, 50);
    return () => window.clearTimeout(timer);
  }, [activeLanguage, startBackgroundPoolHydration]);

  // Fetch collection when activeNav changes
  React.useEffect(() => {
    if (activeNav === "home") {
      fetchTrending(activeLanguage);
      fetchNewReleases(activeLanguage);
      fetchLatestReleases(activeFilter);
      fetchFeaturedAlbums(activeFilter);
      fetchFeaturedMusicians(activeFilter);
    } else if (activeNav === "explore" || activeNav === "free-music") {
      fetchExploreTracks({ language: activeLanguage, era: exploreEra, page: 0, append: false });
    } else if (activeNav === "new-releases" || activeNav === "latest") {
      fetchLatestReleases(activeFilter);
      fetchNewReleases(activeLanguage);
    } else if (activeNav === "albums") {
      fetchFeaturedAlbums(activeFilter);
    } else if (activeNav === "musicians") {
      fetchFeaturedMusicians(activeFilter);
    } else if (activeNav === "trending" || activeNav === "top-charts") {
      fetchTrending(activeLanguage);
      if (activeNav === "top-charts") {
        fetchTopCharts(activeLanguage, { page: 0, append: false });
      }
    }
  }, [activeNav, activeLanguage, activeFilter, languageRefreshKey, feedRefreshKey, fetchTrending, fetchNewReleases, fetchLatestReleases, fetchExploreTracks, fetchTopCharts, fetchFeaturedAlbums, fetchFeaturedMusicians]);

  React.useEffect(() => {
    if (activeNav === "home") fetchPersonalizedFeeds();
  }, [activeNav, tasteProfile, feedRefreshKey, fetchPersonalizedFeeds]);

  React.useEffect(() => {
    let active = true;
    setIsCatalogLoading(true);
    Promise.all([
      getArtistsByLanguage(activeLanguage),
      getTopCharts(activeLanguage),
      getLanguageRadioStations(activeLanguage),
      getBestOfYear(2026, activeLanguage),
    ]).then(([artists, charts, stations, yearTracks]) => {
      if (!active) return;
      setLanguageArtists(Array.isArray(artists) ? artists : []);
      setLanguageCharts(Array.isArray(charts) ? charts : []);
      setRadioStations(Array.isArray(stations) ? stations : []);
      setBestOfYear(Array.isArray(yearTracks) ? yearTracks : []);
    }).catch((error) => {
      if (!active) return;
      console.error("Could not load language catalog:", error);
      setLanguageArtists([]);
      setLanguageCharts([]);
      setRadioStations([]);
      setBestOfYear([]);
    }).finally(() => {
      if (active) setIsCatalogLoading(false);
    });
    return () => {
      active = false;
    };
  }, [activeLanguage, languageRefreshKey, feedRefreshKey]);

  // Sync mobile audio blocked state
  React.useEffect(() => {
    if (isMobile && isMobileAudioBlocked) {
      setShowMobileAudioMessage(true);
    }
  }, [isMobile, isMobileAudioBlocked]);

  // Set audio source when current song changes
  React.useEffect(() => {
    if (currentSong?.url) {
      console.log("Setting audio source for:", currentSong.title);
      setAudioSource(currentSong);
    } else if (currentSong && !currentSong.url) {
      console.warn("Current song has no URL, skipping...");
      skipFailedTrack();
    }
  }, [currentSong, setAudioSource, skipFailedTrack]);

  // Handle play/pause state changes
  React.useEffect(() => {
    const handlePlayPause = async () => {
      if (isPlaying && currentSong?.url) {
        console.log("Attempting to play:", currentSong.title);
        const playSuccess = await play();
        if (playSuccess === false && isMobile) {
          // On mobile, if play fails, keep the UI showing as playing but show blocked message
          console.warn("Mobile audio blocked, keeping UI in playing state");
        }
      } else if (!isPlaying) {
        pause();
      }
    };

    handlePlayPause();
  }, [isPlaying, currentSong, play, pause, isMobile]);

  // Handle volume changes
  React.useEffect(() => {
    setAudioVolume(volume);
  }, [volume, setAudioVolume]);

  React.useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = playbackRate;
  }, [audioRef, playbackRate, currentSong]);

  React.useEffect(() => {
    if (!isPlaying || !currentSong || currentSong.local || !currentSong.duration) return;
    if (progress * currentSong.duration < 15 || autoCachedTrackIdsRef.current.has(currentSong.id)) return;
    autoCachedTrackIdsRef.current.add(currentSong.id);
    cacheTrackForOffline(currentSong).catch((error) => {
      console.warn("Could not auto-cache listened track:", error);
    });
  }, [currentSong, isPlaying, progress]);

  React.useEffect(() => {
    const mediaSession = navigator.mediaSession;
    if (!mediaSession) return undefined;
    if (!currentSong) {
      mediaSession.metadata = null;
      mediaSession.playbackState = "none";
      return undefined;
    }

    if (typeof MediaMetadata !== "undefined") {
      mediaSession.metadata = new MediaMetadata({
        title: currentSong.title || "Unknown track",
        artist: currentSong.artist || "Unknown artist",
        album: currentSong.album || "NishuPlayer",
        artwork: currentSong.image
          ? [{ src: currentSong.image, sizes: "500x500", type: "image/jpeg" }]
          : [],
      });
    }
    mediaSession.playbackState = isPlaying ? "playing" : "paused";
    const handlers = {
      play: () => togglePlayPause(),
      pause: () => pausePlayback(),
      previoustrack: () => playPrevious(),
      nexttrack: () => playNext(),
      seekto: (details) => {
        if (!audioRef.current || !Number.isFinite(details.seekTime) || !audioRef.current.duration) return;
        const nextProgress = details.seekTime / audioRef.current.duration;
        audioRef.current.currentTime = details.seekTime;
        setProgress(Math.max(0, Math.min(1, nextProgress)));
      },
    };
    Object.entries(handlers).forEach(([action, handler]) => {
      try {
        mediaSession.setActionHandler(action, handler);
      } catch (error) {
        console.warn(`Media Session action is unsupported (${action}):`, error);
      }
    });
    return () => {
      Object.keys(handlers).forEach((action) => {
        try {
          mediaSession.setActionHandler(action, null);
        } catch (error) {
          console.warn(`Could not clear Media Session action (${action}):`, error);
        }
      });
    };
  }, [audioRef, currentSong, isPlaying, playNext, playPrevious, pausePlayback, setProgress, togglePlayPause]);

  // Handle progress updates from audio element
  const handleAudioProgress = React.useCallback(() => {
    if (audioRef.current && audioRef.current.duration && !isNaN(audioRef.current.duration) && audioRef.current.duration > 0) {
      const currentTime = audioRef.current.currentTime;
      const duration = audioRef.current.duration;
      const newProgress = currentTime / duration;
      if (!isNaN(newProgress)) {
        setProgress(Math.min(1, Math.max(0, newProgress)));
      }
    }
  }, [setProgress, audioRef]);

  // Listen to audio progress and events
  React.useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    audio.addEventListener("timeupdate", handleAudioProgress);
    audio.addEventListener("ended", playNext);
    const handleAudioError = () => {
      const error = audio.error;
      console.warn("Playback failed for current track, skipping...", error?.message);
      if (audio.dataset.nativeFallback === "true") return;
      skipFailedTrack();
    };
    let watchdog;
    const handleCanPlay = () => {
      window.clearTimeout(watchdog);
      if (currentSong?.id) failedTrackIdsRef.current.delete(currentSong.id);
      delete audio.dataset.nativeFallback;
    };
    audio.addEventListener("canplay", handleCanPlay);
    audio.addEventListener("error", handleAudioError);
    if (currentSong?.id && currentSong.url) {
      watchdog = window.setTimeout(() => {
        if (failedTrackIdsRef.current.has(currentSong.id)) return;
        failedTrackIdsRef.current.add(currentSong.id);
        console.warn(`Track did not become playable within 6 seconds: ${currentSong.title}`);
        skipFailedTrack();
      }, 6000);
    }

    return () => {
      window.clearTimeout(watchdog);
      audio.removeEventListener("timeupdate", handleAudioProgress);
      audio.removeEventListener("ended", playNext);
      audio.removeEventListener("error", handleAudioError);
      audio.removeEventListener("canplay", handleCanPlay);
    };
  }, [audioRef, handleAudioProgress, playNext, skipFailedTrack, currentSong]);

  // Handle seeking - only when initiated by user manually in the UI
  // The store's setProgress action should potentially distinguish between 
  // 'auto' updates from the audio element vs 'manual' seeking.
  // For now, we'll watch for progress changes and compare with current audio time.
  React.useEffect(() => {
    if (audioRef.current && currentSong && !isNaN(audioRef.current.duration)) {
      const audioTime = audioRef.current.currentTime;
      const targetTime = progress * audioRef.current.duration;

      // If the difference is significant (more than 2 seconds), it's likely a manual seek
      if (Math.abs(audioTime - targetTime) > 2) {
        console.log("Significant drift detected, seeking to:", targetTime);
        seek(progress);
      }
    }
  }, [progress, seek, currentSong, audioRef]);

  const toggleTheme = () => {
    setTheme((prevTheme) => (prevTheme === "light" ? "dark" : "light"));
  };

  const handleSearchSelection = (query) => {
    setSearchQuery(query);
    setActiveNav("search");
  };

  const playAll = (songs) => {
    if (songs.length) playSong(songs[0], songs);
  };

  const handlePlayRadioStation = async (station) => {
    setRadioError("");
    try {
      const songs = station.songs?.length
        ? station.songs
        : await searchSongs(station.query || station.name || station.title, 0).then((res) => (
          Array.isArray(res) ? res : (res?.tracks || [])
        ));
      if (songs.length) {
        startRadioStation(station, songs);
      } else {
        setRadioError(`No tracks are available for ${station.name || station.title}.`);
      }
    } catch (error) {
      console.error("Could not start radio station:", error);
      setRadioError("This station could not start. Please try again.");
    }
  };

  const openAlbum = (album) => {
    setSelectedMusician(null);
    setSelectedAlbum(album);
  };

  const openMusician = (musician) => {
    setSelectedAlbum(null);
    setSelectedMusician(musician);
  };

  const playAlbumTracks = (tracks, selectedTrack) => {
    if (!tracks?.length) return;
    playSong(selectedTrack || tracks[0], tracks);
    setSelectedAlbum(null);
  };

  const renderHomeFeed = () => {
    const spotlightTracks = latestReleases.length
      ? latestReleases
      : newReleases.length ? newReleases : trendingSongs;
    const featuredSong = spotlightTracks[0];
    const isSpotlightLoading = !spotlightTracks.length
      && (isLatestReleasesLoading || isNewReleasesLoading || isTrendingLoading);
    const mood = getTimeOfDayMood();
    const seedLabel = tasteProfile.seedTrack?.artist || tasteProfile.seedTrack?.title;
    const languageLabel = activeLanguage === "all" ? "Global" : activeLanguage[0].toUpperCase() + activeLanguage.slice(1);
    const hour = new Date().getHours();
    const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
    const quickPicks = [...new Map([...latestReleases, ...trendingSongs].map((song) => [song.id, song])).values()].slice(0, 6);

    return (
      <div className="home-feed">
        <header className="home-feed-header">
          <div>
            <p className="eyebrow">{greeting} · DAILY DISCOVERY</p>
            <h1>Made for your moment</h1>
            <p>Fresh picks for {mood.toLowerCase()}.</p>
          </div>
          <div className="home-feed-actions">
            <button
              type="button"
              className="remix-hero-button"
              onClick={() => handleStartLanguageRemix(activeLanguage)}
              disabled={isStartingRemix}
            >
              {isStartingRemix ? "Starting remix..." : `▶ Non-Stop ${languageLabel} Remix`}
            </button>
            <button type="button" className="refresh-feed-button" onClick={refreshHomeFeed}>
              <span aria-hidden="true">↻</span>
              Refresh Feed
            </button>
            <button
              type="button"
              className="personalize-taste-button"
              onClick={() => setIsTastePickerOpen((open) => !open)}
              aria-expanded={isTastePickerOpen}
            >
              Personalize Taste
            </button>
          </div>
          {remixError && <p className="remix-error" role="alert">{remixError}</p>}
        </header>
        {isTastePickerOpen && (
          <TastePreferencePicker
            preferences={tastePreferences}
            onSave={(preferences) => {
              setTastePreferences(preferences);
              setIsTastePickerOpen(false);
            }}
            onClose={() => setIsTastePickerOpen(false)}
          />
        )}
        <QuickPickGrid
          songs={quickPicks}
          currentSong={currentSong}
          isPlaying={isPlaying}
          loading={isLatestReleasesLoading || isTrendingLoading}
          onPlay={(song) => playSong(song, quickPicks)}
          onOpenMusician={openMusician}
        />
        <section className="shelf-section spotlight-shelf" aria-label="Featured spotlight">
          <FeaturedSpotlight
            song={featuredSong}
            loading={isSpotlightLoading}
            onPlay={(song) => playSong(song, spotlightTracks)}
            onOpenMusician={openMusician}
          />
        </section>
        <TrackCarousel
          title="Latest Releases"
          subtitle="New releases from across music providers"
          songs={latestReleases}
          loading={isLatestReleasesLoading}
          onPlay={(song) => playSong(song, latestReleases)}
          onOpenMusician={openMusician}
          onOpenAlbum={openAlbum}
          sectionId="latest-drops"
        />
        <AlbumShelf albums={featuredAlbums} loading={isAlbumsLoading} onOpenAlbum={openAlbum} onOpenMusician={openMusician} />
        <MusicianShelf musicians={featuredMusicians} loading={isMusiciansLoading} onOpenMusician={openMusician} />
        <TrackCarousel
          title={`Made For You — ${mood}`}
          subtitle="A daily mix shaped by your listening and favorite vibes"
          songs={madeForYouSongs}
          loading={isMadeForYouLoading}
          onPlay={(song) => playSong(song, madeForYouSongs)}
          onOpenMusician={openMusician}
          onOpenAlbum={openAlbum}
          sectionId="made-for-you-shelf"
          sectionClassName="personalized-shelf"
        />
        <TrackCarousel
          title={seedLabel ? `Because You Listened to ${seedLabel}` : "Because You Might Like"}
          subtitle={seedLabel ? "More sounds connected to your favorites" : "Popular open-music picks to get started"}
          songs={becauseYouListenedSongs}
          loading={isBecauseYouListenedLoading}
          onPlay={(song) => playSong(song, becauseYouListenedSongs)}
          onOpenMusician={openMusician}
          onOpenAlbum={openAlbum}
          sectionId="because-you-listened-shelf"
          sectionClassName="personalized-shelf"
        />
        <TopCharts
          songs={languageCharts}
          loading={isCatalogLoading}
          onPlay={(song) => playSong(song, languageCharts)}
          onPlayAll={() => playAll(languageCharts)}
          onOpenMusician={openMusician}
          onOpenAlbum={openAlbum}
          onViewAll={() => setActiveNav("top-charts")}
        />
        <RadioStations
          stations={radioStations}
          loading={isCatalogLoading}
          error={radioError}
          onSelect={handlePlayRadioStation}
        />
        <TrackCarousel
          title="Best of 2026"
          subtitle={`The year's standout releases${languageLabel === "Global" ? "" : ` • ${languageLabel}`}`}
          songs={bestOfYear}
          loading={isCatalogLoading}
          onPlay={(song) => playSong(song, bestOfYear)}
          onAlbum={(song) => setSelectedAlbum(song)}
          sectionId="best-of-2026"
          sectionClassName="best-of-year-shelf"
        />
        <TrackCarousel
          title="Trending Now"
          subtitle="Moving across the open-music community"
          songs={trendingSongs}
          loading={isTrendingLoading}
          onPlay={(song) => playSong(song, trendingSongs)}
          onOpenMusician={openMusician}
          onOpenAlbum={openAlbum}
          sectionId="trending-shelf"
        />
        <MoodMixes onSelect={handleSearchSelection} />
        <TopArtists artists={languageArtists} loading={isCatalogLoading} onSelect={openMusician} />
      </div>
    );
  };

  const renderMainContent = () => {
    switch (activeNav) {
      case "home":
        return renderHomeFeed();
      case "top-charts": {
        const displayCharts = chartsSongs.length ? chartsSongs : languageCharts;
        return (
          <div className="page-content">
            <TopCharts
              songs={displayCharts}
              loading={isChartsLoading && !displayCharts.length}
              onPlay={(song) => playSong(song, displayCharts)}
              onPlayAll={() => playAll(displayCharts)}
              onOpenMusician={openMusician}
              maxItems={displayCharts.length}
            />
            {displayCharts.length > 0 && (
              <InfiniteTrackSentinel
                onLoadMore={() => loadMoreTopCharts(activeLanguage)}
                hasMore={chartsHasMore}
                loading={isChartsLoadingMore}
                totalCount={displayCharts.length}
                label="Load 100 More Tracks"
              />
            )}
          </div>
        );
      }
      case "explore":
      case "free-music":
        return (
          <div className="page-content">
            <div className="page-heading page-heading-row">
              <div>
                <p className="eyebrow">DEEP MULTI-SOURCE CATALOG</p>
                <h1 className="section-title">{activeNav === "free-music" ? "Free Catalog" : "All Songs & Explore"}</h1>
              </div>
              <CatalogPoolBadge count={catalogPoolCount} isHydrating={isPoolHydrating} />
            </div>
            <EraFilterBar activeEra={exploreEra} onChange={setExploreEra} label="Filter song pool by era" />
            <SongListView
              title={`${exploreTracks.length.toLocaleString()} Playable Tracks`}
              subtitle="Combined Latest Releases + Classic & Evergreen Hits from Jamendo, Audius & Internet Archive"
              songs={exploreTracks}
              loading={isExploreLoading}
              onPlay={(song) => playSong(song, exploreTracks)}
              onOpenMusician={openMusician}
              onOpenAlbum={openAlbum}
              emptyMessage="Hydrating multi-source song pool..."
              footer={exploreTracks.length > 0 && (
                <InfiniteTrackSentinel
                  onLoadMore={loadMoreExploreTracks}
                  hasMore={exploreHasMore}
                  loading={isExploreLoadingMore}
                  totalCount={exploreTracks.length}
                  label="Load 100 More Tracks"
                />
              )}
            />
          </div>
        );
      case "musicians":
        return (
          <div className="page-content">
            <div className="page-heading">
              <p className="eyebrow">{activeLanguage.toUpperCase()} ARTISTS</p>
              <h1 className="section-title">Musicians</h1>
            </div>
            <TopArtists artists={languageArtists} loading={isCatalogLoading} onSelect={openMusician} />
          </div>
        );
      case "new-releases":
      case "latest":
        return (
          <div className="page-content">
            <div className="page-heading page-heading-row">
              <div>
                <p className="eyebrow">FRESHLY RELEASED</p>
                <h1 className="section-title">Latest Releases</h1>
              </div>
              <CatalogPoolBadge count={catalogPoolCount} isHydrating={isPoolHydrating} onClick={() => setActiveNav("explore")} />
            </div>
            <SongListView
              title={`Latest Drops (${latestReleases.length.toLocaleString()})`}
              subtitle="New sounds from Jamendo, Audius & Internet Archive — scroll to load more"
              songs={latestReleases}
              loading={isLatestReleasesLoading && !latestReleases.length}
              onPlay={(song) => playSong(song, latestReleases)}
              onOpenMusician={openMusician}
              onOpenAlbum={openAlbum}
              footer={latestReleases.length > 0 && (
                <InfiniteTrackSentinel
                  onLoadMore={() => loadMoreLatestReleases(activeFilter)}
                  hasMore={latestHasMore}
                  loading={isLatestLoadingMore}
                  totalCount={latestReleases.length}
                  label="Load 100 More Tracks"
                />
              )}
            />
          </div>
        );
      case "trending":
        return (
          <div className="page-content">
            <TrackCarousel
              title="Trending Now"
              subtitle="Popular this week"
              songs={trendingSongs}
              loading={isTrendingLoading}
              onPlay={(song) => playSong(song, trendingSongs)}
              sectionId="trending-page"
            />
          </div>
        );
      case "albums":
        return (
          <div className="page-content">
            <div className="page-heading"><p className="eyebrow">FULL RELEASES</p><h1 className="section-title">Albums</h1></div>
            <AlbumShelf albums={featuredAlbums} loading={isAlbumsLoading} onOpenAlbum={openAlbum} onOpenMusician={openMusician} title="Latest Albums" />
          </div>
        );
      case "offline":
        return (
          <SongListView
            title="Offline Ready"
            subtitle="Saved music available in your library"
            songs={offlineSongs}
            onPlay={(song) => playSong(song, offlineSongs)}
            onOpenMusician={openMusician}
            onOpenAlbum={openAlbum}
            emptyMessage="Pin a track or listen for 15 seconds to save it for offline playback."
          />
        );
      case "liked":
        return <SongListView title="Library · Liked Songs" songs={favoriteSongs} onPlay={(s) => playSong(s, favoriteSongs)} onOpenMusician={openMusician} onOpenAlbum={openAlbum} />;
      case "library": {
        const libraryContent = {
          liked: <SongListView title="Liked Songs" songs={favoriteSongs} onPlay={(s) => playSong(s, favoriteSongs)} onOpenMusician={openMusician} onOpenAlbum={openAlbum} />,
          offline: <SongListView title="Offline Ready" songs={offlineSongs} onPlay={(s) => playSong(s, offlineSongs)} onOpenMusician={openMusician} onOpenAlbum={openAlbum} emptyMessage="Pin a track or listen for 15 seconds to save it for offline playback." />,
          history: <SongListView title="Recently Played" songs={history} onPlay={(s) => playSong(s, history)} onOpenMusician={openMusician} onOpenAlbum={openAlbum} />,
        };
        return (
          <div className="page-content library-view">
            <div className="page-heading page-heading-row">
              <div>
                <p className="eyebrow">YOUR COLLECTION</p>
                <h1 className="section-title">Library</h1>
              </div>
              <CatalogPoolBadge count={catalogPoolCount} isHydrating={isPoolHydrating} onClick={() => setActiveNav("explore")} />
            </div>
            <div className="library-tabs" role="tablist" aria-label="Library sections">
              {[["liked", "Liked"], ["offline", "Offline Ready"], ["history", "History"]].map(([id, label]) => (
                <button
                  type="button"
                  role="tab"
                  id={`library-tab-${id}`}
                  aria-controls="library-panel"
                  aria-selected={librarySection === id}
                  className={`library-tab ${librarySection === id ? "active" : ""}`}
                  key={id}
                  onClick={() => setLibrarySection(id)}
                >
                  {label}
                  {id === "offline" && <span>{offlineSongs.length}</span>}
                </button>
              ))}
            </div>
            <div id="library-panel" role="tabpanel" aria-labelledby={`library-tab-${librarySection}`}>
              {libraryContent[librarySection]}
            </div>
          </div>
        );
      }
      case "history":
        return <SongListView title="History" songs={history} onPlay={(s) => playSong(s, history)} onOpenMusician={openMusician} onOpenAlbum={openAlbum} />;
      case "search":
        return <SearchArea searchQuery={searchQuery} onOpenAlbum={openAlbum} onOpenMusician={openMusician} />;
      default:
        return renderHomeFeed();
    }
  };

  return (
    <div className="app-container">
      <div className={`sidebar-area ${isSidebarCollapsed ? "collapsed" : ""}`}>
        <Sidebar
          activeNav={activeNav}
          setActiveNav={setActiveNav}
          collapsed={isSidebarCollapsed}
          onToggleCollapse={() => setIsSidebarCollapsed((collapsed) => !collapsed)}
        />
      </div>

      <div className="topbar-area">
        <Topbar
          theme={theme}
          toggleTheme={toggleTheme}
          searchQuery={searchQuery}
          setSearchQuery={handleSearchChange}
          activeFilter={activeFilter}
          onFilterChange={handleFilterChange}
          onRemix={handleStartLanguageRemix}
          catalogPoolCount={catalogPoolCount}
          isPoolHydrating={isPoolHydrating}
          onOpenExplore={() => setActiveNav("explore")}
        />
      </div>

      <main className="main-area">
        <nav className="mobile-route-nav" aria-label="App sections">
          {[
            ["home", "Home"],
            ["explore", "All Songs"],
            ["latest", "Latest"],
            ["top-charts", "Charts"],
            ["musicians", "Musicians"],
            ["library", "Library"],
          ].map(([nav, label]) => (
            <button
              type="button"
              key={nav}
              className={activeNav === nav ? "active" : ""}
              aria-current={activeNav === nav ? "page" : undefined}
              onClick={() => setActiveNav(nav)}
            >
              {label}
            </button>
          ))}
        </nav>
        {renderMainContent()}
      </main>
      {selectedAlbum && (
        <AlbumDetailModal
          album={selectedAlbum}
          onClose={() => setSelectedAlbum(null)}
          onOpenMusician={openMusician}
          onPlay={playAlbumTracks}
          currentSongId={currentSong?.id}
        />
      )}
      {selectedMusician && (
        <MusicianDetailModal
          musician={selectedMusician}
          onClose={() => setSelectedMusician(null)}
          onOpenAlbum={openAlbum}
          onPlay={playAlbumTracks}
        />
      )}

      {/* Mobile Audio Blocked Message */}
      {isMobile && showMobileAudioMessage && (
        <div className="mobile-audio-message">
          <div className="mobile-audio-content">
            <button
              className="mobile-audio-close"
              onClick={() => setShowMobileAudioMessage(false)}
              aria-label="Close"
            >
              ×
            </button>
            <div className="mobile-audio-icon">🔊</div>
            <h3>Enable Audio Playback</h3>
            <p>Mobile browsers require user interaction to play audio. Tap anywhere on the screen to enable sound.</p>
            <button
              className="mobile-audio-btn"
              onClick={() => {
                // Try to play again
                if (currentSong?.url) {
                  play();
                }
                setShowMobileAudioMessage(false);
              }}
            >
              Enable Audio
            </button>
          </div>
        </div>
      )}

      {/* PWA Install Prompt */}
      {showInstallPrompt && (
        <div className="mobile-audio-message">
          <div className="mobile-audio-content">
            <button
              className="mobile-audio-close"
              onClick={() => setShowInstallPrompt(false)}
              aria-label="Close"
            >
              ×
            </button>
            <div className="mobile-audio-icon">📱</div>
            <h3>Install NishuPlayer</h3>
            <p>Install our app for a better music experience with offline support!</p>
            <div style={{ display: 'flex', gap: '10px', marginTop: '15px' }}>
              <button
                className="mobile-audio-btn"
                onClick={handleInstallClick}
              >
                Install App
              </button>
              <button
                className="mobile-audio-btn secondary"
                onClick={() => setShowInstallPrompt(false)}
              >
                Later
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="player-area">
        <PlayerBar
          activeNav={activeNav}
          onNavigate={setActiveNav}
          analyserNode={analyserNode}
          crossfadeProgress={crossfadeProgress}
          eqPreset={eqPreset}
          eqPresets={eqPresets}
          eqGains={eqGains}
          eqLabels={eqLabels}
          setEqBand={setEqBand}
          setEqPreset={setEqPreset}
          onOpenMusician={openMusician}
          onOpenAlbum={openAlbum}
          ambientRgb={ambientRgb}
        />
      </div>
    </div>
  );
};

const FeaturedSpotlight = ({ song, loading, onPlay, onOpenMusician }) => {
  if (loading) {
    return <div className="spotlight-card spotlight-loading" role="status">Finding your newest tracks...</div>;
  }
  if (!song) {
    return <div className="spotlight-card spotlight-loading">Fresh music is on the way</div>;
  }

  return (
    <article className="spotlight-card">
      <CoverImage className="spotlight-backdrop" src={song.image} alt="" aria-hidden="true" />
      <div className="spotlight-shade" />
      <div className="spotlight-content">
        <div className="spotlight-badges">
          <span className="spotlight-badge new-badge">NEW RELEASE</span>
          <span className="spotlight-badge quality-badge">
            {song.audioQuality?.lossless
              ? "LOSSLESS"
              : song.audioQuality?.bitrate >= 320 ? "320kbps HQ" : "OPEN AUDIO"}
          </span>
        </div>
        <p className="eyebrow">FEATURED SPOTLIGHT</p>
        <h1>{song.title}</h1>
        <button type="button" className="spotlight-artist" onClick={() => onOpenMusician({ id: song.artistId, name: song.artist, source: song.source })}>{song.artist}</button>
        <button type="button" className="spotlight-play" onClick={() => onPlay(song)}>
          <span aria-hidden="true">▶</span>
          Play latest
        </button>
      </div>
      <CoverImage className="spotlight-cover" src={song.image} alt="" />
    </article>
  );
};

const TASTE_LANGUAGE_OPTIONS = ["English", "Hindi", "Telugu", "Punjabi", "Tamil"];
const TASTE_VIBE_OPTIONS = ["Electronic", "Hip-Hop", "Chill", "Instrumental", "Workout", "Focus"];

const QuickPickGrid = ({ songs, currentSong, isPlaying, onPlay, onOpenMusician, loading }) => (
  <section className="quick-picks-section" aria-label="Quick picks" aria-busy={loading && !songs.length}>
    <div className="shelf-heading">
      <div><h2>Quick picks</h2><p>One tap to your next favorite</p></div>
    </div>
    {loading && !songs.length ? (
      <div className="quick-pick-grid" aria-label="Loading quick picks">
        {Array.from({ length: 6 }, (_, index) => <div className="quick-pick-skeleton skeleton" key={index} />)}
      </div>
    ) : songs.length ? (
      <div className="quick-pick-grid">
        {songs.map((song) => {
          const isCurrent = currentSong?.id === song.id && isPlaying;
          return (
            <article className={`quick-pick-card ${isCurrent ? "playing" : ""}`} key={song.id}>
              <button type="button" className="quick-pick-play" onClick={() => onPlay(song)} aria-label={`Play ${song.title}`}>
                <CoverImage src={song.image} alt="" loading="lazy" />
                <span aria-hidden="true">{isCurrent ? "Ⅱ" : "▶"}</span>
              </button>
              <div className="quick-pick-copy">
                <button type="button" className="quick-pick-title" onClick={() => onPlay(song)}>{song.title}</button>
                <button type="button" className="quick-pick-artist" onClick={() => onOpenMusician({ id: song.artistId, name: song.artist, source: song.source })}>{song.artist}</button>
              </div>
              <OfflinePinButton song={song} compact />
              {isCurrent && <span className="quick-pick-equalizer" aria-label="Now playing"><i /><i /><i /></span>}
            </article>
          );
        })}
      </div>
    ) : <div className="shelf-status">Quick picks will appear as music loads.</div>}
  </section>
);

const TastePreferencePicker = ({ preferences, onSave, onClose }) => {
  const [draft, setDraft] = React.useState(preferences);
  const languageKey = preferences.languages.join("|");
  const vibeKey = preferences.vibes.join("|");
  const selectedCount = draft.languages.length + draft.vibes.length;

  React.useEffect(() => {
    setDraft(preferences);
  }, [languageKey, vibeKey]);

  const toggleOption = (kind, option) => {
    setDraft((current) => {
      const selected = current[kind];
      const next = selected.includes(option)
        ? selected.filter((item) => item !== option)
        : selected.length + current[kind === "languages" ? "vibes" : "languages"].length < 3
          ? [...selected, option]
          : selected;
      return { ...current, [kind]: next };
    });
  };

  const renderOptions = (kind, options) => (
    <div className="taste-chip-list" role="group" aria-label={kind === "languages" ? "Favorite languages" : "Favorite vibes"}>
      {options.map((option) => {
        const selected = draft[kind].includes(option);
        const disabled = !selected && selectedCount >= 3;
        return (
          <button
            type="button"
            className={`taste-chip ${selected ? "selected" : ""}`}
            key={option}
            aria-pressed={selected}
            disabled={disabled}
            onClick={() => toggleOption(kind, option)}
          >
            {option}
          </button>
        );
      })}
    </div>
  );

  return (
    <section className="taste-preference-panel" aria-label="Personalize your music taste">
      <div className="taste-preference-heading">
        <div>
          <h2>Personalize your taste</h2>
          <p>Choose two or three favorites. Your profile stays on this device.</p>
        </div>
        <button type="button" className="taste-panel-close" onClick={onClose} aria-label="Close taste preferences">×</button>
      </div>
      <p className="taste-option-label">Languages</p>
      {renderOptions("languages", TASTE_LANGUAGE_OPTIONS)}
      <p className="taste-option-label">Vibes</p>
      {renderOptions("vibes", TASTE_VIBE_OPTIONS)}
      <div className="taste-preference-footer">
        <span>{selectedCount} of 3 selected</span>
        <button type="button" onClick={() => onSave(draft)} disabled={selectedCount < 2}>
          Save preferences
        </button>
      </div>
    </section>
  );
};

const TrackCarousel = ({
  title,
  subtitle,
  songs,
  loading,
  onPlay,
  onAlbum,
  onOpenMusician,
  onOpenAlbum,
  sectionId,
  sectionClassName = "",
}) => (
  <section className={`shelf-section ${sectionClassName}`} id={sectionId}>
    <div className="shelf-heading">
      <div>
        <h2>{title}</h2>
        {subtitle && <p>{subtitle}</p>}
      </div>
    </div>
    {loading ? (
      <div className="shelf-status" role="status">Loading {title.toLowerCase()}...</div>
    ) : songs.length ? (
      <div className="track-carousel" aria-label={title}>
        {songs.map((song) => (
          <article className="track-tile" key={song.id} data-track-id={song.id} data-release-date={song.releaseDate || ""}>
            <button type="button" className="track-tile-art" onClick={() => onPlay(song)} aria-label={`Play ${song.title}`}>
              <CoverImage src={song.image} alt="" loading="lazy" />
              <span className="track-tile-play" aria-hidden="true">▶</span>
            </button>
            <button type="button" className="track-tile-title" onClick={() => onPlay(song)}>{song.title}</button>
            <button type="button" className="track-tile-artist" onClick={() => onOpenMusician?.({ id: song.artistId, name: song.artist, source: song.source })}>{song.artist}</button>
            {song.album && (
              <button
                type="button"
                className="track-album-link"
                onClick={() => {
                  if (onAlbum) onAlbum(song);
                  else onOpenAlbum?.({
                    id: song.albumId,
                    title: song.album,
                    artist: song.artist,
                    artistId: song.artistId,
                    image: song.image,
                    source: song.source,
                    releaseDate: song.releaseDate,
                  });
                }}
              >
                Album details
              </button>
            )}
            <OfflinePinButton song={song} compact />
          </article>
        ))}
      </div>
    ) : (
      <div className="shelf-status">No tracks are available right now.</div>
    )}
  </section>
);

const TopCharts = ({ songs, loading, onPlay, onPlayAll, onViewAll, onOpenMusician, maxItems = 25 }) => (
  <section className="shelf-section charts-section" aria-label="Top Charts">
    <div className="shelf-heading">
      <div>
        <h2>Top Charts</h2>
        <p>Ranked tracks • updates for your selected language</p>
      </div>
      <div className="charts-actions">
        {songs.length > 0 && <button type="button" className="text-link" onClick={onPlayAll}>Play All</button>}
        {onViewAll && <button type="button" className="text-link" onClick={onViewAll}>See all</button>}
      </div>
    </div>
    {loading ? (
      <div className="shelf-status" role="status">Loading top charts...</div>
    ) : songs.length ? (
      <div className="charts-grid">
        {(maxItems > 0 ? songs.slice(0, maxItems) : songs).map((song, index) => (
          <div className="top-chart-row" key={song.id}>
            <span className="chart-rank">#{String(song.rank || index + 1).padStart(2, "0")}</span>
            <CoverImage src={song.image} alt="" loading="lazy" />
            <span className="chart-track">
              <button type="button" onClick={() => onPlay(song)}><strong>{song.title}</strong></button>
              <button type="button" onClick={() => onOpenMusician?.({ id: song.artistId, name: song.artist, source: song.source })}><small>{song.artist}</small></button>
            </span>
            <span className={`chart-movement ${song.rankMovement === "NEW" ? "new" : ""}`}>
              {song.rankMovement || song.movement || "NEW"}
            </span>
            <OfflinePinButton song={song} compact />
            <button type="button" className="chart-play" aria-label={`Play ${song.title}`} onClick={() => onPlay(song)}>▶</button>
          </div>
        ))}
      </div>
    ) : (
      <div className="shelf-status">Charts are updating. Check back soon.</div>
    )}
  </section>
);

const RadioStations = ({ stations, loading, error, onSelect }) => (
  <section className="shelf-section radio-section" aria-label="Popular Radio">
    <div className="shelf-heading">
      <div>
        <h2>Popular Radio</h2>
        <p>Language-tuned stations that keep the music flowing</p>
      </div>
    </div>
    {error ? (
      <div className="shelf-status" role="alert">{error}</div>
    ) : loading ? (
      <div className="shelf-status" role="status">Finding stations for your language...</div>
    ) : stations.length ? (
      <div className="radio-grid">
        {stations.map((station) => (
          <button
            type="button"
            className="radio-card"
            key={station.id || station.name || station.title}
            onClick={() => onSelect(station)}
          >
            <span className="radio-card-icon" aria-hidden="true">◉</span>
            <span className="radio-card-copy">
              <strong>{station.name || station.title}</strong>
              <small>{station.description || "Endless tracks selected for your station"}</small>
            </span>
            <span className="radio-play" aria-hidden="true">▶</span>
          </button>
        ))}
      </div>
    ) : (
      <div className="shelf-status">Radio stations are updating.</div>
    )}
  </section>
);

const MOOD_MIXES = [
  { title: "Extreme Bass Boost", query: "electronic bass dance", style: "bass-mix" },
  { title: "Chill & Lo-Fi", query: "chill lo-fi", style: "chill-mix" },
  { title: "Workout Energy", query: "workout dance", style: "workout-mix" },
  { title: "Instrumental Focus", query: "instrumental focus", style: "focus-mix" },
];

const MoodMixes = ({ onSelect }) => (
  <section className="shelf-section">
    <div className="shelf-heading">
      <div>
        <h2>Mood &amp; Genre Mixes</h2>
        <p>Pick a vibe and let the next track find you</p>
      </div>
    </div>
    <div className="mood-mix-grid">
      {MOOD_MIXES.map((mix) => (
        <button
          type="button"
          className={`mood-mix-card ${mix.style}`}
          key={mix.title}
          onClick={() => onSelect(mix.query)}
        >
          <span className="mix-kicker">CURATED FOR YOU</span>
          <strong>{mix.title}</strong>
          <span className="mix-play" aria-hidden="true">▶</span>
        </button>
      ))}
    </div>
  </section>
);

const TopArtists = ({ artists, loading, onSelect }) => {
  return (
    <section className="shelf-section artists-section" aria-label="Popular Artists">
      <div className="shelf-heading">
        <div>
          <h2>Popular Artists</h2>
          <p>Artists from the selected language and region</p>
        </div>
      </div>
      {loading ? (
        <div className="shelf-status" role="status">Loading language-matched artists...</div>
      ) : artists.length ? (
        <div className="artist-carousel">
          {artists.map((artist) => (
            <button type="button" className="artist-tile" key={artist.id || artist.name} onClick={() => onSelect(artist)}>
              <CoverImage src={artist.image || artist.thumbnail} alt="" loading="lazy" />
              <span>{artist.name || artist.artist}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="shelf-status">Artists will appear as soon as tracks load.</div>
      )}
    </section>
  );
};

// Generic list view for Liked/History/Explore/Latest
const SongListView = ({ title, subtitle, songs, loading = false, onPlay, onOpenMusician, onOpenAlbum, emptyMessage, footer = null }) => {
  return (
    <div className="main-area-content">
      <div className="search-results-section">
        {title && <h2 className="section-title">{title}</h2>}
        {subtitle && <p className="library-subtitle">{subtitle}</p>}
        {loading && songs.length === 0 ? (
          <div className="loading-spinner" role="status">Loading tracks...</div>
        ) : songs.length === 0 ? (
          <div className="empty-message">{emptyMessage || "Nothing here yet. Start listening!"}</div>
        ) : (
          <div className="songs-grid">
            {songs.map((song) => (
              <div key={song.id} className="song-card" onClick={() => onPlay(song)}>
                <div className="song-image-container">
                  <CoverImage src={song.image} alt={song.title} className="song-image" loading="lazy" />
                  <button
                    className="card-play-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      onPlay(song);
                    }}
                  >
                    <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M5 3l14 9-14 9V3z" /></svg>
                  </button>
                </div>
                <div className="song-info-card">
                  <h3 className="song-title-card text-ellipsis">{song.title}</h3>
                  <button type="button" className="song-artist-card text-ellipsis entity-subtitle-link" onClick={(event) => {
                    event.stopPropagation();
                    onOpenMusician({ id: song.artistId, name: song.artist, source: song.source });
                  }}>{song.artist}</button>
                  {song.albumId && <button type="button" className="entity-subtitle-link text-ellipsis" onClick={(event) => {
                    event.stopPropagation();
                    onOpenAlbum({ id: song.albumId, title: song.album, artist: song.artist, artistId: song.artistId, image: song.image, source: song.source });
                  }}>{song.album}</button>}
                  <div className="song-meta-row">
                    <span className="song-source-badge">
                      {song.source || (song.local ? "Local" : "Open Music")}
                    </span>
                    {song.releaseDate && (
                      <span className="song-year-badge">
                        {String(song.releaseDate).slice(0, 4)}
                      </span>
                    )}
                  </div>
                  <OfflinePinButton song={song} compact />
                </div>
              </div>
            ))}
          </div>
        )}
        {footer}
      </div>
    </div>
  );
};

export default App;