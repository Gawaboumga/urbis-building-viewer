export default function FooterLegal() {
  return (
    <footer className="app-footer">
      <details>
        <summary>
          Data: <a href="https://be.brussels/fr/propos-de-la-region/les-donnees-urbis" target="_blank" rel="noopener">UrbIS open data</a>
          {' · '}© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> (ODbL)
          {' · '}<span className="footer-more">Measurements are indicative — legal notice</span>
        </summary>
        <div className="legal">
          <p><strong>Liability limitation:</strong> All measurements are indicative. No responsibility is taken for errors, inaccuracies, or any consequences resulting from the use of this tool.</p>
          <p><strong>No warranty:</strong> The data is provided "as is". It may be incomplete, approximate, or outdated.</p>
          <p><strong>Reasonable use:</strong> This site must not be used for legal, technical, or administrative decisions without professional validation.</p>
          <p><strong>Not a replacement for a licensed surveyor:</strong> The displayed measurements have no legal value and do not replace the work of a certified land surveyor.</p>
          <p><strong>User responsibility:</strong> The user remains solely responsible for how they use the data and results provided.</p>
          <p><strong>Open Data licensing:</strong> Any reuse must comply with the UrbIS open data license and citation requirements.</p>
        </div>
      </details>
    </footer>
  );
}
