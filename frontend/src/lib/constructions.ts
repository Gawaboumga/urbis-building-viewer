import type { ConstructionKind, ConstructionRef, FaceType } from '../types';

const PREFIX: Record<ConstructionKind, string> = { building: 'b', engineering_work: 'e' };

export const KIND_LABEL: Record<ConstructionKind, string> = {
  building: 'Building',
  engineering_work: 'Engineering work',
};

export const FACE_TYPE_LABEL: Record<FaceType, string> = {
  ROOFSURFACE: 'Roof',
  WALLSURFACE: 'Wall',
  GROUNDSURFACE: 'Ground',
  OUTERCEILING: 'Outer ceiling',
  OUTERFLOOR: 'Outer floor',
  CLOSURE: 'Closure',
  OTHER: 'Other',
};

/** URL-safe key: `b123` (building) / `e456` (engineering work). */
export function toKey(ref: ConstructionRef): string {
  return `${PREFIX[ref.kind]}${ref.id}`;
}

/** Accepts `b123`, `e456` and legacy plain ids (`123` = building). */
export function parseKey(raw: string): ConstructionRef | null {
  const match = /^([be]?)(\d+)$/i.exec(raw.trim());
  if (!match) return null;
  const id = Number(match[2]);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  return { kind: match[1].toLowerCase() === 'e' ? 'engineering_work' : 'building', id };
}

export function parseKeyList(param: string, max: number) {
  const seen = new Set<string>();
  const refs: ConstructionRef[] = [];
  let invalid = 0;
  for (const part of param.split(',').filter(p => p.trim())) {
    const ref = parseKey(part);
    if (!ref) { invalid++; continue; }
    const key = toKey(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push(ref);
  }
  return { refs: refs.slice(0, max), truncated: refs.length > max, invalid };
}

export const formatArea = (m2: number) => `${m2.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} m²`;
export const formatLength = (m: number) => `${m.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} m`;
