import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router';
import BuildingViewerComponent, { type BuildingViewerHandle } from '../components/BuildingViewerComponent';
import Icon, { type IconName } from '../components/Icon';
import { FACE_TYPE_LABEL, KIND_LABEL, formatArea, formatLength, parseKeyList, toKey } from '../lib/constructions';
import { getSolid } from '../services/api';
import type { ConstructionRef, FaceType, LoadedSolid } from '../types';
import type { GeometryExportFormat, SelectedFace, ViewerTool } from '../viewer/BuildingViewer';
import type { MeasurementState } from '../viewer/MeasureTool';

const MAX_SOLIDS = 10;
const EMPTY: LoadedSolid[] = [];

const TOOLS: { id: ViewerTool; label: string; icon: IconName; hint: string }[] = [
  { id: 'select', label: 'Select', icon: 'cursor', hint: 'Click faces to add their surface (Shift+click: area)' },
  { id: 'distance', label: 'Distance', icon: 'ruler', hint: 'Click points on any construction or on the ground' },
  { id: 'area', label: 'Area', icon: 'polygon', hint: 'Click points on one plane; click the first point or press Enter to close' },
];

interface LoadResult {
  key: string;
  solids: LoadedSolid[];
  failed: ConstructionRef[];
}

function groupSelection(faces: SelectedFace[]) {
  const bySolid = new Map<string, SelectedFace[]>();
  const byType = new Map<FaceType, number>();
  for (const f of faces) {
    bySolid.set(f.solidKey, [...(bySolid.get(f.solidKey) ?? []), f]);
    byType.set(f.type, (byType.get(f.type) ?? 0) + f.area);
  }
  return { bySolid, byType, total: faces.reduce((s, f) => s + f.area, 0) };
}

function toCsv(faces: SelectedFace[]) {
  const rows = faces.map(f => [f.kind, f.solidId, f.faceId, f.type, f.area.toFixed(2)].join(';'));
  return ['kind;solid_id;face_id;type;area_m2', ...rows].join('\n');
}

