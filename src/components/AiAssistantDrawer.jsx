import React from "react";
import {
  ASSISTANT_ACTIONS,
  SUGGESTED_PROMPTS,
  getAiProxyUrl,
  isAssistantOffline,
  processAssistantMessage,
} from "../utils/aiAssistant.js";

const PLACEHOLDER_SVG_PREFIX = "data:image/svg+xml";

const hasRealArtwork = (src) => (
  typeof src === "string"
  && src.trim().length > 0
  && !src.startsWith(PLACEHOLDER_SVG_PREFIX)
);

const createMessageId = () => `ai-msg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

const AiAssistantDrawer = ({
  appState = {},
  smartMixes = [],
  discoveryState = {},
  offlineTracks = [],
  onExecuteAction,
  onSavePlaylist,
  onPlayPlaylist,
}) => {
  const [isOpen, setIsOpen] = React.useState(false);
  const [input, setInput] = React.useState("");
  const [messages, setMessages] = React.useState([]);
  const [isLoading, setIsLoading] = React.useState(false);
  const [isOffline, setIsOffline] = React.useState(() => isAssistantOffline());
  const [lastGeneratedPlaylist, setLastGeneratedPlaylist] = React.useState(null);
  const [savedPlaylistIds, setSavedPlaylistIds] = React.useState(() => new Set());
  const [queuedPlaylistIds, setQueuedPlaylistIds] = React.useState(() => new Set());

  const abortRef = React.useRef(null);
  const mountedRef = React.useRef(true);
  const listEndRef = React.useRef(null);
  const inputRef = React.useRef(null);
  const fabRef = React.useRef(null);

  React.useEffect(() => {
    mountedRef.current = true;
    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      mountedRef.current = false;
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      abortRef.current?.abort();
    };
  }, []);

  React.useEffect(() => {
    if (!isOpen) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        setIsOpen(false);
        fabRef.current?.focus();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    const focusTimer = setTimeout(() => {
      inputRef.current?.focus();
    }, 20);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      clearTimeout(focusTimer);
    };
  }, [isOpen]);

  React.useEffect(() => {
    if (isOpen) {
      listEndRef.current?.scrollIntoView?.({ behavior: "smooth", block: "end" });
    }
  }, [messages, isLoading, isOpen]);

  const hasCloudProxy = !isOffline && Boolean(getAiProxyUrl());
  const modeLabel = isOffline
    ? "Offline Mode"
    : hasCloudProxy
      ? "Cloud + Catalog Mode"
      : "Local + Catalog Mode";

  const handlePlayPlaylist = React.useCallback((playlist) => {
    if (!playlist?.tracks?.length) return;
    if (typeof onPlayPlaylist === "function") {
      onPlayPlaylist(playlist);
    } else if (typeof onExecuteAction === "function") {
      onExecuteAction({
        type: ASSISTANT_ACTIONS.GENERATE_PLAYLIST,
        title: playlist.title,
        description: playlist.description || "",
        tracks: playlist.tracks,
        criteria: playlist.criteria || {},
      });
    }
  }, [onExecuteAction, onPlayPlaylist]);

  const handleQueuePlaylist = React.useCallback((playlist) => {
    if (!playlist?.tracks?.length) return;
    onExecuteAction?.({
      type: ASSISTANT_ACTIONS.ADD_TO_QUEUE,
      tracks: playlist.tracks,
    });
    setQueuedPlaylistIds((prev) => new Set(prev).add(playlist.id));
  }, [onExecuteAction]);

  const handleSavePlaylist = React.useCallback((playlist) => {
    if (!playlist?.tracks?.length) return;
    if (typeof onSavePlaylist === "function") {
      onSavePlaylist(playlist);
    } else {
      onExecuteAction?.({
        type: ASSISTANT_ACTIONS.SAVE_PLAYLIST,
        title: playlist.title,
        tracks: playlist.tracks,
      });
    }
    setSavedPlaylistIds((prev) => new Set(prev).add(playlist.id));
  }, [onExecuteAction, onSavePlaylist]);

  const handleConfirmAction = React.useCallback((messageId, action) => {
    if (!action) return;
    onExecuteAction?.({ ...action, requiresConfirmation: false, confirmed: true });
    setMessages((prev) => prev.map((msg) => (
      msg.id === messageId
        ? {
          ...msg,
          pendingConfirmation: null,
          confirmationStatus: "confirmed",
          content: `${msg.content} Confirmed.`,
        }
        : msg
    )));
  }, [onExecuteAction]);

  const handleCancelAction = React.useCallback((messageId) => {
    setMessages((prev) => prev.map((msg) => (
      msg.id === messageId
        ? {
          ...msg,
          pendingConfirmation: null,
          confirmationStatus: "cancelled",
          content: "Cancelled. Your queue was kept unchanged.",
        }
        : msg
    )));
  }, []);

  const handleClearConversation = React.useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsLoading(false);
    setMessages([]);
    setLastGeneratedPlaylist(null);
    setSavedPlaylistIds(new Set());
    setQueuedPlaylistIds(new Set());
  }, []);

  const sendPrompt = React.useCallback(async (rawText) => {
    const text = String(rawText || "").trim();
    if (!text || isLoading) return;

    const userMsg = {
      id: createMessageId(),
      role: "user",
      content: text,
    };

    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setInput("");
    setIsLoading(true);

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const result = await processAssistantMessage({
        message: text,
        conversationHistory: nextHistory,
        appState,
        smartMixes,
        discoveryState,
        offlineTracks,
        lastGeneratedPlaylist,
        signal: controller.signal,
      });

      if (!mountedRef.current || controller.signal.aborted) return;

      const actions = Array.isArray(result?.actions) ? result.actions : [];
      let pendingConfirmation = null;

      for (const action of actions) {
        if (action.type === ASSISTANT_ACTIONS.CLEAR_QUEUE && action.requiresConfirmation) {
          pendingConfirmation = action;
          continue;
        }
        if (
          action.type === ASSISTANT_ACTIONS.GENERATE_PLAYLIST
          || action.type === ASSISTANT_ACTIONS.SEARCH_NEW_RELEASES
        ) {
          continue;
        }
        onExecuteAction?.(action);
      }

      if (result?.playlist?.tracks?.length) {
        setLastGeneratedPlaylist(result.playlist);
        if (result.autoPlay) {
          handlePlayPlaylist(result.playlist);
        }
      }

      const assistantMsg = {
        id: createMessageId(),
        role: "assistant",
        content: result?.reply || "Done.",
        playlist: result?.playlist || null,
        pendingConfirmation,
      };

      setMessages((prev) => [...prev, assistantMsg]);
    } catch (error) {
      if (!mountedRef.current || controller.signal.aborted) return;
      setMessages((prev) => [
        ...prev,
        {
          id: createMessageId(),
          role: "assistant",
          content: error?.message || "Something went wrong while processing your request.",
        },
      ]);
    } finally {
      if (mountedRef.current && abortRef.current === controller) {
        abortRef.current = null;
        setIsLoading(false);
      }
    }
  }, [
    appState,
    discoveryState,
    handlePlayPlaylist,
    isLoading,
    lastGeneratedPlaylist,
    messages,
    offlineTracks,
    onExecuteAction,
    smartMixes,
  ]);

  const handleSubmit = (event) => {
    event.preventDefault();
    void sendPrompt(input);
  };

  return (
    <div className="ai-assistant-root">
      <button
        ref={fabRef}
        type="button"
        className={`ai-fab-btn${isOpen ? " is-open" : ""}`}
        aria-label={isOpen ? "Close AI Music Assistant" : "Open AI Music Assistant"}
        aria-expanded={isOpen}
        onClick={() => setIsOpen((open) => !open)}
      >
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="M12 3l1.9 4.5L18.5 9l-4.6 1.5L12 15l-1.9-4.5L5.5 9l4.6-1.5L12 3z" />
          <path d="M5 17l.9 2.1L8 20l-2.1.9L5 23l-.9-2.1L2 20l2.1-.9L5 17z" />
          <path d="M19 14l.8 1.7L21.5 16.5l-1.7.8L19 19l-.8-1.7-1.7-.8 1.7-.8L19 14z" />
        </svg>
        <span className="ai-fab-label">AI DJ</span>
      </button>

      {isOpen && (
        <section
          className="ai-assistant-drawer"
          role="dialog"
          aria-label="AI Music Assistant"
          aria-modal="false"
        >
          <header className="ai-drawer-header">
            <div className="ai-drawer-title-group">
              <span className="ai-drawer-title">Nishu AI Assistant</span>
              <span className={`ai-mode-badge${isOffline ? " is-offline" : ""}`}>
                {modeLabel}
              </span>
            </div>
            <div className="ai-drawer-header-actions">
              <button
                type="button"
                className="ai-header-btn"
                onClick={handleClearConversation}
                aria-label="Clear conversation"
                title="Clear conversation"
                disabled={messages.length === 0 && !isLoading}
              >
                Clear
              </button>
              <button
                type="button"
                className="ai-header-btn ai-close-btn"
                onClick={() => {
                  setIsOpen(false);
                  fabRef.current?.focus();
                }}
                aria-label="Close AI Music Assistant"
                title="Close (Esc)"
              >
                ×
              </button>
            </div>
          </header>

          <div className="ai-messages" role="log" aria-live="polite" aria-relevant="additions text">
            {messages.length === 0 && (
              <div className="ai-empty-state">
                <p className="ai-empty-heading">
                  Ask me to build playlists, find similar tracks, explore new releases, or control playback.
                </p>
                <div className="ai-prompt-chips" role="group" aria-label="Suggested prompts">
                  {SUGGESTED_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      className="ai-prompt-chip"
                      onClick={() => void sendPrompt(prompt)}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((msg) => (
              <div key={msg.id} className={`ai-msg ai-msg--${msg.role}`}>
                <div className="ai-msg-bubble">
                  <p className="ai-msg-text">{msg.content}</p>

                  {msg.pendingConfirmation && (
                    <div className="ai-confirm-box" role="alert">
                      <span className="ai-confirm-label">Confirm clearing queue?</span>
                      <div className="ai-confirm-actions">
                        <button
                          type="button"
                          className="ai-confirm-btn ai-confirm-btn--danger"
                          onClick={() => handleConfirmAction(msg.id, msg.pendingConfirmation)}
                        >
                          Confirm
                        </button>
                        <button
                          type="button"
                          className="ai-confirm-btn ai-confirm-btn--cancel"
                          onClick={() => handleCancelAction(msg.id)}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}

                  {msg.playlist && Array.isArray(msg.playlist.tracks) && msg.playlist.tracks.length > 0 && (
                    <div className="ai-playlist-card">
                      <div className="ai-playlist-card-head">
                        {hasRealArtwork(msg.playlist.artwork) ? (
                          <img
                            className="ai-playlist-cover"
                            src={msg.playlist.artwork}
                            alt=""
                            loading="lazy"
                          />
                        ) : (
                          <div className="ai-playlist-cover ai-playlist-cover--fallback" aria-hidden="true">
                            ♪
                          </div>
                        )}
                        <div className="ai-playlist-meta">
                          <strong className="ai-playlist-title">{msg.playlist.title}</strong>
                          <span className="ai-playlist-count">{msg.playlist.tracks.length} tracks</span>
                          {msg.playlist.description && (
                            <p className="ai-playlist-desc">{msg.playlist.description}</p>
                          )}
                        </div>
                      </div>

                      <ul className="ai-playlist-preview">
                        {msg.playlist.tracks.slice(0, 4).map((track) => (
                          <li key={track.id} className="ai-playlist-preview-item">
                            <span className="ai-track-name">{track.title || "Untitled"}</span>
                            <span className="ai-track-artist">{track.artist || "Unknown Artist"}</span>
                          </li>
                        ))}
                      </ul>

                      <div className="ai-playlist-actions">
                        <button
                          type="button"
                          className="ai-card-btn ai-card-btn--primary"
                          onClick={() => handlePlayPlaylist(msg.playlist)}
                        >
                          Play Now
                        </button>
                        <button
                          type="button"
                          className="ai-card-btn"
                          onClick={() => handleQueuePlaylist(msg.playlist)}
                        >
                          {queuedPlaylistIds.has(msg.playlist.id) ? "Queued ✓" : "Add to Queue"}
                        </button>
                        <button
                          type="button"
                          className="ai-card-btn"
                          onClick={() => handleSavePlaylist(msg.playlist)}
                        >
                          {savedPlaylistIds.has(msg.playlist.id) ? "Saved ✓" : "Save Playlist"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            ))}

            {isLoading && (
              <div className="ai-msg ai-msg--assistant ai-msg--loading" role="status">
                <div className="ai-msg-bubble">
                  <span className="ai-thinking-dots">Thinking...</span>
                </div>
              </div>
            )}

            <div ref={listEndRef} />
          </div>

          <form className="ai-input-form" onSubmit={handleSubmit}>
            <input
              ref={inputRef}
              type="text"
              className="ai-input"
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder={isOffline ? "Ask offline catalog or playback commands..." : "Ask for songs, playlists, or controls..."}
              aria-label="Message AI Music Assistant"
              disabled={isLoading}
            />
            <button
              type="submit"
              className="ai-send-btn"
              disabled={isLoading || !input.trim()}
              aria-label="Send message"
            >
              Send
            </button>
          </form>
        </section>
      )}
    </div>
  );
};

export default AiAssistantDrawer;
