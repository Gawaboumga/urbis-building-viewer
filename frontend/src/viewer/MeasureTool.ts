import * as THREE from 'three';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import type { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { formatArea, formatLength } from '../lib/constructions';
import { centroid, makeFrame, shapeGeometryInFrame, toPlane } from './geometry';
import { createLabel, disposeLabel } from './labels';

export type MeasureMode = 'distance' | 'area';

export interface MeasurementState {
  mode: MeasureMode;
  points: number;
  segments: number[];
  length: number;
  area: number | null;
  closed: boolean;
  warning: string | null;
}

const COLOR = 0xf43f5e;
const NORMAL_TOLERANCE_COS = Math.cos(THREE.MathUtils.degToRad(3));
const PLANE_TOLERANCE_M = 0.3;

/**
 * Distance: free polyline between any points (any building, ground included).
 * Area: polygon constrained to the plane of the first point — works across adjacent
 * buildings as long as their surfaces are coplanar (e.g. continuous facades).
 */
export class MeasureTool {
  readonly group = new THREE.Group();
  private readonly onChange: (state: MeasurementState | null) => void;
  private readonly markerGeometry: THREE.SphereGeometry;
  private readonly closeDistance: number;
  private readonly lineMaterial = new LineMaterial({ color: COLOR, linewidth: 3, depthTest: false, transparent: true });
  private readonly markerMaterial = new THREE.MeshBasicMaterial({ color: COLOR, depthTest: false, transparent: true });
  private readonly fillMaterial = new THREE.MeshBasicMaterial({
    color: COLOR, transparent: true, opacity: 0.2, side: THREE.DoubleSide, depthTest: false, depthWrite: false,
  });

  private mode: MeasureMode = 'distance';
  private points: THREE.Vector3[] = [];
  private plane: THREE.Plane | null = null;
  private closed = false;
  private warning: string | null = null;
  private visuals: THREE.Object3D[] = [];
  private labels: CSS2DObject[] = [];

  constructor(sceneRadius: number, onChange: (state: MeasurementState | null) => void) {
    this.onChange = onChange;
    const markerSize = THREE.MathUtils.clamp(sceneRadius * 0.004, 0.04, 0.4);
    this.markerGeometry = new THREE.SphereGeometry(markerSize, 16, 12);
    this.closeDistance = Math.max(0.3, markerSize * 5);
    this.group.name = 'measurements';
  }

  getMode() { return this.mode; }

  setMode(mode: MeasureMode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.clear();
  }

  setResolution(width: number, height: number) {
    this.lineMaterial.resolution.set(width, height);
  }

  addPoint(point: THREE.Vector3, normal: THREE.Vector3 | null) {
    if (this.closed) this.reset();
    this.warning = null;
    let p = point.clone();

    if (this.mode === 'area') {
      const n = (normal ?? new THREE.Vector3(0, 1, 0)).clone().normalize();
      if (!this.plane) {
        this.plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, p);
      } else {
        const coplanar = Math.abs(this.plane.normal.dot(n)) >= NORMAL_TOLERANCE_COS
          && Math.abs(this.plane.distanceToPoint(p)) <= PLANE_TOLERANCE_M;
        if (!coplanar) {
          this.warning = 'Point ignored: not on the plane of the first point.';
          this.emit();
          return;
        }
        p = this.plane.projectPoint(p, new THREE.Vector3());
      }
      if (this.points.length >= 3 && p.distanceTo(this.points[0]) <= this.closeDistance) {
        this.close();
        return;
      }
    }

    this.points.push(p);
    this.redraw();
    this.emit();
  }

  /** Closes the polygon (area mode). */
  close() {
    if (this.mode !== 'area' || this.points.length < 3 || this.closed) return;
    this.closed = true;
    this.redraw();
    this.emit();
  }

  undo() {
    if (this.closed) this.closed = false;
    else this.points.pop();
    if (this.points.length === 0) this.plane = null;
    this.warning = null;
    this.redraw();
    this.emit();
  }

  clear() {
    this.reset();
    this.onChange(null);
  }

  dispose() {
    this.reset();
    this.markerGeometry.dispose();
    this.lineMaterial.dispose();
    this.markerMaterial.dispose();
    this.fillMaterial.dispose();
  }

  private reset() {
    this.points = [];
    this.plane = null;
    this.closed = false;
    this.warning = null;
    this.clearVisuals();
  }

  private path(): THREE.Vector3[] {
    return this.closed ? [...this.points, this.points[0]] : this.points;
  }

  private segments(): number[] {
    const path = this.path();
    return path.slice(1).map((p, i) => p.distanceTo(path[i]));
  }

  private area(): number | null {
    if (!this.closed || !this.plane) return null;
    const frame = makeFrame(this.plane.normal, centroid(this.points));
    return Math.abs(THREE.ShapeUtils.area(this.points.map(p => toPlane(frame, p))));
  }

  private emit() {
    if (this.points.length === 0 && !this.warning) {
      this.onChange(null);
      return;
    }
    const segments = this.segments();
    this.onChange({
      mode: this.mode,
      points: this.points.length,
      segments,
      length: segments.reduce((a, b) => a + b, 0),
      area: this.area(),
      closed: this.closed,
      warning: this.warning,
    });
  }

  private add(object: THREE.Object3D) {
    object.renderOrder = 10;
    this.group.add(object);
    this.visuals.push(object);
  }

  private addLabel(text: string, variant: 'segment' | 'area', position: THREE.Vector3) {
    const label = createLabel(text, variant);
    label.position.copy(position);
    this.group.add(label);
    this.labels.push(label);
  }

  private clearVisuals() {
    for (const object of this.visuals) {
      object.removeFromParent();
      if (object instanceof Line2 || (object instanceof THREE.Mesh && object.geometry !== this.markerGeometry)) {
        object.geometry.dispose();
      }
    }
    this.visuals = [];
    this.labels.forEach(disposeLabel);
    this.labels = [];
  }

  private redraw() {
    this.clearVisuals();

    for (const p of this.points) {
      const marker = new THREE.Mesh(this.markerGeometry, this.markerMaterial);
      marker.position.copy(p);
      this.add(marker);
    }

    const path = this.path();
    if (path.length >= 2) {
      const geometry = new LineGeometry();
      geometry.setPositions(path.flatMap(p => [p.x, p.y, p.z]));
      const line = new Line2(geometry, this.lineMaterial);
      line.computeLineDistances();
      this.add(line);
      this.segments().forEach((d, i) => {
        this.addLabel(formatLength(d), 'segment', path[i].clone().lerp(path[i + 1], 0.5));
      });
    }

    const area = this.area();
    if (area !== null && this.plane) {
      const frame = makeFrame(this.plane.normal, centroid(this.points));
      this.add(new THREE.Mesh(shapeGeometryInFrame(frame, this.points.map(p => toPlane(frame, p))), this.fillMaterial));
      this.addLabel(formatArea(area), 'area', frame.origin);
    }
  }
}
