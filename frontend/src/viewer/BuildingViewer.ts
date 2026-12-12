import * as THREE from 'three';
import type { Position } from 'geojson';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, type CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { FACE_TYPE_LABEL, formatArea, toKey } from '../lib/constructions';
import type { ConstructionKind, FaceType, LoadedSolid, SolidFeatureCollection } from '../types';
import { buildPolygon, type PlaneFrame } from './geometry';
import { createLabel, disposeLabel } from './labels';
import { MaterialLibrary } from './materials';
import { MeasureTool, type MeasurementState } from './MeasureTool';

export type ViewerTool = 'select' | 'distance' | 'area';
export type GeometryExportFormat = 'glb' | 'gltf' | 'obj' | 'stl';

export interface SelectedFace {
  key: string;
  solidKey: string;
  kind: ConstructionKind;
  solidId: number;
  faceId: number;
  type: FaceType;
  area: number;
}

export interface ViewerCallbacks {
  onSelectionChange?: (faces: SelectedFace[]) => void;
  onMeasurementChange?: (state: MeasurementState | null) => void;
}

interface FaceData extends SelectedFace {
  frame: PlaneFrame;
  baseMaterial: THREE.MeshStandardMaterial;
}

const CLICK_TOLERANCE_PX = 5;

function* polygonsOf(feature: SolidFeatureCollection['features'][number]): Generator<Position[][]> {
  const g = feature.geometry;
  if (g?.type === 'Polygon') yield g.coordinates;
  else if (g?.type === 'MultiPolygon') yield* g.coordinates;
}

function faceOf(object: THREE.Object3D | undefined): FaceData | undefined {
  return object?.userData.face as FaceData | undefined;
}

/**
 * Three.js scene for one or several UrbIS solids (buildings and/or engineering works).
 * Input coordinates are Lambert 72 metres; world axes: x = east, y = up, z = -north,
 * with a shared origin so that several constructions keep their relative positions.
 */
export class BuildingViewer {
  private readonly container: HTMLElement;
  private readonly callbacks: ViewerCallbacks;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(45, 1, 0.1, 20000);
  private readonly renderer: THREE.WebGLRenderer;
  private readonly labelRenderer = new CSS2DRenderer();
  private readonly controls: OrbitControls;
  private readonly raycaster = new THREE.Raycaster();
  private readonly materials = new MaterialLibrary();
  private readonly root = new THREE.Group();
  private readonly labels = new THREE.Group();
  private readonly sun = new THREE.DirectionalLight(0xffffff, 2.2);
  private readonly ground: THREE.Mesh;
  private readonly grid: THREE.GridHelper;
  private readonly measure: MeasureTool;
  private readonly selected = new Map<string, { mesh: THREE.Mesh; label: CSS2DObject }>();
  private readonly resizeObserver: ResizeObserver;
  private readonly origin = new THREE.Vector3();

  private tool: ViewerTool = 'select';
  private hovered: THREE.Mesh | null = null;
  private pointerDown: { x: number; y: number } | null = null;
  private lastPointer: PointerEvent | null = null;
  private hoverFrame = 0;
  private radius = 50;

  constructor(container: HTMLElement, solids: readonly LoadedSolid[], callbacks: ViewerCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.domElement.className = 'viewer-webgl';
    this.labelRenderer.domElement.className = 'viewer-labels';
    container.append(this.renderer.domElement, this.labelRenderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.screenSpacePanning = true;

    this.loadSolids(solids);
    const box = new THREE.Box3().setFromObject(this.root);
    const sphere = box.isEmpty() ? new THREE.Sphere(new THREE.Vector3(), 50) : box.getBoundingSphere(new THREE.Sphere());
    this.radius = Math.max(sphere.radius, 5);

    // Lights: soft sky + sun with shadows framed on the scene.
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xaab2bd, 1.4));
    this.sun.position.copy(sphere.center).add(new THREE.Vector3(1.2, 2.2, 0.8).multiplyScalar(this.radius));
    this.sun.target.position.copy(sphere.center);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.normalBias = 0.02;
    const s = this.sun.shadow.camera;
    s.left = s.bottom = -this.radius * 1.4;
    s.right = s.top = this.radius * 1.4;
    s.near = 0.5;
    s.far = this.radius * 6;
    this.scene.add(this.sun, this.sun.target);

