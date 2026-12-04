import React from "react";
import Sidebar from "./components/Sidebar.jsx";
import Topbar from "./components/Topbar.jsx";
import SearchArea from "./components/SearchArea.jsx";
import PlayerBar from "./components/PlayerBar.jsx";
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

const FALLBACK_COVER = "data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 64 64%22%3E%3Crect width=%2264%22 height=%2264%22 fill=%22%231a2229%22/%3E%3Cpath d=%22M20 42V22l24 10-24 10%22 fill=%22%2358e3a4%22/%3E%3C/svg%3E";

const handleCoverError = (event) => {
  event.currentTarget.onerror = null;
  event.currentTarget.src = FALLBACK_COVER;
};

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
  const [feedRefreshKey, setFeedRefreshKey] = React.useState(0);
  const [languageArtists, setLanguageArtists] = React.useState([]);
  const [languageCharts, setLanguageCharts] = React.useState([]);
  const [radioStations, setRadioStations] = React.useState([]);
  const [radioError, setRadioError] = React.useState("");
  const [bestOfYear, setBestOfYear] = React.useState([]);
  const [isCatalogLoading, setIsCatalogLoading] = React.useState(true);
  const [isStartingRemix, setIsStartingRemix] = React.useState(false);
  const [remixError, setRemixError] = React.useState("");
  const [selectedArtist, setSelectedArtist] = React.useState(null);
  const [selectedAlbum, setSelectedAlbum] = React.useState(null);
  const feedDateRef = React.useRef(localStorage.getItem("nishu_feed_date"));
  const hiddenAtRef = React.useRef(null);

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
    isTrendingLoading,
    isNewReleasesLoading,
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
    setProgress,
    setVolume,
    playSong,
    fetchTrending,
    fetchNewReleases,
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
    if (!tastePreferences.languages.length && !tastePreferences.vibes.length) {
      setIsTastePickerOpen(true);
    }
  }, [tastePreferences.languages.length, tastePreferences.vibes.length]);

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

    if (language) {
      setSearchQuery("");
      setActiveNav("home");
      setLanguage(language, "home");
      return;
    }

    setSearchQuery(filter === "Hip-Hop" ? "hip-hop" : "electronic");
    setActiveNav("search");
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
        tracks = await searchSongs(`${queryLanguage} high energy remix dance`, 0);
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

  // Fetch collection when activeNav changes
  React.useEffect(() => {
    if (activeNav === "home") {
      fetchTrending(activeLanguage);
      fetchNewReleases(activeLanguage);
    } else if (activeNav === "new-releases") {
      fetchNewReleases(activeLanguage);
    } else if (activeNav === "trending" || activeNav === "top-charts") {
      fetchTrending(activeLanguage);
    } else if (activeNav === "free-music") {
      fetchFreeMusic();
    }
  }, [activeNav, activeLanguage, languageRefreshKey, feedRefreshKey, fetchTrending, fetchNewReleases, fetchFreeMusic]);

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
      setAudioSource(currentSong.url);
    } else if (currentSong && !currentSong.url) {
      console.warn("Current song has no URL, skipping...");
      playNext();
    }
  }, [currentSong, setAudioSource, playNext]);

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
    audio.addEventListener("error", (e) => {
      const error = audio.error;
      console.warn("Playback failed for current track, skipping...", error?.message);
      playNext();
    });

    return () => {
      audio.removeEventListener("timeupdate", handleAudioProgress);
      audio.removeEventListener("ended", playNext);
      audio.removeEventListener("error", playNext);
    };
  }, [audioRef, handleAudioProgress, playNext]);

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
        : await searchSongs(station.query || station.name || station.title, 0);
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

  const renderHomeFeed = () => {
    const featuredSong = newReleases[0] || (isNewReleasesLoading ? null : trendingSongs[0]);
    const mood = getTimeOfDayMood();
    const seedLabel = tasteProfile.seedTrack?.artist || tasteProfile.seedTrack?.title;
    const languageLabel = activeLanguage === "all" ? "Global" : activeLanguage[0].toUpperCase() + activeLanguage.slice(1);

    return (
      <div className="home-feed">
        <header className="home-feed-header">
          <div>
            <p className="eyebrow">DAILY DISCOVERY</p>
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
        <section className="shelf-section spotlight-shelf" aria-label="Featured spotlight">
          <FeaturedSpotlight
            song={featuredSong}
            loading={isNewReleasesLoading && !newReleases.length}
            onPlay={(song) => playSong(song, newReleases)}
          />
        </section>
        <TrackCarousel
          title={`Made For You — ${mood}`}
          subtitle="A daily mix shaped by your listening and favorite vibes"
          songs={madeForYouSongs}
          loading={isMadeForYouLoading}
          onPlay={(song) => playSong(song, madeForYouSongs)}
          sectionId="made-for-you-shelf"
          sectionClassName="personalized-shelf"
        />
        <TrackCarousel
          title={seedLabel ? `Because You Listened to ${seedLabel}` : "Because You Might Like"}
          subtitle={seedLabel ? "More sounds connected to your favorites" : "Popular open-music picks to get started"}
          songs={becauseYouListenedSongs}
          loading={isBecauseYouListenedLoading}
          onPlay={(song) => playSong(song, becauseYouListenedSongs)}
          sectionId="because-you-listened-shelf"
          sectionClassName="personalized-shelf"
        />
        <TrackCarousel
          title="New Releases"
          subtitle="The latest tracks, fresh from the studios"
          songs={newReleases}
          loading={isNewReleasesLoading}
          onPlay={(song) => playSong(song, newReleases)}
          sectionId="new-releases-shelf"
        />
        <TopCharts
          songs={languageCharts}
          loading={isCatalogLoading}
          onPlay={(song) => playSong(song, languageCharts)}
          onPlayAll={() => playAll(languageCharts)}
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
          sectionId="trending-shelf"
        />
        <MoodMixes onSelect={handleSearchSelection} />
        <TopArtists artists={languageArtists} loading={isCatalogLoading} onSelect={setSelectedArtist} />
      </div>
    );
  };

  const renderMainContent = () => {
    switch (activeNav) {
      case "home":
        return renderHomeFeed();
      case "top-charts":
        return (
          <div className="page-content">
            <TopCharts
              songs={languageCharts}
              loading={isCatalogLoading}
              onPlay={(song) => playSong(song, languageCharts)}
              onPlayAll={() => playAll(languageCharts)}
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
            <TopArtists artists={languageArtists} loading={isCatalogLoading} onSelect={setSelectedArtist} />
          </div>
        );
      case "new-releases":
        return (
          <div className="page-content">
            <div className="page-heading">
              <p className="eyebrow">FRESHLY RELEASED</p>
              <h1 className="section-title">New Releases</h1>
            </div>
            <TrackCarousel
              title="Latest Songs"
              subtitle="New sounds, updated for your selection"
              songs={newReleases}
              loading={isNewReleasesLoading}
              onPlay={(song) => playSong(song, newReleases)}
              sectionId="latest-releases"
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
      case "free-music":
        return (
          <div className="page-content">
            <div className="page-heading">
              <p className="eyebrow">INDEPENDENT & OPEN AUDIO</p>
              <h1 className="section-title">Free Catalog</h1>
            </div>
            <SongListView
              title="Open-Music Picks"
              songs={freeMusicSongs}
              onPlay={(s) => playSong(s, freeMusicSongs)}
            />
          </div>
        );
      case "offline":
        return (
          <SongListView
            title="Offline Ready"
            subtitle="Saved music available in your library"
            songs={favoriteSongs.filter((song) => song.local || song.offlineAvailable)}
            onPlay={(song) => playSong(song, favoriteSongs)}
          />
        );
      case "liked":
      case "library":
        return <SongListView title="Liked Songs" songs={favoriteSongs} onPlay={(s) => playSong(s, favoriteSongs)} />;
      case "history":
        return <SongListView title="History" songs={history} onPlay={(s) => playSong(s, history)} />;
      case "search":
        return <SearchArea searchQuery={searchQuery} onPlaySong={playSong} />;
      default:
        return renderHomeFeed();
    }
  };

  return (
    <div className="app-container">
      <div className="sidebar-area">
        <Sidebar activeNav={activeNav} setActiveNav={setActiveNav} />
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
        />
      </div>

      <main className="main-area">
        <nav className="mobile-route-nav" aria-label="App sections">
          {[
            ["home", "Home"],
            ["top-charts", "Charts"],
            ["musicians", "Musicians"],
            ["offline", "Offline Ready"],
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

      {selectedArtist && (
        <DetailsDialog
          title={selectedArtist.name || selectedArtist.artist || "Musician"}
          subtitle={[selectedArtist.region, selectedArtist.country, selectedArtist.type].filter(Boolean).join(" • ") || "Popular artist"}
          description={selectedArtist.disambiguation || selectedArtist.bio || `Explore music and releases from ${selectedArtist.name || selectedArtist.artist}.`}
          image={selectedArtist.image || selectedArtist.thumbnail}
          onClose={() => setSelectedArtist(null)}
        />
      )}
      {selectedAlbum && (
        <DetailsDialog
          title={selectedAlbum.album || selectedAlbum.albumTitle || selectedAlbum.title || "Album"}
          subtitle={selectedAlbum.artist}
          description={`${selectedAlbum.releaseDate ? `Released ${selectedAlbum.releaseDate}. ` : ""}Listen to this featured release from Best of 2026.`}
          image={selectedAlbum.image}
          onClose={() => setSelectedAlbum(null)}
          actionLabel="Play featured track"
          onAction={() => {
            playSong(selectedAlbum, bestOfYear);
            setSelectedAlbum(null);
          }}
        />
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
        />
      </div>
    </div>
  );
};

const FeaturedSpotlight = ({ song, loading, onPlay }) => {
  if (loading) {
    return <div className="spotlight-card spotlight-loading" role="status">Finding your newest tracks...</div>;
  }
  if (!song) {
    return <div className="spotlight-card spotlight-loading">Fresh music is on the way</div>;
  }

  return (
    <article className="spotlight-card">
      <img className="spotlight-backdrop" src={song.image || FALLBACK_COVER} onError={handleCoverError} alt="" aria-hidden="true" />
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
        <p className="spotlight-artist">{song.artist}</p>
        <button type="button" className="spotlight-play" onClick={() => onPlay(song)}>
          <span aria-hidden="true">▶</span>
          Play latest
        </button>
      </div>
      <img className="spotlight-cover" src={song.image || FALLBACK_COVER} onError={handleCoverError} alt="" />
    </article>
  );
};

const TASTE_LANGUAGE_OPTIONS = ["English", "Hindi", "Telugu", "Punjabi", "Tamil"];
const TASTE_VIBE_OPTIONS = ["Electronic", "Hip-Hop", "Chill", "Instrumental", "Workout", "Focus"];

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

const TrackCarousel = ({ title, subtitle, songs, loading, onPlay, onAlbum, sectionId, sectionClassName = "" }) => (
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
          <div className="track-tile-wrap" key={song.id}>
            <button
              type="button"
              className="track-tile"
              data-track-id={song.id}
              data-release-date={song.releaseDate || ""}
              onClick={() => onPlay(song)}
              aria-label={`Play ${song.title} by ${song.artist}`}
            >
              <span className="track-tile-art">
                <img src={song.image || FALLBACK_COVER} onError={handleCoverError} alt="" loading="lazy" />
                <span className="track-tile-play" aria-hidden="true">▶</span>
              </span>
              <span className="track-tile-title">{song.title}</span>
              <span className="track-tile-artist">{song.artist}</span>
            </button>
            {onAlbum && (
              <button type="button" className="track-album-link" onClick={() => onAlbum(song)}>
                Album details
              </button>
            )}
          </div>
        ))}
      </div>
    ) : (
      <div className="shelf-status">No tracks are available right now.</div>
    )}
  </section>
);

