import { useEffect, useEffectEvent, useImperativeHandle, useRef, type Ref } from 'react';
import 'leaflet/dist/leaflet.css';
import { MapController, type MapStatus } from '../map/MapController';
import type { AddressSuggestion, ConstructionKind } from '../types';

export interface MapSelectorHandle {
  clearSelection: () => void;
}

interface Props {
  ref?: Ref<MapSelectorHandle>;
  focus: AddressSuggestion | null;
  visibleKinds: ReadonlySet<ConstructionKind>;
  onSelectionChange: (keys: string[]) => void;
  onStatusChange: (status: MapStatus) => void;
}

export default function MapSelector({ ref, focus, visibleKinds, onSelectionChange, onStatusChange }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const controllerRef = useRef<MapController | null>(null);
  const selectionChanged = useEffectEvent((keys: string[]) => onSelectionChange(keys));
  const statusChanged = useEffectEvent((status: MapStatus) => onStatusChange(status));

  useEffect(() => {
    if (!containerRef.current) return;
    const controller = new MapController(containerRef.current, {
      onSelectionChange: keys => selectionChanged(keys),
      onStatusChange: status => statusChanged(status),
    });
    controllerRef.current = controller;
    return () => {
      controller.destroy();
      controllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    controllerRef.current?.setVisibleKinds(visibleKinds);
  }, [visibleKinds]);

  useEffect(() => {
    if (focus) void controllerRef.current?.focusAddress(focus);
  }, [focus]);

  useImperativeHandle(ref, () => ({
    clearSelection: () => controllerRef.current?.clearSelection(),
  }), []);

  return <div ref={containerRef} className="map-canvas" />;
}
