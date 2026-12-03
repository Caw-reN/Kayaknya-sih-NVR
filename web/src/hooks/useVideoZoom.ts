import React, { useCallback, useEffect, useRef, useState } from 'react';

interface UseVideoZoomOptions {
  minZoom?: number;
  maxZoom?: number;
  allowPlainWheel?: boolean; // true in Full Screen & Playback; false in scrollable Grid unless already zoomed or Ctrl+Wheel
}

export function useVideoZoom(options: UseVideoZoomOptions = {}) {
  const { minZoom = 1, maxZoom = 8, allowPlainWheel = true } = options;

  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const zoomRef = useRef<number>(1);
  const panRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragStartRef = useRef<{ clientX: number; clientY: number; panX: number; panY: number } | null>(null);
  const pinchStartRef = useRef<{ dist: number; startZoom: number } | null>(null);
  const didDragRef = useRef<boolean>(false);

  zoomRef.current = zoom;
  panRef.current = pan;

  const clampPan = useCallback((x: number, y: number, z: number) => {
    if (z <= 1) return { x: 0, y: 0 };
    const el = containerRef.current;
    if (!el) return { x, y };
    const maxX = ((z - 1) * el.clientWidth) / 2;
    const maxY = ((z - 1) * el.clientHeight) / 2;
    return {
      x: Math.max(-maxX, Math.min(maxX, x)),
      y: Math.max(-maxY, Math.min(maxY, y)),
    };
  }, []);

  const applyZoom = useCallback(
    (nextZoomRaw: number) => {
      const nextZoom = Math.max(minZoom, Math.min(maxZoom, Math.round(nextZoomRaw * 100) / 100));
      setZoom(nextZoom);
      if (nextZoom <= 1) {
        setPan({ x: 0, y: 0 });
      } else {
        setPan((prev) => clampPan(prev.x, prev.y, nextZoom));
      }
    },
    [minZoom, maxZoom, clampPan]
  );

  const zoomIn = useCallback(
    (step = 0.5) => {
      applyZoom(zoomRef.current + step);
    },
    [applyZoom]
  );

  const zoomOut = useCallback(
    (step = 0.5) => {
      applyZoom(zoomRef.current - step);
    },
    [applyZoom]
  );

  const resetZoom = useCallback(() => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  // Attach non-passive wheel listener so preventDefault() stops page scrolling while zooming
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const handleWheel = (e: WheelEvent) => {
      const shouldZoom = allowPlainWheel || e.ctrlKey || zoomRef.current > 1;
      if (!shouldZoom) return;
      e.preventDefault();
      e.stopPropagation();

      const delta = e.deltaY < 0 ? 0.35 : -0.35;
      applyZoom(zoomRef.current + delta);
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [allowPlainWheel, applyZoom]);

  const onMouseDown = (e: React.MouseEvent) => {
    if (zoomRef.current <= 1 || e.button !== 0) return;
    didDragRef.current = false;
    setIsDragging(true);
    dragStartRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      panX: panRef.current.x,
      panY: panRef.current.y,
    };
  };

  const onMouseMove = (e: React.MouseEvent) => {
    if (!dragStartRef.current) return;
    const dx = e.clientX - dragStartRef.current.clientX;
    const dy = e.clientY - dragStartRef.current.clientY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      didDragRef.current = true;
    }
    const clamped = clampPan(
      dragStartRef.current.panX + dx,
      dragStartRef.current.panY + dy,
      zoomRef.current
    );
    setPan(clamped);
  };

  const endMouseDrag = () => {
    dragStartRef.current = null;
    setIsDragging(false);
  };

  const onTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchStartRef.current = {
        dist: Math.hypot(dx, dy),
        startZoom: zoomRef.current,
      };
      dragStartRef.current = null;
      didDragRef.current = true;
    } else if (e.touches.length === 1 && zoomRef.current > 1) {
      didDragRef.current = false;
      setIsDragging(true);
      dragStartRef.current = {
        clientX: e.touches[0].clientX,
        clientY: e.touches[0].clientY,
        panX: panRef.current.x,
        panY: panRef.current.y,
      };
    }
  };

  const onTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchStartRef.current) {
      e.stopPropagation();
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      if (pinchStartRef.current.dist > 10) {
        const scaleRatio = dist / pinchStartRef.current.dist;
        applyZoom(pinchStartRef.current.startZoom * scaleRatio);
      }
    } else if (e.touches.length === 1 && dragStartRef.current && zoomRef.current > 1) {
      e.stopPropagation();
      const dx = e.touches[0].clientX - dragStartRef.current.clientX;
      const dy = e.touches[0].clientY - dragStartRef.current.clientY;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
        didDragRef.current = true;
      }
      const clamped = clampPan(
        dragStartRef.current.panX + dx,
        dragStartRef.current.panY + dy,
        zoomRef.current
      );
      setPan(clamped);
    }
  };

  const onTouchEnd = (e: React.TouchEvent) => {
    if (e.touches.length < 2) {
      pinchStartRef.current = null;
    }
    if (e.touches.length === 0) {
      dragStartRef.current = null;
      setIsDragging(false);
    }
  };

  const consumeDidDrag = (): boolean => {
    if (didDragRef.current) {
      didDragRef.current = false;
      return true;
    }
    return false;
  };

  const transformStyle: React.CSSProperties = {
    transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
    transformOrigin: 'center center',
    transition: isDragging ? 'none' : 'transform 120ms ease-out',
  };

  return {
    containerRef,
    zoom,
    isZoomed: zoom > 1,
    isDragging,
    transformStyle,
    zoomIn,
    zoomOut,
    resetZoom,
    applyZoom,
    consumeDidDrag,
    handlers: {
      onMouseDown,
      onMouseMove,
      onMouseUp: endMouseDrag,
      onMouseLeave: endMouseDrag,
      onTouchStart,
      onTouchMove,
      onTouchEnd,
    },
  };
}

