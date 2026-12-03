import React from "react";
import { useMusicStoreWithActions } from "../store";
import { searchSongs } from "../api";
import { AlbumShelf, CoverImage, MusicianShelf } from "./BrowseViews.jsx";
import OfflinePinButton from "./OfflinePinButton.jsx";

// Search Icon
const SearchIcon = ({ size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <circle cx="11" cy="11" r="8" />
    <path d="m21 21-4.35-4.35" />
  </svg>
);

// Play Icon
const PlayIcon = ({ size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" stroke="none">
    <path d="M5 3l14 9-14 9V3z" />
  </svg>
);

const SearchArea = ({ searchQuery, onOpenAlbum, onOpenMusician }) => {
  const { playSong } = useMusicStoreWithActions();
  const [results, setResults] = React.useState({ tracks: [], albums: [], musicians: [] });
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState("");
  const [loadingMore, setLoadingMore] = React.useState(false);

  // Search for songs when query changes
  React.useEffect(() => {
    if (!searchQuery.trim()) {
      setResults({ tracks: [], albums: [], musicians: [] });
      return;
    }

    let active = true;
    const searchTimeout = setTimeout(async () => {
      setLoading(true);
      setError("");

      try {
        const searchResults = await searchSongs(searchQuery, 0);
        if (active) setResults(searchResults);
      } catch (err) {
        if (active) {
          setError("Failed to fetch songs. Please try again later.");
          console.error("Search error:", err);
        }
      } finally {
        if (active) setLoading(false);
      }
    }, 600); // Debounce search

    return () => {
      active = false;
      clearTimeout(searchTimeout);
    };
  }, [searchQuery]);

  const handleLoadMore = async () => {
    if (loadingMore) return;
    setLoadingMore(true);
    try {
      const nextPage = Math.floor(results.tracks.length / 20);
      const moreResults = await searchSongs(searchQuery, nextPage);
      if (moreResults.tracks.length > 0) {
        setResults((previous) => ({ ...previous, tracks: [...previous.tracks, ...moreResults.tracks] }));
      }
    } catch (err) {
      console.error("Load more error:", err);
    } finally {
      setLoadingMore(false);
    }
  };

  const handlePlaySong = (song) => {
    playSong(song, results.tracks);
  };

  // Home view
  if (!searchQuery) {
    const hour = new Date().getHours();
    let greeting = "Good evening";
    if (hour < 12) greeting = "Good morning";
    else if (hour < 18) greeting = "Good afternoon";

    return (
      <div className="main-area-content">
        <div className="home-section">
          <h1 className="greeting">{greeting}</h1>
          <p className="subtitle">Search for a song, artist, or album to start listening.</p>
          <div className="placeholder-banner">
            <div className="banner-content">
              <h2>Discover High-Quality Music</h2>
              <p>Completely free, full-length tracks with EQ and Bass Boost.</p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Search results view
  return (
    <div className="main-area-content">
      <div className="search-results-section">
        <h2 className="section-title">Top Results for "{searchQuery}"</h2>

        {loading && <div className="loading-spinner">Searching open-music providers...</div>}
        {error && <div className="error-message">{error}</div>}
        {!loading && !error && !results.tracks.length && !results.albums.length && !results.musicians.length && searchQuery.length > 2 && (
          <div className="empty-message">No results found for "{searchQuery}"</div>
        )}

        <div className="songs-grid">
          {results.tracks.map((song) => (
            <div
              key={song.id}
              className="song-card"
            >
              <div className="song-image-container">
                <CoverImage src={song.image} alt={song.title} className="song-image" />
                <button
                  className="card-play-btn"
                  type="button"
                  aria-label={`Play ${song.title}`}
                  onClick={(e) => {
                    handlePlaySong(song);
                  }}
                >
                  <PlayIcon size={24} />
                </button>
              </div>
              <div className="song-info-card">
                <button type="button" className="entity-title-link song-title-card text-ellipsis" onClick={() => handlePlaySong(song)}>{song.title}</button>
                <button type="button" className="song-artist-card text-ellipsis entity-subtitle-link" onClick={() => onOpenMusician({ id: song.artistId, name: song.artist, source: song.source })}>{song.artist}</button>
                {song.albumId && <button type="button" className="entity-subtitle-link text-ellipsis" onClick={() => onOpenAlbum({ id: song.albumId, title: song.album, artist: song.artist, artistId: song.artistId, image: song.image, source: song.source })}>{song.album}</button>}
                <span className="song-source-badge">
                  {song.source || (song.id?.startsWith("jam-") ? "Jamendo" : "Open Audio")}
                </span>
                <OfflinePinButton song={song} compact />
              </div>
            </div>
          ))}
        </div>

        {results.albums.length > 0 && <AlbumShelf albums={results.albums} onOpenAlbum={onOpenAlbum} onOpenMusician={onOpenMusician} title="Albums" />}
        {results.musicians.length > 0 && <MusicianShelf musicians={results.musicians} onOpenMusician={onOpenMusician} title="Musicians" />}

        {results.tracks.length > 0 && (
          <div className="load-more-container" style={{ textAlign: "center", marginTop: "2rem", paddingBottom: "2rem" }}>
            <button
              className="load-more-btn"
              onClick={handleLoadMore}
              disabled={loadingMore}
              style={{
                backgroundColor: "var(--primary-color)",
                color: "white",
                border: "none",
                padding: "0.8rem 2rem",
                borderRadius: "500px",
                fontWeight: "bold",
                cursor: loadingMore ? "not-allowed" : "pointer",
                opacity: loadingMore ? 0.7 : 1,
                fontSize: "1rem"
              }}
            >
              {loadingMore ? "Loading more..." : "Load More Results"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export default SearchArea;