    // Ground (shadow catcher, also a valid target for distance measurements) + subtle grid.
    const groundSize = this.radius * 8;
    this.ground = new THREE.Mesh(
      new THREE.PlaneGeometry(groundSize, groundSize).rotateX(-Math.PI / 2),
      new THREE.ShadowMaterial({ opacity: 0.18 }),
    );
    this.ground.position.set(sphere.center.x, box.isEmpty() ? 0 : box.min.y - 0.01, sphere.center.z);
    this.ground.receiveShadow = true;
    this.grid = new THREE.GridHelper(groundSize * 0.75, 40, 0x94a3b8, 0xcbd5e1);
    (this.grid.material as THREE.Material).transparent = true;
    (this.grid.material as THREE.Material).opacity = 0.35;
    this.grid.position.copy(this.ground.position);
    this.grid.raycast = () => {};

    this.measure = new MeasureTool(this.radius, state => this.callbacks.onMeasurementChange?.(state));
    this.scene.add(this.ground, this.grid, this.root, this.labels, this.measure.group);

    const canvas = this.renderer.domElement;
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerleave', this.onPointerLeave);
    window.addEventListener('keydown', this.onKeyDown);

    this.resizeObserver = new ResizeObserver(this.resize);
    this.resizeObserver.observe(container);
    this.resize();
    this.fitView();
    this.updateCursor();
    this.renderer.setAnimationLoop(this.render);
  }

  /* ------------------------------------------------------------------ public API */

  setTool(tool: ViewerTool) {
    this.tool = tool;
    if (tool !== 'select') this.measure.setMode(tool);
    this.updateCursor();
  }

  clearSelection() {
    for (const { label } of this.selected.values()) disposeLabel(label);
    const meshes = [...this.selected.values()].map(s => s.mesh);
    this.selected.clear();
    meshes.forEach(this.applyMaterial);
    this.emitSelection();
  }

  clearMeasurement() { this.measure.clear(); }
  undoMeasurement() { this.measure.undo(); }
  closeMeasurement() { this.measure.close(); }

  fitView() {
    const box = new THREE.Box3().setFromObject(this.root);
    if (box.isEmpty()) return;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const vFov = THREE.MathUtils.degToRad(this.camera.fov);
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * this.camera.aspect);
    const distance = (sphere.radius / Math.sin(Math.min(vFov, hFov) / 2)) * 1.05;
    this.camera.position.copy(sphere.center).addScaledVector(new THREE.Vector3(1, 0.75, 1).normalize(), distance);
    this.camera.near = Math.max(0.05, distance / 1000);
    this.camera.far = distance * 50;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(sphere.center);
    this.controls.update();
  }

  async exportGeometry(format: GeometryExportFormat) {
    // Export base materials only (no selection colours, edges, labels or helpers).
    const exportRoot = new THREE.Group();
    exportRoot.name = 'urbis-constructions';
    exportRoot.userData = { crs: 'EPSG:31370', origin: this.origin.toArray(), axes: 'x=east, y=up, z=-north' };
    for (const group of this.root.children) {
      const target = new THREE.Group();
      target.name = group.name;
      for (const child of group.children) {
        const face = faceOf(child);
        if (!(child instanceof THREE.Mesh) || !face) continue;
        const mesh = new THREE.Mesh(child.geometry, face.baseMaterial);
        mesh.name = `${face.type.toLowerCase()}-${face.faceId}`;
        target.add(mesh);
      }
      exportRoot.add(target);
    }
    exportRoot.updateMatrixWorld(true);
    const name = `urbis_${new Date().toISOString().replace(/[:.]/g, '-')}`;

    switch (format) {
      case 'glb':
      case 'gltf': {
        const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
        const result = await new GLTFExporter().parseAsync(exportRoot, { binary: format === 'glb' });
        const blob = result instanceof ArrayBuffer
          ? new Blob([result], { type: 'model/gltf-binary' })
          : new Blob([JSON.stringify(result)], { type: 'model/gltf+json' });
        return download(blob, `${name}.${format}`);
      }
      case 'obj': {
        const { OBJExporter } = await import('three/addons/exporters/OBJExporter.js');
        return download(new Blob([new OBJExporter().parse(exportRoot)], { type: 'text/plain' }), `${name}.obj`);
      }
      case 'stl': {
        const { STLExporter } = await import('three/addons/exporters/STLExporter.js');
        const data = new STLExporter().parse(exportRoot, { binary: true });
        return download(new Blob([data.buffer as ArrayBuffer], { type: 'model/stl' }), `${name}.stl`);
      }
    }
  }

  destroy() {
    this.renderer.setAnimationLoop(null);
    cancelAnimationFrame(this.hoverFrame);
    this.resizeObserver.disconnect();
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('pointerdown', this.onPointerDown);
    canvas.removeEventListener('pointerup', this.onPointerUp);
    canvas.removeEventListener('pointermove', this.onPointerMove);
    canvas.removeEventListener('pointerleave', this.onPointerLeave);
    window.removeEventListener('keydown', this.onKeyDown);
    this.controls.dispose();
    this.measure.dispose();
    for (const { label } of this.selected.values()) disposeLabel(label);
    this.selected.clear();
    this.root.traverse(o => {
      if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) o.geometry.dispose();
    });
    this.ground.geometry.dispose();
    (this.ground.material as THREE.Material).dispose();
    this.grid.dispose();
    this.materials.dispose();
    this.renderer.dispose();
    canvas.remove();
    this.labelRenderer.domElement.remove();
  }

  /* ------------------------------------------------------------------ loading */

  private loadSolids(solids: readonly LoadedSolid[]) {
    const bounds = new THREE.Box3();
    const v = new THREE.Vector3();
    for (const { data } of solids) {
      for (const feature of data.features) {
        for (const rings of polygonsOf(feature)) {
          for (const ring of rings) for (const p of ring) bounds.expandByPoint(v.set(p[0], p[1], p[2] ?? 0));
        }
      }
    }
    if (bounds.isEmpty()) return;
    const center = bounds.getCenter(new THREE.Vector3());
    this.origin.set(center.x, center.y, bounds.min.z);
    const [ox, oy, oz] = [this.origin.x, this.origin.y, this.origin.z];
    const toWorld = (p: Position) => new THREE.Vector3(p[0] - ox, (p[2] ?? oz) - oz, -(p[1] - oy));

    for (const { ref, data } of solids) {
      const solidKey = toKey(ref);
      const group = new THREE.Group();
      group.name = solidKey;

      for (const feature of data.features) {
        const built = [...polygonsOf(feature)].map(rings => buildPolygon(rings, toWorld)).filter(b => b !== null);
        if (built.length === 0) continue;
        const geometry = built.length === 1 ? built[0].geometry : mergeGeometries(built.map(b => b.geometry));
        if (built.length > 1) built.forEach(b => b.geometry.dispose());
        if (!geometry) continue;

        const props = feature.properties;
        const type: FaceType = props.type in FACE_TYPE_LABEL ? props.type : 'OTHER';
        const baseMaterial = this.materials.getBase(ref.kind, type);
        const mesh = new THREE.Mesh(geometry, baseMaterial);
        mesh.castShadow = type !== 'CLOSURE';
        mesh.receiveShadow = true;
        const face: FaceData = {
          key: `${solidKey}:${props.building_face_id}`,
          solidKey,
          kind: ref.kind,
          solidId: ref.id,
          faceId: props.building_face_id,
          type,
          area: built.reduce((sum, b) => sum + b.area, 0),
          frame: built[0].frame,
          baseMaterial,
        };
        mesh.userData.face = face;

        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geometry, 20), this.materials.edges);
        edges.raycast = () => {};
        mesh.add(edges);
        group.add(mesh);
      }
      this.root.add(group);
    }
  }

  /* ------------------------------------------------------------------ interaction */

  private readonly render = () => {
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    this.labelRenderer.render(this.scene, this.camera);
  };

  private readonly resize = () => {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (!w || !h) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.labelRenderer.setSize(w, h);
    this.measure.setResolution(w, h);
  };

  private pick(event: PointerEvent, includeGround: boolean): THREE.Intersection | undefined {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const targets: THREE.Object3D[] = includeGround ? [this.root, this.ground] : [this.root];
    return this.raycaster.intersectObjects(targets, true)
      .find(hit => hit.object instanceof THREE.Mesh && (faceOf(hit.object) || hit.object === this.ground));
  }

  private hitNormal(hit: THREE.Intersection): THREE.Vector3 | null {
    if (!hit.face) return null;
    return hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
  }

  private readonly onPointerDown = (e: PointerEvent) => {
    if (e.button === 0) this.pointerDown = { x: e.clientX, y: e.clientY };
  };

  private readonly onPointerUp = (e: PointerEvent) => {
    const start = this.pointerDown;
    this.pointerDown = null;
    // Ignore the click that ends an orbit drag.
    if (!start || e.button !== 0 || Math.hypot(e.clientX - start.x, e.clientY - start.y) > CLICK_TOLERANCE_PX) return;

    // Shift+click keeps the historical shortcut: area measurement from the select tool.
    const mode = this.tool === 'select' ? (e.shiftKey ? 'area' : null) : this.tool;
    if (mode) {
      this.measure.setMode(mode);
      const hit = this.pick(e, true);
      if (hit) this.measure.addPoint(hit.point, this.hitNormal(hit));
      return;
    }
    const hit = this.pick(e, false);
    if (hit?.object instanceof THREE.Mesh) this.toggleFace(hit.object);
  };

  private readonly onPointerMove = (e: PointerEvent) => {
    this.lastPointer = e;
    if (this.pointerDown || this.hoverFrame) return;
    this.hoverFrame = requestAnimationFrame(() => {
      this.hoverFrame = 0;
      const event = this.lastPointer;
      const hit = event ? this.pick(event, false) : undefined;
      this.setHovered(hit?.object instanceof THREE.Mesh ? hit.object : null);
    });
  };

  private readonly onPointerLeave = () => this.setHovered(null);

  private readonly onKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (e.key === 'Escape') this.measure.clear();
    else if (e.key === 'Enter') this.measure.close();
    else if (e.key === 'Backspace' || (e.key === 'z' && (e.ctrlKey || e.metaKey))) {
      e.preventDefault();
      this.measure.undo();
    }
  };

  private setHovered(mesh: THREE.Mesh | null) {
    if (mesh === this.hovered) return;
    const previous = this.hovered;
    this.hovered = mesh;
    if (previous) this.applyMaterial(previous);
    if (mesh) this.applyMaterial(mesh);
    this.updateCursor();
  }

  private updateCursor() {
    this.renderer.domElement.style.cursor =
      this.tool !== 'select' ? 'crosshair' : this.hovered ? 'pointer' : 'grab';
  }

  private readonly applyMaterial = (mesh: THREE.Mesh) => {
    const face = faceOf(mesh);
    if (!face) return;
    mesh.material = this.selected.has(face.key)
      ? this.materials.selected
      : mesh === this.hovered && this.tool === 'select'
        ? this.materials.getHover(face.baseMaterial)
        : face.baseMaterial;
  };

  private toggleFace(mesh: THREE.Mesh) {
    const face = faceOf(mesh);
    if (!face) return;
    const existing = this.selected.get(face.key);
    if (existing) {
      disposeLabel(existing.label);
      this.selected.delete(face.key);
    } else {
      const label = createLabel(`${FACE_TYPE_LABEL[face.type]} · ${formatArea(face.area)}`, 'face');
      label.position.copy(face.frame.origin).addScaledVector(face.frame.normal, 0.05);
      this.labels.add(label);
      this.selected.set(face.key, { mesh, label });
    }
    this.applyMaterial(mesh);
    this.emitSelection();
  }

  private emitSelection() {
    const faces = [...this.selected.values()]
      .map(({ mesh }) => faceOf(mesh)!)
      .map(({ key, solidKey, kind, solidId, faceId, type, area }) => ({ key, solidKey, kind, solidId, faceId, type, area }))
      .sort((a, b) => a.solidKey.localeCompare(b.solidKey) || a.faceId - b.faceId);
    this.callbacks.onSelectionChange?.(faces);
  }
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
