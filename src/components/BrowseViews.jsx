import React from "react";
import { getAlbumDetails, getMusicianProfile } from "../api.js";
import { ERA_FILTERS } from "../utils/catalogPool.js";

const EMPTY_ART = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 400 400'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop stop-color='%231c7c54'/%3E%3Cstop offset='1' stop-color='%23222438'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='400' height='400' fill='url(%23g)'/%3E%3Cpath d='M200 105v140a42 42 0 1 1-24-38V135l120-25v120a42 42 0 1 1-24-38V80z' fill='white' opacity='.72'/%3E%3C/svg%3E";

export const formatSourceBadge = (song) => {
  const id = typeof song?.id === "string" ? song.id : "";
  if (song?.isLive || song?.live || song?.streamType === "live" || song?.source === "Live Radio") {
    return "Live Radio";
  }
  if (song?.playability === "external") {
    return `${song?.source || "External"} (External)`;
  }
  if (song?.playability === "unavailable" || !song?.url) {
    return `${song?.source || "Catalog"} (Unavailable)`;
  }
  if (song?.source === "iTunes" || song?.playability === "preview" || song?.previewOnly) {
    return "iTunes 30s Preview";
  }
  if (song?.source === "Jamendo" || id.startsWith("jam-")) {
    return "Jamendo CC";
  }
  if (song?.source === "Internet Archive" || id.startsWith("ia-")) {
    return "Internet Archive";
  }
  if (song?.source === "Audius" || id.startsWith("aud-")) {
    return "Audius";
  }
  if (song?.local) {
    return "Local";
  }
  return song?.source || "Open Audio";
};

const getCoverArtUrl = (item) => {
  if (item?.image) return item.image;
  const id = typeof item?.id === "string" ? item.id : "";
  if (id.startsWith("mb-")) {
    const mbid = item?.sourceId || id.slice(3);
    if (mbid) return `https://coverartarchive.org/release-group/${encodeURIComponent(mbid)}/front-500`;
  }
  return "";
};

export const CoverImage = ({ src, alt = "", className, onError, ...props }) => {
  const [image, setImage] = React.useState(src || EMPTY_ART);
  React.useEffect(() => setImage(src || EMPTY_ART), [src]);
  return (
    <img
      {...props}
      className={className}
      src={image}
      alt={alt}
      onError={(event) => {
        setImage(EMPTY_ART);
        onError?.(event);
      }}
    />
  );
};

const displayYear = (date) => {
  const year = String(date || "").slice(0, 4);
  return /^\d{4}$/.test(year) ? year : "Independent";
};

const BrowseSkeletons = ({ musicians = false }) => (
  <div className={`entity-carousel ${musicians ? "musician-carousel" : ""}`} aria-label="Loading catalog">
    {Array.from({ length: 5 }, (_, index) => (
      <div className={`browse-skeleton ${musicians ? "artist-skeleton" : ""}`} key={index}>
        <div className="skeleton" />
        <div className="skeleton skeleton-line" />
        <div className="skeleton skeleton-line short" />
      </div>
    ))}
  </div>
);

export const AlbumShelf = ({ albums, loading, onOpenAlbum, onOpenMusician, title = "Featured Albums" }) => (
  <section className="shelf-section browse-shelf">
    <div className="shelf-heading"><div><h2>{title}</h2><p>Full-length releases from independent artists</p></div></div>
    {loading ? <BrowseSkeletons /> : albums.length ? (
      <div className="entity-carousel">
        {albums.map((album) => (
          <article className="album-card" key={album.id}>
            <button type="button" className="entity-art-button" onClick={() => onOpenAlbum(album)} aria-label={`Open album ${album.title}`}>
              <CoverImage src={album.image} alt="" loading="lazy" />
              <span className="entity-play-mark" aria-hidden="true">▶</span>
            </button>
            <button type="button" className="entity-title-link" onClick={() => onOpenAlbum(album)}>{album.title}</button>
            <button type="button" className="entity-subtitle-link" onClick={() => onOpenMusician({ id: album.artistId, name: album.artist, source: album.source })}>{album.artist}</button>
            <span className="entity-meta">{displayYear(album.releaseDate)} · {album.source}</span>
          </article>
        ))}
      </div>
    ) : <div className="shelf-status">Albums are unavailable right now.</div>}
  </section>
);

export const MusicianShelf = ({ musicians, loading, onOpenMusician, title = "Top Musicians" }) => (
  <section className="shelf-section browse-shelf">
    <div className="shelf-heading"><div><h2>{title}</h2><p>Meet the artists behind the music</p></div></div>
    {loading ? <BrowseSkeletons musicians /> : musicians.length ? (
      <div className="entity-carousel musician-carousel">
        {musicians.map((musician) => (
          <button type="button" className="musician-card" key={musician.id} onClick={() => onOpenMusician(musician)}>
            <CoverImage src={musician.image} alt="" loading="lazy" />
            <strong>{musician.name}</strong>
            <span className="entity-meta">{musician.genre || "Independent"} · {musician.source}</span>
          </button>
        ))}
      </div>
    ) : <div className="shelf-status">Musicians are unavailable right now.</div>}
  </section>
);

