import React, { useEffect, useRef, useState } from 'react';
import { Volume2, VolumeX, Radio, WifiOff, RefreshCw, ZoomIn, ZoomOut, Maximize2 } from 'lucide-react';
import { Camera } from '@/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useVideoZoom } from '@/hooks/useVideoZoom';

interface LiveStreamTileProps {
  camera: Camera;
  go2rtcUrl: string;
  go2rtcAvailable: boolean;
  isSingleView: boolean;
  isFullscreenView?: boolean;
  isWallMode?: boolean;
  isHidden?: boolean;
  initialPosterUrl?: string | null;
  onRequestFullscreen: (posterUrl?: string | null) => void;
  onExitFullscreen?: () => void;
}

export const LiveStreamTile: React.FC<LiveStreamTileProps> = ({
  camera,
  go2rtcUrl,
  go2rtcAvailable,
  isSingleView,
  isFullscreenView = false,
  isWallMode = false,
  isHidden = false,
  initialPosterUrl = null,
  onRequestFullscreen,
  onExitFullscreen,
}) => {
  const [muted, setMuted] = useState(true);
  const [streamState, setStreamState] = useState<'connecting' | 'playing' | 'error'>('connecting');
  const [streamMode, setStreamMode] = useState<'MSE' | 'MP4'>('MSE');
  const [retryCount, setRetryCount] = useState(0);
  const [fsHudVisible, setFsHudVisible] = useState(true);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const zoomCtrl = useVideoZoom({
    minZoom: 1,
    maxZoom: 8,
    allowPlainWheel: isFullscreenView,
  });

  // Reset zoom when switching away from this camera in Full Screen
  useEffect(() => {
    if (isHidden) {
      zoomCtrl.resetZoom();
    }
  }, [isHidden, zoomCtrl.resetZoom]);

  // Dual-Stream logic: Sub-stream in multi-camera Grid, Main-stream (HD) in 1x1 Grid, Full Screen, OR when zoomed in!
  const useMainStream = isSingleView || isFullscreenView || zoomCtrl.isZoomed;
  const streamType = useMainStream ? 'main' : 'sub';
  const streamName = `cam_${camera.id}_${streamType}`;
  const cleanGo2rtc = (go2rtcUrl || '/go2rtc').replace(/\/$/, '');
  const buildWsBase = (base: string) => {
    if (base.startsWith('/')) {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${proto}//${window.location.host}${base}`;
    }
    return base.replace(/^http/, 'ws');
  };

  // Always mute preloaded hidden tiles so only the visible camera can play audio
  const effectiveMuted = isHidden ? true : muted;

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.muted = effectiveMuted;
    }
  }, [effectiveMuted]);

  // Connect via go2rtc WebSocket MSE (low latency, auto-reconnect) with HTTP fMP4 fallback
  useEffect(() => {
    if (!go2rtcAvailable || camera.status === 'offline') {
      return;
    }

    const videoEl = videoRef.current;
    if (!videoEl) return;

    let ws: WebSocket | null = null;
    let mediaSource: MediaSource | null = null;
    let sourceBuffer: SourceBuffer | null = null;
    const queue: ArrayBuffer[] = [];
    let isDestroyed = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    setStreamState('connecting');

    const scheduleReconnect = () => {
      if (isDestroyed) return;
      retryTimer = setTimeout(() => {
        if (!isDestroyed) {
          setRetryCount((c) => c + 1);
        }
      }, 4000);
    };

    const startDirectMP4Fallback = () => {
      if (isDestroyed || !videoEl) return;
      setStreamMode('MP4');
      videoEl.src = `${cleanGo2rtc}/api/stream.mp4?src=${encodeURIComponent(streamName)}&t=${Date.now()}`;
      videoEl.play().catch(() => {});
    };

    if ('MediaSource' in window) {
      try {
        setStreamMode('MSE');
        mediaSource = new MediaSource();
        videoEl.src = URL.createObjectURL(mediaSource);

        mediaSource.addEventListener('sourceopen', () => {
          if (isDestroyed || !mediaSource) return;
          const wsUrl =
            buildWsBase(cleanGo2rtc) +
            `/api/ws?src=${encodeURIComponent(streamName)}`;
          ws = new WebSocket(wsUrl);
          ws.binaryType = 'arraybuffer';

          ws.onopen = () => {
            if (ws && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'mse' }));
            }
          };

          ws.onmessage = (ev) => {
            if (isDestroyed) return;
            if (typeof ev.data === 'string') {
              try {
                const msg = JSON.parse(ev.data);
                if (msg.type === 'mse' && msg.value && mediaSource && mediaSource.readyState === 'open') {
                  sourceBuffer = mediaSource.addSourceBuffer(msg.value);
                  sourceBuffer.mode = 'segments';
                  sourceBuffer.addEventListener('updateend', () => {
                    if (!sourceBuffer || isDestroyed) return;
                    if (queue.length > 0 && !sourceBuffer.updating) {
                      const chunk = queue.shift();
                      if (chunk) {
                        try {
                          sourceBuffer.appendBuffer(chunk);
                        } catch {
                          // ignore buffer full
                        }
                      }
                    }
                    // Keep live latency low (< 1.5s) and trim old buffer
                    if (videoEl.buffered.length > 0) {
                      const end = videoEl.buffered.end(videoEl.buffered.length - 1);
                      const start = videoEl.buffered.start(0);
                      if (end - videoEl.currentTime > 2.5) {
                        videoEl.currentTime = end - 0.3;
                      }
                      if (end - start > 15 && !sourceBuffer.updating) {
                        try {
                          sourceBuffer.remove(start, end - 8);
                        } catch {
                          // ignore
                        }
                      }
                    }
                  });
                } else if (msg.type === 'error') {
                  startDirectMP4Fallback();
                }
              } catch {
                // ignore JSON parse error
              }
            } else if (ev.data instanceof ArrayBuffer) {
              if (!sourceBuffer) return;
              if (sourceBuffer.updating || queue.length > 0) {
                if (queue.length < 60) {
                  queue.push(ev.data);
                }
              } else {
                try {
                  sourceBuffer.appendBuffer(ev.data);
                } catch {
                  // ignore
                }
              }
            }
          };

          ws.onerror = () => {
            startDirectMP4Fallback();
          };

          ws.onclose = () => {
            if (!isDestroyed) {
              scheduleReconnect();
            }
          };
        });
      } catch {
        startDirectMP4Fallback();
      }
    } else {
      startDirectMP4Fallback();
    }

    return () => {
      isDestroyed = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
      if (videoEl) {
        videoEl.removeAttribute('src');
        videoEl.load();
      }
    };
  }, [camera.id, streamName, cleanGo2rtc, go2rtcAvailable, camera.status, retryCount]);

  // Subtle light-blue minimalist pattern when connecting/offline (skipped when an instant poster snapshot is shown)
  useEffect(() => {
    if ((streamState === 'playing' || initialPosterUrl) && camera.status !== 'offline') {
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId: number;
    let tick = 0;

    const render = () => {
      tick++;
      const w = canvas.width;
      const h = canvas.height;

      const grad = ctx.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, '#f8fafc');
      grad.addColorStop(1, '#eff6ff');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      ctx.strokeStyle = 'rgba(37, 99, 235, 0.06)';
      ctx.lineWidth = 1;
      for (let x = 0; x < w; x += 48) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
        ctx.stroke();
      }
      for (let y = 0; y < h; y += 48) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }

      const scanY = (tick * 1.2) % h;
      ctx.fillStyle = 'rgba(37, 99, 235, 0.04)';
      ctx.fillRect(0, scanY, w, 16);

      animId = requestAnimationFrame(render);
    };

    render();
    return () => cancelAnimationFrame(animId);
  }, [streamState, camera.status, initialPosterUrl]);

  // Grab current live video frame as an instant 0ms backdrop when entering Full Screen
  const captureCurrentFrame = (): string | null => {
    const v = videoRef.current;
    if (!v || v.readyState < 2 || v.videoWidth === 0 || v.videoHeight === 0) {
      return null;
    }
    try {
      const c = document.createElement('canvas');
      c.width = v.videoWidth;
      c.height = v.videoHeight;
      const ctx = c.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(v, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', 0.85);
    } catch {
      return null;
    }
  };

  const handleToggleFullscreen = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (isFullscreenView) {
      onExitFullscreen?.();
    } else {
      const poster = captureCurrentFrame();
      onRequestFullscreen(poster);
    }
  };

  const toggleAudio = (e: React.MouseEvent) => {
    e.stopPropagation();
    setMuted((prev) => {
      const next = !prev;
      if (videoRef.current && !isHidden) {
        videoRef.current.muted = next;
      }
      return next;
    });
  };

  const statusBadge = () => {
    if (camera.status === 'recording') {
      return (
        <Badge variant="destructive">
          <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
          REC 24/7
        </Badge>
      );
    }
    if (camera.status === 'online') {
      return (
        <Badge variant="success">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
          ONLINE
        </Badge>
      );
    }
    return (
      <Badge variant="secondary">
        <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
        OFFLINE
      </Badge>
    );
  };

  const showDiagnosticOverlay =
    camera.status === 'offline' || (streamState !== 'playing' && !initialPosterUrl);

  return (
    <div
      onClick={() => {
        if (zoomCtrl.consumeDidDrag()) return;
        if (isFullscreenView) {
          setFsHudVisible((v) => !v);
        }
      }}
      onDoubleClick={() => {
        if (zoomCtrl.isZoomed) {
          zoomCtrl.resetZoom();
          return;
        }
        handleToggleFullscreen();
      }}
      title={
        zoomCtrl.isZoomed
          ? 'Geser untuk melihat area lain • Klik ganda untuk reset zoom'
          : isFullscreenView
          ? 'Klik ganda untuk keluar dari Layar Penuh'
          : 'Klik ganda untuk Layar Penuh (Main-Stream HD)'
      }
      className={`group relative overflow-hidden transition-all select-none cursor-pointer flex flex-col justify-between ${
        isFullscreenView || isWallMode
          ? 'w-full h-full rounded-none border-0 bg-black'
          ? 'w-full h-full min-h-0 min-w-0 rounded-none border-0 bg-black'
          : 'rounded-2xl bg-white border border-slate-200/90 hover:border-blue-300 shadow-xs'
      }`}
    >
      {/* Grid Mode (Normal): Clean White Card Header */}
      {!isFullscreenView && !isWallMode && (
        <div className="px-3 sm:px-4 py-2 sm:py-2.5 bg-white border-b border-slate-100 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
            <span className="text-xs sm:text-sm font-bold text-slate-900 truncate">
              {camera.name}
            </span>
            <span
              className={`text-[10px] font-mono uppercase px-1.5 sm:px-2 py-0.5 rounded-md font-semibold border shrink-0 ${
                useMainStream
                  ? 'bg-blue-50 text-blue-600 border-blue-200'
                  : 'bg-slate-100 text-slate-600 border-slate-200'
              }`}
            >
              {useMainStream ? 'HD' : 'SD'}
              <span className="hidden sm:inline"> • {streamMode}</span>
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">{statusBadge()}</div>
        </div>
      )}

      {/* CCTV Wall Mode: Ultra-minimal corner channel tag + hover audio/expand controls */}
      {isWallMode && !isFullscreenView && (
        <>
          <div className="absolute top-2 left-2 z-20 pointer-events-none flex items-center gap-1.5 px-2 py-0.5 rounded bg-black/75 border border-white/15 text-[11px] font-semibold text-white">
            <span
              className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                camera.status === 'recording'
                  ? 'bg-red-500 animate-pulse'
                  : camera.status === 'online'
                  ? 'bg-emerald-400'
                  : 'bg-slate-400'
              }`}
            />
            <span className="truncate max-w-[160px]">{camera.name}</span>
          </div>

          <div
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            className="absolute top-2 right-2 z-20 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity"
          >
            {camera.audio_enabled && (
              <button
                type="button"
                onClick={toggleAudio}
                title={muted ? 'Unmute Audio' : 'Mute Audio'}
                className="w-7 h-7 rounded-md bg-white text-slate-900 hover:bg-blue-600 hover:text-white border border-slate-200 shadow flex items-center justify-center transition-colors"
              >
                {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
              </button>
            )}
            <button
              type="button"
              onClick={handleToggleFullscreen}
              title="Perbesar Kamera Ini (HD)"
              className="w-7 h-7 rounded-md bg-white text-slate-900 hover:bg-blue-600 hover:text-white border border-slate-200 shadow flex items-center justify-center transition-colors"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </>
      )}

      {/* Full Screen Mode: Floating Solid-White Top Pill (Tap or Hover on Mobile/Desktop) */}
      {isFullscreenView && (
        <div
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          className={`absolute top-3 sm:top-5 inset-x-0 z-30 flex justify-center px-3 sm:px-6 pointer-events-none transition-all duration-200 ${
            fsHudVisible ? 'opacity-100' : 'opacity-0 sm:group-hover:opacity-100'
          }`}
        >
          <div className="pointer-events-auto w-full max-w-5xl rounded-2xl bg-white border border-slate-200 px-3.5 sm:px-5 py-2 sm:py-2.5 shadow-2xl flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs sm:text-sm font-bold text-slate-900 truncate">
                {camera.name}
              </span>
              <Badge variant="default" className="font-mono text-[10px] rounded-md shrink-0">
                MAIN HD
              </Badge>
              <span className="hidden sm:inline-flex">{statusBadge()}</span>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2">
              {/* Zoom Controls in Live Full Screen */}
              <div className="inline-flex items-center rounded-xl bg-secondary border border-border p-0.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={zoomCtrl.zoom <= 1}
                  onClick={(e) => {
                    e.stopPropagation();
                    zoomCtrl.zoomOut();
                  }}
                  title="Zoom Out (-)"
                  className="h-7 w-7 rounded-lg"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </Button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    zoomCtrl.resetZoom();
                  }}
                  title="Reset Zoom ke 1x"
                  className="px-1.5 text-[11px] font-mono font-bold text-foreground hover:text-primary"
                >
                  {zoomCtrl.zoom.toFixed(1)}x
                </button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={zoomCtrl.zoom >= 8}
                  onClick={(e) => {
                    e.stopPropagation();
                    zoomCtrl.zoomIn();
                  }}
                  title="Zoom In (+)"
                  className="h-7 w-7 rounded-lg"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </Button>
              </div>

              <Button
                type="button"
                variant="secondary"
                size="icon"
                onClick={(e) => {
                  e.stopPropagation();
                  setRetryCount((c) => c + 1);
                }}
                title="Muat Ulang Stream"
              >
                <RefreshCw className="w-4 h-4" />
              </Button>
              {camera.audio_enabled && (
                <Button
                  type="button"
                  variant={!muted ? 'outline' : 'secondary'}
                  size="icon"
                  onClick={toggleAudio}
                  title={muted ? 'Unmute Audio Kamera' : 'Mute Audio Kamera'}
                  className={!muted ? 'bg-accent border-blue-200 text-primary' : ''}
                >
                  {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleToggleFullscreen}
                title="Keluar dari Layar Penuh"
                className="hover:bg-red-50 hover:text-red-600 hover:border-red-200"
              >
                <span className="hidden sm:inline">Exit Full Screen</span>
                <span className="sm:hidden">Keluar</span>
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Video / Stream Viewport (Supports Digital Zoom + Pan + Mobile Pinch) */}
      <div
        ref={zoomCtrl.containerRef}
        {...zoomCtrl.handlers}
        className={`relative w-full flex-1 ${
          isFullscreenView || isWallMode ? 'min-h-0 h-full' : 'min-h-[200px] sm:min-h-[240px]'
        } bg-black flex items-center justify-center overflow-hidden ${
          zoomCtrl.isZoomed
            ? zoomCtrl.isDragging
              ? 'cursor-grabbing touch-none'
              : 'cursor-grab touch-none'
            : ''
        }`}
      >
        {/* Instant 0ms Poster Backdrop while HD keyframe arrives */}
        {initialPosterUrl && streamState !== 'playing' && camera.status !== 'offline' && (
          <img
            src={initialPosterUrl}
            alt={camera.name}
            style={zoomCtrl.transformStyle}
            className="absolute inset-0 w-full h-full object-contain bg-black z-0 pointer-events-none"
          />
        )}

        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={effectiveMuted}
          style={zoomCtrl.transformStyle}
          onPlaying={() => setStreamState('playing')}
          onError={() => {
            setStreamState('error');
            setTimeout(() => setRetryCount((c) => c + 1), 3500);
          }}
          className={`relative z-10 w-full h-full ${
            isWallMode ? 'object-cover' : 'object-contain'
          className={`${
            isWallMode || isFullscreenView ? 'absolute inset-0' : 'relative'
          } z-10 w-full h-full ${
            isWallMode ? 'object-fill' : 'object-contain'
          } bg-black pointer-events-none ${
            streamState === 'playing' && camera.status !== 'offline' ? 'opacity-100' : 'opacity-0'
          }`}
        />

        {/* Zoom Level Pill + 1-Click Reset when zoomed in */}
        {zoomCtrl.isZoomed && (
          <div
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            className="absolute bottom-3 left-3 z-20 inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-white border border-slate-200 shadow-md text-[11px] font-semibold text-slate-800"
          >
            <span className="font-mono text-primary font-bold">{zoomCtrl.zoom.toFixed(1)}x</span>
            <span className="hidden sm:inline text-slate-400">• Geser area</span>
            <button
              type="button"
              onClick={() => zoomCtrl.resetZoom()}
              className="text-primary hover:underline font-bold"
            >
              Reset
            </button>
          </div>
        )}

        {showDiagnosticOverlay && (
          <div className="absolute inset-0 z-20 flex items-center justify-center">
            <canvas
              ref={canvasRef}
              width={640}
              height={360}
              className="w-full h-full object-cover"
            />
            <div className="absolute inset-0 flex flex-col items-center justify-center p-4 text-center">
              {camera.status === 'offline' ? (
                <div className="bg-white/95 border border-slate-200/90 rounded-2xl px-5 py-4 shadow-md max-w-xs">
                  <div className="w-10 h-10 rounded-xl bg-slate-100 flex items-center justify-center mx-auto mb-2">
                    <WifiOff className="w-5 h-5 text-slate-500" />
                  </div>
                  <p className="text-xs font-bold text-slate-800">{camera.name}</p>
                  <p className="text-[11px] text-slate-500 mt-0.5 truncate">
                    Kamera tidak terjangkau ({camera.ip_address || 'RTSP Timeout'})
                  </p>
                </div>
              ) : (
                <div className="bg-white/95 border border-blue-200 rounded-2xl px-5 py-4 shadow-md max-w-xs">
                  <div className="w-10 h-10 rounded-xl bg-blue-50 flex items-center justify-center mx-auto mb-2">
                    <Radio className="w-5 h-5 text-blue-600 animate-pulse" />
                  </div>
                  <p className="text-xs font-bold text-slate-800">
                    Menghubungkan Live Stream ({streamType.toUpperCase()})...
                  </p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {go2rtcAvailable
                      ? `Membuka sesi ${streamMode} dari ${camera.ip_address || 'RTSP'}`
                      : 'Menunggu go2rtc...'}
                  </p>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Grid Mode Only: Clean White Bottom Controls Bar */}
      {!isFullscreenView && !isWallMode && (
        <div
          onDoubleClick={(e) => e.stopPropagation()}
          className="px-3 sm:px-4 py-2 bg-card border-t border-border/60 flex items-center justify-between gap-2 shrink-0"
        >
          {/* Compact Zoom Pill in Live Grid */}
          <div className="inline-flex items-center rounded-lg bg-secondary border border-border/70 p-0.5">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={zoomCtrl.zoom <= 1}
              onClick={(e) => {
                e.stopPropagation();
                zoomCtrl.zoomOut();
              }}
              title="Zoom Out (-)"
              className="h-6 w-6 rounded-md"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </Button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                zoomCtrl.resetZoom();
              }}
              title="Klik untuk Reset Zoom ke 1x"
              className="px-1.5 text-[10px] font-mono font-bold text-foreground hover:text-primary"
            >
              {zoomCtrl.zoom.toFixed(1)}x
            </button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={zoomCtrl.zoom >= 8}
              onClick={(e) => {
                e.stopPropagation();
                zoomCtrl.zoomIn();
              }}
              title="Zoom In (+)"
              className="h-6 w-6 rounded-md"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </Button>
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              variant="secondary"
              size="icon"
              onClick={(e) => {
                e.stopPropagation();
                setRetryCount((c) => c + 1);
              }}
              title="Muat Ulang Stream"
              className="h-7 w-7"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </Button>
            {camera.audio_enabled && (
              <Button
                type="button"
                variant={!muted ? 'outline' : 'secondary'}
                size="icon"
                onClick={toggleAudio}
                title={muted ? 'Unmute Audio Kamera' : 'Mute Audio Kamera'}
                className={`h-7 w-7 ${!muted ? 'bg-accent border-blue-200 text-primary' : ''}`}
              >
                {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
              </Button>
            )}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={handleToggleFullscreen}
              title="Layar Penuh (Main-Stream HD)"
              className="h-7 px-3 text-[11px] hover:bg-accent hover:text-primary"
            >
              Full Screen
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};
