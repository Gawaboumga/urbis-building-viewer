import * as THREE from 'three';
import type { ConstructionKind, FaceType } from '../types';

const FACE_COLORS: Record<FaceType, number> = {
  ROOFSURFACE: 0xc0634a,
  WALLSURFACE: 0xece6da,
  GROUNDSURFACE: 0x9aa3ad,
  OUTERCEILING: 0xd8c7a3,
  OUTERFLOOR: 0xbdb4a3,
  CLOSURE: 0xcbd5e1,
  OTHER: 0xb8c2cc,
};
const ENGINEERING_TINT = new THREE.Color(0x5b84d6);

function surface(color: THREE.ColorRepresentation, extra: THREE.MeshStandardMaterialParameters = {}) {
  return new THREE.MeshStandardMaterial({
    color, roughness: 0.85, metalness: 0, side: THREE.DoubleSide,
    // Pushes faces slightly back so edge lines are not z-fighting.
    polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    ...extra,
  });
}

/** Shared materials: one per (kind, face type) + selection/hover variants. */
export class MaterialLibrary {
  readonly selected = surface(0x22c55e, { emissive: 0x14532d, emissiveIntensity: 0.4, roughness: 0.6 });
  readonly edges = new THREE.LineBasicMaterial({ color: 0x1e293b, transparent: true, opacity: 0.3 });
  private readonly base = new Map<string, THREE.MeshStandardMaterial>();
  private readonly hover = new Map<THREE.Material, THREE.MeshStandardMaterial>();

  getBase(kind: ConstructionKind, type: FaceType): THREE.MeshStandardMaterial {
    const key = `${kind}:${type}`;
    let material = this.base.get(key);
    if (!material) {
      const color = new THREE.Color(FACE_COLORS[type] ?? FACE_COLORS.OTHER);
      if (kind === 'engineering_work') color.lerp(ENGINEERING_TINT, 0.45);
      material = type === 'CLOSURE'
        ? surface(color, { transparent: true, opacity: 0.25, depthWrite: false })
        : surface(color);
      material.name = key;
      this.base.set(key, material);
    }
    return material;
  }

  getHover(base: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial {
    let material = this.hover.get(base);
    if (!material) {
      material = base.clone();
      material.emissive.setHex(0x0ea5e9);
      material.emissiveIntensity = 0.25;
      this.hover.set(base, material);
    }
    return material;
  }

  dispose() {
    [this.selected, this.edges, ...this.base.values(), ...this.hover.values()].forEach(m => m.dispose());
    this.base.clear();
    this.hover.clear();
  }
}
