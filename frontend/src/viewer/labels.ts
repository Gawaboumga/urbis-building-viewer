import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';

export type LabelVariant = 'face' | 'segment' | 'area';

/** HTML label rendered by CSS2DRenderer: always faces the camera and stays crisp. */
export function createLabel(text: string, variant: LabelVariant): CSS2DObject {
  const element = document.createElement('div');
  element.className = `viewer-label viewer-label--${variant}`;
  element.textContent = text;
  const label = new CSS2DObject(element);
  label.center.set(0.5, 0.5);
  return label;
}

export function disposeLabel(label: CSS2DObject) {
  label.removeFromParent();
  label.element.remove();
}
