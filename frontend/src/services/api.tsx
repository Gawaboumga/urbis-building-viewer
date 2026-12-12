import type {
  AddressSuggestions, ConstructionRef, SolidFeatureCollection, SolidMarkerCollection,
} from '../types';

const BASE_URL = import.meta.env.VITE_API_BASE ?? '';
const WGS84 = 4326;

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function postJson<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${BASE_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new ApiError(res.status, `${path} failed (${res.status})`);
  return res.json() as Promise<T>;
}

/** UrbIS geocoding with local fallback (decided server-side). */
export function suggestAddresses(freeText: string, topK: number, signal?: AbortSignal) {
  return postJson<AddressSuggestions>('/addresses/suggest', { free_text: freeText, top_k: topK, destination_srid: WGS84 }, signal);
}

export function getSolidsNearby(lng: number, lat: number, distance: number, signal?: AbortSignal) {
  return postJson<SolidMarkerCollection>('/urbis_3d/nearby', {
    x72: lng, y72: lat, distance,
    source_srid: WGS84, destination_srid: WGS84, ordered_by_distance: true,
  }, signal);
}

export function getSolidsInBbox(west: number, south: number, east: number, north: number, signal?: AbortSignal) {
  return postJson<SolidMarkerCollection>('/urbis_3d/bbox', {
    west, south, east, north,
    source_srid: WGS84, destination_srid: WGS84, predicate: 'within',
  }, signal);
}

/** Faces in Lambert 72 (metres), which is what the 3D viewer expects. */
export function getSolid(ref: ConstructionRef, signal?: AbortSignal) {
  return postJson<SolidFeatureCollection>('/urbis_3d/building_solid', {
    building_solid_id: ref.id, kind: ref.kind,
  }, signal);
}
