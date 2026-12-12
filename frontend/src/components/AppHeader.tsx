import { NavLink } from 'react-router';

export default function AppHeader() {
  return (
    <header className="app-header">
      <NavLink to="/" className="brand" aria-label="Brussels Building Explorer — home">
        <svg width="26" height="26" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 21V10l6-4v15M9 21V3l8 5v13M17 21v-9l4 2v7M2 21h20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        </svg>
        <span>Brussels Building <strong>Explorer</strong></span>
      </NavLink>
      <nav className="app-nav">
        <NavLink to="/" end>Map</NavLink>
        <NavLink to="/shadow">Shadows</NavLink>
        <NavLink to="/about">About</NavLink>
      </nav>
    </header>
  );
}
