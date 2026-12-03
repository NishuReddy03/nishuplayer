import React from "react";
import {
  getOfflineAudioObjectUrl,
  releaseOfflineAudioObjectUrl,
} from "../utils/offlineCache.js";

export const EQ_PRESETS = {
  Flat: [0, 0, 0, 0, 0],
  "Extreme Bass": [8, 7, 1, 0, 0],
  "Club / EDM": [5, 4, 0, 3, 4],
  "Vocal Clarity": [-3, -1, 2, 4, 2],
  "Studio Hi-Fi": [1, 1, 0, 1, 2],
};

const EQ_FREQUENCIES = [60, 150, 1000, 4000, 12000];
const EQ_LABELS = [
  "60 Hz Sub-Bass",
  "150 Hz Bass Boost",
  "1 kHz Mid",
  "4 kHz Presence",
  "12 kHz Brilliance",
];

export const useAudio = () => {
  const audioRef = React.useRef(null);
  const audioContextRef = React.useRef(null);
  const gainNodeRef = React.useRef(null);
  const sourceNodeRef = React.useRef(null);
  const eqNodesRef = React.useRef([]);
  const analyserNodeRef = React.useRef(null);
  const compressorNodeRef = React.useRef(null);
  const nativeFallbackUrlRef = React.useRef("");
  const bypassWebAudioRef = React.useRef(false);
  const volumeRef = React.useRef(1);
  const audioErrorHandlerRef = React.useRef(null);
  const sourceRequestIdRef = React.useRef(0);
  const offlineSourceUrlRef = React.useRef("");
  const sourceReadyPromiseRef = React.useRef(Promise.resolve());

  const [isAudioContextReady, setIsAudioContextReady] = React.useState(false);
  const [isMobileAudioBlocked, setIsMobileAudioBlocked] = React.useState(false);
  const [userInteracted, setUserInteracted] = React.useState(false);
  const [isUsingWebAudio, setIsUsingWebAudio] = React.useState(false);
  const [eqPreset, setEqPresetState] = React.useState("Flat");
  const [eqGains, setEqGains] = React.useState(EQ_PRESETS.Flat);

  // Detect mobile devices - improved detection
  const isMobile = React.useMemo(() => {
    const userAgent = navigator.userAgent.toLowerCase();
    const isMobileDevice = /android|webos|iphone|ipad|ipod|blackberry|iemobile|opera mini/i.test(userAgent) ||
                          (window.innerWidth <= 768 && window.innerHeight <= 1024);

    // Also check for touch capability
    const hasTouch = 'ontouchstart' in window || navigator.maxTouchPoints > 0;

    return isMobileDevice || hasTouch;
  }, []);

  const connectAudioSource = React.useCallback(() => {
    const audio = audioRef.current;
    const context = audioContextRef.current;
    if (!audio || !context || context.state !== "running" || !eqNodesRef.current[0] || sourceNodeRef.current || bypassWebAudioRef.current) return;

    try {
      sourceNodeRef.current = context.createMediaElementSource(audio);
      sourceNodeRef.current.connect(eqNodesRef.current[0]);
      gainNodeRef.current.gain.value = audio.volume * 0.5;
      audio.volume = 1;
    } catch (error) {
      console.warn("Web Audio connection failed; using native audio playback.", error);
      bypassWebAudioRef.current = true;
      audio.dataset.nativeFallback = "true";
      audio.removeAttribute("crossorigin");
      audio.load();
    }
  }, []);

  // Initialize a shared, peak-controlled graph on both mobile and desktop.
  const initializeWebAudio = React.useCallback(async () => {
    if (audioContextRef.current) return true;

    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) {
        console.warn("Web Audio API not supported, falling back to HTML5 Audio");
        setIsUsingWebAudio(false);
        return false;
      }

      audioContextRef.current = new AudioContextClass();
      gainNodeRef.current = audioContextRef.current.createGain();
      eqNodesRef.current = EQ_FREQUENCIES.map((frequency, index) => {
        const filter = audioContextRef.current.createBiquadFilter();
        filter.type = index === 0 ? "lowshelf" : index === 4 ? "highshelf" : "peaking";
        filter.frequency.value = frequency;
        if (filter.type === "peaking") filter.Q.value = 0.8;
        return filter;
      });

      analyserNodeRef.current = audioContextRef.current.createAnalyser();
      analyserNodeRef.current.fftSize = 2048;
      analyserNodeRef.current.smoothingTimeConstant = 0.82;

      compressorNodeRef.current = audioContextRef.current.createDynamicsCompressor();
      compressorNodeRef.current.threshold.value = -12;
      compressorNodeRef.current.knee.value = 6;
      compressorNodeRef.current.ratio.value = 6;
      compressorNodeRef.current.attack.value = 0.003;
      compressorNodeRef.current.release.value = 0.15;

      eqNodesRef.current.forEach((node, index) => {
        node.gain.value = EQ_PRESETS.Flat[index];
        if (index < eqNodesRef.current.length - 1) node.connect(eqNodesRef.current[index + 1]);
      });
      eqNodesRef.current[eqNodesRef.current.length - 1].connect(compressorNodeRef.current);
      compressorNodeRef.current.connect(analyserNodeRef.current);
      analyserNodeRef.current.connect(gainNodeRef.current);
      gainNodeRef.current.connect(audioContextRef.current.destination);
      gainNodeRef.current.gain.value = 0.5;

      setIsUsingWebAudio(true);
      return true;
    } catch (error) {
      console.error("Failed to initialize Web Audio API:", error);
      setIsUsingWebAudio(false);
      return false;
    }
  }, [connectAudioSource]);

  const setEqBand = React.useCallback((index, gain) => {
    if (index < 0 || index >= EQ_FREQUENCIES.length) return;
    const clampedGain = Math.max(-12, Math.min(12, Number(gain) || 0));
    const node = eqNodesRef.current[index];
    if (node && audioContextRef.current) {
      node.gain.setTargetAtTime(clampedGain, audioContextRef.current.currentTime, 0.025);
    }
    setEqGains((current) => current.map((value, band) => band === index ? clampedGain : value));
    setEqPresetState("Custom");
  }, []);

  const setEqPreset = React.useCallback((presetName) => {
    const preset = EQ_PRESETS[presetName];
    if (!preset) return;
    const now = audioContextRef.current?.currentTime || 0;
    eqNodesRef.current.forEach((node, index) => {
      node.gain.setTargetAtTime(preset[index], now, 0.04);
    });
    setEqGains(preset);
    setEqPresetState(presetName);
  }, []);

  // Resume AudioContext on user interaction
  const resumeAudioContext = React.useCallback(async () => {
    if (!audioContextRef.current) return false;

    try {
      if (audioContextRef.current.state === 'suspended') {
        await audioContextRef.current.resume();
        console.log("AudioContext resumed");
      }
      setIsAudioContextReady(true);
      setUserInteracted(true);
      return true;
    } catch (error) {
      console.error("Failed to resume AudioContext:", error);
      return false;
    }
  }, []);

  // Resume the shared audio graph directly from a user gesture on every platform.
  React.useEffect(() => {
    const handleUserInteraction = async () => {
      setUserInteracted(true);

      // Initialize Web Audio if not already done
      if (!isUsingWebAudio) {
        await initializeWebAudio();
      }

      // Resume AudioContext
      await resumeAudioContext();

      // Remove listeners after first interaction
      document.removeEventListener('touchstart', handleUserInteraction);
      document.removeEventListener('touchend', handleUserInteraction);
      document.removeEventListener('click', handleUserInteraction);
      document.removeEventListener('keydown', handleUserInteraction);
    };

    // Add multiple event listeners for better mobile support
    document.addEventListener('touchstart', handleUserInteraction, { once: true });
    document.addEventListener('touchend', handleUserInteraction, { once: true });
    document.addEventListener('click', handleUserInteraction, { once: true });
    document.addEventListener('keydown', handleUserInteraction, { once: true });

    return () => {
      document.removeEventListener('touchstart', handleUserInteraction);
      document.removeEventListener('click', handleUserInteraction);
      document.removeEventListener('touchend', handleUserInteraction);
      document.removeEventListener('keydown', handleUserInteraction);
    };
  }, [initializeWebAudio, resumeAudioContext]);

  // Initialize audio element
  React.useEffect(() => {
    if (!audioRef.current) {
      const audio = new Audio();
      audio.preload = "auto";
      audio.volume = 1;
      audio.crossOrigin = "anonymous";

      audio.addEventListener("canplay", connectAudioSource);
      const handleAudioError = () => {
        const sourceUrl = audio.currentSrc || audio.src;
        if (audio.hasAttribute("crossorigin") && nativeFallbackUrlRef.current !== sourceUrl) {
          nativeFallbackUrlRef.current = sourceUrl;
          bypassWebAudioRef.current = true;
          audio.dataset.nativeFallback = "true";
          if (sourceNodeRef.current && gainNodeRef.current && audioContextRef.current) {
            try {
              sourceNodeRef.current.disconnect();
              sourceNodeRef.current.connect(gainNodeRef.current);
              gainNodeRef.current.gain.value = volumeRef.current * 0.5;
            } catch (error) {
              console.warn("Could not bypass the equalizer for this stream:", error);
            }
          }
          audio.removeAttribute("crossorigin");
          audio.load();
          return;
        }
        console.warn("Audio stream failed:", audio.error?.message);
        if (isMobile) {
          setIsMobileAudioBlocked(true);
        }
      };
      audioErrorHandlerRef.current = handleAudioError;
      audio.addEventListener("error", handleAudioError);

      audioRef.current = audio;
    }

    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = "";
        if (offlineSourceUrlRef.current) {
          releaseOfflineAudioObjectUrl(offlineSourceUrlRef.current);
          offlineSourceUrlRef.current = "";
        }
        audioRef.current.removeEventListener("canplay", connectAudioSource);
        if (audioErrorHandlerRef.current) audioRef.current.removeEventListener("error", audioErrorHandlerRef.current);
        audioErrorHandlerRef.current = null;
        audioRef.current = null;
      }
      if (audioContextRef.current) {
        audioContextRef.current.close();
        audioContextRef.current = null;
      }
      eqNodesRef.current = [];
      analyserNodeRef.current = null;
    };
  }, [connectAudioSource, isMobile]);

  // Set audio source
  const setAudioSource = React.useCallback((source) => {
    const song = typeof source === "string" ? { url: source } : source;
    if (!audioRef.current || !song?.url) return;
    const requestId = ++sourceRequestIdRef.current;
    audioRef.current.pause();
    sourceReadyPromiseRef.current = (async () => {
      let playbackUrl = song.url.replace(/^http:\/\//i, "https://");
      let nextOfflineSourceUrl = "";

      if (!song.url.startsWith("blob:") && navigator.onLine === false && "caches" in globalThis) {
        try {
          const cachedUrl = await getOfflineAudioObjectUrl(song.url, song.id);
          if (cachedUrl) {
            playbackUrl = cachedUrl;
            nextOfflineSourceUrl = song.url;
          } else {
            console.warn(`Track is not available offline: ${song.title || song.url}`);
          }
        } catch (error) {
          console.warn("Could not resolve offline audio; using the network source:", error);
        }
      }

      if (requestId !== sourceRequestIdRef.current || !audioRef.current) {
        if (nextOfflineSourceUrl) releaseOfflineAudioObjectUrl(nextOfflineSourceUrl);
        return;
      }
      if (offlineSourceUrlRef.current && offlineSourceUrlRef.current !== nextOfflineSourceUrl) {
        releaseOfflineAudioObjectUrl(offlineSourceUrlRef.current);
      }
      offlineSourceUrlRef.current = nextOfflineSourceUrl;
      if (bypassWebAudioRef.current && sourceNodeRef.current && eqNodesRef.current[0]) {
        try {
          sourceNodeRef.current.disconnect();
          sourceNodeRef.current.connect(eqNodesRef.current[0]);
        } catch (error) {
          console.warn("Could not reconnect the equalizer for this stream:", error);
        }
      }
      bypassWebAudioRef.current = false;
      nativeFallbackUrlRef.current = "";
      delete audioRef.current.dataset.nativeFallback;
      audioRef.current.crossOrigin = "anonymous";
      audioRef.current.src = playbackUrl;
      audioRef.current.load();
    })();
    return sourceReadyPromiseRef.current;
  }, []);

  // Play audio with user interaction handling
  const play = React.useCallback(async () => {
    if (!audioRef.current) {
      console.error("No audio element available");
      return false;
    }
    await sourceReadyPromiseRef.current;

    // AudioContext must be resumed by the user's play interaction on each platform.
    if (isMobile) {
      if (!userInteracted) {
        console.warn("Mobile: Waiting for user interaction before playing audio");
        setIsMobileAudioBlocked(true);
        return false;
      }

    }

    await initializeWebAudio();
    if (audioContextRef.current) {
      const resumed = audioContextRef.current.state === "running" || await resumeAudioContext();
      if (resumed) connectAudioSource();
    }

    // Wait for audio to be ready if it's not loaded yet
    if (audioRef.current.readyState < 2) { // HAVE_CURRENT_DATA or higher
      await new Promise((resolve, reject) => {
        const onCanPlay = () => {
          audioRef.current.removeEventListener("canplay", onCanPlay);
          resolve();
        };
        audioRef.current.addEventListener("canplay", onCanPlay);
        
        // Faster timeout for mobile (5s) to prevent UI hang
        setTimeout(resolve, 5000);
      });
    }

    try {
      // Check if we need user interaction
      if (audioRef.current.paused || audioRef.current.ended) {
        await audioRef.current.play();
        console.log("Audio started playing");

        // On mobile, verify audio is actually working
        if (isMobile) {
          setTimeout(() => {
            if (audioRef.current && !audioRef.current.paused) {
              // Check if audio context is running for Web Audio
              if (isUsingWebAudio) {
                if (audioContextRef.current && audioContextRef.current.state === 'running') {
                  setIsMobileAudioBlocked(false);
                  console.log("Web Audio playback confirmed");
                } else {
                  setIsMobileAudioBlocked(true);
                  console.warn("Web Audio context not running");
                }
              } else {
                // For HTML5 Audio fallback, check basic playback
                setIsMobileAudioBlocked(false);
                console.log("HTML5 Audio playback confirmed");
              }
            }
          }, 1000); // Increased delay for better detection
        }

        return true;
      }
      return true;
    } catch (error) {
      console.warn("Play failed:", error);

      // If autoplay is blocked, we need user interaction
      if (error.name === "NotAllowedError") {
        console.warn("Autoplay blocked - requires user interaction");
        if (isMobile) {
          setIsMobileAudioBlocked(true);
        }
        return false;
      } else if (error.name === "AbortError") {
        console.warn("Play aborted, will retry after load completes");
        // Wait for canplay and retry
        const retryPlay = () => {
          if (audioRef.current && (audioRef.current.paused || audioRef.current.ended)) {
            audioRef.current.play().catch(e => {
              console.error("Retry play failed:", e);
              if (isMobile) setIsMobileAudioBlocked(true);
            });
          }
        };
        audioRef.current.addEventListener("canplay", retryPlay, { once: true });
        // Timeout after 5 seconds
        setTimeout(() => {
          audioRef.current?.removeEventListener("canplay", retryPlay);
        }, 5000);
        return false;
      }
      return false;
    }
  }, [isMobile, userInteracted, initializeWebAudio, connectAudioSource, resumeAudioContext]);

  // Pause audio
  const pause = React.useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      console.log("Audio paused");
    }
  }, []);

  // Set volume with better Web Audio support
  const setVolume = React.useCallback((volume) => {
    const clampedVolume = Math.max(0, Math.min(1, volume));
    volumeRef.current = clampedVolume;

    if (sourceNodeRef.current && gainNodeRef.current) {
      try {
        gainNodeRef.current.gain.value = clampedVolume * 0.5;
      } catch (error) {
        console.error("Failed to set Web Audio volume:", error);
        if (audioRef.current) {
          audioRef.current.volume = clampedVolume;
        }
      }
    } else if (audioRef.current) {
      audioRef.current.volume = clampedVolume;
    }
  }, []);

  // Seek to position
  const seek = React.useCallback((position) => {
    if (audioRef.current && !isNaN(audioRef.current.duration)) {
      const time = position * audioRef.current.duration;
      audioRef.current.currentTime = Math.max(0, Math.min(time, audioRef.current.duration));
    }
  }, []);

  // Get current time
  const getCurrentTime = React.useCallback(() => {
    return audioRef.current?.currentTime || 0;
  }, []);

  // Get duration
  const getDuration = React.useCallback(() => {
    return audioRef.current?.duration || 0;
  }, []);

  return {
    audioRef,
    setAudioSource,
    play,
    pause,
    setVolume,
    seek,
    getCurrentTime,
    getDuration,
    isMobile,
    isMobileAudioBlocked,
    userInteracted,
    isUsingWebAudio,
    isAudioContextReady,
    eqPreset,
    eqPresets: Object.keys(EQ_PRESETS),
    eqGains,
    eqLabels: EQ_LABELS,
    setEqBand,
    setEqPreset,
    analyserNode: analyserNodeRef.current,
  };
};
