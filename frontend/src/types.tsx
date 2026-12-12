import type { FeatureCollection, MultiPolygon, Point, Polygon } from 'geojson';

export type ConstructionKind = 'building' | 'engineering_work';
export const ALL_KINDS: readonly ConstructionKind[] = ['building', 'engineering_work'];

export interface ConstructionRef {
  kind: ConstructionKind;
  id: number;
}

export type FaceType =
  | 'CLOSURE' | 'GROUNDSURFACE' | 'OTHER' | 'OUTERCEILING'
  | 'OUTERFLOOR' | 'ROOFSURFACE' | 'WALLSURFACE';

export interface FaceProperties {
  building_face_id: number;
  building_solid_id: number;
  kind: ConstructionKind;
  type: FaceType;
  details_level?: number | null;
  area?: number;
}

export type SolidFeatureCollection = FeatureCollection<Polygon | MultiPolygon, FaceProperties>;

export interface SolidMarkerProperties {
  building_solid_id: number;
  kind: ConstructionKind;
  distance?: number;
}

export type SolidMarkerCollection = FeatureCollection<Point, SolidMarkerProperties>;
export type SolidMarkerFeature = SolidMarkerCollection['features'][number];

export interface LoadedSolid {
  ref: ConstructionRef;
  data: SolidFeatureCollection;
}

export type SuggestionSource = 'urbis' | 'local';

export interface AddressSuggestion {
  source: SuggestionSource;
  label: string;
  street_name_french: string | null;
  street_name_dutch: string | null;
  police_number: string;
  postal_code: number | null;
  municipality_name_french: string | null;
  municipality_name_dutch: string | null;
  box_numbers: string[];
  building_id: number | null;
  point: Point;
}

export interface AddressSuggestions {
  source: SuggestionSource;
  suggestions: AddressSuggestion[];
}
