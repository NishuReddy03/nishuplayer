import React from "react";
import { useMusicStoreWithActions } from "../store";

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

const AutoplayIcon = ({ size = 24, active = false }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill={active ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2">
    <circle cx="12" cy="12" r="10" />
    <path d="M10 8l6 4-6 4V8z" fill={active ? "white" : "currentColor"} />
  </svg>
);

const PlayerBar = ({
  analyserNode,
  eqPreset,
  eqPresets = [],
  eqGains = [],
  eqLabels = [],
  setEqBand,
  setEqPreset,
}) => {
  const localFilesInputRef = React.useRef(null);
  const sleepTimerRef = React.useRef(null);
  const visualizerRef = React.useRef(null);
  const {
    currentSong,
    isPlaying,
    volume,
    playbackRate,
    progress,
    isShuffle,
    isRepeat,
    autoplay,
    favoriteSongs,
    activeAudioQuality,
    togglePlayPause,
    playNext,
    playPrevious,
    setVolume,
    toggleShuffle,
    toggleRepeat,
    toggleAutoplay,
    toggleFavorite,
    playLocalFiles,
    pausePlayback,
    setPlaybackRate,
    setProgress,
    seekTo,
  } = useMusicStoreWithActions();
  const [sleepTimer, setSleepTimer] = React.useState("off");
  const [isEqOpen, setIsEqOpen] = React.useState(false);
  const [isNowPlayingOpen, setIsNowPlayingOpen] = React.useState(false);
  const [downloadError, setDownloadError] = React.useState("");

  React.useEffect(() => {
    window.clearTimeout(sleepTimerRef.current);
    if (sleepTimer === "off") return undefined;

    sleepTimerRef.current = window.setTimeout(() => {
      pausePlayback();
      setSleepTimer("off");
    }, Number(sleepTimer) * 60 * 1000);

    return () => window.clearTimeout(sleepTimerRef.current);
  }, [sleepTimer, pausePlayback]);

  React.useEffect(() => {
    if (!isNowPlayingOpen) return undefined;
    const previousOverflow = document.body.style.overflow;
    const handleKeyDown = (event) => {
      if (event.key === "Escape") setIsNowPlayingOpen(false);
    };
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isNowPlayingOpen]);

  React.useEffect(() => {
    const canvas = visualizerRef.current;
    if (!canvas || !analyserNode || !isPlaying) return undefined;

    const context = canvas.getContext("2d");
    if (!context) return undefined;
    const frequencyData = new Uint8Array(analyserNode.frequencyBinCount);
    let animationFrame = 0;

    const draw = () => {
      const bounds = canvas.getBoundingClientRect();
      const pixelRatio = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(bounds.width * pixelRatio) || canvas.height !== Math.round(bounds.height * pixelRatio)) {
        canvas.width = Math.round(bounds.width * pixelRatio);
        canvas.height = Math.round(bounds.height * pixelRatio);
      }

      context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
      context.clearRect(0, 0, bounds.width, bounds.height);
      analyserNode.getByteFrequencyData(frequencyData);
      const bars = Math.min(48, Math.floor(bounds.width / 4));
      const gap = 2;
      const barWidth = bars ? Math.max(1, (bounds.width - gap * (bars - 1)) / bars) : 0;
      const gradient = context.createLinearGradient(0, bounds.height, 0, 0);
      gradient.addColorStop(0, "#1db954");
      gradient.addColorStop(1, "#80ffbd");
      context.fillStyle = gradient;

      for (let index = 0; index < bars; index += 1) {
        const frequencyIndex = Math.floor(((index + 1) / bars) ** 2 * (frequencyData.length - 1));
        const height = Math.max(2, (frequencyData[frequencyIndex] / 255) * bounds.height);
        context.fillRect(index * (barWidth + gap), bounds.height - height, barWidth, height);
      }
      animationFrame = window.requestAnimationFrame(draw);
    };

    animationFrame = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(animationFrame);
  }, [analyserNode, isPlaying]);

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

  const handleVolumeClick = (e) => {
    const volumeBar = e.currentTarget;
    const clickX = e.clientX - volumeBar.getBoundingClientRect().left;
    const width = volumeBar.getBoundingClientRect().width;
    if (!width) return;
    const newVolume = Math.max(0, Math.min(1, clickX / width));
    setVolume(newVolume);
  };

  const isFavorite = currentSong ? favoriteSongs.some((s) => s.id === currentSong.id) : false;
  const qualityLabel = activeAudioQuality?.lossless
    ? `Lossless${activeAudioQuality.format ? ` · ${activeAudioQuality.format}` : ""}`
    : activeAudioQuality?.bitrate
      ? `${activeAudioQuality.bitrate}kbps${activeAudioQuality.bitrate >= 320 ? " HQ" : ""}`
      : activeAudioQuality?.format || "Quality unknown";
  const sourceLabel = currentSong?.source
    || (currentSong?.local ? "Local" : currentSong?.id?.startsWith("jam-") ? "Jamendo" : "JioSaavn");
  const sourcePillLabel = `${qualityLabel}${currentSong?.royaltyFree ? " CC" : sourceLabel ? ` ${sourceLabel}` : ""}`;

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
    if (window.matchMedia("(max-width: 768px)").matches) setIsNowPlayingOpen(true);
  };

  return (
    <div className="playerbar">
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
              <img src={currentSong.image} alt="" className="album-art-placeholder" />
            </button>
            <div className="song-info">
              <div className="song-title-row">
                <div className="song-title text-ellipsis">{currentSong.title}</div>
                <span
                  className="quality-source-pill"
                  title={`Active stream: ${qualityLabel}${activeAudioQuality?.format ? ` ${activeAudioQuality.format}` : ""} · ${sourceLabel}${currentSong.royaltyFree ? " · Creative Commons licensed" : ""}`}
                >
                  {sourcePillLabel}
                </span>
              </div>
              <div className="song-artist text-ellipsis">{currentSong.artist}</div>
            </div>
            <button
              className="heart-btn"
              onClick={() => toggleFavorite(currentSong)}
              title={isFavorite ? "Remove from favorites" : "Add to favorites"}
            >
              <HeartIcon size={16} filled={isFavorite} />
            </button>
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
            onClick={playNext}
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
          <div className="progress-bar" onClick={handleProgressClick}>
            <div className="progress-fill" style={{ width: `${progress * 100}%` }} />
          </div>
          <span className="time-text">
            {currentSong ? formatTime(currentSong.duration) : "0:00"}
          </span>
        </div>
      </div>

      {/* Player Utils Section */}
      <div className="player-utils">
        <div className="eq-container">
          <button
            type="button"
            className={`util-btn studio-tool-btn ${isEqOpen ? "active" : ""}`}
            onClick={() => setIsEqOpen((open) => !open)}
            aria-expanded={isEqOpen}
            aria-label="Equalizer presets and bands"
          >
            EQ
          </button>
          {isEqOpen && (
            <div className="eq-popover studio-eq-popover">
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
        <button
          className="util-btn studio-tool-btn add-audio-btn"
          type="button"
          title="Add local FLAC, WAV, or MP3 files"
          onClick={() => localFilesInputRef.current?.click()}
          style={{
            display: "inline-flex",
            alignItems: "center",
            marginRight: 12,
            color: "var(--color-text-secondary)",
            cursor: "pointer",
            fontSize: "0.75rem",
            whiteSpace: "nowrap",
          }}
        >
          Add audio
        </button>
        <input
          ref={localFilesInputRef}
          type="file"
          accept=".flac,.wav,.mp3,audio/flac,audio/wav,audio/mpeg"
          multiple
          aria-label="Add local FLAC, WAV, or MP3 files"
          style={{ display: "none" }}
          onChange={(event) => {
            playLocalFiles(event.target.files);
            event.target.value = "";
          }}
        />
        {/* Volume Control */}
        <div className="volume-control">
          <button
            className="util-btn"
            onClick={() => setVolume(volume === 0 ? 1 : 0)}
            title={volume === 0 ? "Unmute" : "Mute"}
          >
            {volume === 0 ? (
              <MuteIcon size={20} />
            ) : (
              <VolumeIcon size={20} />
            )}
          </button>
          <div className="volume-bar" onClick={handleVolumeClick}>
            <div className="volume-fill" style={{ width: `${volume * 100}%` }} />
          </div>
        </div>
        {downloadError && <span className="download-error" role="status">{downloadError}</span>}
        {isNowPlayingOpen && currentSong && (
          <div
            className="now-playing-overlay"
            role="presentation"
            onClick={() => setIsNowPlayingOpen(false)}
          >
            <section
              className="now-playing-sheet"
              role="dialog"
              aria-modal="true"
              aria-label="Now Playing"
              onClick={(event) => event.stopPropagation()}
            >
              <button
                type="button"
                className="sheet-close-btn"
                onClick={() => setIsNowPlayingOpen(false)}
                aria-label="Close now playing"
              >
                ×
              </button>
              <p className="sheet-eyebrow">Now Playing</p>
              <img src={currentSong.image} alt="" className="sheet-album-art" />
              <div className="sheet-track-heading">
                <div>
                  <h2>{currentSong.title}</h2>
                  <p>{currentSong.artist}</p>
                </div>
                <span className="quality-source-pill">{sourcePillLabel}</span>
              </div>
              <div className="sheet-progress">
                <div className="progress-bar" onClick={handleProgressClick}>
                  <div className="progress-fill" style={{ width: `${progress * 100}%` }} />
                </div>
                <div className="sheet-time-row">
                  <span>{formatTime(progress * currentSong.duration)}</span>
                  <span>{formatTime(currentSong.duration)}</span>
                </div>
              </div>
              <div className="sheet-controls">
                <button type="button" className="control-btn" onClick={playPrevious} aria-label="Previous track"><SkipPrevIcon /></button>
                <button type="button" className="play-pause-btn" onClick={togglePlayPause} aria-label={isPlaying ? "Pause" : "Play"}>
                  {isPlaying ? <PauseIcon /> : <PlayIcon />}
                </button>
                <button type="button" className="control-btn" onClick={playNext} aria-label="Next track"><SkipNextIcon /></button>
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
};

export default PlayerBar;