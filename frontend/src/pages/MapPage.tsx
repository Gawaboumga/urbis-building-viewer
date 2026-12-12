import { useRef, useState } from 'react';
import Icon from '../components/Icon';
import MapSelector, { type MapSelectorHandle } from '../components/MapSelector';
import SearchBar from '../components/SearchBar';
import { KIND_LABEL } from '../lib/constructions';
import type { MapStatus } from '../map/MapController';
import { ALL_KINDS, type AddressSuggestion, type ConstructionKind } from '../types';

function StatusChip({ status }: { status: MapStatus }) {
  switch (status.state) {
    case 'searching':
      return <div className="chip chip--info" role="status"><span className="spinner" /> Searching constructions…</div>;
    case 'results': {
      const parts = ALL_KINDS.filter(k => status.counts[k]).map(k => `${status.counts[k]} ${KIND_LABEL[k].toLowerCase()}${status.counts[k] > 1 ? 's' : ''}`);
      return <div className="chip" role="status">{parts.join(' · ')}</div>;
    }
    case 'empty':
      return <div className="chip chip--warn" role="status">{status.message}</div>;
    case 'error':
      return <div className="chip chip--error" role="alert">{status.message}</div>;
    default:
      return null;
  }
}

export default function MapPage() {
  const mapRef = useRef<MapSelectorHandle>(null);
  const [focus, setFocus] = useState<AddressSuggestion | null>(null);
  const [kinds, setKinds] = useState<ReadonlySet<ConstructionKind>>(() => new Set(ALL_KINDS));
  const [selection, setSelection] = useState<string[]>([]);
  const [status, setStatus] = useState<MapStatus>({ state: 'idle' });

  const toggleKind = (kind: ConstructionKind) => setKinds(prev => {
    const next = new Set(prev);
    if (!next.delete(kind)) next.add(kind);
    return next;
  });

  const openSelection = () => window.open(`/building/${selection.join(',')}`, '_blank', 'noopener');

  return (
    <div className="map-page">
      <MapSelector
        ref={mapRef}
        focus={focus}
        visibleKinds={kinds}
        onSelectionChange={setSelection}
        onStatusChange={setStatus}
      />

      <section className="floating-panel map-panel" aria-label="Search">
        <SearchBar onSelect={setFocus} />
        <div className="kind-toggles" role="group" aria-label="Constructions to display">
          {ALL_KINDS.map(kind => (
            <button
              key={kind}
              type="button"
              className={`toggle toggle--${kind}`}
              aria-pressed={kinds.has(kind)}
              onClick={() => toggleKind(kind)}
            >
              <span className="dot" /> {KIND_LABEL[kind]}s
            </button>
          ))}
        </div>
        <StatusChip status={status} />
      </section>

      <aside className="floating-panel map-help">
        <strong>How to</strong>
        <ul>
          <li><kbd>Right-click</kbd> to find constructions nearby</li>
          <li><kbd>Shift</kbd> + drag to select an area</li>
          <li><kbd>Ctrl</kbd> + click to select several</li>
        </ul>
      </aside>

      {selection.length > 0 && (
        <div className="floating-panel selection-bar" role="region" aria-label="Selection">
          <span><strong>{selection.length}</strong> selected</span>
          <button type="button" className="btn btn--primary" onClick={openSelection}>
            <Icon name="external" /> Open in 3D
          </button>
          <button type="button" className="btn btn--ghost" onClick={() => mapRef.current?.clearSelection()}>
            Clear
          </button>
        </div>
      )}
    </div>
  );
}
