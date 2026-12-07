import React from "react";
import { musicStore } from "../store.js";
import {
  getOfflineAudioObjectUrl,
  prefetchTrackToCache,
  releaseOfflineAudioObjectUrl,
  setActiveOfflineTrackId,
} from "../utils/offlineCache.js";
import {
  applyPinnedVersion,
  findAlternativeStreams,
} from "../utils/meldEngine.js";

export const EQ_PRESETS = {
  Flat: [0, 0, 0, 0, 0],
  "Extreme Bass": [8, 7, 1, 0, 0],
  "Club / EDM": [5, 4, 0, 3, 4],
  "Vocal Clarity": [-3, -1, 2, 4, 2],
  "Studio Hi-Fi": [1, 1, 0, 1, 2],
};

export const TEMPO_PRESETS = {
  original: { id: "original", label: "Original", rate: 1.0, preservesPitch: true },
  slowed: { id: "slowed", label: "Slowed + Warm Bass", rate: 0.88, preservesPitch: false },
  lofi: { id: "lofi", label: "Lo-Fi Chill", rate: 0.93, preservesPitch: false },
  nightcore: { id: "nightcore", label: "Nightcore Boost", rate: 1.15, preservesPitch: false },
};

const TEMPO_PRESET_STORAGE_KEY = "nishu_tempo_preset";
const STALL_BUFFER_TIMEOUT_MS = 4500;
const PREFETCH_TRIGGER_SECONDS = 8;
const MAX_STALL_RECOVERY_ATTEMPTS = 4;
const MAKEUP_GAIN_FACTOR = 0.85;

const IDLE_STALL_STATE = {
  status: "idle",
  message: "",
  attempts: 0,
};

const EQ_FREQUENCIES = [60, 150, 1000, 4000, 12000];
const EQ_LABELS = [
  "60 Hz Sub-Bass",
  "150 Hz Bass Boost",
  "1 kHz Mid",
  "4 kHz Presence",
  "12 kHz Brilliance",
];

