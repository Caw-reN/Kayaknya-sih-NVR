import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Grid,
  LayoutGrid,
  Maximize2,
  Minimize2,
  PlusCircle,
  Square,
  Video,
  VideoOff,
} from 'lucide-react';
import { Camera, SystemStatus } from '@/api';
import { LiveStreamTile } from '@/components/LiveStreamTile';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';

interface LiveViewPageProps {
  cameras: Camera[];
  systemStatus: SystemStatus | null;
  isAdmin: boolean;
  onNavigateCameras: () => void;
}

type GridLayout = 1 | 4 | 9;

export const LiveViewPage: React.FC<LiveViewPageProps> = ({
  cameras,
  systemStatus,
  isAdmin,
  onNavigateCameras,
}) => {
  const [gridLayout, setGridLayout] = useState<GridLayout>(4);
  const [fullscreenIdx, setFullscreenIdx] = useState<number | null>(null);
  const [isGridFullscreen, setIsGridFullscreen] = useState<boolean>(false);
  const [wallFocusedIdx, setWallFocusedIdx] = useState<number | null>(null);
  const [wallHudVisible, setWallHudVisible] = useState<boolean>(true);
  const [posterByCamId, setPosterByCamId] = useState<Record<number, string>>({});

  const fullscreenHostRef = useRef<HTMLDivElement | null>(null);
  const gridFullscreenHostRef = useRef<HTMLDivElement | null>(null);
  const wallHudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchStartXRef = useRef<number | null>(null);
  const enabledCameras = cameras.filter((c) => c.enabled);

  // Keep fullscreen states in sync when user exits fullscreen via ESC or browser controls
  useEffect(() => {
    const onFullscreenChange = () => {
      if (document.fullscreenElement !== fullscreenHostRef.current) {
        setFullscreenIdx(null);
      }
      if (document.fullscreenElement !== gridFullscreenHostRef.current) {
        setIsGridFullscreen(false);
        setWallFocusedIdx(null);
      }
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  // Auto-hide CCTV Wall top floating pill after 2.5s of mouse inactivity
  const bumpWallHud = () => {
    setWallHudVisible(true);
    if (wallHudTimerRef.current) clearTimeout(wallHudTimerRef.current);
    wallHudTimerRef.current = setTimeout(() => {
      setWallHudVisible(false);
    }, 2500);
  };

  useEffect(() => {
    if (!isGridFullscreen) {
      if (wallHudTimerRef.current) clearTimeout(wallHudTimerRef.current);
      setWallHudVisible(true);
      return;
    }
    bumpWallHud();
    return () => {
      if (wallHudTimerRef.current) clearTimeout(wallHudTimerRef.current);
    };
  }, [isGridFullscreen]);

  const enterGridFullscreen = () => {
    setWallFocusedIdx(null);
    setIsGridFullscreen(true);
    const host = gridFullscreenHostRef.current;
    if (host && document.fullscreenElement !== host) {
      host.requestFullscreen().catch(() => {});
    }
  };

  const exitGridFullscreen = () => {
    setIsGridFullscreen(false);
    setWallFocusedIdx(null);
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
  };

  // Clamp fullscreenIdx if camera list changes
  useEffect(() => {
    if (fullscreenIdx !== null && fullscreenIdx >= enabledCameras.length) {
      setFullscreenIdx(enabledCameras.length > 0 ? 0 : null);
    }
  }, [enabledCameras.length, fullscreenIdx]);

  // ArrowLeft / ArrowRight keyboard navigation while in Single Full Screen or Focused CCTV Wall
  useEffect(() => {
    const activeIdx = fullscreenIdx !== null ? fullscreenIdx : wallFocusedIdx;
    if (activeIdx === null || enabledCameras.length <= 1) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (fullscreenIdx !== null) {
          setFullscreenIdx((prev) =>
            prev === null ? 0 : (prev + 1) % enabledCameras.length
          );
        } else {
          setWallFocusedIdx((prev) =>
            prev === null ? 0 : (prev + 1) % enabledCameras.length
          );
        }
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (fullscreenIdx !== null) {
          setFullscreenIdx((prev) =>
            prev === null ? 0 : (prev - 1 + enabledCameras.length) % enabledCameras.length
          );
        } else {
          setWallFocusedIdx((prev) =>
            prev === null ? 0 : (prev - 1 + enabledCameras.length) % enabledCameras.length
          );
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [fullscreenIdx, wallFocusedIdx, enabledCameras.length]);

  const enterFullscreenAt = (camIdx: number, posterUrl?: string | null) => {
    const cam = enabledCameras[camIdx];
    if (cam && posterUrl) {
      setPosterByCamId((prev) => ({ ...prev, [cam.id]: posterUrl }));
    }
    setFullscreenIdx(camIdx);
    const host = fullscreenHostRef.current;
    if (host && document.fullscreenElement !== host) {
      host.requestFullscreen().catch(() => {});
    }
  };

  const exitFullscreen = () => {
    setFullscreenIdx(null);
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
  };

  const goPrevCamera = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (enabledCameras.length <= 1) return;
    setFullscreenIdx((prev) =>
      prev === null ? 0 : (prev - 1 + enabledCameras.length) % enabledCameras.length
    );
  };

  const goNextCamera = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (enabledCameras.length <= 1) return;
    setFullscreenIdx((prev) =>
      prev === null ? 0 : (prev + 1) % enabledCameras.length
    );
  };

  // Pre-buffer Prev + Active + Next HD streams while in Full Screen so Left/Right switching is 0ms instant!
  const mountedFullscreenCameras = useMemo(() => {
    if (fullscreenIdx === null || enabledCameras.length === 0) return [];
    const total = enabledCameras.length;
    const prevIdx = (fullscreenIdx - 1 + total) % total;
    const nextIdx = (fullscreenIdx + 1) % total;
    const idxSet = Array.from(new Set([prevIdx, fullscreenIdx, nextIdx])).sort((a, b) => a - b);
    return idxSet.map((i) => ({ index: i, camera: enabledCameras[i] }));
  }, [fullscreenIdx, enabledCameras]);

  const gridColsClass = () => {
    if (gridLayout === 1) return 'grid-cols-1';
    if (gridLayout === 4) return 'grid-cols-1 md:grid-cols-2';
    return 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3';
  };

  const visibleCameras = enabledCameras.slice(0, gridLayout);
  const activeFullscreenCam =
    fullscreenIdx !== null && enabledCameras[fullscreenIdx]
      ? enabledCameras[fullscreenIdx]
      : null;

  return (
    <div className="flex flex-col h-full space-y-5">
      {/* Toolbar: Grid Switcher & Status Summary */}
      <Card className="px-3.5 py-2.5 sm:px-5 sm:py-3.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-accent flex items-center justify-center">
              <Video className="w-4 h-4 text-primary" />
            </div>
            <h2 className="text-sm sm:text-base font-bold text-foreground">Live Monitoring</h2>
          </div>
          <span className="text-xs text-muted-foreground hidden md:inline">
            • {enabledCameras.length} / 8 Kamera Aktif (Sub-stream di Grid, Main-stream HD saat Full Screen)
          </span>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-xl bg-secondary p-1 border border-border/80 gap-0.5 sm:gap-1">
            <Button
              type="button"
              variant={gridLayout === 1 ? 'default' : 'ghost'}
              size="sm"
              onClick={() => setGridLayout(1)}
              className="h-7 px-2.5 sm:px-3 rounded-lg"
              title="Grid 1x1 (1 Kamera Main-Stream HD)"
            >
              <Square className="w-3.5 h-3.5" />
              1x1
            </Button>
            <Button
              type="button"
              variant={gridLayout === 4 ? 'default' : 'ghost'}
              size="sm"
              onClick={() => setGridLayout(4)}
              className="h-7 px-2.5 sm:px-3 rounded-lg"
              title="Grid 2x2 (4 Kamera Sub-Stream)"
            >
              <Grid className="w-3.5 h-3.5" />
              2x2
            </Button>
            <Button
              type="button"
              variant={gridLayout === 9 ? 'default' : 'ghost'}
              size="sm"
              onClick={() => setGridLayout(9)}
              className="h-7 px-2.5 sm:px-3 rounded-lg"
              title="Grid 3x3 (Hingga 8-9 Kamera Sub-Stream)"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              3x3
            </Button>
          </div>

          {enabledCameras.length > 0 && (
            <Button
              type="button"
              size="sm"
              onClick={enterGridFullscreen}
              className="h-9 px-3 rounded-xl shadow-xs"
              title="Layar Penuh CCTV Wall (Semua Kamera Tanpa Celah)"
            >
              <Maximize2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Full Screen Grid</span>
              <span className="sm:hidden">Full Grid</span>
            </Button>
          )}
        </div>
      </Card>

      {/* Camera Grid Viewport */}
      {enabledCameras.length === 0 ? (
        <Card className="flex-1 min-h-[420px] border-dashed flex flex-col items-center justify-center p-8 text-center">
          <div className="w-14 h-14 rounded-2xl bg-accent flex items-center justify-center mb-3">
            <Video className="w-7 h-7 text-primary" />
          </div>
          <h3 className="text-lg font-bold text-foreground">Belum Ada Kamera RTSP Terdaftar</h3>
          <p className="text-xs text-muted-foreground max-w-md mt-1 mb-5">
            Tambahkan hingga 8 IP Camera (Hikvision, Dahua, Tapo, Ezviz, Reolink, atau Custom RTSP)
            dengan dukungan Dual-Stream dan perekaman 24/7.
          </p>
          {isAdmin && (
            <Button type="button" size="lg" onClick={onNavigateCameras}>
              <PlusCircle className="w-4 h-4" />
              Tambah Kamera Pertama
            </Button>
          )}
        </Card>
      ) : (
        <div className={`grid ${gridColsClass()} gap-5 flex-1 auto-rows-fr`}>
          {visibleCameras.map((cam, idx) => (
            <LiveStreamTile
              key={cam.id}
              camera={cam}
              go2rtcUrl={systemStatus?.go2rtc_url || '/go2rtc'}
              go2rtcAvailable={Boolean(systemStatus?.go2rtc_available)}
              isSingleView={gridLayout === 1}
              onRequestFullscreen={(poster) => enterFullscreenAt(idx, poster)}
            />
          ))}
        </div>
      )}

      {/* Persistent Full Screen Host Container — supports swipe left/right on mobile */}
      <div
        ref={fullscreenHostRef}
        onTouchStart={(e) => {
          if (e.touches.length === 1) {
            touchStartXRef.current = e.touches[0].clientX;
          }
        }}
        onTouchEnd={(e) => {
          if (touchStartXRef.current === null || enabledCameras.length <= 1) return;
          const endX = e.changedTouches[0]?.clientX ?? touchStartXRef.current;
          const deltaX = endX - touchStartXRef.current;
          touchStartXRef.current = null;
          if (Math.abs(deltaX) > 60) {
            if (deltaX < 0) {
              setFullscreenIdx((prev) =>
                prev === null ? 0 : (prev + 1) % enabledCameras.length
              );
            } else {
              setFullscreenIdx((prev) =>
                prev === null ? 0 : (prev - 1 + enabledCameras.length) % enabledCameras.length
              );
            }
          }
        }}
        className={
          activeFullscreenCam
            ? 'fixed inset-0 z-50 w-screen h-screen bg-slate-950 flex items-center justify-center'
            : 'fixed -z-50 w-0 h-0 opacity-0 overflow-hidden pointer-events-none'
        }
      >
        {activeFullscreenCam && (
          <div className="relative w-full h-full">
            {mountedFullscreenCameras.map(({ index, camera }) => {
              const isCurrent = index === fullscreenIdx;
              return (
                <div
                  key={`fs_${camera.id}`}
                  className={`absolute inset-0 w-full h-full ${
                    isCurrent
                      ? 'z-10 opacity-100 visible'
                      : 'z-0 opacity-0 pointer-events-none'
                  }`}
                >
                  <LiveStreamTile
                    camera={camera}
                    go2rtcUrl={systemStatus?.go2rtc_url || '/go2rtc'}
                    go2rtcAvailable={Boolean(systemStatus?.go2rtc_available)}
                    isSingleView={true}
                    isFullscreenView={true}
                    isHidden={!isCurrent}
                    initialPosterUrl={posterByCamId[camera.id] || null}
                    onRequestFullscreen={() => {}}
                    onExitFullscreen={exitFullscreen}
                  />
                </div>
              );
            })}

            {/* Left / Right Mouse Navigation Arrows (stays in Full Screen, 0ms instant swap) */}
            {enabledCameras.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={goPrevCamera}
                  onDoubleClick={(e) => e.stopPropagation()}
                  title="Kamera Sebelumnya (Panah Kiri ←)"
                  className="absolute left-2.5 sm:left-5 top-1/2 -translate-y-1/2 z-30 w-10 h-10 sm:w-12 sm:h-12 rounded-full bg-white hover:bg-blue-600 text-slate-800 hover:text-white border border-slate-200 hover:border-blue-600 shadow-lg flex items-center justify-center transition-all"
                >
                  <ChevronLeft className="w-5 h-5 sm:w-6 sm:h-6" />
                </button>

                <button
                  type="button"
                  onClick={goNextCamera}
                  onDoubleClick={(e) => e.stopPropagation()}
                  title="Kamera Berikutnya (Panah Kanan →)"
                  className="absolute right-2.5 sm:right-5 top-1/2 -translate-y-1/2 z-30 w-10 h-10 sm:w-12 sm:h-12 rounded-full bg-white hover:bg-blue-600 text-slate-800 hover:text-white border border-slate-200 hover:border-blue-600 shadow-lg flex items-center justify-center transition-all"
                >
                  <ChevronRight className="w-5 h-5 sm:w-6 sm:h-6" />
                </button>

                {/* Camera Counter Pill in Bottom Center */}
                <div className="absolute bottom-4 sm:bottom-5 left-1/2 -translate-x-1/2 z-30 px-3.5 sm:px-4 py-1.5 rounded-full bg-white text-slate-900 text-xs font-semibold border border-slate-200 shadow-lg pointer-events-none whitespace-nowrap">
                  <span className="text-blue-600 font-bold">{(fullscreenIdx ?? 0) + 1}</span> / {enabledCameras.length} • {activeFullscreenCam.name}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* Persistent Edge-to-Edge Zero-Gap CCTV Wall Full Screen Container */}
      <div
        ref={gridFullscreenHostRef}
        onMouseMove={bumpWallHud}
        onTouchStart={bumpWallHud}
        className={
          isGridFullscreen
            ? 'fixed inset-0 z-50 w-screen h-screen bg-black overflow-hidden select-none'
            : 'fixed -z-50 w-0 h-0 opacity-0 overflow-hidden pointer-events-none'
        }
      >
        {isGridFullscreen && (
          <div className="relative w-full h-full">
            {/* Solid-White Auto-Hiding Top Floating Pill (Zero Glassmorphism, hidden while 1-camera HD focus pill is active) */}
            {wallFocusedIdx === null && (
              <div
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                className={`absolute top-3 left-1/2 -translate-x-1/2 z-40 transition-all duration-200 ${
                  wallHudVisible
                    ? 'opacity-100 translate-y-0 pointer-events-auto'
                    : 'opacity-0 -translate-y-2 pointer-events-none'
                }`}
              >
                <div className="rounded-2xl bg-white border border-slate-200 px-3 py-1.5 shadow-2xl flex items-center gap-2 whitespace-nowrap">
                  <span className="hidden sm:inline-flex items-center gap-1.5 text-xs font-bold text-slate-900 pl-1">
                    <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse" />
                    CCTV Wall
                  </span>

                  <span className="hidden sm:inline-block h-4 w-px bg-slate-200" />

                  <div className="inline-flex items-center rounded-lg bg-slate-100 p-0.5 gap-0.5">
                    {([1, 4, 9] as GridLayout[]).map((layout) => (
                      <button
                        key={layout}
                        type="button"
                        onClick={() => setGridLayout(layout)}
                        className={`px-2 py-1 rounded-md text-[11px] font-mono font-bold transition-colors ${
                          gridLayout === layout
                            ? 'bg-blue-600 text-white'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {layout === 1 ? '1x1' : layout === 4 ? '2x2' : '3x3'}
                      </button>
                    ))}
                  </div>

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={exitGridFullscreen}
                    title="Keluar Full Screen (Esc)"
                    className="h-7 px-2.5 text-xs hover:bg-red-50 hover:text-red-600 hover:border-red-200"
                  >
                    <Minimize2 className="w-3.5 h-3.5" />
                    Keluar
                  </Button>
                </div>
              </div>
            )}

            {/* Single Focused HD Camera inside CCTV Wall (triggered by double-clicking any tile) */}
            {wallFocusedIdx !== null && enabledCameras[wallFocusedIdx] ? (
              <div className="w-full h-full">
                <LiveStreamTile
                  key={`wall_focus_${enabledCameras[wallFocusedIdx].id}`}
                  camera={enabledCameras[wallFocusedIdx]}
                  go2rtcUrl={systemStatus?.go2rtc_url || '/go2rtc'}
                  go2rtcAvailable={Boolean(systemStatus?.go2rtc_available)}
                  isSingleView={true}
                  isFullscreenView={true}
                  initialPosterUrl={posterByCamId[enabledCameras[wallFocusedIdx].id] || null}
                  onRequestFullscreen={() => {}}
                  onExitFullscreen={() => setWallFocusedIdx(null)}
                />
              </div>
            ) : (
              /* Seamless Zero-Gap Edge-to-Edge CCTV Grid */
              <div
                className={`w-full h-full grid gap-0 ${
                  gridLayout === 1
                    ? 'grid-cols-1 grid-rows-1'
                    : gridLayout === 4
                    ? 'grid-cols-2 grid-rows-2'
                    : 'grid-cols-3 grid-rows-3'
                }`}
              >
                {Array.from({ length: gridLayout }).map((_, slotIdx) => {
                  const cam = enabledCameras[slotIdx];
                  if (!cam) {
                    return (
                      <div
                        key={`wall_empty_${slotIdx}`}
                        className="w-full h-full bg-slate-950 border border-slate-900/90 flex flex-col items-center justify-center text-slate-700"
                      >
                        <VideoOff className="w-6 h-6 mb-1.5 opacity-40" />
                        <span className="font-mono text-[11px] font-semibold tracking-widest opacity-50">
                          CH 0{slotIdx + 1} • NO VIDEO
                        </span>
                      </div>
                    );
                  }
                  return (
                    <div
                      key={`wall_${cam.id}`}
                      className="w-full h-full overflow-hidden border border-black/80"
                      className="w-full h-full min-h-0 min-w-0 overflow-hidden border border-black/80"
                    >
                      <LiveStreamTile
                        camera={cam}
                        go2rtcUrl={systemStatus?.go2rtc_url || '/go2rtc'}
                        go2rtcAvailable={Boolean(systemStatus?.go2rtc_available)}
                        isSingleView={gridLayout === 1}
                        isWallMode={true}
                        onRequestFullscreen={(poster) => {
                          if (poster) {
                            setPosterByCamId((prev) => ({ ...prev, [cam.id]: poster }));
                          }
                          setWallFocusedIdx(slotIdx);
                        }}
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
