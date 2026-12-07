import { CatalogPoolBadge } from "./BrowseViews.jsx";

// Moon Icon
const MoonIcon = ({ size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
  </svg>
);

// Sun Icon
const SunIcon = ({ size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <circle cx="12" cy="12" r="5" />
    <line x1="12" y1="1" x2="12" y2="3" />
    <line x1="12" y1="21" x2="12" y2="23" />
    <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
    <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
    <line x1="1" y1="12" x2="3" y2="12" />
    <line x1="21" y1="12" x2="23" y2="12" />
    <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
    <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
  </svg>
);

// Search Icon
const SearchIcon = ({ size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <circle cx="11" cy="11" r="8" />
    <path d="m21 21-4.35-4.35" />
  </svg>
);

const SlidersIcon = ({ size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <line x1="4" y1="21" x2="4" y2="14" />
    <line x1="4" y1="10" x2="4" y2="3" />
    <line x1="12" y1="21" x2="12" y2="12" />
    <line x1="12" y1="8" x2="12" y2="3" />
    <line x1="20" y1="21" x2="20" y2="16" />
    <line x1="20" y1="12" x2="20" y2="3" />
    <line x1="1" y1="14" x2="7" y2="14" />
    <line x1="9" y1="8" x2="15" y2="8" />
    <line x1="17" y1="16" x2="23" y2="16" />
  </svg>
);

const FILTERS = ["All", "Hindi", "English", "Telugu", "Tamil", "Kannada", "Malayalam", "Punjabi", "Electronic", "Hip-Hop"];

const Topbar = ({
  theme,
  toggleTheme,
  searchQuery,
  setSearchQuery,
  activeFilter,
  onFilterChange,
  onRemix,
  catalogPoolCount = 0,
  isPoolHydrating = false,
  onOpenExplore,
  onOpenSettings,
}) => {
  const filterLanguages = {
    All: "all",
    English: "english",
    Hindi: "hindi",
    Telugu: "telugu",
    Tamil: "tamil",
    Kannada: "kannada",
    Malayalam: "malayalam",
    Punjabi: "punjabi",
    Electronic: "electronic",
    "Hip-Hop": "hip-hop",
  };

  return (
    <div className="topbar">
      <div className="topbar-main">
        <div className="search-container">
          <SearchIcon size={19} />
          <input
            type="search"
            placeholder="Search songs, artists, moods..."
            className="search-input"
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            aria-label="Search songs and artists"
          />
          {searchQuery && (
            <button
              type="button"
              className="clear-search"
              onClick={() => setSearchQuery("")}
              aria-label="Clear search"
            >
              &times;
            </button>
          )}
        </div>
        <CatalogPoolBadge
          count={catalogPoolCount}
          isHydrating={isPoolHydrating}
          onClick={onOpenExplore}
        />
        {onOpenSettings && (
          <button
            type="button"
            className="theme-toggle customize-header-btn"
            onClick={onOpenSettings}
            title="Customize Meld theme, layout, offline & crossfade"
            aria-label="Customize & Settings"
          >
            <SlidersIcon size={18} />
            <span className="customize-btn-label">Customize</span>
          </button>
        )}
        <button
          type="button"
          className="theme-toggle"
          onClick={toggleTheme}
          title={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}
          aria-label={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}
        >
          {theme === "light" ? <MoonIcon size={20} /> : <SunIcon size={20} />}
        </button>
      </div>
      <div className="filter-chip-row" aria-label="Browse by language or mood">
        {FILTERS.map((filter) => (
          <span className="filter-chip-group" key={filter}>
            <button
              type="button"
              className={`filter-chip ${activeFilter === filter ? "active" : ""}`}
              onClick={() => onFilterChange(filter)}
              aria-pressed={activeFilter === filter}
            >
              {filter}
            </button>
            {onRemix && (
              <button
                type="button"
                className="filter-remix-button"
                onClick={() => onRemix(filterLanguages[filter] || "all")}
                aria-label={`Non-Stop ${filter} Remix`}
                title={`Play a non-stop ${filter} remix`}
              >
                ▶
              </button>
            )}
          </span>
        ))}
      </div>
    </div>
  );
};

export default Topbar;
