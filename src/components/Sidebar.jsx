// Home Icon
const HomeIcon = ({ size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    <polyline points="9 22 9 12 15 12 15 22" />
  </svg>
);

// Heart Icon
const HeartIcon = ({ size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
  </svg>
);

// Plus Icon
const PlusIcon = ({ size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <path d="M12 8v8M8 12h8" />
  </svg>
);

// Globe Icon
const GlobeIcon = ({ size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <circle cx="12" cy="12" r="10" />
    <path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
  </svg>
);

const MusicIcon = ({ size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <path d="M9 18V5l12-2v13" />
    <circle cx="6" cy="18" r="3" />
    <circle cx="18" cy="16" r="3" />
  </svg>
);

const SearchIcon = ({ size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <circle cx="11" cy="11" r="8" />
    <path d="m21 21-4.35-4.35" />
  </svg>
);

const HistoryIcon = ({ size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <path d="M3 12a9 9 0 1 0 2.64-6.36L3 8" />
    <path d="M3 3v5h5M12 7v5l3 2" />
  </svg>
);

const RadioIcon = ({ size = 24 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="2" />
    <path d="M16.24 7.76a6 6 0 0 1 0 8.49m-8.48-.01a6 6 0 0 1 0-8.49m11.31-2.82a10 10 0 0 1 0 14.14m-14.14 0a10 10 0 0 1 0-14.14" />
  </svg>
);

const SettingsIcon = ({ size = 21 }) => (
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

const Sidebar = ({
  activeNav,
  setActiveNav,
  collapsed = false,
  onToggleCollapse,
  onOpenSettings,
}) => {
  const handleNavClick = (nav) => {
    setActiveNav(nav);
  };
  const navItems = [
    { id: "home", label: "Home", icon: HomeIcon },
    { id: "explore", label: "All Songs", icon: GlobeIcon },
    { id: "radio", label: "Live Radio", icon: RadioIcon },
    { id: "new-releases", label: "New Releases", icon: PlusIcon },
    { id: "movie-music", label: "Movie Music", icon: MusicIcon },
    { id: "top-charts", label: "Charts", icon: GlobeIcon },
    { id: "musicians", label: "Musicians", icon: MusicIcon },
    { id: "liked", label: "Liked Songs", icon: HeartIcon },
    { id: "history", label: "History", icon: HistoryIcon },
    { id: "free-music", label: "Free Catalog", icon: MusicIcon },
    { id: "offline", label: "Offline Ready", icon: PlusIcon },
    { id: "latest", label: "Latest", icon: PlusIcon },
    { id: "albums", label: "Albums", icon: MusicIcon },
    { id: "search", label: "Search", icon: SearchIcon },
    { id: "library", label: "Library", icon: HeartIcon },
  ];

  return (
    <div className={`sidebar ${collapsed ? "is-collapsed" : ""}`}>
      <div className="logo-container">
        <h2 onClick={() => handleNavClick("home")} style={{ cursor: "pointer" }} title="NishuPlayer">{collapsed ? "N" : "NishuPlayer"}</h2>
        <button
          type="button"
          className="rail-collapse-button"
          onClick={onToggleCollapse}
          aria-label={collapsed ? "Expand navigation" : "Collapse navigation"}
          title={collapsed ? "Expand navigation" : "Collapse navigation"}
        >
          {collapsed ? "›" : "‹"}
        </button>
      </div>
      <div className="nav-section">
        <h3 className="nav-section-title">{collapsed ? "" : "Discover"}</h3>
        <ul>
          {navItems.map(({ id, label, icon: Icon }) => (
            <li
              key={id}
              className={`nav-item ${activeNav === id || (id === "library" && activeNav === "liked") ? "active" : ""}`}
              onClick={() => handleNavClick(id)}
              role="button"
              tabIndex={0}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  handleNavClick(id);
                }
              }}
            >
              <Icon size={21} />
              <span>{label}</span>
            </li>
          ))}
        </ul>
      </div>
      {onOpenSettings && (
        <button
          type="button"
          className="nav-item sidebar-customize-btn"
          onClick={onOpenSettings}
          aria-label="Customize & Settings"
          title="Customize theme, layout, offline & crossfade"
        >
          <SettingsIcon size={21} />
          <span>Customize</span>
        </button>
      )}
      <a
        className="android-download-link"
        href="https://github.com/NishuReddy03/nishuplayer/releases/latest"
        target="_blank"
        rel="noreferrer"
      >
        <span aria-hidden="true">↓</span>
        <span>
          <strong>Download Android APK</strong>
          <small>Get the latest release</small>
        </span>
      </a>
    </div>
  );
};

export default Sidebar;
