import * as THREE from 'three';
import type { Position } from 'geojson';

/** Local orthonormal frame of a planar polygon. */
export interface PlaneFrame {
  origin: THREE.Vector3;
  normal: THREE.Vector3;
  xAxis: THREE.Vector3;
  yAxis: THREE.Vector3;
}

const UP = new THREE.Vector3(0, 1, 0);
const NORTH = new THREE.Vector3(0, 0, -1);

/** Newell's method — robust for non-convex and slightly non-planar polygons (not normalized). */
export function newellNormal(points: readonly THREE.Vector3[]): THREE.Vector3 {
  const n = new THREE.Vector3();
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    n.x += (a.y - b.y) * (a.z + b.z);
    n.y += (a.z - b.z) * (a.x + b.x);
    n.z += (a.x - b.x) * (a.y + b.y);
  }
  return n;
}

export function centroid(points: readonly THREE.Vector3[]): THREE.Vector3 {
  return points.reduce((acc, p) => acc.add(p), new THREE.Vector3()).divideScalar(Math.max(points.length, 1));
}

/** Frame whose y axis points "up" on walls, "north" on flat surfaces (labels read naturally). */
export function makeFrame(normal: THREE.Vector3, origin: THREE.Vector3): PlaneFrame {
  const n = normal.clone().normalize();
  const reference = Math.abs(n.dot(UP)) < 0.95 ? UP : NORTH;
  const xAxis = new THREE.Vector3().crossVectors(reference, n).normalize();
  const yAxis = new THREE.Vector3().crossVectors(n, xAxis).normalize();
  return { origin: origin.clone(), normal: n, xAxis, yAxis };
}

export function toPlane(frame: PlaneFrame, p: THREE.Vector3): THREE.Vector2 {
  const d = p.clone().sub(frame.origin);
  return new THREE.Vector2(d.dot(frame.xAxis), d.dot(frame.yAxis));
}

export function fromPlane(frame: PlaneFrame, u: number, v: number, target = new THREE.Vector3()): THREE.Vector3 {
  return target.copy(frame.origin).addScaledVector(frame.xAxis, u).addScaledVector(frame.yAxis, v);
}

/** Triangulated geometry of a 2D shape lying in `frame`. */
export function shapeGeometryInFrame(frame: PlaneFrame, outer: THREE.Vector2[], holes: THREE.Vector2[][] = []) {
  const shape = new THREE.Shape(outer);
  shape.holes = holes.map(h => new THREE.Path(h));
  const geometry = new THREE.ShapeGeometry(shape);
  const position = geometry.getAttribute('position');
  const v = new THREE.Vector3();
  for (let i = 0; i < position.count; i++) {
    fromPlane(frame, position.getX(i), position.getY(i), v);
    position.setXYZ(i, v.x, v.y, v.z);
  }
  position.needsUpdate = true;
  geometry.computeVertexNormals();
  return geometry;
}

export function planarArea(points: readonly THREE.Vector3[], normal: THREE.Vector3): number {
  if (points.length < 3) return 0;
  const frame = makeFrame(normal, centroid(points));
  return Math.abs(THREE.ShapeUtils.area(points.map(p => toPlane(frame, p))));
}

function openRing(points: THREE.Vector3[]): THREE.Vector3[] {
  const last = points.at(-1);
  return last && points.length > 1 && points[0].distanceToSquared(last) < 1e-12 ? points.slice(0, -1) : points;
}

export interface BuiltPolygon {
  geometry: THREE.BufferGeometry;
  area: number;
  frame: PlaneFrame;
}

/** GeoJSON polygon (exterior + holes) -> triangulated planar mesh + exact area (holes subtracted). */
export function buildPolygon(rings: Position[][], toWorld: (p: Position) => THREE.Vector3): BuiltPolygon | null {
  if (rings.length === 0) return null;
  const outer = openRing(rings[0].map(toWorld));
  if (outer.length < 3) return null;
  const normal = newellNormal(outer);
  if (normal.lengthSq() < 1e-12) return null;

  const frame = makeFrame(normal, centroid(outer));
  const outer2 = outer.map(p => toPlane(frame, p));
  const holes2 = rings.slice(1)
    .map(r => openRing(r.map(toWorld)).map(p => toPlane(frame, p)))
    .filter(h => h.length >= 3);

  const area = Math.abs(THREE.ShapeUtils.area(outer2))
    - holes2.reduce((sum, h) => sum + Math.abs(THREE.ShapeUtils.area(h)), 0);
  return { geometry: shapeGeometryInFrame(frame, outer2, holes2), area: Math.max(area, 0), frame };
}
