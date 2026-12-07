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
import {
  extractSafeHostname,
  logPlaybackDiagnostic,
} from "../utils/audioDiagnostics.js";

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

const isLoopbackHttp = (url) => /^http:\/\/(?:127\.0\.0\.1|localhost)(?::|\/|$)/i.test(String(url || ""));

const secureUrl = (url) => {
  const value = String(url || "").trim();
  if (!value) return "";
  if (isLoopbackHttp(value)) return value;
  if (typeof window !== "undefined" && window.location?.protocol === "https:" && /^http:\/\//i.test(value)) {
    return value.replace(/^http:\/\//i, "https://");
  }
  return value;
};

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
  const nativeFallbackAudioRef = React.useRef(null);
  const activeDeckRef = React.useRef(null);
  const activeLoadPromiseRef = React.useRef(Promise.resolve(true));
  const sourceAbortRef = React.useRef(null);
  const isSwitchingFallbackRef = React.useRef(false);
  const isLoadingSourceRef = React.useRef(false);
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

  const resetDeckElement = React.useCallback((deck) => {
    if (!deck) return;
    deck.pause();
    deck.removeAttribute("src");
    try {
      deck.load();
    } catch {
      // Ignore load errors while resetting an idle deck.
    }
  }, []);

  const syncTempoOnAllDecks = React.useCallback((presetOverride) => {
    const preset = presetOverride || TEMPO_PRESETS[tempoPresetRef.current] || TEMPO_PRESETS.original;
    const storeRate = musicStore.getState().playbackRate;
    const rate = preset.id === "original" && Number(storeRate) > 0 ? Number(storeRate) : preset.rate;
    [originalAudioRef.current, secondAudioRef.current, nativeFallbackAudioRef.current].forEach((audio) => {
      applyPlaybackTempoToAudio(audio, preset, rate);
    });
  }, []);

  const setVolumeOnDecks = React.useCallback((volume, isMuted) => {
    const muted = Boolean(isMuted);
    const clampedVolume = muted ? 0 : Math.max(0, Math.min(1, Number(volume) ?? 1));
    const activeDeck = activeDeckRef.current || audioRef.current;
    const isNativeActive = Boolean(nativeFallbackAudioRef.current && activeDeck === nativeFallbackAudioRef.current);

    if (gainNodeRef.current && audioContextRef.current && !isNativeActive) {
      gainNodeRef.current.gain.setTargetAtTime(
        clampedVolume * MAKEUP_GAIN_FACTOR,
        audioContextRef.current.currentTime,
        0.025,
      );
      [originalAudioRef.current, secondAudioRef.current].forEach((audio) => {
        if (audio) {
          audio.volume = 1;
          audio.muted = muted;
        }
      });
      if (nativeFallbackAudioRef.current) {
        nativeFallbackAudioRef.current.volume = clampedVolume;
        nativeFallbackAudioRef.current.muted = true;
      }
      return;
    }

    if (crossfadeRef.current && !isNativeActive) {
      const elapsed = Math.min(1, (performance.now() - crossfadeRef.current.startedAt) / crossfadeRef.current.duration);
      const { outgoing: outgoingLevel, incoming: incomingLevel } = getCrossfadeLevels(elapsed, crossfadeRef.current.style);
      crossfadeRef.current.outgoing.volume = clampedVolume * outgoingLevel;
      crossfadeRef.current.incoming.volume = clampedVolume * incomingLevel;
      crossfadeRef.current.outgoing.muted = muted;
      crossfadeRef.current.incoming.muted = muted;
      return;
    }

    [originalAudioRef.current, secondAudioRef.current, nativeFallbackAudioRef.current].forEach((audio) => {
      if (!audio) return;
      audio.volume = clampedVolume;
      audio.muted = muted || (nativeFallbackAudioRef.current && audio !== activeDeck && !isNativeActive);
    });
  }, []);

  const loadSourceWithSeek = React.useCallback((audio, src, savedTime, signal) => (
    new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        audio.removeEventListener("loadedmetadata", onMetadata);
        audio.removeEventListener("canplay", onCanPlay);
        audio.removeEventListener("loadeddata", onCanPlay);
        audio.removeEventListener("error", onErr);
        signal?.removeEventListener("abort", onAbort);
        window.clearTimeout(timeoutId);
        resolve({
          ok: !audio.error && audio.readyState >= 2 && !signal?.aborted,
          errorCode: audio.error?.code || null,
          aborted: Boolean(signal?.aborted),
        });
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
      audio.addEventListener("loadeddata", onCanPlay, { once: true });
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
      state.setPlaybackStatus?.({
        isPlaying: false,
        desiredPlaying: false,
        playbackState: "error",
        playbackError: "Stream unavailable. Tap Retry to try again.",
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

        let targetDeck = originalAudioRef.current || audio;
        let loadOutcome = await loadSourceWithSeek(
          targetDeck,
          playbackUrl,
          pendingRecoveryTimeRef.current || 0,
          controller.signal,
        );

        if (
          !loadOutcome.ok
          && !controller.signal.aborted
          && !playbackUrl.startsWith("blob:")
          && !playbackUrl.startsWith("data:")
          && nativeFallbackAudioRef.current
        ) {
          const fallbackDeck = nativeFallbackAudioRef.current;
          loadOutcome = await loadSourceWithSeek(
            fallbackDeck,
            playbackUrl,
            pendingRecoveryTimeRef.current || 0,
            controller.signal,
          );
          if (loadOutcome.ok) {
            targetDeck = fallbackDeck;
          } else {
            resetDeckElement(fallbackDeck);
          }
        }

        if (controller.signal.aborted || musicStore.getState().currentSong?.id !== song.id) {
          return false;
        }

        if (loadOutcome.ok && !targetDeck.error && targetDeck.readyState >= 2) {
          pendingRecoveryTimeRef.current = null;
          activeDeckRef.current = targetDeck;
          audioRef.current = targetDeck;
          if (targetDeck !== nativeFallbackAudioRef.current) {
            connectAudioSources();
          } else {
            setIsUsingWebAudio(false);
          }
          applyActiveTempoToDecks();
          syncTempoOnAllDecks();
          setVolumeOnDecks(musicStore.getState().volume, musicStore.getState().isMuted);
          if (musicStore.getState().desiredPlaying || musicStore.getState().isPlaying) {
            try {
              await targetDeck.play();
              musicStore.getState().setPlaybackStatus?.({
                isPlaying: true,
                playbackState: "playing",
                playbackError: "",
              });
            } catch (playErr) {
              logPlaybackDiagnostic("recovery_play_rejected", {
                song,
                audio: targetDeck,
                rejectionReason: `${playErr?.name || "Error"}: ${playErr?.message || ""}`,
              }, "warn");
              musicStore.getState().setPlaybackStatus?.({
                isPlaying: false,
                desiredPlaying: false,
                playbackState: playErr?.name === "NotAllowedError" ? "paused" : "error",
                playbackError: playErr?.name === "NotAllowedError"
                  ? "Playback blocked by browser. Tap Play to continue."
                  : (playErr?.message || "Playback recovery failed."),
              });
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

      const isOfflineNow = typeof navigator !== "undefined" && navigator.onLine === false;
      const errMessage = isOfflineNow
        ? "Offline: track is not downloaded for offline playback."
        : "All stream sources failed. Tap Retry to try again.";
      pendingRecoveryTimeRef.current = null;
      logPlaybackDiagnostic(isOfflineNow ? "offline_track_unavailable" : "all_sources_failed", {
        song,
        audio: activeDeckRef.current || audio,
        audioContextState: audioContextRef.current?.state || "",
        playbackState: "error",
        rejectionReason: isOfflineNow ? "Stream failed while device offline" : "All candidate streams failed",
      }, "error");
      updateStallState({
        status: "failed",
        message: errMessage,
        attempts: recoveryAttemptsRef.current,
      });
      musicStore.getState().setPlaybackStatus?.({
        isPlaying: false,
        desiredPlaying: false,
        playbackState: "error",
        playbackError: errMessage,
      });
      if (musicStore.getState().autoSkipOnFailure === true) {
        musicStore.getState().skipFailedTrack?.();
      }
      return false;
    } finally {
      recoveryLockRef.current = false;
    }
  }, [applyActiveTempoToDecks, clearStallTimer, connectAudioSources, loadSourceWithSeek, updateStallState]);

  const setAudioSource = React.useCallback((source, savedTime = 0) => {
    const song = typeof source === "string" ? { url: source } : source;
    const rawUrl = String(song?.url || "").trim();
    const nextUrl = secureUrl(rawUrl);
    const primary = originalAudioRef.current || audioRef.current;

    if (!primary || !nextUrl || song?.playability === "unavailable" || song?.playability === "external") {
      musicStore.getState().setPlaybackStatus?.({
        isPlaying: false,
        desiredPlaying: false,
        playbackState: "error",
        playbackError: song?.playability === "external"
          ? "External provider playback cannot run inside NishuPlayer."
          : "Track has no valid stream URL.",
      });
      logPlaybackDiagnostic("invalid_audio_source", {
        song,
        rejectionReason: "Missing or non-playable stream URL",
        playbackState: "error",
      }, "error");
      return Promise.resolve(false);
    }

    const requestId = ++sourceRequestIdRef.current;
    sourceAbortRef.current?.abort();
    const controller = new AbortController();
    sourceAbortRef.current = controller;

    const loadTask = (async () => {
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

      if (song?.id && song?.url) {
        try {
          const cachedUrl = await getOfflineAudioObjectUrl(song.url, song.id);
          if (cachedUrl) {
            playbackUrl = cachedUrl;
            offlineSourceUrl = song.url;
          }
        } catch (error) {
          logPlaybackDiagnostic("offline_cache_lookup_error", {
            song,
            rejectionReason: error?.message || "Cache lookup failed",
          }, "warn");
        }
      }

      if (requestId !== sourceRequestIdRef.current || controller.signal.aborted) return false;

      if (offlineSourceUrlRef.current && offlineSourceUrlRef.current !== offlineSourceUrl) {
        releaseOfflineAudioObjectUrl(offlineSourceUrlRef.current);
      }
      offlineSourceUrlRef.current = offlineSourceUrl;

      const activeDeck = activeDeckRef.current;
      const alreadyLoadedSame = activeDeck
        && !activeDeck.error
        && activeDeck.readyState >= 2
        && (activeDeck.src === playbackUrl || activeDeck.currentSrc === playbackUrl);

      if (alreadyLoadedSame) {
        if (savedTime > 0 && Number.isFinite(activeDeck.duration)) {
          try {
            activeDeck.currentTime = savedTime;
          } catch {
            // Ignore non-seekable live streams.
          }
        }
        applyActiveTempoToDecks();
        syncTempoOnAllDecks();
        setVolumeOnDecks(musicStore.getState().volume, musicStore.getState().isMuted);
        return true;
      }

      cancelCrossfade();
      if (secondAudioRef.current && secondAudioRef.current !== activeDeck) {
        resetDeckElement(secondAudioRef.current);
      }
      if (nativeFallbackAudioRef.current) {
        resetDeckElement(nativeFallbackAudioRef.current);
      }

      activeDeckRef.current = primary;
      audioRef.current = primary;
      primary.pause();

      isLoadingSourceRef.current = true;
      try {
        const primaryResult = await loadSourceWithSeek(primary, playbackUrl, savedTime, controller.signal);
        if (requestId !== sourceRequestIdRef.current || controller.signal.aborted) return false;

        if (primaryResult.ok) {
          connectAudioSources();
          applyActiveTempoToDecks();
          syncTempoOnAllDecks();
          setVolumeOnDecks(musicStore.getState().volume, musicStore.getState().isMuted);
          preloadNext();
          return true;
        }

        const primaryErrorCode = primaryResult.errorCode || primary.error?.code || null;
        logPlaybackDiagnostic("primary_deck_load_failed", {
          song,
          audio: primary,
          url: playbackUrl,
          errorCode: primaryErrorCode,
          corsMode: primary.crossOrigin || "none",
          audioContextState: audioContextRef.current?.state || "",
          cached: Boolean(offlineSourceUrl),
        }, "warn");

        const canTryNativeFallback = Boolean(nativeFallbackAudioRef.current)
          && !offlineSourceUrl
          && !playbackUrl.startsWith("blob:")
          && !playbackUrl.startsWith("data:");

        if (canTryNativeFallback) {
          const fallbackDeck = nativeFallbackAudioRef.current;
          isSwitchingFallbackRef.current = true;
          try {
            resetDeckElement(primary);
            activeDeckRef.current = fallbackDeck;
            audioRef.current = fallbackDeck;
            setIsUsingWebAudio(false);

            let fallbackResult = await loadSourceWithSeek(fallbackDeck, playbackUrl, savedTime, controller.signal);
            if (!fallbackResult.ok && rawUrl && rawUrl !== playbackUrl && typeof window !== "undefined" && window.location?.protocol !== "https:") {
              fallbackResult = await loadSourceWithSeek(fallbackDeck, rawUrl, savedTime, controller.signal);
            }
            if (requestId !== sourceRequestIdRef.current || controller.signal.aborted) return false;

            if (fallbackResult.ok) {
              logPlaybackDiagnostic("native_fallback_ready", {
                song,
                audio: fallbackDeck,
                url: fallbackDeck.currentSrc || playbackUrl,
                corsMode: "none",
              }, "info");
              syncTempoOnAllDecks();
              setVolumeOnDecks(musicStore.getState().volume, musicStore.getState().isMuted);
              preloadNext();
              return true;
            }

            logPlaybackDiagnostic("native_fallback_failed", {
              song,
              audio: fallbackDeck,
              url: playbackUrl,
              errorCode: fallbackResult.errorCode || fallbackDeck.error?.code || null,
              corsMode: "none",
            }, "error");
            resetDeckElement(fallbackDeck);
            activeDeckRef.current = primary;
            audioRef.current = primary;
          } finally {
            isSwitchingFallbackRef.current = false;
          }
        }
      } finally {
        isLoadingSourceRef.current = false;
      }

      if (requestId !== sourceRequestIdRef.current || controller.signal.aborted) return false;

      // Try alternative provider streams via Meld before failing.
      const recovered = await attemptStallRecovery("media_error");
      return recovered;
    })();

    activeLoadPromiseRef.current = loadTask;
    return loadTask;
  }, [
    applyActiveTempoToDecks,
    attemptStallRecovery,
    cancelCrossfade,
    connectAudioSources,
    loadSourceWithSeek,
    preloadNext,
    resetDeckElement,
    resetRecoveryForNewTrack,
    setVolumeOnDecks,
    syncTempoOnAllDecks,
    updateStallState,
  ]);

  const retryCurrentTrack = React.useCallback(async () => {
    const state = musicStore.getState();
    const song = state.currentSong;
    if (!song?.url) return false;

    clearStallTimer();
    recoveryAbortRef.current?.abort();
    const controller = new AbortController();
    recoveryAbortRef.current = controller;
    recoveryLockRef.current = false;
    recoveryAttemptsRef.current = 0;
    attemptedUrlsRef.current.clear();

    const activeDeck = activeDeckRef.current || audioRef.current;
    const savedTime = activeDeck && Number.isFinite(activeDeck.currentTime) && activeDeck.currentTime > 0
      ? activeDeck.currentTime
      : 0;
    pendingRecoveryTimeRef.current = savedTime;

    state.setPlaybackStatus?.({
      desiredPlaying: true,
      playbackState: "loading",
      playbackError: "",
    });
    updateStallState({
      status: "recovering",
      message: "Retrying stream...",
      attempts: 0,
    });

    if (activeDeck) resetDeckElement(activeDeck);
    const loaded = await setAudioSource(song, savedTime);
    if (controller.signal.aborted) return false;

    const currentDeck = activeDeckRef.current || audioRef.current;
    if (loaded && currentDeck && !currentDeck.error && currentDeck.readyState >= 2) {
      pendingRecoveryTimeRef.current = null;
      try {
        await currentDeck.play();
        updateStallState(IDLE_STALL_STATE);
        musicStore.getState().setPlaybackStatus?.({
          isPlaying: true,
          playbackState: "playing",
          playbackError: "",
        });
        return true;
      } catch (playError) {
        logPlaybackDiagnostic("retry_play_rejected", {
          song,
          audio: currentDeck,
          rejectionReason: `${playError?.name || "Error"}: ${playError?.message || ""}`,
        }, "warn");
      }
    }

    return attemptStallRecovery("manual_retry");
  }, [attemptStallRecovery, clearStallTimer, resetDeckElement, setAudioSource, updateStallState]);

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
    await activeLoadPromiseRef.current?.catch(() => false);
    const state = musicStore.getState();
    const song = state.currentSong;
    let audio = activeDeckRef.current || audioRef.current;

    if (!audio) return false;

    if ((!audio.currentSrc && !audio.getAttribute("src")) && song?.url) {
      const ok = await setAudioSource(song);
      if (!ok) return false;
      audio = activeDeckRef.current || audioRef.current;
    }

    if (!audio || audio.error || (!audio.currentSrc && !audio.getAttribute("src"))) {
      state.setPlaybackStatus?.({
        isPlaying: false,
        desiredPlaying: false,
        playbackState: "error",
        playbackError: state.playbackError || "No playable audio source is loaded.",
      });
      return false;
    }

    const isNativeFallback = Boolean(nativeFallbackAudioRef.current && audio === nativeFallbackAudioRef.current);
    if (!isNativeFallback) {
      await initializeWebAudio();
      if (audioContextRef.current) {
        const resumed = audioContextRef.current.state === "running" || await resumeAudioContext();
        if (resumed) connectAudioSources();
      }
    }

    applyActiveTempoToDecks();
    syncTempoOnAllDecks();
    setVolumeOnDecks(state.volume, state.isMuted);

    if (audio.readyState < 2 && !audio.error) {
      await Promise.race([
        new Promise((resolve) => audio.addEventListener("canplay", resolve, { once: true })),
        new Promise((resolve) => audio.addEventListener("error", resolve, { once: true })),
        new Promise((resolve) => window.setTimeout(resolve, 6000)),
      ]);
    }

    if (audio.error) {
      logPlaybackDiagnostic("play_aborted_media_error", {
        song,
        audio,
        audioContextState: audioContextRef.current?.state || "",
        playbackState: "error",
      }, "error");
      state.setPlaybackStatus?.({
        isPlaying: false,
        playbackState: "error",
        playbackError: "Stream failed to load or decode.",
      });
      return false;
    }

    if (!musicStore.getState().desiredPlaying && musicStore.getState().currentSong?.id === song?.id) {
      return false;
    }

    try {
      if (audio.paused || audio.ended) {
        await audio.play();
      }
      setIsMobileAudioBlocked(false);
      state.setPlaybackStatus?.({
        isPlaying: !audio.paused,
        playbackState: audio.paused ? "paused" : "playing",
        playbackError: "",
      });
      logPlaybackDiagnostic("playback_started", {
        song,
        audio,
        audioContextState: audioContextRef.current?.state || "",
        corsMode: audio.crossOrigin || "none",
        playbackState: "playing",
      }, "info");
      return !audio.paused;
    } catch (error) {
      const reason = `${error?.name || "PlaybackError"}: ${error?.message || "Unknown failure"}`;
      logPlaybackDiagnostic("play_rejected", {
        song,
        audio,
        rejectionReason: reason,
        audioContextState: audioContextRef.current?.state || "",
        corsMode: audio.crossOrigin || "none",
        playbackState: error?.name === "NotAllowedError" ? "paused" : "error",
      }, "warn");

      if (error?.name === "AbortError") {
        // Interrupted by a newer source load; let the active load proceed cleanly.
        return false;
      }

      if (error?.name === "NotAllowedError") {
        if (isMobile) setIsMobileAudioBlocked(true);
        state.setPlaybackStatus?.({
          isPlaying: false,
          desiredPlaying: false,
          playbackState: "paused",
          playbackError: "Playback blocked by browser autoplay policy. Tap Play to start.",
        });
        return false;
      }

      state.setPlaybackStatus?.({
        isPlaying: false,
        desiredPlaying: false,
        playbackState: "error",
        playbackError: error?.message || "Audio playback failed.",
      });
      return false;
    }
  }, [
    applyActiveTempoToDecks,
    connectAudioSources,
    initializeWebAudio,
    isMobile,
    resumeAudioContext,
    setAudioSource,
    setVolumeOnDecks,
    syncTempoOnAllDecks,
  ]);

  const loadAndPlay = React.useCallback(async (song, { shouldPlay = true, savedTime = 0 } = {}) => {
    const loaded = await setAudioSource(song, savedTime);
    if (!loaded) return false;
    if (!shouldPlay || !musicStore.getState().desiredPlaying) return true;
    return play();
  }, [play, setAudioSource]);

  const pause = React.useCallback(() => {
    clearStallTimer();
    lastTimeUpdateAtRef.current = 0;
    cancelCrossfade();
    [originalAudioRef.current, secondAudioRef.current, nativeFallbackAudioRef.current].forEach((audio) => audio?.pause());
    const current = musicStore.getState();
    current.setPlaybackStatus?.({
      isPlaying: false,
      playbackState: current.currentSong ? "paused" : "idle",
    });
  }, [cancelCrossfade, clearStallTimer]);

  const setVolume = React.useCallback((volume) => {
    setVolumeOnDecks(volume, musicStore.getState().isMuted);
  }, [setVolumeOnDecks]);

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
    [originalAudioRef.current, secondAudioRef.current, nativeFallbackAudioRef.current].forEach((audio) => {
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
    const nativeFallback = new Audio();
    nativeFallback.preload = "auto";
    audioRef.current = primary;
    originalAudioRef.current = primary;
    secondAudioRef.current = secondary;
    nativeFallbackAudioRef.current = nativeFallback;
    activeDeckRef.current = primary;

    const initialPreset = TEMPO_PRESETS[tempoPresetRef.current] || TEMPO_PRESETS.original;
    if (initialPreset.id !== "original") {
      musicStore.getState().setPlaybackRate?.(initialPreset.rate);
    }
    applyActiveTempoToDecks(initialPreset);
    syncTempoOnAllDecks(initialPreset);
    setVolumeOnDecks(musicStore.getState().volume, musicStore.getState().isMuted);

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

    const handleDeckLoadStart = (event) => {
      const audio = event.currentTarget;
      if (audio !== activeDeckRef.current) return;
      const state = musicStore.getState();
      if (state.desiredPlaying) {
        state.setPlaybackStatus?.({ playbackState: "loading", playbackError: "" });
      }
    };

    const handleDeckWaiting = (event) => {
      const audio = event.currentTarget;
      if (audio !== activeDeckRef.current) return;
      lastTimeUpdateAtRef.current = 0;
      const state = musicStore.getState();
      if (!audio.paused && (state.desiredPlaying || state.isPlaying)) {
        state.setPlaybackStatus?.({ playbackState: "buffering" });
      }
      scheduleStallTimeout(audio);
    };

    const handleDeckPlaying = (event) => {
      const audio = event.currentTarget;
      if (audio !== activeDeckRef.current) return;
      clearStallTimer();
      setIsMobileAudioBlocked(false);
      musicStore.getState().setPlaybackStatus?.({
        isPlaying: true,
        playbackState: "playing",
        playbackError: "",
      });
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
      const state = musicStore.getState();
      if (audio.paused && !state.desiredPlaying && state.playbackState === "loading") {
        state.setPlaybackStatus?.({ playbackState: "paused" });
      }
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
      if (!audio.ended && !isLoadingSourceRef.current) {
        const state = musicStore.getState();
        state.setPlaybackStatus?.({
          isPlaying: false,
          playbackState: state.playbackState === "error" ? "error" : "paused",
        });
      }
    };

    const handleDeckEnded = (event) => {
      const audio = event.currentTarget;
      if (audio !== activeDeckRef.current) return;
      clearStallTimer();
      musicStore.getState().playNext?.();
    };

    const handleDeckTimeUpdate = (event) => {
      const audio = event.currentTarget;
      if (audio !== activeDeckRef.current) return;
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        const nextProgress = Math.min(1, Math.max(0, audio.currentTime / audio.duration));
        if (Number.isFinite(nextProgress)) {
          musicStore.getState().setProgress?.(nextProgress);
        }
      }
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
    const handleDeckError = (event) => {
      const audio = event.currentTarget;
      const hasSrc = Boolean(audio.currentSrc || audio.getAttribute("src"));
      if (!hasSrc) {
        event.stopImmediatePropagation();
        return;
      }
      if (audio === activeDeckRef.current) {
        const state = musicStore.getState();
        if (!state.currentSong) return;
        logPlaybackDiagnostic("deck_media_error", {
          song: state.currentSong,
          audio,
          corsMode: audio.crossOrigin || "none",
          audioContextState: audioContextRef.current?.state || "",
          playbackState: state.playbackState,
        }, "error");
        if (isLoadingSourceRef.current || isSwitchingFallbackRef.current || recoveryLockRef.current) {
          return;
        }
        state.setPlaybackStatus?.({ isPlaying: false });
        event.stopImmediatePropagation();
        attemptStallRecovery("media_error");
        return;
      }
      if (crossfadeRef.current?.incoming === audio) cancelCrossfade();
      event.stopImmediatePropagation();
    };

    secondary.addEventListener("timeupdate", relayAndCheck);
    primary.addEventListener("timeupdate", checkCrossfade);
    primary.addEventListener("error", handleDeckError, true);
    secondary.addEventListener("error", handleDeckError, true);
    nativeFallback.addEventListener("error", handleDeckError, true);

    [primary, secondary, nativeFallback].forEach((deck) => {
      deck.addEventListener("loadstart", handleDeckLoadStart);
      deck.addEventListener("waiting", handleDeckWaiting);
      deck.addEventListener("stalled", handleDeckWaiting);
      deck.addEventListener("playing", handleDeckPlaying);
      deck.addEventListener("canplay", handleDeckCanPlay);
      deck.addEventListener("pause", handleDeckPause);
      deck.addEventListener("ended", handleDeckEnded);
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
      if (state.volume !== previousState.volume || state.isMuted !== previousState.isMuted) {
        setVolumeOnDecks(state.volume, state.isMuted);
      }
      if (state.playbackRate !== previousState.playbackRate) {
        const preset = TEMPO_PRESETS[tempoPresetRef.current] || TEMPO_PRESETS.original;
        [originalAudioRef.current, secondAudioRef.current, nativeFallbackAudioRef.current].forEach((audio) => {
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
      sourceAbortRef.current?.abort();
      sourceAbortRef.current = null;
      prefetchAbortRef.current?.abort();
      prefetchAbortRef.current = null;
      recoveryAbortRef.current?.abort();
      recoveryAbortRef.current = null;
      recoveryLockRef.current = false;
      setActiveOfflineTrackId(null);

      secondary.removeEventListener("timeupdate", relayAndCheck);
      primary.removeEventListener("timeupdate", checkCrossfade);
      primary.removeEventListener("error", handleDeckError, true);
      secondary.removeEventListener("error", handleDeckError, true);
      nativeFallback.removeEventListener("error", handleDeckError, true);
      [primary, secondary, nativeFallback].forEach((deck) => {
        deck.removeEventListener("loadstart", handleDeckLoadStart);
        deck.removeEventListener("waiting", handleDeckWaiting);
        deck.removeEventListener("stalled", handleDeckWaiting);
        deck.removeEventListener("playing", handleDeckPlaying);
        deck.removeEventListener("canplay", handleDeckCanPlay);
        deck.removeEventListener("pause", handleDeckPause);
        deck.removeEventListener("ended", handleDeckEnded);
        deck.removeEventListener("timeupdate", handleDeckTimeUpdate);
      });

      ["touchstart", "touchend", "click", "keydown"].forEach((type) => {
        document.removeEventListener(type, onUserInteraction);
      });
      cancelCrossfade();
      resetDeckElement(primary);
      resetDeckElement(secondary);
      resetDeckElement(nativeFallback);
      if (offlineSourceUrlRef.current) {
        releaseOfflineAudioObjectUrl(offlineSourceUrlRef.current);
        offlineSourceUrlRef.current = "";
      }
      audioContextRef.current?.close?.().catch(() => {});
      audioContextRef.current = null;
      audioRef.current = null;
      originalAudioRef.current = null;
      secondAudioRef.current = null;
      nativeFallbackAudioRef.current = null;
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
    resetDeckElement,
    resetRecoveryForNewTrack,
    resumeAudioContext,
    setVolumeOnDecks,
    syncTempoOnAllDecks,
    updateStallState,
  ]);

  return {
    audioRef,
    setAudioSource,
    loadAndPlay,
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
