import React from "react";
import { useMusicStoreWithActions } from "../store";
import { searchDeepSongs } from "../api";
import { dedupeTracks, queryCatalogPool } from "../utils/catalogPool.js";
import {
  AlbumShelf,
  CatalogPoolBadge,
  CoverImage,
  EraFilterBar,
  InfiniteTrackSentinel,
  MusicianShelf,
  formatSourceBadge,
} from "./BrowseViews.jsx";
import OfflinePinButton from "./OfflinePinButton.jsx";

const PlayIcon = ({ size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" stroke="none">
    <path d="M5 3l14 9-14 9V3z" />
  </svg>
);

const SearchArea = ({ searchQuery, onOpenAlbum, onOpenMusician }) => {
  const { playSong, catalogPoolCount, isPoolHydrating } = useMusicStoreWithActions();
  const [activeEra, setActiveEra] = React.useState("all");
  const [results, setResults] = React.useState({ tracks: [], albums: [], musicians: [] });
  const [localMatchMeta, setLocalMatchMeta] = React.useState({ count: 0, queryTimeMs: 0 });
  const [loadingRemote, setLoadingRemote] = React.useState(false);
  const [error, setError] = React.useState("");
  const [page, setPage] = React.useState(0);
  const [hasMore, setHasMore] = React.useState(true);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const searchRunRef = React.useRef(0);

  // Instant <10ms local IndexedDB pool filter + simultaneous live API streaming
  React.useEffect(() => {
    const trimmed = String(searchQuery || "").trim();
    const runId = ++searchRunRef.current;

    const local = queryCatalogPool({
      query: trimmed,
      era: activeEra,
      limit: 300,
    });
    setLocalMatchMeta({ count: local.totalMatched, queryTimeMs: local.queryTimeMs });
    setPage(0);
    setHasMore(true);
    setError("");
    setResults((previous) => ({
      tracks: local.tracks,
      albums: trimmed ? previous.albums : [],
      musicians: trimmed ? previous.musicians : [],
    }));

    if (!trimmed && activeEra === "all" && local.tracks.length >= 100) {
      setLoadingRemote(false);
      return undefined;
    }

    let active = true;
    const debounceMs = trimmed ? 220 : 0;
    const timer = setTimeout(async () => {
      if (!active || runId !== searchRunRef.current) return;
      setLoadingRemote(true);

      try {
        const remote = await searchDeepSongs({
          query: trimmed,
          era: activeEra,
          page: 0,
          limit: 350,
          onBatch: (batch) => {
            if (!active || runId !== searchRunRef.current) return;
            const refreshedLocal = queryCatalogPool({
              query: trimmed,
              era: activeEra,
              limit: 300,
            });
            setResults((prev) => ({
              tracks: dedupeTracks([...refreshedLocal.tracks, ...(batch.tracks || []), ...prev.tracks]),
              albums: batch.albums?.length ? batch.albums : prev.albums,
              musicians: batch.musicians?.length ? batch.musicians : prev.musicians,
            }));
          },
        });

        if (!active || runId !== searchRunRef.current) return;
        const latestLocal = queryCatalogPool({
          query: trimmed,
          era: activeEra,
          limit: 400,
        });
        const mergedTracks = dedupeTracks([...latestLocal.tracks, ...(remote.tracks || [])]);
        setLocalMatchMeta({ count: latestLocal.totalMatched, queryTimeMs: latestLocal.queryTimeMs });
        setResults({
          tracks: mergedTracks,
          albums: remote.albums || [],
          musicians: remote.musicians || [],
        });
        setHasMore((remote.tracks || []).length > 0 || latestLocal.totalMatched > mergedTracks.length);
      } catch (err) {
        if (active && runId === searchRunRef.current) {
          console.error("Search error:", err);
          setError((prev) => (results.tracks.length ? prev : "Failed to fetch live songs. Showing cached catalog matches."));
        }
      } finally {
        if (active && runId === searchRunRef.current) {
          setLoadingRemote(false);
        }
      }
    }, debounceMs);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [searchQuery, activeEra]);

  const handleLoadMore = React.useCallback(async () => {
    if (loadingMore || !hasMore) return;
    const trimmed = String(searchQuery || "").trim();
    const nextPage = page + 1;
    setLoadingMore(true);

    try {
      const moreResults = await searchDeepSongs({
        query: trimmed,
        era: activeEra,
        page: nextPage,
        limit: 350,
      });

      const localExtra = queryCatalogPool({
        query: trimmed,
        era: activeEra,
        limit: 200,
        offset: results.tracks.length,
      });

      setResults((previous) => {
        const merged = dedupeTracks([
          ...previous.tracks,
          ...(moreResults.tracks || []),
          ...(localExtra.tracks || []),
        ]);
        const gained = merged.length - previous.tracks.length;
        setHasMore((moreResults.tracks || []).length > 0 && gained > 0);
        return {
          ...previous,
          tracks: merged,
        };
      });
      setPage(nextPage);
    } catch (err) {
      console.error("Load more error:", err);
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore, hasMore, searchQuery, activeEra, page, results.tracks.length]);

  const handlePlaySong = (song) => {
    playSong(song, results.tracks);
  };

  const trimmedQuery = String(searchQuery || "").trim();

  return (
    <div className="main-area-content">
      <div className="search-results-section">
        <div className="search-header-bar">
          <div>
            <h2 className="section-title">
              {trimmedQuery ? `Results for "${trimmedQuery}"` : "Instant Catalog Search & Era Explorer"}
            </h2>
            <p className="search-status-line">
              <span>
                {results.tracks.length.toLocaleString()} tracks shown
                {localMatchMeta.count > 0 && ` • ${localMatchMeta.count} instant local (${localMatchMeta.queryTimeMs}ms)`}
              </span>
              {loadingRemote && <span className="live-stream-pill">Streaming Jamendo, Audius &amp; Archive...</span>}
            </p>
          </div>
          <CatalogPoolBadge count={catalogPoolCount} isHydrating={isPoolHydrating} />
        </div>

        <EraFilterBar activeEra={activeEra} onChange={setActiveEra} label="Filter search by era" />

        {loadingRemote && !results.tracks.length && (
          <div className="loading-spinner" role="status">Searching Jamendo, Audius, Internet Archive &amp; MusicBrainz...</div>
        )}
        {error && !results.tracks.length && <div className="error-message">{error}</div>}
        {!loadingRemote && !results.tracks.length && !results.albums.length && !results.musicians.length && (
          <div className="empty-message">
            {trimmedQuery
              ? `No results found for "${trimmedQuery}" in this era.`
              : "Catalog pool is warming up. Type a song, artist, or classic keyword above."}
          </div>
        )}

        <div className="songs-grid">
          {results.tracks.map((song) => {
            const isPlayableTrack = Boolean(song.url)
              && song.playability !== "unavailable"
              && song.playability !== "external";
            return (
              <div key={song.id} className="song-card">
                <div className="song-image-container">
                  <CoverImage src={song.image} alt={song.title} className="song-image" loading="lazy" />
                  <button
                    className="card-play-btn"
                    type="button"
                    disabled={!isPlayableTrack}
                    aria-label={isPlayableTrack ? `Play ${song.title}` : `${song.title} unavailable`}
                    onClick={() => isPlayableTrack && handlePlaySong(song)}
                  >
                    <PlayIcon size={24} />
                  </button>
                </div>
                <div className="song-info-card">
                  <button
                    type="button"
                    className="entity-title-link song-title-card text-ellipsis"
                    disabled={!isPlayableTrack}
                    onClick={() => isPlayableTrack && handlePlaySong(song)}
                  >
                    {song.title}
                  </button>
                  <button
                    type="button"
                    className="song-artist-card text-ellipsis entity-subtitle-link"
                    onClick={() => onOpenMusician({ id: song.artistId, name: song.artist, source: song.source })}
                  >
                    {song.artist}
                  </button>
                  {song.albumId && (
                    <button
                      type="button"
                      className="entity-subtitle-link text-ellipsis"
                      onClick={() => onOpenAlbum({
                        id: song.albumId,
                        title: song.album,
                        artist: song.artist,
                        artistId: song.artistId,
                        image: song.image,
                        source: song.source,
                      })}
                    >
                      {song.album}
                    </button>
                  )}
                  <div className="song-meta-row">
                    <span className="song-source-badge source-license-pill">
                      {formatSourceBadge(song)}
                    </span>
                    {song.releaseDate && (
                      <span className="song-year-badge">
                        {String(song.releaseDate).slice(0, 4)}
                      </span>
                    )}
                  </div>
                  <OfflinePinButton song={song} compact />
                </div>
              </div>
            );
          })}
        </div>

        {results.albums.length > 0 && (
          <AlbumShelf albums={results.albums} onOpenAlbum={onOpenAlbum} onOpenMusician={onOpenMusician} title="Albums" />
        )}
        {results.musicians.length > 0 && (
          <MusicianShelf musicians={results.musicians} onOpenMusician={onOpenMusician} title="Musicians" />
        )}

        {results.tracks.length > 0 && (
          <InfiniteTrackSentinel
            onLoadMore={handleLoadMore}
            hasMore={hasMore}
            loading={loadingMore}
            totalCount={results.tracks.length}
            label="Load 100 More Tracks"
          />
        )}
      </div>
    </div>
  );
};

export default SearchArea;
