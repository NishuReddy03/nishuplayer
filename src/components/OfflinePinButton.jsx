import React from "react";
import {
  getOfflineTrack,
  pinTrackOffline,
  subscribeOfflineCache,
  unpinTrackOffline,
} from "../utils/offlineCache.js";

const OfflinePinButton = ({ song, compact = false, showStatus = false }) => {
  const [record, setRecord] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");

  React.useEffect(() => {
    let active = true;
    const refresh = () => {
      getOfflineTrack(song.id).then((track) => {
        if (active) setRecord(track);
      }).catch((loadError) => {
        if (active) console.warn("Could not read offline track state:", loadError);
      });
    };
    refresh();
    const unsubscribe = subscribeOfflineCache(refresh);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [song.id]);

  const togglePin = async (event) => {
    event.stopPropagation();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (record?.offlinePinned) await unpinTrackOffline(song.id);
      else await pinTrackOffline(song);
    } catch (pinError) {
      console.warn("Could not update offline track:", pinError);
      setError(pinError.message || "Offline save failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      className={`offline-pin-button ${compact ? "compact" : ""} ${showStatus ? "show-status" : ""} ${record?.offlinePinned ? "is-pinned" : ""}`}
      onClick={togglePin}
      disabled={busy || !song.url}
      aria-label={record?.offlinePinned ? `Unpin ${song.title} offline` : `Pin ${song.title} offline`}
      aria-pressed={Boolean(record?.offlinePinned)}
      title={error || (record?.offlinePinned ? "Remove offline pin" : record ? "Cached offline · Pin to keep" : "Pin for offline listening")}
    >
      <span aria-hidden="true">{busy ? "…" : record?.offlinePinned ? "✓" : "☁"}</span>
      {!compact && !showStatus && <span>{record ? "Offline Ready" : "Offline pin"}</span>}
      {showStatus && <span>{record ? "Offline Ready" : "Pin offline"}</span>}
    </button>
  );
};

export default OfflinePinButton;
