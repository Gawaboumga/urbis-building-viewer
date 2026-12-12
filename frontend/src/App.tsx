import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import AppHeader from './components/AppHeader';
import FooterLegal from './components/FooterLegal';
import About from './pages/About';
import BuildingPage from './pages/BuildingPage';
import MapPage from './pages/MapPage';
import ShadowPage from './pages/ShadowPage';

export default function App() {
  return (
    <BrowserRouter>
      <div className="app-shell">
        <AppHeader />
        <main className="app-main">
          <Routes>
            <Route path="/" element={<MapPage />} />
            <Route path="/about" element={<About />} />
            <Route path="/building/:buildingSolidIds" element={<BuildingPage />} />
            <Route path="/shadow" element={<ShadowPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
        <FooterLegal />
      </div>
    </BrowserRouter>
  );
}
