import { Link } from 'react-router';

export default function About() {
  return (
    <article className="page">
      <header className="page__hero">
        <h1>Brussels Building Surface &amp; Measurement Explorer</h1>
        <p className="lead">
          Visualize every building and engineering work in Brussels, measure distances,
          and calculate roof and facade surface areas in an intuitive web interface.
        </p>
        <Link to="/" className="btn btn--primary">Open the explorer</Link>
      </header>

      <section aria-labelledby="features-heading">
        <h2 id="features-heading">Key features</h2>
        <div className="feature-grid">
          <div className="card"><h3>3D visualization</h3><p>Explore buildings and engineering works (bridges, tunnels…) from every angle.</p></div>
          <div className="card"><h3>Precise measurements</h3><p>Measure distances between any points — even across different constructions or to the ground.</p></div>
          <div className="card"><h3>Surface calculation</h3><p>Instantly compute roof, facade and footprint areas, or draw your own polygon on any plane.</p></div>
          <div className="card"><h3>Official address search</h3><p>Addresses are geocoded with the UrbIS service, with a local index as fallback.</p></div>
        </div>
      </section>

      <section aria-labelledby="use-cases-heading">
        <h2 id="use-cases-heading">Use cases</h2>
        <p>
          Architects, urban planners, energy consultants and property owners can quickly estimate roof
          surfaces for solar panels, facade areas for insulation projects, and more — without on-site measurements.
        </p>
      </section>
    </article>
  );
}
