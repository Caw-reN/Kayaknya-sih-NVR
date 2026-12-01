import React, { useEffect, useRef, useState } from 'react';
import { Volume2, VolumeX, Maximize2, Minimize2, Radio, WifiOff, RefreshCw } from 'lucide-react';
import { Camera } from '../api';

interface LiveStreamTileProps {
  camera: Camera;
  go2rtcUrl: string;
  go2rtcAvailable: boolean;
  isMaximized: boolean;
  onToggleMaximize: () => void;
}

export const LiveStreamTile: React.FC<LiveStreamTileProps> = ({
  camera,
  go2rtcUrl,
  go2rtcAvailable,
  isMaximized,
  onToggleMaximize,
}) => {
  const [muted, setMuted] = useState(true);
  const [streamState, setStreamState] = useState<'connecting' | 'playing' | 'error'>('connecting');
  const [streamMode, setStreamMode] = useState<'MSE' | 'MP4'>('MSE');
  const [retryCount, setRetryCount] = useState(0);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const tileRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Dual-Stream logic: Sub-stream in multi-camera Grid, Main-stream when maximized (1x1)
  const streamType = isMaximized ? 'main' : 'sub';
  const streamName = `cam_${camera.id}_${streamType}`;
  const cleanGo2rtc = (go2rtcUrl || 'http://127.0.0.1:1984').replace(/\/$/, '');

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
            cleanGo2rtc.replace(/^http/, 'ws') +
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

  // Subtle light-blue minimalist pattern when connecting/offline
  useEffect(() => {
    if (streamState === 'playing' && camera.status !== 'offline') {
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
  }, [streamState, camera.status]);

  const handleFullscreen = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (tileRef.current) {
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      } else {
        tileRef.current.requestFullscreen().catch(() => {});
      }
    }
  };

  const toggleAudio = (e: React.MouseEvent) => {
    e.stopPropagation();
    setMuted((prev) => {
      const next = !prev;
      if (videoRef.current) {
        videoRef.current.muted = next;
      }
      return next;
    });
  };

  const statusBadge = () => {
    if (camera.status === 'recording') {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-red-50 text-red-600 border border-red-200">
          <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
          REC 24/7
        </span>
      );
    }
    if (camera.status === 'online') {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
          ONLINE
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-500 border border-slate-200">
        <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
        OFFLINE
      </span>
    );
  };

  return (
    <div
      ref={tileRef}
      onDoubleClick={onToggleMaximize}
      title="Klik ganda (Double-click) untuk perbesar ke Main-Stream / kembali ke Grid"
      className={`group relative rounded-2xl overflow-hidden bg-white border transition-all select-none cursor-pointer flex flex-col justify-between ${
        isMaximized
          ? 'border-blue-500 shadow-lg shadow-blue-500/10 ring-2 ring-blue-500/15'
          : 'border-slate-200/90 hover:border-blue-300 shadow-xs'
      }`}
    >
      {/* Clean White Card Header: Camera Name, Stream Profile & Status Badge */}
      <div className="px-4 py-2.5 bg-white border-b border-slate-100 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="text-sm font-bold text-slate-900">{camera.name}</span>
          <span
            className={`text-[10px] font-mono uppercase px-2 py-0.5 rounded-md font-semibold border ${
              isMaximized
                ? 'bg-blue-50 text-blue-600 border-blue-200'
                : 'bg-slate-100 text-slate-600 border-slate-200'
            }`}
          >
            {isMaximized ? 'MAIN HD' : 'SUB SD'} • {streamMode}
          </span>
        </div>
        <div className="flex items-center gap-2">{statusBadge()}</div>
      </div>

      {/* Video / Stream Viewport */}
      <div className="relative w-full flex-1 min-h-[240px] bg-slate-900 flex items-center justify-center overflow-hidden">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={muted}
          onPlaying={() => setStreamState('playing')}
          onWaiting={() => setStreamState('connecting')}
          onError={() => {
            setStreamState('error');
            setTimeout(() => setRetryCount((c) => c + 1), 3500);
          }}
          className={`w-full h-full object-contain bg-slate-950 transition-opacity duration-300 ${
            streamState === 'playing' && camera.status !== 'offline' ? 'opacity-100' : 'opacity-0'
          }`}
        />

        {(streamState !== 'playing' || camera.status === 'offline') && (
          <div className="absolute inset-0 flex items-center justify-center">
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

      {/* Clean White Bottom Controls Bar */}
      <div className="px-4 py-2 bg-white border-t border-slate-100 flex items-center justify-between">
        <div className="text-[11px] text-slate-400 font-medium truncate max-w-[55%]">
          {isMaximized ? 'Double-click: Kembali ke Grid' : 'Double-click: Perbesar (Main-Stream)'}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setRetryCount((c) => c + 1);
            }}
            title="Muat Ulang Stream"
            className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200/80 text-slate-600 hover:text-slate-900 transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
          {camera.audio_enabled && (
            <button
              type="button"
              onClick={toggleAudio}
              title={muted ? 'Unmute Audio Kamera' : 'Mute Audio Kamera'}
              className={`p-1.5 rounded-lg border transition-colors ${
                !muted
                  ? 'bg-blue-50 border-blue-200 text-blue-600'
                  : 'bg-slate-100 border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            </button>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleMaximize();
            }}
            title={isMaximized ? 'Kembali ke Grid' : 'Perbesar ke Main-Stream'}
            className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200/80 text-slate-600 hover:text-slate-900 transition-colors"
          >
            {isMaximized ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={handleFullscreen}
            title="Layar Penuh (Fullscreen)"
            className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-blue-50 text-[11px] font-semibold text-slate-700 hover:text-blue-600 transition-colors"
          >
            Full
          </button>
        </div>
      </div>
    </div>
  );
};
