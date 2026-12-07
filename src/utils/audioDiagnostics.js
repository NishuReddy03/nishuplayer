const MAX_DIAGNOSTIC_ENTRIES = 150;

const MEDIA_ERROR_LABELS = {
  1: "MEDIA_ERR_ABORTED",
  2: "MEDIA_ERR_NETWORK",
  3: "MEDIA_ERR_DECODE",
  4: "MEDIA_ERR_SRC_NOT_SUPPORTED",
};

const diagnosticBuffer = [];

if (typeof globalThis !== "undefined" && !globalThis.__NISHU_DIAGNOSTICS__) {
  globalThis.__NISHU_DIAGNOSTICS__ = diagnosticBuffer;
}

/**
 * Extracts only the URL hostname (or scheme label for blob/data URLs) so logs never expose tokens or query strings.
 */
export const extractSafeHostname = (rawUrl) => {
  const value = String(rawUrl || "").trim();
  if (!value) return "";
  if (value.startsWith("blob:")) return "blob-cache";
  if (value.startsWith("data:")) return "data-uri";
  try {
    return new URL(value, typeof window !== "undefined" ? window.location.origin : "http://localhost").hostname || "";
  } catch {
    return "invalid-url";
  }
};

export const describeMediaErrorCode = (code) => MEDIA_ERROR_LABELS[Number(code)] || (code ? `MEDIA_ERR_${code}` : "");

/**
 * Records a structured, token-free diagnostic event for playback and provider failures.
 */
export const logPlaybackDiagnostic = (event, details = {}, level = "info") => {
  const audio = details.audio || null;
  const mediaErrorCode = details.errorCode ?? audio?.error?.code ?? null;
  const entry = {
    timestamp: new Date().toISOString(),
    event: String(event || "playback_event"),
    provider: details.provider || details.song?.source || "",
    title: details.title || details.song?.title || "",
    artist: details.artist || details.song?.artist || "",
    hostname: details.hostname || extractSafeHostname(details.url || details.song?.url || audio?.currentSrc || audio?.src),
    httpStatus: details.httpStatus ?? null,
    contentType: details.contentType || "",
    readyState: details.readyState ?? (audio ? audio.readyState : null),
    networkState: details.networkState ?? (audio ? audio.networkState : null),
    errorCode: mediaErrorCode,
    errorLabel: describeMediaErrorCode(mediaErrorCode),
    rejectionReason: details.rejectionReason || "",
    audioContextState: details.audioContextState || "",
    corsMode: details.corsMode || "",
    cached: Boolean(details.cached),
    playbackState: details.playbackState || "",
  };

  diagnosticBuffer.push(entry);
  if (diagnosticBuffer.length > MAX_DIAGNOSTIC_ENTRIES) {
    diagnosticBuffer.splice(0, diagnosticBuffer.length - MAX_DIAGNOSTIC_ENTRIES);
  }

  const summary = {
    provider: entry.provider,
    title: entry.title,
    artist: entry.artist,
    hostname: entry.hostname,
    httpStatus: entry.httpStatus,
    contentType: entry.contentType,
    readyState: entry.readyState,
    networkState: entry.networkState,
    errorCode: entry.errorCode,
    errorLabel: entry.errorLabel,
    rejectionReason: entry.rejectionReason,
    audioContextState: entry.audioContextState,
  };

  if (level === "error") {
    console.warn(`[AudioDiag:${entry.event}]`, summary);
  } else if (level === "warn") {
    console.warn(`[AudioDiag:${entry.event}]`, summary);
  }
  return entry;
};

export const getPlaybackDiagnostics = () => [...diagnosticBuffer];

export const clearPlaybackDiagnostics = () => {
  diagnosticBuffer.length = 0;
};