export default function BuildingPage() {
  const { buildingSolidIds = '' } = useParams();
  const { refs, truncated, invalid } = useMemo(() => parseKeyList(buildingSolidIds, MAX_SOLIDS), [buildingSolidIds]);
  const key = refs.map(toKey).join(',');

  const viewerRef = useRef<BuildingViewerHandle>(null);
  const [result, setResult] = useState<LoadResult | null>(null);
  const [tool, setTool] = useState<ViewerTool>('select');
  const [selection, setSelection] = useState<{ key: string; faces: SelectedFace[] }>({ key: '', faces: [] });
  const [measurement, setMeasurement] = useState<{ key: string; state: MeasurementState | null }>({ key: '', state: null });
  const [format, setFormat] = useState<GeometryExportFormat>('glb');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (refs.length === 0) return;
    const controller = new AbortController();
    const requestKey = refs.map(toKey).join(',');
    void Promise.allSettled(refs.map(r => getSolid(r, controller.signal))).then(settled => {
      if (controller.signal.aborted) return;
      const solids: LoadedSolid[] = [];
      const failed: ConstructionRef[] = [];
      settled.forEach((s, i) => {
        if (s.status === 'fulfilled' && s.value.features.length) solids.push({ ref: refs[i], data: s.value });
        else failed.push(refs[i]);
      });
      setResult({ key: requestKey, solids, failed });
    });
    return () => controller.abort();
  }, [refs]);

  const loaded = result?.key === key ? result : null;
  const solids = loaded?.solids ?? EMPTY;
  const loading = refs.length > 0 && !loaded;
  const faces = selection.key === key ? selection.faces : [];
  const measure = measurement.key === key ? measurement.state : null;
  const summary = groupSelection(faces);
  const activeTool = TOOLS.find(t => t.id === tool)!;

  const copyCsv = async () => {
    await navigator.clipboard.writeText(toCsv(faces));
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="viewer-page">
      <section className="viewer-stage" aria-label="3D viewer">
        {solids.length > 0 && (
          <BuildingViewerComponent
            ref={viewerRef}
            solids={solids}
            tool={tool}
            onSelectionChange={f => setSelection({ key, faces: f })}
            onMeasurementChange={s => setMeasurement({ key, state: s })}
          />
        )}

        {loading && <div className="stage-message"><span className="spinner" /> Loading {refs.length} construction{refs.length > 1 ? 's' : ''}…</div>}
        {refs.length === 0 && <div className="stage-message">No valid construction id in the URL.</div>}
        {loaded && solids.length === 0 && <div className="stage-message">Nothing found for {key}.</div>}

        {solids.length > 0 && (
          <>
            <div className="floating-panel toolbar" role="toolbar" aria-label="Tools">
              {TOOLS.map(t => (
                <button key={t.id} type="button" className="tool" aria-pressed={tool === t.id} title={t.hint} onClick={() => setTool(t.id)}>
                  <Icon name={t.icon} /> <span>{t.label}</span>
                </button>
              ))}
              <span className="toolbar__sep" />
              <button type="button" className="tool" title="Fit view" onClick={() => viewerRef.current?.fitView()}>
                <Icon name="fit" />
              </button>
            </div>
            <p className="floating-panel stage-hint">
              {activeTool.hint}. Drag to orbit, right-drag to pan, scroll to zoom. <kbd>Esc</kbd> clears the measurement, <kbd>⌫</kbd> undoes a point.
            </p>
          </>
        )}
      </section>

      <aside className="sidebar">
        <section className="card">
          <h2>Constructions</h2>
          {(truncated || invalid > 0) && (
            <p className="notice">
              {truncated && `Only the first ${MAX_SOLIDS} constructions are loaded. `}
              {invalid > 0 && `${invalid} invalid id(s) ignored.`}
            </p>
          )}
          <ul className="construction-list">
            {refs.map(ref => {
              const failed = loaded?.failed.some(f => toKey(f) === toKey(ref));
              return (
                <li key={toKey(ref)} className={failed ? 'is-failed' : undefined}>
                  <span className={`badge badge--${ref.kind}`}>{KIND_LABEL[ref.kind]}</span>
                  <span className="mono">{ref.id}</span>
                  {failed && <span className="muted">not found</span>}
                </li>
              );
            })}
          </ul>
        </section>

        <section className="card">
          <div className="card__header">
            <h2>Selected surfaces</h2>
            <div className="card__actions">
              <button type="button" className="icon-btn" title={copied ? 'Copied!' : 'Copy as CSV'} disabled={!faces.length} onClick={copyCsv}>
                <Icon name="copy" />
              </button>
              <button type="button" className="icon-btn" title="Clear selection" disabled={!faces.length} onClick={() => viewerRef.current?.clearSelection()}>
                <Icon name="trash" />
              </button>
            </div>
          </div>
          {faces.length === 0 ? (
            <p className="muted">Click faces in the viewer to add them.</p>
          ) : (
            <>
              <div className="totals">
                <div className="total-main">{formatArea(summary.total)}</div>
                <div className="type-totals">
                  {[...summary.byType].map(([type, area]) => (
                    <span key={type} className={`type-pill type-pill--${type.toLowerCase()}`}>{FACE_TYPE_LABEL[type]} {formatArea(area)}</span>
                  ))}
                </div>
              </div>
              {[...summary.bySolid].map(([solidKey, list]) => (
                <details key={solidKey} className="solid-group" open>
                  <summary>
                    <span className={`badge badge--${list[0].kind}`}>{KIND_LABEL[list[0].kind]}</span>
                    <span className="mono">{list[0].solidId}</span>
                    <span className="solid-group__total">{formatArea(list.reduce((s, f) => s + f.area, 0))}</span>
                  </summary>
                  <ul className="face-list">
                    {list.map(f => (
                      <li key={f.key}>
                        <span>{FACE_TYPE_LABEL[f.type]} <span className="muted mono">#{f.faceId}</span></span>
                        <span className="mono">{formatArea(f.area)}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              ))}
            </>
          )}
        </section>

        <section className="card">
          <div className="card__header">
            <h2>Measurement</h2>
            <div className="card__actions">
              <button type="button" className="icon-btn" title="Undo last point" disabled={!measure?.points} onClick={() => viewerRef.current?.undoMeasurement()}>
                <Icon name="undo" />
              </button>
              <button type="button" className="icon-btn" title="Clear measurement" disabled={!measure} onClick={() => viewerRef.current?.clearMeasurement()}>
                <Icon name="trash" />
              </button>
            </div>
          </div>
          {!measure ? (
            <p className="muted">Choose <strong>Distance</strong> or <strong>Area</strong> in the toolbar. Measurements work across constructions.</p>
          ) : (
            <>
              {measure.warning && <p className="notice">{measure.warning}</p>}
              <dl className="metrics">
                <div><dt>{measure.mode === 'area' ? 'Perimeter' : 'Total length'}</dt><dd>{formatLength(measure.length)}</dd></div>
                {measure.area !== null && <div><dt>Area</dt><dd>{formatArea(measure.area)}</dd></div>}
                <div><dt>Points</dt><dd>{measure.points}</dd></div>
              </dl>
              {measure.segments.length > 0 && (
                <ol className="segment-list">
                  {measure.segments.map((d, i) => <li key={i}><span className="muted">Segment {i + 1}</span><span className="mono">{formatLength(d)}</span></li>)}
                </ol>
              )}
              {measure.mode === 'area' && !measure.closed && measure.points >= 3 && (
                <button type="button" className="btn btn--primary btn--block" onClick={() => viewerRef.current?.closeMeasurement()}>Close polygon</button>
              )}
            </>
          )}
        </section>

        <section className="card">
          <h2>Export geometry</h2>
          <div className="export-row">
            <select value={format} onChange={e => setFormat(e.target.value as GeometryExportFormat)} aria-label="Export format">
              <option value="glb">GLB</option>
              <option value="gltf">glTF</option>
              <option value="obj">OBJ</option>
              <option value="stl">STL</option>
            </select>
            <button type="button" className="btn btn--primary" disabled={!solids.length} onClick={() => void viewerRef.current?.exportGeometry(format)}>
              <Icon name="download" /> Download
            </button>
          </div>
          <p className="muted small">Local coordinates in metres; the Lambert 72 origin is stored in glTF/GLB metadata.</p>
        </section>
      </aside>
    </div>
  );
}
