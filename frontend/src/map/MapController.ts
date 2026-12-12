import L from 'leaflet';
import { getSolidsInBbox, getSolidsNearby } from '../services/api';
import { KIND_LABEL, toKey } from '../lib/constructions';
import { ALL_KINDS, type AddressSuggestion, type ConstructionKind, type SolidMarkerFeature } from '../types';

export type MapStatus =
  | { state: 'idle' }
  | { state: 'searching' }
  | { state: 'results'; counts: Record<ConstructionKind, number> }
  | { state: 'empty'; message: string }
  | { state: 'error'; message: string };

export interface MapControllerCallbacks {
  onSelectionChange: (keys: string[]) => void;
  onStatusChange: (status: MapStatus) => void;
}

const DEFAULT_CENTER: L.LatLngTuple = [50.846754, 4.352415];
const DEFAULT_ZOOM = 12;
const FOCUS_ZOOM = 18;
const SEARCH_RADII = [10, 20, 30, 40, 50, 75, 100];
const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

const KIND_COLORS: Record<ConstructionKind, { stroke: string; fill: string }> = {
  building: { stroke: '#0f766e', fill: '#14b8a6' },
  engineering_work: { stroke: '#b45309', fill: '#f59e0b' },
};
const SELECTED_COLORS = { stroke: '#9f1239', fill: '#f43f5e' };

function markerStyle(kind: ConstructionKind, selected: boolean): L.CircleMarkerOptions {
  const c = selected ? SELECTED_COLORS : KIND_COLORS[kind];
  return { radius: selected ? 9 : 7, color: c.stroke, weight: 2, fillColor: c.fill, fillOpacity: 0.9 };
}

const keyOf = (f: SolidMarkerFeature) => toKey({ kind: f.properties.kind, id: f.properties.building_solid_id });

/** Imperative Leaflet logic, kept outside React to avoid effect/ref gymnastics. */
export class MapController {
  private readonly map: L.Map;
  private readonly callbacks: MapControllerCallbacks;
  private readonly markerLayer = L.layerGroup();
  private readonly markers = new Map<string, { marker: L.CircleMarker; kind: ConstructionKind }>();
  private readonly selected = new Set<string>();
  private features: SolidMarkerFeature[] = [];
  private visible: ReadonlySet<ConstructionKind> = new Set(ALL_KINDS);
  private indicator: L.Circle | null = null;
  private addressMarker: L.CircleMarker | null = null;
  private abort: AbortController | null = null;
  private rectangle: L.Rectangle | null = null;
  private rectangleStart: L.LatLng | null = null;

