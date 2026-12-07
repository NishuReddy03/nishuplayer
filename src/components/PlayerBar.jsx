import React from "react";
import { createPortal } from "react-dom";
import { getSyncedLyrics } from "../api.js";
import { useMusicStoreWithActions } from "../store";
import { findAlternativeStreams, formatStreamQualityLabel } from "../utils/meldEngine.js";
import { CoverImage, formatSourceBadge } from "./BrowseViews.jsx";
import OfflinePinButton from "./OfflinePinButton.jsx";

const FALLBACK_COVER = "data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 64 64%22%3E%3Crect width=%2264%22 height=%2264%22 fill=%22%231a2229%22/%3E%3Cpath d=%22M20 42V22l24 10-24 10%22 fill=%22%2358e3a4%22/%3E%3C/svg%3E";

const handleCoverError = (event) => {
  event.currentTarget.onerror = null;
  event.currentTarget.src = FALLBACK_COVER;
};

const parseLrcLines = (lrcText) => {
  if (!lrcText || typeof lrcText !== "string") return [];
  return lrcText
    .split(/\r?\n/)
    .flatMap((line) => {
      const timestamps = [...line.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
      if (!timestamps.length) return [];
      const text = line.replace(/\[\d+:\d+(?:\.\d+)?\]/g, "").trim();
      if (!text) return [];
      return timestamps.map((match) => ({
        time: Number(match[1]) * 60 + Number(match[2]),
        text,
      }));
    })
    .sort((a, b) => a.time - b.time);
};

const normalizeLyricsResult = (result) => {
  if (!result) return { lines: [], synced: false };
  const mapItems = (items) => items
    .map((item) => (typeof item === "string"
      ? { time: null, text: item.trim() }
      : {
          time: item?.time != null && Number.isFinite(Number(item.time)) ? Number(item.time) : null,
          text: String(item?.text ?? item?.line ?? "").trim(),
        }))
    .filter((item) => item.text);

  if (Array.isArray(result)) {
    const lines = mapItems(result);
    return { lines, synced: lines.some((line) => line.time != null) };
  }
  if (Array.isArray(result.lines)) {
    const lines = mapItems(result.lines);
    return {
      lines,
      synced: Boolean(result.synced ?? result.isSynced ?? lines.some((line) => line.time != null)),
    };
  }
  if (Array.isArray(result.synced)) {
    const lines = mapItems(result.synced);
    if (lines.length) return { lines, synced: true };
  }
  const syncedLines = parseLrcLines(result.syncedLyrics);
  if (syncedLines.length) {
    return { lines: syncedLines, synced: true };
  }
  if (typeof result.plainLyrics === "string" && result.plainLyrics.trim()) {
    const plainLines = result.plainLyrics
      .split(/\r?\n/)
      .map((text) => text.trim())
      .filter(Boolean)
      .map((text) => ({ time: null, text }));
    return { lines: plainLines, synced: false };
  }
  if (Array.isArray(result.plain)) {
    const plainLines = mapItems(result.plain);
    return { lines: plainLines, synced: false };
  }
  return { lines: [], synced: false };
};

// Icon components (inline SVGs)
const PlayIcon = ({ size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" stroke="none">
    <path d="M5 3l14 9-14 9V3z" />
  </svg>
);

const PauseIcon = ({ size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" stroke="none">
    <rect x="6" y="3" width="4" height="18" />
    <rect x="14" y="3" width="4" height="18" />
  </svg>
);

const SkipPrevIcon = ({ size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" stroke="none">
    <path d="M6 6v12M18 6l-12 6 12 6V6z" />
  </svg>
);

const SkipNextIcon = ({ size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" stroke="none">
    <path d="M18 18V6M6 6l12 6-12 6v-12z" />
  </svg>
);

const ShuffleIcon = ({ size = 24, active = false }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill={active ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2">
    <path d="M21 16V4a2 2 0 0 0-2-2H3a2 2 0 0 0-2 2v12c0 1.1.9 2 2 2h4l3 3 3-3h4a2 2 0 0 0 2-2z" />
  </svg>
);

const RepeatIcon = ({ size = 24, active = false }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill={active ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2">
    <path d="M17 2l4 4-4 4M3 18l-4-4 4-4M3 6h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H3" />
  </svg>
);

const VolumeIcon = ({ size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" stroke="none">
    <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" />
  </svg>
);

const MuteIcon = ({ size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" stroke="none">
    <path d="M16.6915026,12.4744748 L21.0151496,8.15087374 C21.8001121,7.36590827 21.8001121,6.11172425 21.0151496,5.32675879 C20.2301871,4.54179332 18.9759731,4.54179332 18.1910105,5.32675879 L13.8673635,9.64013049 L9.54371654,5.32675879 C8.75875107,4.54179332 7.50456705,4.54179332 6.71960158,5.32675879 C5.93463612,6.11172425 5.93463612,7.36590827 6.71960158,8.15087374 L11.0432486,12.4744748 L6.71960158,16.7980864 C5.93463612,17.5830519 5.93463612,18.8372359 6.71960158,19.6222014 C7.50456705,20.407166 8.75875107,20.407166 9.54371654,19.6222014 L13.8673635,15.2985847 L18.1910105,19.6222014 C18.9759731,20.407166 20.2301871,20.407166 21.0151496,19.6222014 C21.8001121,18.8372359 21.8001121,17.5830519 21.0151496,16.7980864 L16.6915026,12.4744748 Z M3,3 L0,6 L0,18 C0,19.1045695 0.8954305,20 2,20 L9,20 L14,25 L14,3 L9,3 L3,3 Z" />
  </svg>
);

const HeartIcon = ({ size = 24, filled = false }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2">
    <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
  </svg>
);

const RemixDeckIndicators = ({ progress, crossfadeProgress }) => (
  <div className="remix-deck-indicators" role="group" aria-label="Dual deck progress">
    <span>
      <small>DECK A</small>
      <i><b style={{ width: `${Math.min(1, Math.max(0, progress || 0)) * 100}%` }} /></i>
    </span>
    <span>
      <small>DECK B</small>
      <i><b style={{ width: `${Math.min(1, Math.max(0, crossfadeProgress || 0)) * 100}%` }} /></i>
    </span>
  </div>
);

const AutoplayIcon = ({ size = 24, active = false }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill={active ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2">
    <circle cx="12" cy="12" r="10" />
    <path d="M10 8l6 4-6 4V8z" fill={active ? "white" : "currentColor"} />
  </svg>
);

const PlayerBar = ({
  activeNav,
  onNavigate,
  analyserNode,
  crossfadeProgress = 0,
  eqPreset,
  eqPresets = [],
  eqGains = [],
  eqLabels = [],
  setEqBand,
  setEqPreset,
  tempoPreset = "original",
  tempoPresets = [],
  setTempoPreset,
  dspBypass = false,
  setDspBypass,
  stallRecoveryState = { status: "idle", message: "", attempts: 0 },
  retryCurrentTrack,
  onSeek,
  onOpenMusician,
  onOpenAlbum,
  ambientRgb = "29, 185, 84",
}) => {
  const sleepTimerRef = React.useRef(null);
  const sleepFadeRef = React.useRef(null);
  const sleepVolumeRef = React.useRef(1);
  const visualizerRef = React.useRef(null);
  const sheetVisualizerRef = React.useRef(null);
  const progressPointerRef = React.useRef(null);
  const volumePointerRef = React.useRef(null);
  const {
    currentSong,
    queue,
    isPlaying,
    desiredPlaying,
    playbackState,
    playbackError,
    volume,
    isMuted,
    playbackRate,
    progress,
    isShuffle,
    isRepeat,
    autoplay,
    favoriteSongs,
    activeAudioQuality,
    miniPlayerLayout,
    isRemixMode,
    remixOverlap,
    crossfadeStyle,
    activeLanguage,
    languageStation,
    togglePlayPause,
    skipTrack,
    playPrevious,
    setVolume,
    toggleMute,
    toggleShuffle,
    toggleRepeat,
    toggleAutoplay,
    toggleFavorite,
    playSong,
    switchTrackVersion,
    pausePlayback,
    setPlaybackRate,
    setProgress,
    seekTo,
    setRemixMode,
    setRemixOverlap,
    setCrossfadeStyle,
    startLanguageRemix,
    removeFromQueue,
    reorderQueue,
  } = useMusicStoreWithActions();
  const [sleepTimer, setSleepTimer] = React.useState("off");
  const [isEqOpen, setIsEqOpen] = React.useState(false);
  const [isNowPlayingOpen, setIsNowPlayingOpen] = React.useState(false);
  const [downloadError, setDownloadError] = React.useState("");
  const [isLyricsOpen, setIsLyricsOpen] = React.useState(false);
  const [lyrics, setLyrics] = React.useState([]);
  const [lyricsStatus, setLyricsStatus] = React.useState("idle");
  const [isLyricsSynced, setIsLyricsSynced] = React.useState(false);
  const [isDriveMode, setIsDriveMode] = React.useState(false);
  const [isSwitchVersionOpen, setIsSwitchVersionOpen] = React.useState(false);
  const [alternatives, setAlternatives] = React.useState([]);
  const [alternativesLoading, setAlternativesLoading] = React.useState(false);
  const [switchingVersionId, setSwitchingVersionId] = React.useState("");
  const [switchStatusMessage, setSwitchStatusMessage] = React.useState("");
  const latestVolumeRef = React.useRef(volume);
  const lyricLineRefs = React.useRef([]);
  const lyricsContainerRef = React.useRef(null);

  const closeNowPlaying = React.useCallback(() => {
    setIsNowPlayingOpen(false);
    setIsLyricsOpen(false);
  }, []);

  React.useEffect(() => {
    latestVolumeRef.current = volume;
  }, [volume]);

  React.useEffect(() => {
    window.clearTimeout(sleepTimerRef.current);
    window.clearInterval(sleepFadeRef.current);
    if (sleepTimer === "off") return undefined;

    sleepTimerRef.current = window.setTimeout(() => {
      sleepVolumeRef.current = latestVolumeRef.current;
      const fadeStartedAt = Date.now();
      sleepFadeRef.current = window.setInterval(() => {
        const progress = Math.min(1, (Date.now() - fadeStartedAt) / 10000);
        setVolume(sleepVolumeRef.current * (1 - progress));
        if (progress >= 1) {
          window.clearInterval(sleepFadeRef.current);
          sleepFadeRef.current = null;
          pausePlayback();
          setVolume(sleepVolumeRef.current);
          setSleepTimer("off");
        }
      }, 100);
    }, Number(sleepTimer) * 60 * 1000);

    return () => {
      window.clearTimeout(sleepTimerRef.current);
      window.clearInterval(sleepFadeRef.current);
    };
  }, [sleepTimer, pausePlayback, setVolume]);

  React.useEffect(() => {
    if (!isNowPlayingOpen) return undefined;
    const previousOverflow = document.body.style.overflow;
    const handleKeyDown = (event) => {
      if (event.key === "Escape") closeNowPlaying();
    };
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isNowPlayingOpen, closeNowPlaying]);

  React.useEffect(() => {
    const canvases = [visualizerRef.current, sheetVisualizerRef.current].filter(Boolean);
    if (!canvases.length || !analyserNode || !isPlaying) return undefined;

    const frequencyData = new Uint8Array(analyserNode.frequencyBinCount);
    let animationFrame = 0;

    const draw = () => {
      analyserNode.getByteFrequencyData(frequencyData);
      canvases.forEach((canvas) => {
        const bounds = canvas.getBoundingClientRect();
        const context = canvas.getContext("2d");
        if (!context || !bounds.width || !bounds.height) return;
        const pixelRatio = window.devicePixelRatio || 1;
        if (canvas.width !== Math.round(bounds.width * pixelRatio) || canvas.height !== Math.round(bounds.height * pixelRatio)) {
          canvas.width = Math.round(bounds.width * pixelRatio);
          canvas.height = Math.round(bounds.height * pixelRatio);
        }

        context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
        context.clearRect(0, 0, bounds.width, bounds.height);
        const bars = Math.min(24, Math.floor(bounds.width / 8));
        const gap = 2;
        const barWidth = bars ? Math.max(1, (bounds.width - gap * (bars - 1)) / bars) : 0;
        const gradient = context.createLinearGradient(0, bounds.height, 0, 0);
        gradient.addColorStop(0, `rgb(${ambientRgb})`);
        gradient.addColorStop(1, "rgb(220 255 238)");
        context.fillStyle = gradient;

        for (let index = 0; index < bars; index += 1) {
          const frequencyIndex = Math.floor(((index + 1) / bars) ** 2 * (frequencyData.length - 1));
          const height = Math.max(2, (frequencyData[frequencyIndex] / 255) * bounds.height);
          context.fillRect(index * (barWidth + gap), bounds.height - height, barWidth, height);
        }
      });
      animationFrame = window.requestAnimationFrame(draw);
    };

    animationFrame = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(animationFrame);
  }, [analyserNode, isPlaying, isNowPlayingOpen, ambientRgb]);

  React.useEffect(() => {
    if (!currentSong || currentSong.isLive || currentSong.live || currentSong.streamType === "live") {
      setLyrics([]);
      setIsLyricsSynced(false);
      setLyricsStatus("idle");
      return undefined;
    }
    const controller = new AbortController();
    setLyricsStatus("loading");
    setLyrics([]);
    setIsLyricsSynced(false);
    lyricLineRefs.current = [];
    getSyncedLyrics(
      {
        title: currentSong.title,
        artist: currentSong.artist,
        album: currentSong.album,
        duration: currentSong.duration,
      },
      { signal: controller.signal },
    )
      .then((result) => {
        if (controller.signal.aborted) return;
        const { lines, synced } = normalizeLyricsResult(result);
        setLyrics(lines);
        setIsLyricsSynced(synced);
        setLyricsStatus(lines.length ? "ready" : "empty");
      })
      .catch((error) => {
        if (error?.name !== "AbortError" && !controller.signal.aborted) {
          console.warn("Lyrics lookup failed:", error);
          setLyricsStatus("error");
        }
      });
    return () => controller.abort();
  }, [
    currentSong?.id,
    currentSong?.title,
    currentSong?.artist,
    currentSong?.album,
    currentSong?.duration,
    currentSong?.isLive,
    currentSong?.live,
    currentSong?.streamType,
  ]);

  const loadAlternativeStreams = React.useCallback(async (song) => {
    if (!song) return;
    setAlternativesLoading(true);
    setSwitchStatusMessage("");
    try {
      const found = await findAlternativeStreams(song);
      setAlternatives(found);
    } catch (error) {
      console.warn("Could not find alternative streams:", error);
      setAlternatives([song]);
    } finally {
      setAlternativesLoading(false);
    }
  }, []);

  React.useEffect(() => {
    if (!isSwitchVersionOpen || !currentSong) return undefined;
    void loadAlternativeStreams(currentSong);
    const handleKeyDown = (event) => {
      if (event.key === "Escape") setIsSwitchVersionOpen(false);
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isSwitchVersionOpen, currentSong?.id, loadAlternativeStreams]);

  const formatTime = (seconds) => {
    if (!seconds || isNaN(seconds)) return "0:00";
    const minutes = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    return `${minutes}:${secs.toString().padStart(2, "0")}`;
  };

  const handleProgressClick = (e) => {
    const progressBar = e.currentTarget;
    const clickX = e.clientX - progressBar.getBoundingClientRect().left;
    const width = progressBar.getBoundingClientRect().width;
    if (!width) return;
    const newProgress = Math.max(0, Math.min(1, clickX / width));
    setProgress(newProgress);
  };

  const handleProgressPointerDown = (event) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    progressPointerRef.current = event.pointerId;
    handleProgressClick(event);
  };

  const handleProgressPointerMove = (event) => {
    if (progressPointerRef.current === event.pointerId && event.buttons) handleProgressClick(event);
  };

  const handleVolumeClick = (e) => {
    const volumeBar = e.currentTarget;
    const clickX = e.clientX - volumeBar.getBoundingClientRect().left;
    const width = volumeBar.getBoundingClientRect().width;
    if (!width) return;
    const newVolume = Math.max(0, Math.min(1, clickX / width));
    setVolume(newVolume);
  };

  const handleVolumePointerDown = (event) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    volumePointerRef.current = event.pointerId;
    handleVolumeClick(event);
  };

  const handleVolumePointerMove = (event) => {
    if (volumePointerRef.current === event.pointerId && event.buttons) handleVolumeClick(event);
  };

  const isFavorite = currentSong ? favoriteSongs.some((s) => s.id === currentSong.id) : false;
  const qualityLabel = activeAudioQuality?.lossless
    ? `Lossless${activeAudioQuality.format ? ` · ${activeAudioQuality.format}` : ""}`
    : activeAudioQuality?.bitrate
      ? `${activeAudioQuality.bitrate}kbps${activeAudioQuality.bitrate >= 320 ? " HQ" : ""}`
      : activeAudioQuality?.format || "Quality unknown";
  const sourceBadge = currentSong ? formatSourceBadge(currentSong) : "";
  const sourcePillLabel = sourceBadge ? `${sourceBadge} · ${qualityLabel}` : qualityLabel;
  const isLiveTrack = Boolean(currentSong?.isLive || currentSong?.live || currentSong?.streamType === "live");
  const hasExplicitDj = Boolean(currentSong?.djName || currentSong?.liveDj || currentSong?.dj);
  const djLabel = currentSong?.djName || currentSong?.liveDj || currentSong?.dj || "Live DJ";
  const currentTime = progress * (currentSong?.duration || 0);
  const rawLiveProgress = Number(currentSong?.liveProgress);
  const displayProgress = isLiveTrack && Number.isFinite(rawLiveProgress)
    ? Math.max(0, Math.min(1, rawLiveProgress > 1 ? rawLiveProgress / 100 : rawLiveProgress))
    : progress;
  const activeLyricIndex = lyrics.reduce((activeIndex, line, index) => (
    line.time != null && line.time <= currentTime ? index : activeIndex
  ), -1);
  const isRemixActive = Boolean(isRemixMode && currentSong);
  const remixLanguageLabel = languageStation?.language === "all"
    ? "Global"
    : (languageStation?.language || activeLanguage || "all")[0].toUpperCase()
      + (languageStation?.language || activeLanguage || "all").slice(1);

  React.useEffect(() => {
    if (activeLyricIndex < 0 || !isLyricsOpen) return;
    const container = lyricsContainerRef.current;
    const lineNode = lyricLineRefs.current[activeLyricIndex];
    if (container && lineNode) {
      const targetTop = lineNode.offsetTop - container.clientHeight / 2 + lineNode.clientHeight / 2;
      if (typeof container.scrollTo === "function") {
        container.scrollTo({ top: Math.max(0, targetTop), behavior: "smooth" });
      } else {
        container.scrollTop = Math.max(0, targetTop);
      }
      return;
    }
    lineNode?.scrollIntoView?.({
      block: "center",
      behavior: "smooth",
    });
  }, [activeLyricIndex, isLyricsOpen]);

  const handleSelectAlternative = async (alternative) => {
    if (!currentSong || !alternative?.url || switchingVersionId) return;
    setSwitchingVersionId(alternative.id || alternative.url);
    try {
      await switchTrackVersion(currentSong, alternative);
      setSwitchStatusMessage(`Pinned ${alternative.source || "stream"} version`);
      setIsSwitchVersionOpen(false);
    } catch (error) {
      console.warn("Failed to switch stream version:", error);
      setSwitchStatusMessage("Could not switch stream version");
    } finally {
      setSwitchingVersionId("");
    }
  };

  const handleDownload = async () => {
    if (!currentSong?.royaltyFree || !currentSong.url) return;
    setDownloadError("");
    try {
      const response = await fetch(currentSong.url);
      if (!response.ok) throw new Error(`Download failed with HTTP ${response.status}`);
      const blob = await response.blob();
      if (!blob.size || (blob.type && !blob.type.startsWith("audio/") && blob.type !== "application/octet-stream")) {
        throw new Error("The provider did not return an audio file");
      }

      const downloadUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = downloadUrl;
      link.download = `${currentSong.title || "track"}.mp3`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 30000);
    } catch (error) {
      console.error("Royalty-free track download failed:", error);
      setDownloadError("Download unavailable");
    }
  };

  const openNowPlayingSheet = () => {
    if (window.matchMedia("(max-width: 900px)").matches) setIsNowPlayingOpen(true);
  };

  return (
    <div className={`playerbar layout-${miniPlayerLayout || "floating-pill"}`} data-mini-player-layout={miniPlayerLayout || "floating-pill"}>
      {isPlaying && currentSong && (
        <canvas
          ref={visualizerRef}
          className="audio-spectrum"
          aria-hidden="true"
        />
      )}
      {/* Now Playing Section */}
      <div className="now-playing">
        {currentSong ? (
          <>
            <button
              type="button"
              className="album-art-button"
              onClick={openNowPlayingSheet}
              aria-label="Open now playing"
            >
              <CoverImage src={currentSong.image} alt="" className="album-art-placeholder" />
            </button>
            <div className="song-info">
              <div className="song-title-row">
                <button
                  type="button"
                  className="song-title text-ellipsis player-entity-link"
                  onClick={() => onOpenAlbum?.({
                    id: currentSong.albumId,
                    title: currentSong.album,
                    artist: currentSong.artist,
                    artistId: currentSong.artistId,
                    image: currentSong.image,
                    releaseDate: currentSong.releaseDate,
                    source: currentSong.source,
                  })}
                >
                  {currentSong.title}
                </button>
                <span
                  className="quality-source-pill"
                  title={`Active stream: ${sourceBadge} · ${qualityLabel}${activeAudioQuality?.format ? ` (${activeAudioQuality.format})` : ""}${currentSong.royaltyFree ? " · Creative Commons licensed" : ""}`}
                >
                  {sourcePillLabel}
                </span>
                <OfflinePinButton song={currentSong} showStatus />
              </div>
              <button
                type="button"
                className="song-artist text-ellipsis player-entity-link"
                onClick={() => onOpenMusician?.({ id: currentSong.artistId, name: currentSong.artist, source: currentSong.source })}
              >
                {currentSong.artist}
              </button>
              {currentSong.album && (
                <button
                  type="button"
                  className="song-album text-ellipsis player-entity-link"
                  onClick={() => onOpenAlbum?.({
                    id: currentSong.albumId,
                    title: currentSong.album,
                    artist: currentSong.artist,
                    artistId: currentSong.artistId,
                    image: currentSong.image,
                    releaseDate: currentSong.releaseDate,
                    source: currentSong.source,
                  })}
                >
                  {currentSong.album}
                </button>
              )}
              {isRemixActive && (
                <span className="live-dj-badge remix-live-badge">
                  ● LIVE DJ MIXING • {remixLanguageLabel} Non-Stop
                </span>
              )}
              {isLiveTrack && (
                <span
                  className="live-stream-badge"
                  title={`Live stream${hasExplicitDj ? ` hosted by ${djLabel}` : ""}`}
                  style={{ marginTop: 4 }}
                >
                  LIVE STREAM{hasExplicitDj ? ` · ${djLabel}` : ""}
                </span>
              )}
              {stallRecoveryState?.status && stallRecoveryState.status !== "idle" ? (
                <span
                  className={`stall-recovery-badge status-${stallRecoveryState.status}`}
                  role="status"
                >
                  <span>{stallRecoveryState.message || "Recovering stream..."}</span>
                  {stallRecoveryState.status === "failed" && retryCurrentTrack && (
                    <button
                      type="button"
                      className="stall-retry-btn"
                      onClick={retryCurrentTrack}
                    >
                      Retry
                    </button>
                  )}
                </span>
              ) : (playbackState === "error" || playbackError) ? (
                <span className="stall-recovery-badge status-failed" role="status">
                  <span>{playbackError || "Playback unavailable"}</span>
                  {retryCurrentTrack && (
                    <button
                      type="button"
                      className="stall-retry-btn"
                      onClick={retryCurrentTrack}
                    >
                      Retry
                    </button>
                  )}
                </span>
              ) : (desiredPlaying && (playbackState === "loading" || playbackState === "buffering")) ? (
                <span className="stall-recovery-badge status-buffering" role="status">
                  <span>{playbackState === "loading" ? "Loading audio..." : "Buffering stream..."}</span>
                </span>
              ) : null}
            </div>
            <button
              className="heart-btn"
              onClick={() => toggleFavorite(currentSong)}
              title={isFavorite ? "Remove from favorites" : "Add to favorites"}
            >
              <HeartIcon size={16} filled={isFavorite} />
            </button>
            <OfflinePinButton song={currentSong} compact />
          </>
        ) : (
          <div className="empty-state">Select a song to play</div>
        )}
      </div>

      {/* Player Controls Section */}
      <div className="player-controls">
        <div className="control-buttons">
          <button
            className={`control-btn small ${isShuffle ? "active" : ""}`}
            onClick={toggleShuffle}
            title="Toggle shuffle"
          >
            <ShuffleIcon size={18} active={isShuffle} />
          </button>

          <button
            className="control-btn"
            onClick={playPrevious}
            title="Previous track"
          >
            <SkipPrevIcon size={24} />
          </button>

          <button
            className="play-pause-btn"
            onClick={togglePlayPause}
            disabled={!currentSong}
            title={isPlaying ? "Pause" : "Play"}
          >
            {isPlaying ? (
              <PauseIcon size={24} />
            ) : (
              <PlayIcon size={24} />
            )}
          </button>

          <button
            className="control-btn"
            onClick={skipTrack}
            title="Next track"
          >
            <SkipNextIcon size={24} />
          </button>

          <button
            className={`control-btn small ${isRepeat ? "active" : ""}`}
            onClick={toggleRepeat}
            title="Toggle repeat"
          >
            <RepeatIcon size={18} active={isRepeat} />
          </button>

          <button
            className={`control-btn small ${autoplay ? "active" : ""}`}
            onClick={toggleAutoplay}
            title="Toggle autoplay (related songs)"
          >
            <AutoplayIcon size={18} active={autoplay} />
          </button>
        </div>

        {/* Progress Bar Section */}
        <div className="progress-container">
          <span className="time-text">
            {currentSong ? formatTime(progress * currentSong.duration) : "0:00"}
          </span>
          <div
            className={`progress-bar${isLiveTrack ? " live-progress-bar" : ""}`}
            onClick={handleProgressClick}
            onPointerDown={handleProgressPointerDown}
            onPointerMove={handleProgressPointerMove}
            onPointerUp={() => { progressPointerRef.current = null; }}
          >
            <div className="progress-fill" style={{ width: `${displayProgress * 100}%` }} />
          </div>
          <span className="time-text">
            {currentSong ? (isLiveTrack ? "LIVE STREAM" : formatTime(currentSong.duration)) : "0:00"}
          </span>
        </div>
        {isRemixActive && <RemixDeckIndicators progress={progress} crossfadeProgress={crossfadeProgress} />}
      </div>

      {/* Player Utils Section */}
      <div className="player-utils">
        <div className="eq-container remix-settings">
          <button
            type="button"
            className={`util-btn studio-tool-btn remix-toggle ${isRemixMode ? "active" : ""}`}
            onClick={() => setRemixMode(!isRemixMode)}
            aria-pressed={isRemixMode}
            title="Toggle automatic remix crossfade"
          >
            Non-Stop Remix
          </button>
          {isRemixMode && (
            <div className="eq-popover studio-eq-popover remix-settings-popover">
              <label className="eq-preset-label">
                Language station
                <select
                  value={String(activeLanguage || "all").toLowerCase()}
                  onChange={(event) => startLanguageRemix(event.target.value)}
                >
                  {["all", "english", "hindi", "telugu", "punjabi", "tamil"].map((language) => (
                    <option key={language} value={language}>{language === "all" ? "All languages" : language}</option>
                  ))}
                </select>
              </label>
              <label className="eq-preset-label">
                Overlap
                <select value={remixOverlap} onChange={(event) => setRemixOverlap(event.target.value)}>
                  {[6, 10, 14].map((seconds) => <option key={seconds} value={seconds}>{seconds} seconds</option>)}
                </select>
              </label>
              <label className="eq-preset-label">
                Crossfade
                <select value={crossfadeStyle} onChange={(event) => setCrossfadeStyle(event.target.value)}>
                  <option value="equal-power">Smooth equal-power</option>
                  <option value="beat-drop">Beat-drop</option>
                </select>
              </label>
              {languageStation && (
                <span className="remix-station-status" role="status">
                  {languageStation.language} station · {languageStation.songs.length} tracks
                </span>
              )}
            </div>
          )}
        </div>
        <div className="eq-container">
          <button
            type="button"
            className={`util-btn studio-tool-btn ${isEqOpen || tempoPreset !== "original" ? "active" : ""}`}
            onClick={() => setIsEqOpen((open) => !open)}
            aria-expanded={isEqOpen}
            aria-label="Equalizer and Vibe / Tempo DSP"
          >
            {tempoPreset && tempoPreset !== "original"
              ? `EQ · ${(tempoPresets.find((p) => p.id === tempoPreset)?.label || tempoPreset).split(" ")[0]}`
              : "EQ & Vibe"}
          </button>
          {isEqOpen && (
            <div className="eq-popover studio-eq-popover">
              {tempoPresets.length > 0 && setTempoPreset && (
                <div className="tempo-dsp-section">
                  <div className="tempo-dsp-header">
                    <span>Vibe / Tempo</span>
                    {setDspBypass && (
                      <button
                        type="button"
                        className={`dsp-bypass-btn${dspBypass ? " bypassed" : ""}`}
                        onClick={() => setDspBypass(!dspBypass)}
                        aria-pressed={dspBypass}
                      >
                        {dspBypass ? "FX Bypassed" : "FX Active"}
                      </button>
                    )}
                  </div>
                  <div className="tempo-preset-grid" role="group" aria-label="Vibe and Tempo DSP presets">
                    {tempoPresets.map((preset) => (
                      <button
                        type="button"
                        key={preset.id}
                        className={`tempo-preset-btn${tempoPreset === preset.id ? " active" : ""}`}
                        aria-pressed={tempoPreset === preset.id}
                        onClick={() => setTempoPreset(preset.id)}
                      >
                        <strong>{preset.label}</strong>
                        <small>{preset.rate.toFixed(2)}x</small>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <label className="eq-preset-label">
                Preset
                <select value={eqPreset} onChange={(event) => setEqPreset(event.target.value)}>
                  {eqPreset === "Custom" && <option value="Custom">Custom</option>}
                  {eqPresets.map((preset) => <option key={preset} value={preset}>{preset}</option>)}
                </select>
              </label>
              {eqLabels.map((label, index) => (
                <div className="eq-slider" key={label}>
                  <label htmlFor={`eq-band-${index}`}>
                    <span>{label}</span>
                    <span>{Number(eqGains[index] || 0)} dB</span>
                  </label>
                  <input
                    id={`eq-band-${index}`}
                    type="range"
                    min="-12"
                    max="12"
                    step="1"
                    value={eqGains[index] || 0}
                    onChange={(event) => setEqBand(index, event.target.value)}
                  />
                </div>
              ))}
            </div>
          )}
        </div>
        {currentSong && (
          <>
            <button
              type="button"
              className={`studio-tool-btn switch-version-btn${isSwitchVersionOpen ? " active" : ""}`}
              onClick={() => setIsSwitchVersionOpen(true)}
              aria-expanded={isSwitchVersionOpen}
              aria-label="Switch Version"
              title="Switch stream version across Audius, Jamendo & Internet Archive"
            >
              Switch Version
            </button>
            <button
              type="button"
              className={`studio-tool-btn player-lyrics-button${isLyricsOpen && isNowPlayingOpen ? " active" : ""}`}
              onClick={() => {
                if (isNowPlayingOpen && isLyricsOpen) {
                  setIsLyricsOpen(false);
                  setIsNowPlayingOpen(false);
                } else {
                  setIsNowPlayingOpen(true);
                  setIsLyricsOpen(true);
                }
              }}
              aria-pressed={isLyricsOpen && isNowPlayingOpen}
              aria-label="Lyrics"
            >
              Lyrics{isLyricsSynced ? " •" : ""}
            </button>
            <button
              type="button"
              className={`studio-tool-btn player-queue-button${isNowPlayingOpen && !isLyricsOpen && !isDriveMode ? " active" : ""}`}
              onClick={() => {
                setIsLyricsOpen(false);
                setIsDriveMode(false);
                setIsNowPlayingOpen((open) => !open);
              }}
              aria-expanded={isNowPlayingOpen}
              aria-label="Up Next Queue"
            >
              Up Next ({Math.max(0, queue.filter((song) => song.id !== currentSong.id).length)})
            </button>
            <button
              type="button"
              className={`studio-tool-btn drive-mode-toggle${isDriveMode ? " active" : ""}`}
              onClick={() => {
                setIsNowPlayingOpen(true);
                setIsDriveMode((enabled) => !enabled);
              }}
              aria-pressed={isDriveMode}
            >
              {isDriveMode ? "Exit Drive" : "Drive Mode"}
            </button>
          </>
        )}
        <label className="player-option">
          <span>Sleep</span>
          <select
            className="player-option-select"
            value={sleepTimer}
            onChange={(event) => setSleepTimer(event.target.value)}
            aria-label="Sleep timer"
          >
            <option value="off">Off</option>
            <option value="15">15m</option>
            <option value="30">30m</option>
            <option value="45">45m</option>
            <option value="60">60m</option>
          </select>
        </label>
        <label className="player-option">
          <span>Speed</span>
          <select
            className="player-option-select"
            value={playbackRate}
            onChange={(event) => setPlaybackRate(Number(event.target.value))}
            aria-label="Playback speed"
          >
            <option value="0.85">0.85x</option>
            <option value="1">1.0x</option>
            <option value="1.15">1.15x</option>
            <option value="1.25">1.25x</option>
          </select>
        </label>
        {currentSong?.royaltyFree && (
          <button
            type="button"
            className="studio-tool-btn download-track-btn"
            onClick={handleDownload}
            title={`Download CC-licensed track (${currentSong.licenseUrl})`}
          >
            Download
          </button>
        )}
        {/* Volume Control */}
        <div className="volume-control">
          <button
            type="button"
            className="util-btn"
            onClick={toggleMute}
            aria-label={isMuted || volume === 0 ? "Unmute" : "Mute"}
            title={isMuted || volume === 0 ? "Unmute" : "Mute"}
          >
            {isMuted || volume === 0 ? (
              <MuteIcon size={20} />
            ) : (
              <VolumeIcon size={20} />
            )}
          </button>
          <div
            className="volume-bar"
            onClick={handleVolumeClick}
            onPointerDown={handleVolumePointerDown}
            onPointerMove={handleVolumePointerMove}
            onPointerUp={() => { volumePointerRef.current = null; }}
          >
            <div className="volume-fill" style={{ width: `${(isMuted ? 0 : volume) * 100}%` }} />
          </div>
        </div>
        {downloadError && <span className="download-error" role="status">{downloadError}</span>}
        {isNowPlayingOpen && (currentSong || isEqOpen) && createPortal(
          <div
            className="now-playing-overlay"
            role="presentation"
            onClick={closeNowPlaying}
            style={isNowPlayingOpen ? {
              display: "flex",
              position: "fixed",
              inset: 0,
              zIndex: 2000,
              alignItems: "center",
              justifyContent: "center",
              background: "rgb(0 0 0 / 0.78)",
              backdropFilter: "blur(18px)",
            } : undefined}
          >
            <section
              className={`now-playing-sheet${isDriveMode ? " drive-mode" : ""}`}
              role="dialog"
              aria-modal="true"
              aria-label="Now Playing"
              data-drive-mode={isDriveMode ? "true" : "false"}
              style={isDriveMode ? { paddingBottom: 36, maxHeight: "96vh" } : undefined}
              onClick={(event) => event.stopPropagation()}
            >
              <button
                type="button"
                className="sheet-close-btn"
                onClick={closeNowPlaying}
                aria-label="Close now playing"
              >
                ×
              </button>
              {currentSong ? (
                <>
                  <div className="sheet-drag-handle" aria-hidden="true" />
                  <CoverImage src={currentSong.image} alt="" className="sheet-backdrop-art" aria-hidden="true" />
                  <p className="sheet-eyebrow">Now Playing</p>
                  <CoverImage src={currentSong.image} alt="" className={`sheet-album-art ${isPlaying ? "is-playing" : "is-paused"}`} />
                  {isPlaying && (
                    <canvas
                      ref={sheetVisualizerRef}
                      className="sheet-visualizer"
                      aria-label="Live audio visualizer"
                    />
                  )}
                  <div className="sheet-track-heading">
                    <div>
                      <button type="button" className="sheet-track-title-link" onClick={() => onOpenAlbum?.({
                        id: currentSong.albumId,
                        title: currentSong.album,
                        artist: currentSong.artist,
                        artistId: currentSong.artistId,
                        image: currentSong.image,
                        source: currentSong.source,
                      })}>{currentSong.title}</button>
                      <button type="button" className="player-entity-link" onClick={() => onOpenMusician?.({ id: currentSong.artistId, name: currentSong.artist, source: currentSong.source })}>{currentSong.artist}</button>
                      {currentSong.album && (
                        <button type="button" className="player-entity-link sheet-album-link" onClick={() => onOpenAlbum?.({
                          id: currentSong.albumId,
                          title: currentSong.album,
                          artist: currentSong.artist,
                          artistId: currentSong.artistId,
                          image: currentSong.image,
                          source: currentSong.source,
                        })}>{currentSong.album}</button>
                      )}
                      {isRemixActive && (
                        <small className="live-dj-badge remix-live-badge">
                          ● LIVE DJ MIXING • {remixLanguageLabel} Non-Stop
                        </small>
                      )}
                      {isLiveTrack && (
                        <span
                          className="live-stream-badge"
                          title={`Live stream${hasExplicitDj ? ` hosted by ${djLabel}` : ""}`}
                          style={{ marginTop: 6 }}
                        >
                          LIVE STREAM{hasExplicitDj ? ` · ${djLabel}` : ""}
                        </span>
                      )}
                      {stallRecoveryState?.status && stallRecoveryState.status !== "idle" ? (
                        <div className={`stall-recovery-badge status-${stallRecoveryState.status}`} role="status" style={{ marginTop: 6 }}>
                          <span>{stallRecoveryState.message || "Recovering stream..."}</span>
                          {stallRecoveryState.status === "failed" && retryCurrentTrack && (
                            <button type="button" className="stall-retry-btn" onClick={retryCurrentTrack}>
                              Retry
                            </button>
                          )}
                        </div>
                      ) : (playbackState === "error" || playbackError) ? (
                        <div className="stall-recovery-badge status-failed" role="status" style={{ marginTop: 6 }}>
                          <span>{playbackError || "Playback unavailable"}</span>
                          {retryCurrentTrack && (
                            <button type="button" className="stall-retry-btn" onClick={retryCurrentTrack}>
                              Retry
                            </button>
                          )}
                        </div>
                      ) : (desiredPlaying && (playbackState === "loading" || playbackState === "buffering")) ? (
                        <div className="stall-recovery-badge status-buffering" role="status" style={{ marginTop: 6 }}>
                          <span>{playbackState === "loading" ? "Loading audio..." : "Buffering stream..."}</span>
                        </div>
                      ) : null}
                    </div>
                    <span
                      className="quality-source-pill"
                      title={`Active stream: ${sourceBadge} · ${qualityLabel}${currentSong.royaltyFree ? " · Creative Commons licensed" : ""}`}
                    >
                      {sourcePillLabel}
                    </span>
                    <button
                      type="button"
                      className={`sheet-favorite ${isFavorite ? "active" : ""}`}
                      onClick={() => toggleFavorite(currentSong)}
                      aria-label={isFavorite ? "Remove from liked songs" : "Add to liked songs"}
                    >
                      <HeartIcon size={20} filled={isFavorite} />
                    </button>
                    <OfflinePinButton song={currentSong} compact />
                  </div>
                  <div className="sheet-progress">
                    <div
                      className={`progress-bar${isLiveTrack ? " live-progress-bar" : ""}`}
                      onClick={handleProgressClick}
                      onPointerDown={handleProgressPointerDown}
                      onPointerMove={handleProgressPointerMove}
                      onPointerUp={() => { progressPointerRef.current = null; }}
                    >
                      <div className="progress-fill" style={{ width: `${displayProgress * 100}%` }} />
                    </div>
                    <div className="sheet-time-row">
                      <span>{formatTime(progress * (currentSong.duration || 0))}</span>
                      <span>{isLiveTrack ? "LIVE STREAM" : formatTime(currentSong.duration)}</span>
                    </div>
                  </div>
                  {isRemixActive && (
                    <RemixDeckIndicators progress={progress} crossfadeProgress={crossfadeProgress} />
                  )}
                  <div
                    className={`sheet-controls${isDriveMode ? " drive-mode-controls" : ""}`}
                    style={isDriveMode ? { justifyContent: "center", gap: 28, padding: "20px 0" } : undefined}
                  >
                    {!isDriveMode && (
                      <button type="button" className={`control-btn small ${isShuffle ? "active" : ""}`} onClick={toggleShuffle} aria-label="Toggle shuffle">
                        <ShuffleIcon size={18} active={isShuffle} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="control-btn"
                      onClick={playPrevious}
                      aria-label="Previous track"
                      style={isDriveMode ? { width: 64, height: 64 } : undefined}
                    ><SkipPrevIcon size={isDriveMode ? 32 : 24} /></button>
                    <button
                      type="button"
                      className="play-pause-btn"
                      onClick={togglePlayPause}
                      aria-label={isPlaying ? "Pause" : "Play"}
                      style={isDriveMode ? { width: 82, height: 82 } : undefined}
                    >
                      {isPlaying ? <PauseIcon size={isDriveMode ? 36 : 24} /> : <PlayIcon size={isDriveMode ? 36 : 24} />}
                    </button>
                    <button
                      type="button"
                      className="control-btn"
                      onClick={skipTrack}
                      aria-label="Next track"
                      style={isDriveMode ? { width: 64, height: 64 } : undefined}
                    ><SkipNextIcon size={isDriveMode ? 32 : 24} /></button>
                    {!isDriveMode && (
                      <button type="button" className={`control-btn small ${isRepeat ? "active" : ""}`} onClick={toggleRepeat} aria-label="Toggle repeat">
                        <RepeatIcon size={18} active={isRepeat} />
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <p className="sheet-eyebrow">Studio Equalizer</p>
                  <div className="sheet-no-track">
                    <h2>Make it sound like yours</h2>
                    <p>Choose a five-band preset or tune each frequency.</p>
                  </div>
                </>
              )}
              <div className="sheet-utilities">
                <button
                  type="button"
                  className={`sheet-eq-toggle remix-sheet-toggle${isRemixMode ? " active" : ""}`}
                  onClick={() => setRemixMode(!isRemixMode)}
                  aria-pressed={isRemixMode}
                >
                  {isRemixMode ? "Non-Stop Remix: On" : "Non-Stop Remix"}
                </button>
                {isRemixMode && (
                  <>
                    <label className="sheet-select">
                      Crossfade overlap
                      <select
                        value={remixOverlap}
                        onChange={(event) => setRemixOverlap(event.target.value)}
                        aria-label="Remix crossfade overlap"
                      >
                        {[6, 10, 14].map((seconds) => (
                          <option key={seconds} value={seconds}>{seconds} seconds</option>
                        ))}
                      </select>
                    </label>
                    <label className="sheet-select">
                      Crossfade curve
                      <select
                        value={crossfadeStyle}
                        onChange={(event) => setCrossfadeStyle(event.target.value)}
                        aria-label="Remix crossfade curve"
                      >
                        <option value="equal-power">Smooth equal-power</option>
                        <option value="beat-drop">Beat-drop</option>
                      </select>
                    </label>
                  </>
                )}
                <button
                  type="button"
                  className="sheet-eq-toggle drive-mode-toggle"
                  onClick={() => setIsDriveMode((enabled) => !enabled)}
                  aria-pressed={isDriveMode}
                >
                  {isDriveMode ? "Exit Drive Mode" : "Drive Mode"}
                </button>
                {currentSong && (
                  <>
                    <button
                      type="button"
                      className="sheet-eq-toggle switch-version-sheet-btn"
                      onClick={() => setIsSwitchVersionOpen(true)}
                      aria-expanded={isSwitchVersionOpen}
                    >
                      Switch Version
                    </button>
                    <button
                      type="button"
                      className={`sheet-eq-toggle${isLyricsOpen ? " active" : ""}`}
                      onClick={() => setIsLyricsOpen((open) => !open)}
                      aria-expanded={isLyricsOpen}
                    >
                      {isLyricsOpen ? "Hide lyrics" : "Lyrics"}
                    </button>
                  </>
                )}
                <label className="sheet-select">
                  Sleep timer
                  <select
                    value={sleepTimer}
                    onChange={(event) => setSleepTimer(event.target.value)}
                    aria-label="Sleep timer"
                  >
                    <option value="off">Off</option>
                    <option value="15">15 minutes</option>
                    <option value="30">30 minutes</option>
                    <option value="45">45 minutes</option>
                    <option value="60">60 minutes</option>
                  </select>
                </label>
                <label className="sheet-select">
                  Playback speed
                  <select
                    value={playbackRate}
                    onChange={(event) => setPlaybackRate(Number(event.target.value))}
                    aria-label="Playback speed"
                  >
                    <option value="0.85">0.85x</option>
                    <option value="1">1.0x</option>
                    <option value="1.15">1.15x</option>
                    <option value="1.25">1.25x</option>
                  </select>
                </label>
                <button
                  type="button"
                  className="sheet-eq-toggle"
                  onClick={() => setIsEqOpen((open) => !open)}
                  aria-expanded={isEqOpen}
                >
                  {isEqOpen ? "Hide EQ & Vibe" : "EQ & Vibe"}
                </button>
              </div>
              {isEqOpen && (
                <div className="sheet-eq-panel">
                  {tempoPresets.length > 0 && setTempoPreset && (
                    <div className="tempo-dsp-section">
                      <div className="tempo-dsp-header">
                        <span>Vibe / Tempo</span>
                        {setDspBypass && (
                          <button
                            type="button"
                            className={`dsp-bypass-btn${dspBypass ? " bypassed" : ""}`}
                            onClick={() => setDspBypass(!dspBypass)}
                            aria-pressed={dspBypass}
                          >
                            {dspBypass ? "FX Bypassed" : "FX Active"}
                          </button>
                        )}
                      </div>
                      <div className="tempo-preset-grid" role="group" aria-label="Vibe and Tempo DSP presets">
                        {tempoPresets.map((preset) => (
                          <button
                            type="button"
                            key={preset.id}
                            className={`tempo-preset-btn${tempoPreset === preset.id ? " active" : ""}`}
                            aria-pressed={tempoPreset === preset.id}
                            onClick={() => setTempoPreset(preset.id)}
                          >
                            <strong>{preset.label}</strong>
                            <small>{preset.rate.toFixed(2)}x</small>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className="quick-eq-presets" aria-label="Equalizer presets">
                    {[["Flat", "Flat"], ["Extreme Bass", "Bass"], ["Club / EDM", "Club"], ["Vocal Clarity", "Vocal"]].map(([preset, label]) => (
                      <button
                        type="button"
                        key={preset}
                        className={eqPreset === preset ? "active" : ""}
                        onClick={() => setEqPreset(preset)}
                        aria-pressed={eqPreset === preset}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <label className="eq-preset-label">
                    Bass &amp; studio presets
                    <select value={eqPreset} onChange={(event) => setEqPreset(event.target.value)}>
                      {eqPreset === "Custom" && <option value="Custom">Custom</option>}
                      {eqPresets.map((preset) => <option key={preset} value={preset}>{preset}</option>)}
                    </select>
                  </label>
                  <div className="sheet-eq-bands">
                    {eqLabels.map((label, index) => (
                      <div className="eq-slider" key={label}>
                        <label htmlFor={`sheet-eq-band-${index}`}>
                          <span>{label}</span>
                          <span>{Number(eqGains[index] || 0)} dB</span>
                        </label>
                        <input
                          id={`sheet-eq-band-${index}`}
                          type="range"
                          min="-12"
                          max="12"
                          step="1"
                          value={eqGains[index] || 0}
                          onChange={(event) => setEqBand(index, event.target.value)}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {isLyricsOpen && currentSong && (
                <section
                  ref={lyricsContainerRef}
                  className="sheet-queue lyrics-drawer"
                  aria-label="Lyrics"
                >
                  <div
                    className="lyrics-drawer-header"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      marginBottom: 8,
                    }}
                  >
                    <h3 style={{ margin: 0 }}>Lyrics</h3>
                    {lyricsStatus === "ready" && (
                      <span
                        className={`lyrics-mode-badge ${isLyricsSynced ? "synced" : "plain"}`}
                      >
                        {isLyricsSynced ? "Live Synced · LRCLIB" : "Plain · LRCLIB"}
                      </span>
                    )}
                  </div>
                  {lyricsStatus === "loading" && <p>Finding lyrics…</p>}
                  {lyricsStatus === "error" && <p>Lyrics are unavailable right now.</p>}
                  {lyricsStatus === "empty" && <p>No lyrics were found for this track.</p>}
                  {lyrics.map((line, index) => (
                    <button
                      type="button"
                      key={`${line.time ?? "plain"}-${index}`}
                      className={`lyric-line${index === activeLyricIndex ? " active" : ""}`}
                      ref={(element) => { lyricLineRefs.current[index] = element; }}
                      onClick={() => {
                        if (line.time != null && Number(currentSong.duration) > 0) {
                          const nextProgress = Math.max(0, Math.min(1, line.time / currentSong.duration));
                          onSeek?.(nextProgress);
                          setProgress(nextProgress);
                        }
                      }}
                      title={line.time != null ? `Jump to ${formatTime(line.time)}` : undefined}
                      aria-current={index === activeLyricIndex ? "true" : undefined}
                      style={{
                        cursor: line.time == null || !currentSong.duration ? "default" : "pointer",
                      }}
                    >
                      {line.time != null && (
                        <span className="lyric-timestamp">{formatTime(line.time)}</span>
                      )}
                      <span className="lyric-text">{line.text}</span>
                    </button>
                  ))}
                </section>
              )}
              {currentSong && (
                <details className="sheet-queue" open={!isLyricsOpen}>
                  <summary>Up next <span>{queue.filter((song) => song.id !== currentSong.id).length} tracks · Meld Scored</span></summary>
                  {queue.filter((song) => song.id !== currentSong.id).map((song, index, visibleQueue) => (
                    <div className="queue-track-row" key={song.id}>
                      <button
                        type="button"
                        onClick={() => playSong(song, queue)}
                        style={{ display: "flex", flex: 1, minWidth: 0, border: 0, background: "transparent", color: "inherit", textAlign: "left", cursor: "pointer" }}
                      >
                        <CoverImage src={song.image} alt="" loading="lazy" />
                        <span><strong>{song.title}</strong><small>{song.artist}</small></span>
                      </button>
                      <button
                        type="button"
                        aria-label={`Move ${song.title} up`}
                        disabled={index === 0}
                        onClick={() => reorderQueue(song.id, visibleQueue[index - 1]?.id)}
                      >↑</button>
                      <button
                        type="button"
                        aria-label={`Move ${song.title} down`}
                        disabled={index === visibleQueue.length - 1}
                        onClick={() => reorderQueue(visibleQueue[index + 1]?.id, song.id)}
                      >↓</button>
                      <button
                        type="button"
                        aria-label={`Remove ${song.title} from queue`}
                        onClick={() => removeFromQueue(song.id)}
                      >×</button>
                    </div>
                  ))}
                  {queue.filter((song) => song.id !== currentSong.id).length === 0 && (
                    <p className="queue-empty">Add a track to hear what plays next.</p>
                  )}
                </details>
              )}
            </section>
          </div>,
          document.body,
        )}
        {isSwitchVersionOpen && currentSong && createPortal(
          <div
            className="meld-drawer-overlay"
            role="presentation"
            onClick={() => setIsSwitchVersionOpen(false)}
          >
            <section
              className="meld-drawer switch-version-drawer"
              role="dialog"
              aria-modal="true"
              aria-label="Switch Version or Re-Match Stream"
              onClick={(event) => event.stopPropagation()}
            >
              <header className="meld-drawer-header">
                <div>
                  <p className="eyebrow">MELD STREAM MATCHER</p>
                  <h2>Switch Version / Re-Match Stream</h2>
                  <p className="meld-drawer-sub">
                    {currentSong.title} · {currentSong.artist}
                  </p>
                </div>
                <div className="meld-drawer-header-actions">
                  <button
                    type="button"
                    className="meld-rematch-btn"
                    onClick={() => loadAlternativeStreams(currentSong)}
                    disabled={alternativesLoading}
                  >
                    {alternativesLoading ? "Scanning..." : "↻ Re-Match"}
                  </button>
                  <button
                    type="button"
                    className="meld-drawer-close"
                    onClick={() => setIsSwitchVersionOpen(false)}
                    aria-label="Close Switch Version drawer"
                  >
                    ×
                  </button>
                </div>
              </header>
              {switchStatusMessage && (
                <p className="meld-switch-status" role="status">{switchStatusMessage}</p>
              )}
              <div className="meld-alternatives-list">
                {alternativesLoading && alternatives.length === 0 ? (
                  <div className="meld-alternatives-loading" role="status">
                    Scanning Audius, Jamendo, and Internet Archive for matching streams...
                  </div>
                ) : alternatives.length === 0 ? (
                  <div className="meld-alternatives-empty">
                    No alternative streams matched right now. Try Re-Match to search again.
                  </div>
                ) : (
                  alternatives.map((alt) => {
                    const isCurrent = alt.id === currentSong.id || alt.url === currentSong.url;
                    const isBusy = switchingVersionId === (alt.id || alt.url);
                    return (
                      <button
                        type="button"
                        key={`${alt.id}-${alt.url}`}
                        className={`meld-alternative-row${isCurrent ? " is-current" : ""}${alt.isPinned ? " is-pinned" : ""}`}
                        onClick={() => handleSelectAlternative(alt)}
                        disabled={Boolean(switchingVersionId)}
                      >
                        <img
                          src={alt.image || FALLBACK_COVER}
                          alt=""
                          onError={handleCoverError}
                          className="meld-alt-cover"
                        />
                        <div className="meld-alt-info">
                          <strong>{alt.title}</strong>
                          <small>{alt.artist}</small>
                          <div className="meld-alt-badges">
                            <span className="song-source-badge source-license-pill">
                              {formatSourceBadge(alt)}
                            </span>
                            <span className="meld-alt-quality">
                              {formatStreamQualityLabel(alt)}
                            </span>
                            <span className="meld-alt-duration">
                              {alt.duration ? formatTime(alt.duration) : "Stream"}
                            </span>
                          </div>
                        </div>
                        <span className="meld-alt-action">
                          {isBusy
                            ? "Pinning..."
                            : isCurrent
                              ? (alt.isPinned ? "Active · Pinned" : "Active")
                              : alt.isPinned
                                ? "Pinned"
                                : "Use & Pin"}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </section>
          </div>,
          document.body,
        )}
      </div>
      <div className={`mobile-mini-player layout-${miniPlayerLayout || "floating-pill"}`} data-mini-player-layout={miniPlayerLayout || "floating-pill"}>
        <div className="mini-player-progress" aria-hidden="true"><span style={{ width: `${progress * 100}%` }} /></div>
        <button
          type="button"
          className="mini-player-open"
          onClick={currentSong ? openNowPlayingSheet : () => onNavigate("home")}
          aria-label={currentSong ? "Open now playing" : "Go to Home"}
        >
          {currentSong?.image ? (
            <CoverImage src={currentSong.image} alt="" />
          ) : (
            <span className="mini-player-placeholder" aria-hidden="true">♫</span>
          )}
          <span>
            <strong>{currentSong?.title || "Your soundtrack starts here"}</strong>
            <small>{currentSong?.artist || "Explore open music"}</small>
          </span>
        </button>
        <button
          type="button"
          className="mini-player-play"
          onClick={currentSong ? togglePlayPause : () => onNavigate("home")}
          disabled={!currentSong}
          aria-label={isPlaying ? "Pause" : "Play"}
        >
          {isPlaying ? <PauseIcon size={19} /> : <PlayIcon size={19} />}
        </button>
        <button
          type="button"
          className="mini-player-next"
          onClick={skipTrack}
          disabled={!currentSong}
          aria-label="Next track"
        >
          <SkipNextIcon size={20} />
        </button>
      </div>
      <nav className="mobile-tab-bar" aria-label="Mobile navigation">
        {[
          { id: "home", label: "Home", icon: "⌂" },
          { id: "latest", label: "Latest", icon: "✦" },
          { id: "albums", label: "Albums", icon: "▣" },
          { id: "musicians", label: "Musicians", icon: "♫" },
          { id: "search", label: "Search", icon: "⌕" },
          { id: "library", label: "Library", icon: "♡" },
        ].map((tab) => (
          <button
            type="button"
            className={`mobile-tab-item ${
              activeNav === tab.id
              || (tab.id === "library" && ["liked", "history"].includes(activeNav))
                ? "active"
                : ""
            }`}
            key={tab.id}
            onClick={() => onNavigate(tab.id)}
            aria-label={tab.label}
          >
            <span className="mobile-tab-icon" aria-hidden="true">{tab.icon}</span>
            <span>{tab.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
};

export default PlayerBar;