const TopCharts = ({ songs, loading, onPlay, onPlayAll, onViewAll }) => (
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
        {songs.slice(0, 25).map((song, index) => (
          <button type="button" className="top-chart-row" key={song.id} onClick={() => onPlay(song)}>
            <span className="chart-rank">#{String(song.rank || index + 1).padStart(2, "0")}</span>
            <img src={song.image || FALLBACK_COVER} onError={handleCoverError} alt="" loading="lazy" />
            <span className="chart-track">
              <strong>{song.title}</strong>
              <small>{song.artist}</small>
            </span>
            <span className={`chart-movement ${song.rankMovement === "NEW" ? "new" : ""}`}>
              {song.rankMovement || song.movement || "NEW"}
            </span>
            <span className="chart-play" aria-hidden="true">▶</span>
          </button>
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

const DetailsDialog = ({ title, subtitle, description, image, onClose, actionLabel, onAction }) => (
  <div className="details-overlay" role="presentation" onMouseDown={(event) => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <section className="details-dialog" role="dialog" aria-modal="true" aria-label={`${title} details`}>
      <button type="button" className="details-close" onClick={onClose} aria-label="Close details">×</button>
      {image && <img className="details-image" src={image} onError={handleCoverError} alt="" />}
      <p className="eyebrow">MUSIC DETAILS</p>
      <h2>{title}</h2>
      {subtitle && <p className="details-subtitle">{subtitle}</p>}
      <p className="details-description">{description}</p>
      {onAction && <button type="button" className="spotlight-play" onClick={onAction}>{actionLabel}</button>}
    </section>
  </div>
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
              <img src={artist.image || artist.thumbnail || FALLBACK_COVER} onError={handleCoverError} alt="" loading="lazy" />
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

// Generic list view for Liked/History
const SongListView = ({ title, subtitle, songs, onPlay }) => {
  return (
    <div className="main-area-content">
      <div className="search-results-section">
        {title && <h2 className="section-title">{title}</h2>}
        {subtitle && <p className="library-subtitle">{subtitle}</p>}
        {songs.length === 0 ? (
          <div className="empty-message">Nothing here yet. Start listening!</div>
        ) : (
          <div className="songs-grid">
            {songs.map((song) => (
              <div key={song.id} className="song-card" onClick={() => onPlay(song)}>
                <div className="song-image-container">
                  <img src={song.image || FALLBACK_COVER} onError={handleCoverError} alt={song.title} className="song-image" />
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
                  <p className="song-artist-card text-ellipsis">{song.artist}</p>
                  <span className="song-source-badge">
                    {song.source || (song.local ? "Local" : "Open Music")}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

export default App;