  constructor(element: HTMLElement, callbacks: MapControllerCallbacks) {
    this.callbacks = callbacks;
    this.map = L.map(element, { boxZoom: false, zoomControl: false }).setView(DEFAULT_CENTER, DEFAULT_ZOOM);
    L.control.zoom({ position: 'bottomright' }).addTo(this.map);
    L.control.scale({ position: 'bottomleft', imperial: false }).addTo(this.map);
    L.tileLayer(TILE_URL, { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(this.map);
    this.markerLayer.addTo(this.map);

    this.map.on('contextmenu', this.onContextMenu);
    this.map.on('mousedown', this.onMouseDown);
    this.map.on('mousemove', this.onMouseMove);
    document.addEventListener('mouseup', this.onMouseUp);
  }

  destroy() {
    this.abort?.abort();
    document.removeEventListener('mouseup', this.onMouseUp);
    this.map.off();
    this.map.remove();
  }

  setVisibleKinds(kinds: ReadonlySet<ConstructionKind>) {
    this.visible = kinds;
    for (const key of [...this.selected]) {
      const kind = this.markers.get(key)?.kind;
      if (kind && !kinds.has(kind)) this.selected.delete(key);
    }
    this.render();
    this.emitSelection();
  }

  clearSelection() {
    this.selected.clear();
    this.restyle();
    this.emitSelection();
  }

  async focusAddress(suggestion: AddressSuggestion) {
    const [lng, lat] = suggestion.point.coordinates;
    const latlng = L.latLng(lat, lng);
    this.addressMarker?.remove();
    this.addressMarker = L.circleMarker(latlng, {
      radius: 5, color: '#0f172a', weight: 2, fillColor: '#ffffff', fillOpacity: 1, interactive: false,
    }).bindTooltip(suggestion.label, { permanent: true, direction: 'top', offset: [0, -8], className: 'map-address-tooltip' })
      .addTo(this.map);
    this.map.flyTo(latlng, Math.max(this.map.getZoom(), FOCUS_ZOOM), { duration: 0.8 });
    await this.searchAround(latlng);
  }

  /* ------------------------------------------------------------------ search */

  private beginSearch(): AbortSignal {
    this.abort?.abort();
    this.abort = new AbortController();
    this.callbacks.onStatusChange({ state: 'searching' });
    return this.abort.signal;
  }

  /**
   * One request at the largest radius, then keep the smallest radius bucket that has results
   * (same behaviour as the former progressive search, without up to 7 round-trips).
   */
  private async searchAround(latlng: L.LatLng) {
    const signal = this.beginSearch();
    this.showIndicator(latlng);
    try {
      const max = SEARCH_RADII.at(-1)!;
      const { features } = await getSolidsNearby(latlng.lng, latlng.lat, max, signal);
      const radius = SEARCH_RADII.find(r => features.some(f => (f.properties.distance ?? 0) <= r)) ?? max;
      this.setFeatures(features.filter(f => (f.properties.distance ?? 0) <= radius), `No construction found within ${max} m.`);
    } catch (e) {
      if (!signal.aborted) this.callbacks.onStatusChange({ state: 'error', message: errorMessage(e) });
    } finally {
      if (!signal.aborted) this.hideIndicator();
    }
  }

  private async searchBbox(bounds: L.LatLngBounds) {
    const signal = this.beginSearch();
    try {
      const { features } = await getSolidsInBbox(bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth(), signal);
      this.setFeatures(features, 'No construction found in this rectangle.');
    } catch (e) {
      if (!signal.aborted) this.callbacks.onStatusChange({ state: 'error', message: errorMessage(e) });
    }
  }

  private setFeatures(features: SolidMarkerFeature[], emptyMessage: string) {
    const unique = new Map(features.map(f => [keyOf(f), f]));
    this.features = [...unique.values()];
    this.selected.clear();
    this.render();
    this.emitSelection();

    if (this.features.length === 0) {
      this.callbacks.onStatusChange({ state: 'empty', message: emptyMessage });
      return;
    }
    const counts = { building: 0, engineering_work: 0 } satisfies Record<ConstructionKind, number>;
    this.features.forEach(f => counts[f.properties.kind]++);
    this.callbacks.onStatusChange({ state: 'results', counts });
  }

  /* ------------------------------------------------------------------ markers */

  private render() {
    this.markerLayer.clearLayers();
    this.markers.clear();
    for (const feature of this.features) {
      const { kind, building_solid_id: id } = feature.properties;
      if (!this.visible.has(kind)) continue;
      const key = keyOf(feature);
      const [lng, lat] = feature.geometry.coordinates;
      const marker = L.circleMarker([lat, lng], markerStyle(kind, this.selected.has(key)))
        .bindTooltip(`${KIND_LABEL[kind]} ${id}`, { direction: 'top', offset: [0, -6] })
        .on('click', (e: L.LeafletMouseEvent) => {
          const oe = e.originalEvent;
          this.toggle(key, oe.ctrlKey || oe.metaKey || oe.shiftKey);
        })
        .addTo(this.markerLayer);
      this.markers.set(key, { marker, kind });
    }
  }

  private toggle(key: string, additive: boolean) {
    if (additive) {
      if (!this.selected.delete(key)) this.selected.add(key);
    } else {
      const only = this.selected.size === 1 && this.selected.has(key);
      this.selected.clear();
      if (!only) this.selected.add(key);
    }
    this.restyle();
    this.emitSelection();
  }

  private restyle() {
    for (const [key, { marker, kind }] of this.markers) {
      const selected = this.selected.has(key);
      marker.setStyle(markerStyle(kind, selected));
      marker.setRadius(selected ? 9 : 7);
      if (selected) marker.bringToFront();
    }
  }

  private emitSelection() {
    this.callbacks.onSelectionChange([...this.selected]);
  }

  private showIndicator(latlng: L.LatLng) {
    this.hideIndicator();
    this.indicator = L.circle(latlng, {
      radius: SEARCH_RADII.at(-1), color: '#0ea5e9', weight: 1, dashArray: '4 4', fillOpacity: 0.05, interactive: false,
    }).addTo(this.map);
  }

  private hideIndicator() {
    this.indicator?.remove();
    this.indicator = null;
  }

  /* ------------------------------------------------------------------ map events */

  private readonly onContextMenu = (e: L.LeafletMouseEvent) => {
    void this.searchAround(e.latlng);
  };

  private readonly onMouseDown = (e: L.LeafletMouseEvent) => {
    const oe = e.originalEvent;
    if (!oe.shiftKey || oe.button !== 0) return;
    oe.preventDefault();
    this.map.dragging.disable();
    this.rectangleStart = e.latlng;
    this.rectangle = L.rectangle(L.latLngBounds(e.latlng, e.latlng), {
      color: '#0ea5e9', weight: 2, dashArray: '6 4', fillColor: '#38bdf8', fillOpacity: 0.12, interactive: false,
    }).addTo(this.map);
  };

  private readonly onMouseMove = (e: L.LeafletMouseEvent) => {
    if (this.rectangle && this.rectangleStart) this.rectangle.setBounds(L.latLngBounds(this.rectangleStart, e.latlng));
  };

  private readonly onMouseUp = () => {
    if (!this.rectangle) return;
    const bounds = this.rectangle.getBounds();
    this.rectangle.remove();
    this.rectangle = null;
    this.rectangleStart = null;
    this.map.dragging.enable();
    const ne = this.map.latLngToContainerPoint(bounds.getNorthEast());
    const sw = this.map.latLngToContainerPoint(bounds.getSouthWest());
    if (ne.distanceTo(sw) >= 6) void this.searchBbox(bounds);
  };
}

function errorMessage(e: unknown) {
  return e instanceof Error ? e.message : 'Unexpected error';
}
