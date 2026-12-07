import React from "react";
import { musicStore } from "../store.js";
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

const secureUrl = (url) => String(url || "").replace(/^http:\/\//i, "https://");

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
  const analyserNodeRef = React.useRef(null);
  const compressorNodeRef = React.useRef(null);
  const crossfadeTimerRef = React.useRef(null);
  const crossfadeRef = React.useRef(null);
  const sourceRequestIdRef = React.useRef(0);
  const offlineSourceUrlRef = React.useRef("");
  const [isAudioContextReady, setIsAudioContextReady] = React.useState(false);
  const [isMobileAudioBlocked, setIsMobileAudioBlocked] = React.useState(false);
  const [userInteracted, setUserInteracted] = React.useState(false);
  const [isUsingWebAudio, setIsUsingWebAudio] = React.useState(false);
  const [eqPreset, setEqPresetState] = React.useState("Flat");
  const [eqGains, setEqGains] = React.useState(EQ_PRESETS.Flat);
  const [crossfadeProgress, setCrossfadeProgress] = React.useState(0);

  const isMobile = React.useMemo(() => (
    /android|webos|iphone|ipad|ipod|blackberry|iemobile|opera mini/i.test(navigator.userAgent.toLowerCase())
    || (window.innerWidth <= 768 && window.innerHeight <= 1024)
    || "ontouchstart" in window
    || navigator.maxTouchPoints > 0
  ), []);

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

      const analyser = context.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.82;
      analyserNodeRef.current = analyser;

      const compressor = context.createDynamicsCompressor();
      compressor.threshold.value = -3;
      compressor.knee.value = 12;
      compressor.ratio.value = 12;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.18;
      compressorNodeRef.current = compressor;
      gainNodeRef.current = context.createGain();
      gainNodeRef.current.gain.value = musicStore.getState().volume * 0.7079;

      decks.forEach((deck, index) => {
        deck.connect(eqNodesRef.current[0]);
        if (index === 0) deck.gain.value = activeDeckRef.current === audioRef.current ? 1 : 0;
      });
      eqNodesRef.current.forEach((node, index) => {
        node.gain.value = EQ_PRESETS.Flat[index];
        if (index < eqNodesRef.current.length - 1) node.connect(eqNodesRef.current[index + 1]);
      });
      eqNodesRef.current[eqNodesRef.current.length - 1].connect(analyser);
      analyser.connect(compressor);
      compressor.connect(gainNodeRef.current);
      gainNodeRef.current.connect(context.destination);
      connectAudioSources();
      setIsUsingWebAudio(true);
      return true;
    } catch (error) {
      console.error("Failed to initialize Web Audio API:", error);
      setIsUsingWebAudio(false);
      return false;
    }
  }, [connectAudioSources]);

  const setDeckLevel = React.useCallback((audio, level) => {
    const index = audio === secondAudioRef.current ? 1 : 0;
    const context = audioContextRef.current;
    const deckGain = deckGainsRef.current[index];
    if (context && deckGain) {
      deckGain.gain.setTargetAtTime(level, context.currentTime, 0.04);
    } else {
      const volume = musicStore.getState().volume;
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
    if (!incoming || !nextSong?.url || incoming.src === secureUrl(nextSong.url)) return;
    incoming.src = secureUrl(nextSong.url);
    incoming.load();
  }, [nextTrackForState]);

  const beginCrossfade = React.useCallback(async (nextSong, overlap, style) => {
    if (crossfadeRef.current || !nextSong?.url) return;
    const outgoing = activeDeckRef.current;
    const incoming = outgoing === originalAudioRef.current
      ? secondAudioRef.current
      : originalAudioRef.current;
    if (!outgoing || !incoming) return;
    const nextUrl = secureUrl(nextSong.url);
    if (incoming.src !== nextUrl) {
      incoming.src = nextUrl;
      incoming.load();
    }
    incoming.playbackRate = musicStore.getState().playbackRate;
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

  const setAudioSource = React.useCallback(async (source) => {
    const audio = activeDeckRef.current || audioRef.current;
    const song = typeof source === "string" ? { url: source } : source;
    const nextUrl = secureUrl(song?.url);
    if (!audio || !nextUrl) return;
    const requestId = ++sourceRequestIdRef.current;
    let playbackUrl = nextUrl;
    let offlineSourceUrl = "";

    if (navigator.onLine === false && song?.id) {
      try {
        const cachedUrl = await getOfflineAudioObjectUrl(song.url, song.id);
        if (cachedUrl) {
          playbackUrl = cachedUrl;
          offlineSourceUrl = song.url;
        } else {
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
    if (audio.src === playbackUrl) return;
    if (audio.src === nextUrl) return;
    cancelCrossfade();
    audio.src = playbackUrl;
    audio.load();
    connectAudioSources();
    preloadNext();
  }, [cancelCrossfade, connectAudioSources, preloadNext]);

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
  }, [isMobile, userInteracted, initializeWebAudio, resumeAudioContext, connectAudioSources]);

  const pause = React.useCallback(() => {
    cancelCrossfade();
    [audioRef.current, secondAudioRef.current].forEach((audio) => audio?.pause());
  }, [cancelCrossfade]);

  const setVolume = React.useCallback((volume) => {
    const clampedVolume = Math.max(0, Math.min(1, Number(volume) || 0));
    if (gainNodeRef.current && audioContextRef.current) {
      gainNodeRef.current.gain.setTargetAtTime(clampedVolume * 0.7079, audioContextRef.current.currentTime, 0.025);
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
      if (audio === activeDeckRef.current) {
        if (audio === secondary) musicStore.getState().playNext();
        return;
      }
      if (crossfadeRef.current?.incoming === audio) cancelCrossfade();
      event.stopImmediatePropagation();
    };
    secondary.addEventListener("timeupdate", relayAndCheck);
    primary.addEventListener("timeupdate", checkCrossfade);
    secondary.addEventListener("ended", () => {
      if (activeDeckRef.current === secondary) musicStore.getState().playNext();
    });
    primary.addEventListener("error", handleDeckError, true);
    secondary.addEventListener("error", handleDeckError, true);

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
        [originalAudioRef.current, secondAudioRef.current].forEach((audio) => {
          if (audio) audio.playbackRate = state.playbackRate;
        });
      }
      if (state.currentSong !== previousState.currentSong || state.queue !== previousState.queue) preloadNext();
    });
    preloadNext();

    return () => {
      unsubscribe();
      primary.removeEventListener("error", handleDeckError, true);
      secondary.removeEventListener("error", handleDeckError, true);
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
      audioContextRef.current?.close();
      audioContextRef.current = null;
      audioRef.current = null;
      secondAudioRef.current = null;
      activeDeckRef.current = null;
      sourceNodesRef.current = [];
      deckGainsRef.current = [];
      deckBassFiltersRef.current = [];
      eqNodesRef.current = [];
      analyserNodeRef.current = null;
    };
  }, [beginCrossfade, cancelCrossfade, initializeWebAudio, nextTrackForState, preloadNext, resumeAudioContext]);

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
    crossfadeProgress,
    analyserNode: analyserNodeRef.current,
  };
};
