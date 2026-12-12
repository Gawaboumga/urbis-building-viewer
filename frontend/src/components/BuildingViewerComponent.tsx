import { useEffect, useEffectEvent, useImperativeHandle, useRef, type Ref } from 'react';
import {
  BuildingViewer, type GeometryExportFormat, type SelectedFace, type ViewerTool,
} from '../viewer/BuildingViewer';
import type { MeasurementState } from '../viewer/MeasureTool';
import type { LoadedSolid } from '../types';

export interface BuildingViewerHandle {
  clearSelection: () => void;
  clearMeasurement: () => void;
  undoMeasurement: () => void;
  closeMeasurement: () => void;
  fitView: () => void;
  exportGeometry: (format: GeometryExportFormat) => Promise<void>;
}

interface Props {
  ref?: Ref<BuildingViewerHandle>;
  solids: readonly LoadedSolid[];
  tool: ViewerTool;
  onSelectionChange: (faces: SelectedFace[]) => void;
  onMeasurementChange: (state: MeasurementState | null) => void;
}

export default function BuildingViewerComponent({ ref, solids, tool, onSelectionChange, onMeasurementChange }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<BuildingViewer | null>(null);
  const selectionChanged = useEffectEvent((faces: SelectedFace[]) => onSelectionChange(faces));
  const measurementChanged = useEffectEvent((state: MeasurementState | null) => onMeasurementChange(state));

  useEffect(() => {
    if (!containerRef.current || solids.length === 0) return;
    const viewer = new BuildingViewer(containerRef.current, solids, {
      onSelectionChange: faces => selectionChanged(faces),
      onMeasurementChange: state => measurementChanged(state),
    });
    viewerRef.current = viewer;
    return () => {
      viewer.destroy();
      viewerRef.current = null;
    };
  }, [solids]);

  useEffect(() => {
    viewerRef.current?.setTool(tool);
  }, [tool, solids]);

  useImperativeHandle(ref, () => ({
    clearSelection: () => viewerRef.current?.clearSelection(),
    clearMeasurement: () => viewerRef.current?.clearMeasurement(),
    undoMeasurement: () => viewerRef.current?.undoMeasurement(),
    closeMeasurement: () => viewerRef.current?.closeMeasurement(),
    fitView: () => viewerRef.current?.fitView(),
    exportGeometry: async format => { await viewerRef.current?.exportGeometry(format); },
  }), []);

  return <div ref={containerRef} className="viewer-canvas" />;
}