const formatDuration = (duration) => `${Math.floor((duration || 0) / 60)}:${String((duration || 0) % 60).padStart(2, "0")}`;

const useDialogControls = (onClose) => {
  const onCloseRef = React.useRef(onClose);
  onCloseRef.current = onClose;
  React.useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    const handleKeyDown = (event) => {
      if (event.key === "Escape") onCloseRef.current();
    };
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);
};

export const AlbumDetailModal = ({ album, onClose, onOpenMusician, onPlay, currentSongId }) => {
  const [details, setDetails] = React.useState(album);
  const [loading, setLoading] = React.useState(true);
  useDialogControls(onClose);
  React.useEffect(() => {
    let active = true;
    setDetails(album);
    setLoading(true);
    getAlbumDetails(album).then((result) => {
      if (active) setDetails(result);
    }).catch((error) => {
      console.error("Could not load album details:", error);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [album]);
  const tracks = details.tracks || [];
  const rawCoverUrl = getCoverArtUrl(details) || getCoverArtUrl(album);
  const [heroImage, setHeroImage] = React.useState(rawCoverUrl || EMPTY_ART);
  React.useEffect(() => {
    setHeroImage(rawCoverUrl || EMPTY_ART);
  }, [rawCoverUrl]);
  const albumTitle = details.title || album.title;
  const albumArtist = details.artist || album.artist;
  const albumSourceLabel = formatSourceBadge(details);

  return (
    <div className="detail-overlay" role="presentation" onClick={onClose}>
      <section className="detail-dialog album-detail" role="dialog" aria-modal="true" aria-label={`${albumTitle} album details`} onClick={(event) => event.stopPropagation()}>
        <button type="button" className="detail-close" onClick={onClose} aria-label="Close album details">×</button>
        <div className="detail-hero album-hero" style={{ "--detail-image": `url("${heroImage}")` }}>
          <CoverImage
            src={heroImage}
            alt=""
            className="detail-cover"
            onError={() => setHeroImage(EMPTY_ART)}
          />
          <div className="detail-hero-copy">
            <p className="eyebrow">ALBUM</p>
            <h2>{albumTitle}</h2>
            <button type="button" className="detail-link" onClick={() => onOpenMusician({ id: details.artistId || album.artistId, name: albumArtist, source: details.source || album.source })}>{albumArtist}</button>
            <p>{displayYear(details.releaseDate || album.releaseDate)} · {albumSourceLabel}</p>
            <span className="detail-quality">320kbps HQ</span>
            <span className="detail-quality source-license-pill" style={{ marginLeft: 8 }}>{albumSourceLabel}</span>
          </div>
        </div>
        <div className="detail-actions">
          <button type="button" className="primary-action" disabled={!tracks.length} onClick={() => onPlay(tracks)}>▶ Play Full Album</button>
          <button type="button" className="secondary-action" disabled={!tracks.length} onClick={() => onPlay([...tracks].sort(() => Math.random() - 0.5))}>Shuffle Album</button>
        </div>
        <div className="detail-tracklist">
          <div className="detail-list-heading album-track-heading"><span>#</span><span>Title</span><span>Quality</span><span>Duration</span></div>
          {loading && <p className="shelf-status" role="status">Loading tracklist...</p>}
          {!loading && tracks.map((track, index) => (
            <button type="button" className={`detail-track-row album-track-row ${track.id === currentSongId ? "active" : ""}`} key={track.id} onClick={() => onPlay(tracks, track)}>
              <span>{track.id === currentSongId ? "♫" : index + 1}</span>
              <span className="detail-track-title">
                <strong>{track.title}</strong>
                <small>{track.artist} · <span className="source-license-pill">{formatSourceBadge(track)}</span></small>
              </span>
              <span className="track-quality-badge">{track.audioQuality?.bitrate ? `${track.audioQuality.bitrate}kbps` : track.audioQuality?.format || "Open"}</span>
              <span>{formatDuration(track.duration)}</span>
            </button>
          ))}
          {!loading && !tracks.length && <p className="shelf-status">No playable tracks are available for this album.</p>}
        </div>
      </section>
    </div>
  );
};

export const MusicianDetailModal = ({ musician, onClose, onOpenAlbum, onPlay }) => {
  const [profile, setProfile] = React.useState(musician);
  const [loading, setLoading] = React.useState(true);
  useDialogControls(onClose);
  React.useEffect(() => {
    let active = true;
    setProfile(musician);
    setLoading(true);
    getMusicianProfile(musician).then((result) => {
      if (active) setProfile(result);
    }).catch((error) => {
      console.error("Could not load musician profile:", error);
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [musician]);
  const tracks = profile.tracks || [];
  const albums = profile.albums || [];
  const musicianSourceLabel = formatSourceBadge({ ...musician, ...profile });

  return (
    <div className="detail-overlay" role="presentation" onClick={onClose}>
      <section className="detail-dialog musician-detail" role="dialog" aria-modal="true" aria-label={`${musician.name} musician profile`} onClick={(event) => event.stopPropagation()}>
        <button type="button" className="detail-close" onClick={onClose} aria-label="Close musician profile">×</button>
        <div className="musician-hero">
          <CoverImage src={profile.image || musician.image} alt="" />
          <div>
            <p className="eyebrow">{profile.verified ? "VERIFIED ARTIST" : `${profile.source || musician.source || "INDEPENDENT"} ARTIST`}</p>
            <h2>{profile.name || musician.name}</h2>
            <p>{[profile.artistType, profile.area, musicianSourceLabel].filter(Boolean).join(" · ")}</p>
            <span className="song-source-badge source-license-pill">{musicianSourceLabel}</span>
            {profile.disambiguation && <p className="musician-disambiguation">{profile.disambiguation}</p>}
          </div>
        </div>
        {profile.bioTags?.length > 0 && (
          <div className="musician-bio-tags" aria-label="Artist profile tags">
            {profile.bioTags.slice(0, 8).map((tag) => <span key={tag}>{tag}</span>)}
          </div>
        )}
        <div className="detail-actions">
          <button type="button" className="primary-action" disabled={!tracks.length} onClick={() => onPlay(tracks)}>▶ Play Top Mix</button>
        </div>
        <section className="profile-section">
          <h3>Popular Tracks</h3>
          {loading && <p className="shelf-status" role="status">Loading artist profile...</p>}
          {!loading && tracks.slice(0, 5).map((track, index) => (
            <button type="button" className="detail-track-row" key={track.id} onClick={() => onPlay(tracks, track)}>
              <span>{index + 1}</span>
              <span className="detail-track-title">
                <strong>{track.title}</strong>
                <small>{track.album ? `${track.album} · ` : ""}<span className="source-license-pill">{formatSourceBadge(track)}</span></small>
              </span>
              <span>{formatDuration(track.duration)}</span>
            </button>
          ))}
          {!loading && !tracks.length && <p className="shelf-status">No popular tracks are available yet.</p>}
        </section>
        <section className="profile-section">
          <h3>Albums &amp; EPs</h3>
          {albums.length ? <div className="entity-carousel profile-albums">
            {albums.map((album) => (
              <article className="album-card" key={album.id}>
                <button type="button" className="entity-art-button" onClick={() => onOpenAlbum(album)} aria-label={`Open album ${album.title}`}><CoverImage src={getCoverArtUrl(album)} alt="" loading="lazy" /></button>
                <button type="button" className="entity-title-link" onClick={() => onOpenAlbum(album)}>{album.title}</button>
                <span className="entity-meta">{displayYear(album.releaseDate)} · {formatSourceBadge(album)}</span>
              </article>
            ))}
          </div> : <p className="shelf-status">{loading ? "Loading discography..." : "No albums are available for this artist."}</p>}
        </section>
      </section>
    </div>
  );
};

export const EraFilterBar = ({ activeEra = "all", onChange, label = "Filter by era" }) => (
  <div className="era-filter-row" role="group" aria-label={label}>
    {ERA_FILTERS.map((era) => (
      <button
        key={era.id}
        type="button"
        className={`era-chip ${activeEra === era.id ? "active" : ""}`}
        aria-pressed={activeEra === era.id}
        onClick={() => onChange(era.id)}
      >
        {era.label}
      </button>
    ))}
  </div>
);

export const CatalogPoolBadge = ({ count = 0, isHydrating = false, onClick, compact = false }) => {
  const displayCount = count > 0 ? `${count.toLocaleString()}+` : "0";
  const text = compact ? `${displayCount} Tracks` : `${displayCount} Playable Tracks Loaded`;
  if (onClick) {
    return (
      <button
        type="button"
        className={`catalog-pool-badge ${isHydrating ? "hydrating" : ""}`}
        onClick={onClick}
        title={`${displayCount} Playable Tracks Loaded • Latest & Classics`}
      >
        <span className="pool-dot" aria-hidden="true" />
        <span>{text}</span>
        <span className="pool-badge-detail"> • Latest &amp; Classics</span>
      </button>
    );
  }
  return (
    <span className={`catalog-pool-badge static ${isHydrating ? "hydrating" : ""}`}>
      <span className="pool-dot" aria-hidden="true" />
      <span>{text}</span>
      <span className="pool-badge-detail"> • Latest &amp; Classics</span>
    </span>
  );
};

export const InfiniteTrackSentinel = ({
  onLoadMore,
  hasMore = true,
  loading = false,
  totalCount = 0,
  label = "Load 100 More Tracks",
}) => {
  const sentinelRef = React.useRef(null);
  const onLoadMoreRef = React.useRef(onLoadMore);
  onLoadMoreRef.current = onLoadMore;

  React.useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !hasMore || typeof IntersectionObserver === "undefined") return undefined;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting) && !loading) {
          onLoadMoreRef.current?.();
        }
      },
      { rootMargin: "320px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, loading, totalCount]);

  if (!hasMore && !loading) return null;

  return (
    <div ref={sentinelRef} className="infinite-scroll-footer">
      <button
        type="button"
        className="load-more-btn"
        onClick={() => onLoadMore?.()}
        disabled={loading}
      >
        {loading ? "Loading more tracks..." : label}
      </button>
    </div>
  );
};
