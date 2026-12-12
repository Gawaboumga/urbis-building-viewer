const BASE_URL = import.meta.env.VITE_API_BASE ?? '';

const SNAPSHOTS = [
  ['20260621T080000', '2026-06-21 08:00 UTC', 'Summer — morning'],
  ['20260621T114036', '2026-06-21 11:40 UTC', 'Summer — midday'],
  ['20260621T160000', '2026-06-21 16:00 UTC', 'Summer — afternoon'],
  ['20260923T080000', '2026-09-23 08:00 UTC', 'Autumn equinox — morning'],
  ['20260923T113506', '2026-09-23 11:35 UTC', 'Autumn equinox — midday'],
  ['20260923T160000', '2026-09-23 16:00 UTC', 'Autumn equinox — afternoon'],
  ['20261221T093000', '2026-12-21 09:30 UTC', 'Winter solstice — morning'],
  ['20261221T114535', '2026-12-21 11:45 UTC', 'Winter solstice — midday'],
  ['20261221T143000', '2026-12-21 14:30 UTC', 'Winter solstice — afternoon'],
] as const;

export default function ShadowPage() {
  return (
    <article className="page">
      <header className="page__hero">
        <h1>Brussels Shadow Map Rendering</h1>
        <p className="lead">
          High-resolution shadow maps of the Brussels region, generated from detailed urban datasets
          and solar simulation at different times of the year.
        </p>
      </header>

      <section>
        <h2>Datasets used</h2>
        <ul className="bullets">
          <li><strong>UrbISBuildings3D</strong> — 3D building geometries used to compute shadow casting</li>
          <li><strong>UrbISLandCover</strong> — streets and footpaths used as projection surfaces</li>
          <li><strong>UrbISContourLines</strong> — terrain elevation data used to improve realism</li>
        </ul>
      </section>

      <section>
        <h2>Available shadow snapshots</h2>
        <p className="notice">Each rendered image is very large (~130 MB). Download/view may be slow depending on your connection and hardware.</p>
        <div className="snapshot-grid">
          {SNAPSHOTS.map(([id, date, label]) => (
            <a key={id} className="card snapshot" href={`${BASE_URL}/download/shadow-map/${id}`} download>
              <strong>{label}</strong>
              <span className="muted">{date}</span>
            </a>
          ))}
        </div>
      </section>

      <section>
        <h2>Geospatial data (GeoPackage)</h2>
        <p>A <strong>GeoPackage (.gpkg)</strong> contains detailed shadow information as geospatial layers, for shadow-coverage analysis, GIS integration (QGIS, PostGIS) and further spatial computations.</p>
        <a className="btn btn--primary" href={`${BASE_URL}/download/shadow-data`}>Download GeoPackage (~300 MB)</a>
      </section>

      <section>
        <h2>Notes</h2>
        <ul className="bullets">
          <li>All timestamps are expressed in <strong>UTC</strong>.</li>
          <li>Rendering includes terrain influence via contour lines.</li>
          <li>Images represent projected shadows on streets and footpaths.</li>
        </ul>
      </section>

      <section>
        <h2>Related tools</h2>
        <ul className="bullets">
          <li><a href="https://shademap.app/@50.85045,4.34878,15z,1781354661180t,0b,0p,0m">ShadeMap</a> — simulates shadows from buildings, terrain and trees anywhere, for any date and time.</li>
          <li><a href="https://zonnigeterrassen.com/">Zonnige Terrassen</a> — finds sunny terraces by combining sun position with surrounding buildings.</li>
          <li><a href="https://jveuxdusoleil.fr/#16/48.8551/2.3479">JveuxDuSoleil</a> — simulates urban shadows and highlights sunlit areas on a map.</li>
        </ul>
      </section>
    </article>
  );
}