const secureUrl = (url) => String(url || "").replace(/^http:\/\//i, "https://");

const readStoredTempoPreset = () => {
  try {
    const raw = localStorage.getItem(TEMPO_PRESET_STORAGE_KEY);
    if (!raw) return "original";
    const cleaned = raw.startsWith('"') ? JSON.parse(raw) : raw;
    return TEMPO_PRESETS[cleaned] ? cleaned : "original";
  } catch {
    return "original";
  }
};

const createWarmTapeCurve = (drive = 1.6, samples = 256) => {
  const curve = new Float32Array(samples);
  const norm = Math.tanh(drive) || 1;
  for (let i = 0; i < samples; i += 1) {
    const x = (i * 2) / (samples - 1) - 1;
    curve[i] = Math.tanh(x * drive) / norm;
  }
  return curve;
};

const applyPlaybackTempoToAudio = (audio, preset, rateOverride) => {
  if (!audio) return;
  const resolvedPreset = preset || TEMPO_PRESETS.original;
  const targetRate = typeof rateOverride === "number" && Number.isFinite(rateOverride) && rateOverride > 0
    ? rateOverride
    : resolvedPreset.rate;
  const preservesPitch = Boolean(resolvedPreset.preservesPitch);
  audio.playbackRate = targetRate;
  audio.defaultPlaybackRate = targetRate;
  if ("preservesPitch" in audio) audio.preservesPitch = preservesPitch;
  if ("mozPreservesPitch" in audio) audio.mozPreservesPitch = preservesPitch;
  if ("webkitPreservesPitch" in audio) audio.webkitPreservesPitch = preservesPitch;
};

const getCrossfadeLevels = (progress, style) => {
  const outgoing = Math.cos(progress * Math.PI / 2);
  const incoming = style === "beat-drop"
    ? progress < 0.5
      ? Math.sin(progress * Math.PI / 2) * 0.45
      : 0.45 + (progress - 0.5) * 1.1
    : Math.sin(progress * Math.PI / 2);
  return { outgoing, incoming };
};

export const useAudio = () => {
  const audioRef = React.useRef(null);
  const secondAudioRef = React.useRef(null);
  const originalAudioRef = React.useRef(null);
  const activeDeckRef = React.useRef(null);
  const sourceNodesRef = React.useRef([]);
  const deckGainsRef = React.useRef([]);
  const deckBassFiltersRef = React.useRef([]);
  const audioContextRef = React.useRef(null);
  const gainNodeRef = React.useRef(null);
  const eqNodesRef = React.useRef([]);
  const warmBassFilterRef = React.useRef(null);
  const lofiLowpassRef = React.useRef(null);
  const lofiShaperRef = React.useRef(null);
  const brillianceFilterRef = React.useRef(null);
  const warmTapeCurveRef = React.useRef(null);
  const analyserNodeRef = React.useRef(null);
  const compressorNodeRef = React.useRef(null);
  const crossfadeTimerRef = React.useRef(null);
  const crossfadeRef = React.useRef(null);
  const sourceRequestIdRef = React.useRef(0);
  const offlineSourceUrlRef = React.useRef("");

  // Phase 2A: N+1 prefetch refs
  const continuousPlaySecondsRef = React.useRef(0);
  const lastTimeUpdateAtRef = React.useRef(0);
  const prefetchedNextKeyRef = React.useRef("");
  const prefetchAbortRef = React.useRef(null);

  // Phase 2C: Smart stall recovery refs
  const stallTimerRef = React.useRef(null);
  const recoveryLockRef = React.useRef(false);
  const recoveryAbortRef = React.useRef(null);
  const attemptedUrlsRef = React.useRef(new Set());
  const recoveryAttemptsRef = React.useRef(0);
  const pendingRecoveryTimeRef = React.useRef(null);
  const lastProgressTimeRef = React.useRef(-1);
  const currentTrackIdRef = React.useRef(null);

  const [isAudioContextReady, setIsAudioContextReady] = React.useState(false);
  const [isMobileAudioBlocked, setIsMobileAudioBlocked] = React.useState(false);
  const [userInteracted, setUserInteracted] = React.useState(false);
  const [isUsingWebAudio, setIsUsingWebAudio] = React.useState(false);
  const [eqPreset, setEqPresetState] = React.useState("Flat");
  const [eqGains, setEqGains] = React.useState(EQ_PRESETS.Flat);
  const [crossfadeProgress, setCrossfadeProgress] = React.useState(0);

  const [tempoPreset, setTempoPresetState] = React.useState(readStoredTempoPreset);
  const [dspBypass, setDspBypassState] = React.useState(false);
  const [stallRecoveryState, setStallRecoveryState] = React.useState(IDLE_STALL_STATE);

  const tempoPresetRef = React.useRef(tempoPreset);
  const dspBypassRef = React.useRef(dspBypass);
  const stallStatusRef = React.useRef(IDLE_STALL_STATE.status);

  const updateStallState = React.useCallback((nextState) => {
    stallStatusRef.current = nextState.status;
    setStallRecoveryState(nextState);
  }, []);

  const isMobile = React.useMemo(() => (
    /android|webos|iphone|ipad|ipod|blackberry|iemobile|opera mini/i.test(navigator.userAgent.toLowerCase())
    || (window.innerWidth <= 768 && window.innerHeight <= 1024)
    || "ontouchstart" in window
    || navigator.maxTouchPoints > 0
  ), []);

  const applyDspPresetNodes = React.useCallback((presetId, bypass) => {
    const context = audioContextRef.current;
    if (!context) return;
    const now = context.currentTime;
    const isBypassed = Boolean(bypass) || presetId === "original";

    let warmBassGain = 0;
    let lowpassFreq = 20000;
    let useShaper = false;
    let brillianceGain = 0;

    if (!isBypassed) {
      if (presetId === "slowed") {
        warmBassGain = 4.5;
      } else if (presetId === "lofi") {
        warmBassGain = 3.0;
        lowpassFreq = 3400;
        useShaper = true;
        brillianceGain = -2.0;
      } else if (presetId === "nightcore") {
        warmBassGain = 1.5;
        brillianceGain = 4.0;
      }
    }

    warmBassFilterRef.current?.gain.setTargetAtTime(warmBassGain, now, 0.04);
    lofiLowpassRef.current?.frequency.setTargetAtTime(lowpassFreq, now, 0.04);
    if (lofiShaperRef.current) {
      if (useShaper && !warmTapeCurveRef.current) {
        warmTapeCurveRef.current = createWarmTapeCurve(1.6, 256);
      }
      lofiShaperRef.current.curve = useShaper ? warmTapeCurveRef.current : null;
    }
    brillianceFilterRef.current?.gain.setTargetAtTime(brillianceGain, now, 0.04);
  }, []);

  const connectAudioSources = React.useCallback(() => {
    const context = audioContextRef.current;
    const audioElements = [originalAudioRef.current, secondAudioRef.current];
    if (!context || context.state !== "running" || !deckGainsRef.current.length) return;

    audioElements.forEach((audio, index) => {
      if (!audio || sourceNodesRef.current[index]) return;
      try {
        const source = context.createMediaElementSource(audio);
        const bassFilter = context.createBiquadFilter();
        bassFilter.type = "lowshelf";
        bassFilter.frequency.value = 120;
        bassFilter.gain.value = 0;
        deckBassFiltersRef.current[index] = bassFilter;
        source.connect(bassFilter);
        bassFilter.connect(deckGainsRef.current[index]);
        sourceNodesRef.current[index] = source;
        audio.volume = 1;
      } catch (error) {
        console.warn("Web Audio connection failed; using native audio playback.", error);
      }
    });
  }, []);

  const initializeWebAudio = React.useCallback(async () => {
    if (audioContextRef.current) return true;
    try {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) {
        setIsUsingWebAudio(false);
        return false;
      }

      const context = new AudioContextClass();
      audioContextRef.current = context;
      const decks = [context.createGain(), context.createGain()];
      decks[0].gain.value = activeDeckRef.current === secondAudioRef.current ? 0 : 1;
      decks[1].gain.value = activeDeckRef.current === secondAudioRef.current ? 1 : 0;
      deckGainsRef.current = decks;

      eqNodesRef.current = EQ_FREQUENCIES.map((frequency, index) => {
        const filter = context.createBiquadFilter();
        filter.type = index === 0 ? "lowshelf" : index === 4 ? "highshelf" : "peaking";
        filter.frequency.value = frequency;
        if (filter.type === "peaking") filter.Q.value = 0.8;
        return filter;
      });

      const warmBassFilter = context.createBiquadFilter();
      warmBassFilter.type = "lowshelf";
      warmBassFilter.frequency.value = 110;
      warmBassFilter.gain.value = 0;
      warmBassFilterRef.current = warmBassFilter;

      const lofiLowpass = context.createBiquadFilter();
      lofiLowpass.type = "lowpass";
      lofiLowpass.frequency.value = 20000;
      lofiLowpass.Q.value = 0.7;
      lofiLowpassRef.current = lofiLowpass;

      const lofiShaper = context.createWaveShaper();
      lofiShaper.oversample = "2x";
      lofiShaper.curve = null;
      lofiShaperRef.current = lofiShaper;

      const brillianceFilter = context.createBiquadFilter();
      brillianceFilter.type = "highshelf";
      brillianceFilter.frequency.value = 8000;
      brillianceFilter.gain.value = 0;
      brillianceFilterRef.current = brillianceFilter;

      const analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.82;
      analyserNodeRef.current = analyser;

      const compressor = context.createDynamicsCompressor();
      compressor.threshold.value = -14;
      compressor.knee.value = 18;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.005;
      compressor.release.value = 0.22;
      compressorNodeRef.current = compressor;

      const storeState = musicStore.getState();
      const clampedVolume = storeState.isMuted
        ? 0
        : Math.max(0, Math.min(1, Number(storeState.volume) || 0));
      gainNodeRef.current = context.createGain();
      gainNodeRef.current.gain.value = clampedVolume * MAKEUP_GAIN_FACTOR;

      decks.forEach((deck, index) => {
        deck.connect(eqNodesRef.current[0]);
        if (index === 0) deck.gain.value = activeDeckRef.current === audioRef.current ? 1 : 0;
      });
      eqNodesRef.current.forEach((node, index) => {
        node.gain.value = EQ_PRESETS.Flat[index];
        if (index < eqNodesRef.current.length - 1) node.connect(eqNodesRef.current[index + 1]);
      });

      // Chain: eqNodes -> warmBassFilter -> lofiLowpass -> lofiShaper -> brillianceFilter -> analyser -> compressor -> gainNode
      eqNodesRef.current[eqNodesRef.current.length - 1].connect(warmBassFilter);
      warmBassFilter.connect(lofiLowpass);
      lofiLowpass.connect(lofiShaper);
      lofiShaper.connect(brillianceFilter);
      brillianceFilter.connect(analyser);
      analyser.connect(compressor);
      compressor.connect(gainNodeRef.current);
      gainNodeRef.current.connect(context.destination);

      applyDspPresetNodes(tempoPresetRef.current, dspBypassRef.current);
      connectAudioSources();
      setIsUsingWebAudio(true);
      return true;
    } catch (error) {
      console.error("Failed to initialize Web Audio API:", error);
      setIsUsingWebAudio(false);
      return false;
    }
  }, [applyDspPresetNodes, connectAudioSources]);

  const setDeckLevel = React.useCallback((audio, level) => {
    const index = audio === secondAudioRef.current ? 1 : 0;
    const context = audioContextRef.current;
    const deckGain = deckGainsRef.current[index];
    if (context && deckGain) {
      deckGain.gain.setTargetAtTime(level, context.currentTime, 0.04);
    } else {
      const state = musicStore.getState();
      const volume = state.isMuted ? 0 : Math.max(0, Math.min(1, Number(state.volume) || 0));
      audio.volume = Math.max(0, Math.min(1, volume * level));
    }
  }, []);

  const cancelCrossfade = React.useCallback((resetIncoming = true) => {
    if (crossfadeTimerRef.current) window.clearInterval(crossfadeTimerRef.current);
    crossfadeTimerRef.current = null;
    setCrossfadeProgress(0);
    const transition = crossfadeRef.current;
    crossfadeRef.current = null;
    if (!transition) return;
    transition.incoming.pause();
    if (resetIncoming) {
      try { transition.incoming.currentTime = 0; } catch { /* Metadata may not be ready. */ }
    }
    setDeckLevel(transition.outgoing, 1);
    setDeckLevel(transition.incoming, 0);
    deckBassFiltersRef.current.forEach((filter) => {
      filter?.gain.setTargetAtTime(0, audioContextRef.current?.currentTime || 0, 0.08);
    });
  }, [setDeckLevel]);

  const clearStallTimer = React.useCallback(() => {
    if (stallTimerRef.current !== null) {
      window.clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
    }
  }, []);

  const resetRecoveryForNewTrack = React.useCallback((song) => {
    clearStallTimer();
    recoveryAbortRef.current?.abort();
    recoveryAbortRef.current = null;
    recoveryLockRef.current = false;
    recoveryAttemptsRef.current = 0;
    pendingRecoveryTimeRef.current = null;
    lastProgressTimeRef.current = -1;
    attemptedUrlsRef.current.clear();
    if (song?.url) {
      attemptedUrlsRef.current.add(secureUrl(song.url));
    }
    currentTrackIdRef.current = song?.id || null;
    updateStallState(IDLE_STALL_STATE);
  }, [clearStallTimer, updateStallState]);

  const applyActiveTempoToDecks = React.useCallback((presetOverride) => {
    const preset = presetOverride || TEMPO_PRESETS[tempoPresetRef.current] || TEMPO_PRESETS.original;
    const rate = preset.id === "original"
      ? (Number(musicStore.getState().playbackRate) || preset.rate)
      : preset.rate;
    [originalAudioRef.current, secondAudioRef.current].forEach((audio) => {
      applyPlaybackTempoToAudio(audio, preset, rate);
    });
  }, []);

  const nextTrackForState = React.useCallback((state) => {
    const { currentSong, queue } = state;
    if (!currentSong || !queue.length) return null;
    if (state.isRepeat) return currentSong;
    const currentIndex = queue.findIndex((song) => song.id === currentSong.id);
    if (state.isShuffle) {
      const choices = queue.filter((song) => song.id !== currentSong.id);
      return choices[Math.floor(Math.random() * choices.length)] || null;
    }
    return queue[currentIndex + 1] || null;
  }, []);

  const preloadNext = React.useCallback(() => {
    const state = musicStore.getState();
    const outgoing = activeDeckRef.current;
    const overlap = Number(state.crossfadeSeconds) > 0
      ? Number(state.crossfadeSeconds)
      : (state.isRemixMode ? (Number(state.remixOverlap) || 10) : 0);
    if (overlap <= 0 || !outgoing || !Number.isFinite(outgoing.duration)
      || outgoing.duration - outgoing.currentTime > Math.max(15, overlap + 5)) return;
    const incoming = activeDeckRef.current === originalAudioRef.current
      ? secondAudioRef.current
      : originalAudioRef.current;
    const nextSong = nextTrackForState(state);
    if (!incoming || !nextSong?.url) return;
    const nextUrl = secureUrl(nextSong.url);
    if (incoming.src === nextUrl) return;
    incoming.src = nextUrl;
    incoming.load();
    applyActiveTempoToDecks();
  }, [applyActiveTempoToDecks, nextTrackForState]);

  const beginCrossfade = React.useCallback(async (nextSong, overlap, style) => {
    if (crossfadeRef.current || !nextSong?.url) return;
    const outgoing = activeDeckRef.current;
    const incoming = outgoing === originalAudioRef.current
      ? secondAudioRef.current
      : originalAudioRef.current;
    if (!outgoing || !incoming) return;

    let nextUrl = secureUrl(nextSong.url);
    if (nextSong?.id && nextSong?.url) {
      try {
        const cachedUrl = await getOfflineAudioObjectUrl(nextSong.url, nextSong.id);
        if (cachedUrl) nextUrl = cachedUrl;
      } catch {
        // Fall back to network URL.
      }
    }

    if (incoming.src !== nextUrl) {
      incoming.src = nextUrl;
      incoming.load();
    }
    const preset = TEMPO_PRESETS[tempoPresetRef.current] || TEMPO_PRESETS.original;
    const targetRate = preset.id === "original"
      ? (Number(musicStore.getState().playbackRate) || preset.rate)
      : preset.rate;
    applyPlaybackTempoToAudio(incoming, preset, targetRate);
    setDeckLevel(incoming, 0);
    try {
      const context = audioContextRef.current;
      if (context?.state === "suspended") await context.resume();
      if (incoming.readyState < 2) {
        await Promise.race([
          new Promise((resolve) => incoming.addEventListener("canplay", resolve, { once: true })),
          new Promise((resolve) => window.setTimeout(resolve, 5000)),
        ]);
      }
      await incoming.play();
    } catch (error) {
      console.warn("Could not start the incoming remix deck:", error);
      return;
    }

    const duration = Math.max(0.1, Math.min(overlap, outgoing.duration - outgoing.currentTime));
    const transition = {
      outgoing,
      incoming,
      nextSong,
      startedAt: performance.now(),
      duration: duration * 1000,
      style,
    };
    crossfadeRef.current = transition;
    setCrossfadeProgress(0);
    setDeckLevel(outgoing, 1);
    setDeckLevel(incoming, 0);
    const context = audioContextRef.current;
    const outgoingBass = deckBassFiltersRef.current[outgoing === secondAudioRef.current ? 1 : 0]?.gain;
    const incomingBass = deckBassFiltersRef.current[incoming === secondAudioRef.current ? 1 : 0]?.gain;
    if (context && outgoingBass && incomingBass) {
      const now = context.currentTime;
      outgoingBass.cancelScheduledValues(now);
      incomingBass.cancelScheduledValues(now);
      outgoingBass.setValueAtTime(1.5, now);
      incomingBass.setValueAtTime(-1.5, now);
      outgoingBass.linearRampToValueAtTime(-1.5, now + duration);
      incomingBass.linearRampToValueAtTime(1.5, now + duration);
    }
    crossfadeTimerRef.current = window.setInterval(() => {
      const progress = Math.min(1, (performance.now() - transition.startedAt) / transition.duration);
      setCrossfadeProgress(progress);
      const { outgoing: outgoingLevel, incoming: incomingLevel } = getCrossfadeLevels(progress, transition.style);
      setDeckLevel(outgoing, outgoingLevel);
      setDeckLevel(incoming, incomingLevel);
      if (progress < 1) return;

      window.clearInterval(crossfadeTimerRef.current);
      crossfadeTimerRef.current = null;
      outgoing.pause();
      try { outgoing.currentTime = 0; } catch { /* Ignore streams without a seekable timeline. */ }
      setDeckLevel(outgoing, 0);
      setDeckLevel(incoming, 1);
      deckBassFiltersRef.current.forEach((filter) => {
        filter?.gain.setTargetAtTime(0, context?.currentTime || 0, 0.08);
      });
      activeDeckRef.current = incoming;
      audioRef.current = incoming;
      setActiveOfflineTrackId(transition.nextSong?.id || null);
      crossfadeRef.current = null;
      setCrossfadeProgress(0);
      const state = musicStore.getState();
      state.playSong(
        transition.nextSong,
        state.queue,
        incoming.duration > 0 ? incoming.currentTime / incoming.duration : 0,
      );
    }, 60);
  }, [setDeckLevel]);

  const loadSourceWithSeek = React.useCallback((audio, src, savedTime, signal) => (
    new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        audio.removeEventListener("loadedmetadata", onMetadata);
        audio.removeEventListener("canplay", onCanPlay);
        audio.removeEventListener("error", onErr);
        signal?.removeEventListener("abort", onAbort);
        window.clearTimeout(timeoutId);
        resolve();
      };
      const onMetadata = () => {
        if (savedTime > 0 && Number.isFinite(audio.duration) && savedTime < audio.duration) {
          try {
            audio.currentTime = savedTime;
          } catch {
            // Ignore non-seekable streams.
          }
        }
      };
      const onCanPlay = () => finish();
      const onErr = () => finish();
      const onAbort = () => finish();
      const timeoutId = window.setTimeout(finish, 8000);

      audio.addEventListener("loadedmetadata", onMetadata, { once: true });
      audio.addEventListener("canplay", onCanPlay, { once: true });
      audio.addEventListener("error", onErr, { once: true });
      signal?.addEventListener("abort", onAbort, { once: true });

      cancelCrossfade();
      audio.src = src;
      audio.load();
      applyActiveTempoToDecks();
    })
  ), [applyActiveTempoToDecks, cancelCrossfade]);

  const attemptStallRecovery = React.useCallback(async (reason = "buffering_timeout") => {
    if (recoveryLockRef.current) return false;
    const state = musicStore.getState();
    const song = state.currentSong;
    const audio = activeDeckRef.current || audioRef.current;
    if (!song || !audio) return false;

    clearStallTimer();

    if (song.local || song.isLive) {
      updateStallState({
        status: "failed",
        message: "Stream unavailable. Tap Retry to try again.",
        attempts: recoveryAttemptsRef.current,
      });
      if (state.autoSkipOnFailure === true) {
        state.skipFailedTrack?.();
      }
      return false;
    }

    recoveryLockRef.current = true;
    recoveryAbortRef.current?.abort();
    const controller = new AbortController();
    recoveryAbortRef.current = controller;

    if (audio.currentSrc) attemptedUrlsRef.current.add(secureUrl(audio.currentSrc));
    if (audio.src && !audio.src.startsWith("blob:")) attemptedUrlsRef.current.add(secureUrl(audio.src));
    if (song.url) attemptedUrlsRef.current.add(secureUrl(song.url));

    if (pendingRecoveryTimeRef.current === null) {
      pendingRecoveryTimeRef.current = Number.isFinite(audio.currentTime) && audio.currentTime > 0
        ? audio.currentTime
        : 0;
    }

    try {
      updateStallState({
        status: "recovering",
        message: reason === "media_error"
          ? "Stream error detected. Switching source..."
          : "Buffering too long. Switching to backup stream...",
        attempts: recoveryAttemptsRef.current + 1,
      });

      let alternatives = [];
      try {
        alternatives = await findAlternativeStreams(song);
      } catch {
        alternatives = [];
      }

      if (controller.signal.aborted || musicStore.getState().currentSong?.id !== song.id) {
        return false;
      }

      const candidateQueue = (alternatives || []).filter((alt) => {
        const candidateUrl = secureUrl(alt?.url);
        return candidateUrl
          && !candidateUrl.startsWith("blob:")
          && !candidateUrl.startsWith("data:")
          && !attemptedUrlsRef.current.has(candidateUrl);
      });

      for (const nextAlt of candidateQueue) {
        if (recoveryAttemptsRef.current >= MAX_STALL_RECOVERY_ATTEMPTS) break;
        if (controller.signal.aborted || musicStore.getState().currentSong?.id !== song.id) {
          return false;
        }

        const nextAltUrl = secureUrl(nextAlt.url);
        if (!nextAltUrl || attemptedUrlsRef.current.has(nextAltUrl)) continue;

        recoveryAttemptsRef.current += 1;
        updateStallState({
          status: "recovering",
          message: reason === "media_error"
            ? "Stream error detected. Switching source..."
            : "Buffering too long. Switching to backup stream...",
          attempts: recoveryAttemptsRef.current,
        });

        attemptedUrlsRef.current.add(nextAltUrl);

        let playbackUrl = nextAltUrl;
        if (nextAlt.id && nextAlt.url) {
          try {
            const cachedUrl = await getOfflineAudioObjectUrl(nextAlt.url, nextAlt.id);
            if (cachedUrl) playbackUrl = cachedUrl;
          } catch {
            // Fall back to network alternative URL.
          }
        }

        if (controller.signal.aborted || musicStore.getState().currentSong?.id !== song.id) {
          return false;
        }

        await loadSourceWithSeek(audio, playbackUrl, pendingRecoveryTimeRef.current || 0, controller.signal);

        if (controller.signal.aborted || musicStore.getState().currentSong?.id !== song.id) {
          return false;
        }

        if (!audio.error && audio.readyState >= 2) {
          pendingRecoveryTimeRef.current = null;
          connectAudioSources();
          applyActiveTempoToDecks();
          if (musicStore.getState().isPlaying) {
            try {
              await audio.play();
            } catch {
              // Playback may still require user gesture on mobile.
            }
          }
          updateStallState({
            status: "idle",
            message: "",
            attempts: recoveryAttemptsRef.current,
          });
          return true;
        }
      }

      pendingRecoveryTimeRef.current = null;
      updateStallState({
        status: "failed",
        message: "All stream sources failed. Tap Retry to try again.",
        attempts: recoveryAttemptsRef.current,
      });
      if (musicStore.getState().autoSkipOnFailure === true) {
        musicStore.getState().skipFailedTrack?.();
      }
      return false;
    } finally {
      recoveryLockRef.current = false;
    }
  }, [applyActiveTempoToDecks, clearStallTimer, connectAudioSources, loadSourceWithSeek, updateStallState]);

  const setAudioSource = React.useCallback(async (source) => {
    const audio = activeDeckRef.current || audioRef.current;
    const song = typeof source === "string" ? { url: source } : source;
    const nextUrl = secureUrl(song?.url);
    if (!audio || !nextUrl) return;

    const requestId = ++sourceRequestIdRef.current;
    setActiveOfflineTrackId(song?.id || null);

    if (song?.id !== currentTrackIdRef.current) {
      continuousPlaySecondsRef.current = 0;
      lastTimeUpdateAtRef.current = 0;
      prefetchedNextKeyRef.current = "";
      prefetchAbortRef.current?.abort();
      prefetchAbortRef.current = null;
      resetRecoveryForNewTrack(song);
    }

    let playbackUrl = nextUrl;
    let offlineSourceUrl = "";

    // Reuse prefetched/pinned Cache API audio immediately online AND offline.
    if (song?.id && song?.url) {
      try {
        const cachedUrl = await getOfflineAudioObjectUrl(song.url, song.id);
        if (cachedUrl) {
          playbackUrl = cachedUrl;
          offlineSourceUrl = song.url;
        } else if (navigator.onLine === false) {
          console.warn(`Track is not available offline: ${song.title || song.url}`);
        }
      } catch (error) {
        console.warn("Could not resolve offline audio; using the network source:", error);
      }
    }

    if (requestId !== sourceRequestIdRef.current) return;
    if (offlineSourceUrlRef.current && offlineSourceUrlRef.current !== offlineSourceUrl) {
      releaseOfflineAudioObjectUrl(offlineSourceUrlRef.current);
    }
    offlineSourceUrlRef.current = offlineSourceUrl;

    if (audio.src === playbackUrl) {
      applyActiveTempoToDecks();
      return;
    }
    if (playbackUrl === nextUrl && audio.src === nextUrl) {
      applyActiveTempoToDecks();
      return;
    }

    cancelCrossfade();
    audio.src = playbackUrl;
    audio.load();
    applyActiveTempoToDecks();
    connectAudioSources();
    preloadNext();
  }, [applyActiveTempoToDecks, cancelCrossfade, connectAudioSources, preloadNext, resetRecoveryForNewTrack]);

  const retryCurrentTrack = React.useCallback(async () => {
    const state = musicStore.getState();
    const song = state.currentSong;
    const audio = activeDeckRef.current || audioRef.current;
    if (!song?.url || !audio) return false;

    clearStallTimer();
    recoveryAbortRef.current?.abort();
    const controller = new AbortController();
    recoveryAbortRef.current = controller;
    recoveryLockRef.current = false;
    recoveryAttemptsRef.current = 0;
    attemptedUrlsRef.current.clear();

    const savedTime = Number.isFinite(audio.currentTime) && audio.currentTime > 0
      ? audio.currentTime
      : 0;
    pendingRecoveryTimeRef.current = savedTime;

    updateStallState({
      status: "recovering",
      message: "Retrying stream...",
      attempts: 0,
    });

    let playbackUrl = secureUrl(song.url);
    if (song.id) {
      try {
        const cachedUrl = await getOfflineAudioObjectUrl(song.url, song.id);
        if (cachedUrl) playbackUrl = cachedUrl;
      } catch {
        // Fall back to direct URL.
      }
    }
    attemptedUrlsRef.current.add(secureUrl(song.url));

    await loadSourceWithSeek(audio, playbackUrl, savedTime, controller.signal);
    if (controller.signal.aborted) return false;

    if (!audio.error && audio.readyState >= 2) {
      pendingRecoveryTimeRef.current = null;
      connectAudioSources();
      applyActiveTempoToDecks();
      try {
        await audio.play();
        updateStallState(IDLE_STALL_STATE);
        return true;
      } catch {
        // Fall through to alternative recovery if play fails.
      }
    }

    return attemptStallRecovery("manual_retry");
  }, [applyActiveTempoToDecks, attemptStallRecovery, clearStallTimer, connectAudioSources, loadSourceWithSeek, updateStallState]);

  const resumeAudioContext = React.useCallback(async () => {
    if (!audioContextRef.current) return false;
    try {
      if (audioContextRef.current.state === "suspended") await audioContextRef.current.resume();
      connectAudioSources();
      setIsAudioContextReady(true);
      setUserInteracted(true);
      return true;
    } catch (error) {
      console.error("Failed to resume AudioContext:", error);
      return false;
    }
  }, [connectAudioSources]);

  const play = React.useCallback(async () => {
    const audio = activeDeckRef.current || audioRef.current;
    if (!audio) return false;
    if (isMobile && !userInteracted) {
      setIsMobileAudioBlocked(true);
      return false;
    }
    await initializeWebAudio();
    if (audioContextRef.current) {
      const resumed = audioContextRef.current.state === "running" || await resumeAudioContext();
      if (resumed) connectAudioSources();
    }
    applyActiveTempoToDecks();
    if (audio.readyState < 2) {
      await Promise.race([
        new Promise((resolve) => audio.addEventListener("canplay", resolve, { once: true })),
        new Promise((resolve) => window.setTimeout(resolve, 5000)),
      ]);
    }
    try {
      if (audio.paused || audio.ended) await audio.play();
      setIsMobileAudioBlocked(false);
      return true;
    } catch (error) {
      if (error.name === "NotAllowedError" && isMobile) setIsMobileAudioBlocked(true);
      console.warn("Audio playback failed:", error);
      return false;
    }
  }, [applyActiveTempoToDecks, isMobile, userInteracted, initializeWebAudio, resumeAudioContext, connectAudioSources]);

  const pause = React.useCallback(() => {
    clearStallTimer();
    lastTimeUpdateAtRef.current = 0;
    cancelCrossfade();
    [audioRef.current, secondAudioRef.current].forEach((audio) => audio?.pause());
  }, [cancelCrossfade, clearStallTimer]);

  const setVolume = React.useCallback((volume) => {
    const isMuted = Boolean(musicStore.getState().isMuted);
    const clampedVolume = isMuted ? 0 : Math.max(0, Math.min(1, Number(volume) || 0));
    if (gainNodeRef.current && audioContextRef.current) {
      gainNodeRef.current.gain.setTargetAtTime(
        clampedVolume * MAKEUP_GAIN_FACTOR,
        audioContextRef.current.currentTime,
        0.025,
      );
      [audioRef.current, secondAudioRef.current].forEach((audio) => {
        if (audio) audio.volume = 1;
      });
    } else {
      const transition = crossfadeRef.current;
      if (transition) {
        const progress = Math.min(1, (performance.now() - transition.startedAt) / transition.duration);
        const { outgoing: outgoingLevel, incoming: incomingLevel } = getCrossfadeLevels(progress, transition.style);
        transition.outgoing.volume = clampedVolume * outgoingLevel;
        transition.incoming.volume = clampedVolume * incomingLevel;
      } else {
        [audioRef.current, secondAudioRef.current].forEach((audio) => {
          if (audio) audio.volume = clampedVolume;
        });
      }
    }
  }, []);

  const seek = React.useCallback((position) => {
    const audio = activeDeckRef.current || audioRef.current;
    if (audio && Number.isFinite(audio.duration)) {
      audio.currentTime = Math.max(0, Math.min(position * audio.duration, audio.duration));
    }
  }, []);

  const getCurrentTime = React.useCallback(() => (activeDeckRef.current || audioRef.current)?.currentTime || 0, []);
  const getDuration = React.useCallback(() => (activeDeckRef.current || audioRef.current)?.duration || 0, []);

  const setEqBand = React.useCallback((index, gain) => {
    if (index < 0 || index >= EQ_FREQUENCIES.length) return;
    const clampedGain = Math.max(-12, Math.min(12, Number(gain) || 0));
    eqNodesRef.current[index]?.gain.setTargetAtTime(
      clampedGain,
      audioContextRef.current?.currentTime || 0,
      0.025,
    );
    setEqGains((current) => current.map((value, band) => band === index ? clampedGain : value));
    setEqPresetState("Custom");
  }, []);

  const setEqPreset = React.useCallback((presetName) => {
    const preset = EQ_PRESETS[presetName];
    if (!preset) return;
    const now = audioContextRef.current?.currentTime || 0;
    eqNodesRef.current.forEach((node, index) => node.gain.setTargetAtTime(preset[index], now, 0.04));
    setEqGains(preset);
    setEqPresetState(presetName);
  }, []);

  const setTempoPreset = React.useCallback((presetId) => {
    const preset = TEMPO_PRESETS[presetId];
    if (!preset) return;
    tempoPresetRef.current = preset.id;
    setTempoPresetState(preset.id);
    try {
      localStorage.setItem(TEMPO_PRESET_STORAGE_KEY, preset.id);
    } catch {
      // Ignore storage write errors.
    }
    [originalAudioRef.current, secondAudioRef.current].forEach((audio) => {
      applyPlaybackTempoToAudio(audio, preset, preset.rate);
    });
    musicStore.getState().setPlaybackRate?.(preset.rate);
    applyDspPresetNodes(preset.id, dspBypassRef.current);
  }, [applyDspPresetNodes]);

  const setDspBypass = React.useCallback((bypass) => {
    const next = Boolean(bypass);
    dspBypassRef.current = next;
    setDspBypassState(next);
    applyDspPresetNodes(tempoPresetRef.current, next);
  }, [applyDspPresetNodes]);

  React.useEffect(() => {
    const primary = new Audio();
    primary.preload = "auto";
    primary.crossOrigin = "anonymous";
    const secondary = new Audio();
    secondary.preload = "auto";
    secondary.crossOrigin = "anonymous";
    audioRef.current = primary;
    originalAudioRef.current = primary;
    secondAudioRef.current = secondary;
    activeDeckRef.current = primary;

    const initialPreset = TEMPO_PRESETS[tempoPresetRef.current] || TEMPO_PRESETS.original;
    if (initialPreset.id !== "original") {
      musicStore.getState().setPlaybackRate?.(initialPreset.rate);
    }
    applyActiveTempoToDecks(initialPreset);

    const maybeTriggerNextPrefetch = (audio) => {
      const state = musicStore.getState();
      if (!state.isPlaying || audio.paused || audio.ended || !state.currentSong || state.currentSong.local) {
        lastTimeUpdateAtRef.current = 0;
        return;
      }
      const now = performance.now();
      if (lastTimeUpdateAtRef.current > 0) {
        const deltaSec = Math.min(1.5, Math.max(0, (now - lastTimeUpdateAtRef.current) / 1000));
        continuousPlaySecondsRef.current += deltaSec;
      }
      lastTimeUpdateAtRef.current = now;

      if (continuousPlaySecondsRef.current <= PREFETCH_TRIGGER_SECONDS) return;
      const nextSong = nextTrackForState(state);
      if (!nextSong || nextSong.id === state.currentSong.id || nextSong.local || nextSong.isLive) return;

      const resolvedNext = applyPinnedVersion(nextSong);
      if (!resolvedNext?.url || resolvedNext.local) return;

      const prefetchKey = `${state.currentSong.id}->${resolvedNext.id}:${resolvedNext.url}`;
      if (prefetchedNextKeyRef.current === prefetchKey) return;

      prefetchedNextKeyRef.current = prefetchKey;
      prefetchAbortRef.current?.abort();
      const controller = new AbortController();
      prefetchAbortRef.current = controller;
      prefetchTrackToCache(resolvedNext, {
        signal: controller.signal,
        wifiOnly: state.wifiOnlyAutoCache,
      }).catch(() => {
        // Prefetch failures are non-fatal.
      });
    };

    const scheduleStallTimeout = (audio) => {
      const state = musicStore.getState();
      if (!state.isPlaying || audio.ended || recoveryLockRef.current) return;
      if (stallStatusRef.current === "idle") {
        updateStallState({
          status: "buffering",
          message: "Buffering stream...",
          attempts: recoveryAttemptsRef.current,
        });
      }
      if (stallTimerRef.current !== null) return;
      stallTimerRef.current = window.setTimeout(() => {
        stallTimerRef.current = null;
        attemptStallRecovery("buffering_timeout");
      }, STALL_BUFFER_TIMEOUT_MS);
    };

    const handleDeckWaiting = (event) => {
      const audio = event.currentTarget;
      if (audio !== activeDeckRef.current) return;
      lastTimeUpdateAtRef.current = 0;
      scheduleStallTimeout(audio);
    };

    const handleDeckPlaying = (event) => {
      const audio = event.currentTarget;
      if (audio !== activeDeckRef.current) return;
      clearStallTimer();
      if (!recoveryLockRef.current && stallStatusRef.current !== "idle") {
        updateStallState({
          status: "idle",
          message: "",
          attempts: recoveryAttemptsRef.current,
        });
      }
    };

    const handleDeckCanPlay = (event) => {
      const audio = event.currentTarget;
      if (audio !== activeDeckRef.current) return;
      clearStallTimer();
      if (!recoveryLockRef.current && (stallStatusRef.current === "buffering" || stallStatusRef.current === "recovering")) {
        updateStallState({
          status: "idle",
          message: "",
          attempts: recoveryAttemptsRef.current,
        });
      }
    };

    const handleDeckPause = (event) => {
      const audio = event.currentTarget;
      if (audio !== activeDeckRef.current) return;
      clearStallTimer();
      lastTimeUpdateAtRef.current = 0;
    };

    const handleDeckTimeUpdate = (event) => {
      const audio = event.currentTarget;
      if (audio !== activeDeckRef.current) return;
      if (!audio.paused && audio.currentTime !== lastProgressTimeRef.current) {
        lastProgressTimeRef.current = audio.currentTime;
        clearStallTimer();
        if (!recoveryLockRef.current && (stallStatusRef.current === "buffering" || stallStatusRef.current === "recovering")) {
          updateStallState({
            status: "idle",
            message: "",
            attempts: recoveryAttemptsRef.current,
          });
        }
      }
      maybeTriggerNextPrefetch(audio);
    };

    const relayProgress = () => {
      if (activeDeckRef.current === secondary) {
        originalAudioRef.current?.dispatchEvent(new Event("timeupdate"));
      }
    };
    const checkCrossfade = () => {
      const audio = activeDeckRef.current;
      const state = musicStore.getState();
      const overlap = Number(state.crossfadeSeconds) > 0
        ? Number(state.crossfadeSeconds)
        : (state.isRemixMode ? (Number(state.remixOverlap) || 10) : 0);
      if (overlap <= 0 || !audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
      const nextSong = nextTrackForState(state);
      if (!nextSong || crossfadeRef.current) return;
      preloadNext();
      if (audio.duration - audio.currentTime <= overlap) {
        beginCrossfade(nextSong, overlap, state.crossfadeStyle || "equal-power");
      }
    };
    const relayAndCheck = () => {
      relayProgress();
      checkCrossfade();
    };
    const handleSecondaryEnded = () => {
      if (activeDeckRef.current === secondary) musicStore.getState().playNext();
    };
    const handleDeckError = (event) => {
      const audio = event.currentTarget;
      if (audio === activeDeckRef.current) {
        if (!musicStore.getState().currentSong) return;
        // Intercept active deck error when not already recovering so Smart Stall Recovery
        // tries alternative streams; allow bubble error listeners during active recovery loads.
        if (!recoveryLockRef.current) {
          event.stopImmediatePropagation();
          attemptStallRecovery("media_error");
        }
        return;
      }
      if (crossfadeRef.current?.incoming === audio) cancelCrossfade();
      event.stopImmediatePropagation();
    };

    secondary.addEventListener("timeupdate", relayAndCheck);
    primary.addEventListener("timeupdate", checkCrossfade);
    secondary.addEventListener("ended", handleSecondaryEnded);
    primary.addEventListener("error", handleDeckError, true);
    secondary.addEventListener("error", handleDeckError, true);

    [primary, secondary].forEach((deck) => {
      deck.addEventListener("waiting", handleDeckWaiting);
      deck.addEventListener("stalled", handleDeckWaiting);
      deck.addEventListener("playing", handleDeckPlaying);
      deck.addEventListener("canplay", handleDeckCanPlay);
      deck.addEventListener("pause", handleDeckPause);
      deck.addEventListener("timeupdate", handleDeckTimeUpdate);
    });

    const onUserInteraction = async () => {
      setUserInteracted(true);
      await initializeWebAudio();
      await resumeAudioContext();
      ["touchstart", "touchend", "click", "keydown"].forEach((type) => {
        document.removeEventListener(type, onUserInteraction);
      });
    };
    ["touchstart", "touchend", "click", "keydown"].forEach((type) => {
      document.addEventListener(type, onUserInteraction, { once: true });
    });

    const unsubscribe = musicStore.subscribe((state, previousState) => {
      const wasCrossfadeOn = previousState.isRemixMode || Number(previousState.crossfadeSeconds) > 0;
      const isCrossfadeOn = state.isRemixMode || Number(state.crossfadeSeconds) > 0;
      if (!isCrossfadeOn && wasCrossfadeOn && crossfadeRef.current) {
        cancelCrossfade();
      }
      if (state.currentSong !== previousState.currentSong && crossfadeRef.current
        && state.currentSong?.id !== crossfadeRef.current.nextSong?.id) {
        cancelCrossfade();
      }
      if (state.playbackRate !== previousState.playbackRate) {
        const preset = TEMPO_PRESETS[tempoPresetRef.current] || TEMPO_PRESETS.original;
        [originalAudioRef.current, secondAudioRef.current].forEach((audio) => {
          applyPlaybackTempoToAudio(audio, preset, state.playbackRate);
        });
      }
      if (state.currentSong?.id !== previousState.currentSong?.id || state.queue !== previousState.queue) {
        prefetchAbortRef.current?.abort();
        prefetchAbortRef.current = null;
        prefetchedNextKeyRef.current = "";
        if (state.currentSong?.id !== previousState.currentSong?.id) {
          continuousPlaySecondsRef.current = 0;
          lastTimeUpdateAtRef.current = 0;
          setActiveOfflineTrackId(state.currentSong?.id || null);
          resetRecoveryForNewTrack(state.currentSong);
        }
        applyActiveTempoToDecks();
        preloadNext();
      }
    });
    preloadNext();

    return () => {
      unsubscribe();
      clearStallTimer();
      prefetchAbortRef.current?.abort();
      prefetchAbortRef.current = null;
      recoveryAbortRef.current?.abort();
      recoveryAbortRef.current = null;
      recoveryLockRef.current = false;
      setActiveOfflineTrackId(null);

      secondary.removeEventListener("timeupdate", relayAndCheck);
      primary.removeEventListener("timeupdate", checkCrossfade);
      secondary.removeEventListener("ended", handleSecondaryEnded);
      primary.removeEventListener("error", handleDeckError, true);
      secondary.removeEventListener("error", handleDeckError, true);
      [primary, secondary].forEach((deck) => {
        deck.removeEventListener("waiting", handleDeckWaiting);
        deck.removeEventListener("stalled", handleDeckWaiting);
        deck.removeEventListener("playing", handleDeckPlaying);
        deck.removeEventListener("canplay", handleDeckCanPlay);
        deck.removeEventListener("pause", handleDeckPause);
        deck.removeEventListener("timeupdate", handleDeckTimeUpdate);
      });

      ["touchstart", "touchend", "click", "keydown"].forEach((type) => {
        document.removeEventListener(type, onUserInteraction);
      });
      cancelCrossfade();
      primary.pause();
      secondary.pause();
      primary.src = "";
      secondary.src = "";
      if (offlineSourceUrlRef.current) {
        releaseOfflineAudioObjectUrl(offlineSourceUrlRef.current);
        offlineSourceUrlRef.current = "";
      }
      audioContextRef.current?.close?.().catch(() => {});
      audioContextRef.current = null;
      audioRef.current = null;
      originalAudioRef.current = null;
      secondAudioRef.current = null;
      activeDeckRef.current = null;
      sourceNodesRef.current = [];
      deckGainsRef.current = [];
      deckBassFiltersRef.current = [];
      eqNodesRef.current = [];
      warmBassFilterRef.current = null;
      lofiLowpassRef.current = null;
      lofiShaperRef.current = null;
      brillianceFilterRef.current = null;
      warmTapeCurveRef.current = null;
      analyserNodeRef.current = null;
      compressorNodeRef.current = null;
      gainNodeRef.current = null;
    };
  }, [
    applyActiveTempoToDecks,
    attemptStallRecovery,
    beginCrossfade,
    cancelCrossfade,
    clearStallTimer,
    initializeWebAudio,
    nextTrackForState,
    preloadNext,
    resetRecoveryForNewTrack,
    resumeAudioContext,
    updateStallState,
  ]);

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
    tempoPreset,
    tempoPresets: Object.values(TEMPO_PRESETS),
    setTempoPreset,
    dspBypass,
    setDspBypass,
    stallRecoveryState,
    retryCurrentTrack,
    crossfadeProgress,
    analyserNode: analyserNodeRef.current,
  };
};
