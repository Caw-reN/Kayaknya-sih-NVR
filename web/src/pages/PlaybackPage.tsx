import React, { useEffect, useRef, useState } from 'react';
import {
  Calendar,
  Camera as CameraIcon,
  Download,
  FastForward,
  Film,
  Pause,
  Play,
  Sparkles,
  Activity,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
  Maximize2,
  Repeat,
} from 'lucide-react';
import {
  apiFetch,
  Camera,
  formatBytes,
  getToken,
  MotionEvent,
  RecordingSegment,
  TimelineResponse,
} from '../api';
import { Timeline24h } from '../components/Timeline24h';
import { Dropdown } from '../components/Dropdown';

interface PlaybackPageProps {
  cameras: Camera[];
  isAdmin: boolean;
}

interface PendingSeek {
  segId: number;
  offsetSec: number;
  shouldPlay: boolean;
}

const SPEED_OPTIONS = [1, 2, 4, 8, 16];

export const PlaybackPage: React.FC<PlaybackPageProps> = ({ cameras, isAdmin }) => {
  const todayStr = new Date().toISOString().slice(0, 10);
  const [selectedCamId, setSelectedCamId] = useState<number>(cameras[0]?.id || 0);
  const [selectedDate, setSelectedDate] = useState<string>(todayStr);
  const [segments, setSegments] = useState<RecordingSegment[]>([]);
  const [motionEvents, setMotionEvents] = useState<MotionEvent[]>([]);

  // Dual-slot video architecture for zero-gap seamless continuous playback across segments
  const [slotSegments, setSlotSegments] = useState<[RecordingSegment | null, RecordingSegment | null]>([
    null,
    null,
  ]);
  const [activeSlot, setActiveSlot] = useState<0 | 1>(0);

  const [currentSecOfDay, setCurrentSecOfDay] = useState<number>(8 * 3600);
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [muted, setMuted] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);
  const [videoFileMissing, setVideoFileMissing] = useState<boolean>(false);
  const [transitionNotice, setTransitionNotice] = useState<string>('');

  const playerContainerRef = useRef<HTMLDivElement | null>(null);
  const videoRefs = useRef<[HTMLVideoElement | null, HTMLVideoElement | null]>([null, null]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Synced refs to avoid stale closures inside media event handlers
  const segmentsRef = useRef<RecordingSegment[]>([]);
  const slotSegmentsRef = useRef<[RecordingSegment | null, RecordingSegment | null]>([null, null]);
  const activeSlotRef = useRef<0 | 1>(0);
  const isPlayingRef = useRef<boolean>(false);
  const playbackSpeedRef = useRef<number>(1);
  const mutedRef = useRef<boolean>(false);
  const pendingSeekRef = useRef<[PendingSeek | null, PendingSeek | null]>([null, null]);

  segmentsRef.current = segments;
  slotSegmentsRef.current = slotSegments;
  activeSlotRef.current = activeSlot;
  isPlayingRef.current = isPlaying;
  playbackSpeedRef.current = playbackSpeed;
  mutedRef.current = muted;

  const activeSegment = slotSegments[activeSlot];
  const activeSegIndex = activeSegment
    ? segments.findIndex((s) => s.id === activeSegment.id)
    : -1;

  useEffect(() => {
    if (!selectedCamId && cameras.length > 0) {
      setSelectedCamId(cameras[0].id);
    }
  }, [cameras, selectedCamId]);

  const safePlay = (videoEl: HTMLVideoElement | null) => {
    if (!videoEl) return;
    videoEl.playbackRate = playbackSpeedRef.current;
    videoEl.muted = mutedRef.current;
    const p = videoEl.play();
    if (p) {
      p.catch(() => {
        // Fallback for browser autoplay policy if unmuted playback was blocked
        videoEl.muted = true;
        setMuted(true);
        videoEl.play().catch(() => {});
      });
    }
  };

  const pauseSlot = (slot: 0 | 1) => {
    const el = videoRefs.current[slot];
    if (el && !el.paused) {
      el.pause();
    }
  };

  // Preload the next segment into the standby video slot whenever activeSegment or segments updates
  useEffect(() => {
    if (!activeSegment || segments.length === 0) return;
    const idx = segments.findIndex((s) => s.id === activeSegment.id);
    const nextSeg = idx >= 0 && idx + 1 < segments.length ? segments[idx + 1] : null;
    const standbySlot: 0 | 1 = activeSlot === 0 ? 1 : 0;

    if (slotSegments[standbySlot]?.id !== nextSeg?.id) {
      setSlotSegments((prev) => {
        const next: [RecordingSegment | null, RecordingSegment | null] = [prev[0], prev[1]];
        next[standbySlot] = nextSeg;
        return next;
      });
    }
  }, [activeSegment?.id, activeSlot, segments]);

  const loadTimeline = async (silent = false): Promise<RecordingSegment[]> => {
    if (!selectedCamId) return [];
    if (!silent) setLoading(true);
    try {
      const res = await apiFetch<TimelineResponse>(
        `/api/playback/timeline?camera_id=${selectedCamId}&date=${selectedDate}`
      );
      const newSegs = res.segments || [];
      setSegments(newSegs);
      segmentsRef.current = newSegs;
      setMotionEvents(res.motion_events || []);

      if (newSegs.length > 0) {
        const currentActive = slotSegmentsRef.current[activeSlotRef.current];
        if (!silent || !currentActive) {
          // Pick a recent segment (up to 3 segments before the latest) so continuous playback flows immediately
          const initialIdx = Math.max(0, newSegs.length - 3);
          const initialSeg = newSegs[initialIdx];
          const nextSeg = initialIdx + 1 < newSegs.length ? newSegs[initialIdx + 1] : null;

          setVideoFileMissing(false);
          setActiveSlot(0);
          setSlotSegments([initialSeg, nextSeg]);
          const dayStartMs = new Date(`${selectedDate}T00:00:00`).getTime();
          const stSec = Math.max(0, (new Date(initialSeg.start_time).getTime() - dayStartMs) / 1000);
          setCurrentSecOfDay(Math.floor(stSec));
        } else {
          // Refresh metadata (size/end_time) of the currently loaded segment if it's still recording
          const updatedActive = newSegs.find((s) => s.id === currentActive.id);
          if (updatedActive && updatedActive.size_bytes !== currentActive.size_bytes) {
            setSlotSegments((prev) => {
              const next: [RecordingSegment | null, RecordingSegment | null] = [prev[0], prev[1]];
              next[activeSlotRef.current] = updatedActive;
              return next;
            });
          }
        }
      } else if (!silent) {
        setSlotSegments([null, null]);
        setIsPlaying(false);
      }
      return newSegs;
    } catch {
      if (!silent) {
        setSegments([]);
        setMotionEvents([]);
      }
      return [];
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    setIsPlaying(false);
    setSlotSegments([null, null]);
    setActiveSlot(0);
    loadTimeline(false);
    const interval = setInterval(() => loadTimeline(true), 5000);
    return () => clearInterval(interval);
  }, [selectedCamId, selectedDate]);

  // Keep playbackRate and muted synced on active video element
  useEffect(() => {
    const activeVideo = videoRefs.current[activeSlot];
    if (activeVideo) {
      activeVideo.playbackRate = playbackSpeed;
      activeVideo.muted = muted;
    }
  }, [playbackSpeed, muted, activeSlot, activeSegment?.id]);

  // Simulated playback clock when viewing seeded demo timeline without physical MP4 files
  useEffect(() => {
    if (!isPlaying || !videoFileMissing) return;
    const interval = setInterval(() => {
      setCurrentSecOfDay((prev) => (prev + playbackSpeed) % 86400);
    }, 1000);
    return () => clearInterval(interval);
  }, [isPlaying, videoFileMissing, playbackSpeed]);

  // Render preview canvas for simulated/demo segment playback & snapshot fallback
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const camName = cameras.find((c) => c.id === selectedCamId)?.name || `Camera #${selectedCamId}`;
    const hrs = Math.floor(currentSecOfDay / 3600)
      .toString()
      .padStart(2, '0');
    const mins = Math.floor((currentSecOfDay % 3600) / 60)
      .toString()
      .padStart(2, '0');
    const secs = Math.floor(currentSecOfDay % 60)
      .toString()
      .padStart(2, '0');

    const w = canvas.width;
    const h = canvas.height;
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#0f172a');
    grad.addColorStop(1, '#1e3a8a');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    for (let x = 0; x < w; x += 60) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }

    ctx.fillStyle = 'rgba(15, 23, 42, 0.8)';
    ctx.fillRect(20, 20, 440, 42);
    ctx.font = 'bold 16px monospace';
    ctx.fillStyle = '#60a5fa';
    ctx.fillText(`${camName} • PLAYBACK ${playbackSpeed}x`, 32, 46);

    ctx.fillStyle = 'rgba(15, 23, 42, 0.8)';
    ctx.fillRect(20, h - 62, 340, 42);
    ctx.font = 'bold 18px monospace';
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(`${selectedDate}  ${hrs}:${mins}:${secs}`, 34, h - 35);
  }, [currentSecOfDay, selectedCamId, selectedDate, playbackSpeed, cameras]);

  // Seamless jump to any second of the 24-hour day (crossing segment boundaries cleanly)
  const seekToSecondOfDay = (secOfDay: number, autoPlayOverride?: boolean) => {
    const clampedSec = Math.max(0, Math.min(86399, Math.floor(secOfDay)));
    setCurrentSecOfDay(clampedSec);

    const allSegs = segmentsRef.current;
    if (allSegs.length === 0) return;

    const dayStartMs = new Date(`${selectedDate}T00:00:00`).getTime();
    const targetMs = dayStartMs + clampedSec * 1000;

    // 1. Exact segment containing targetMs
    let match = allSegs.find((seg) => {
      const st = new Date(seg.start_time).getTime();
      const et = new Date(seg.end_time).getTime();
      return targetMs >= st && targetMs <= et;
    });

    // 2. If user clicked in a gap, jump to next available segment after targetMs (or last before)
    let offsetSec = 0;
    if (match) {
      offsetSec = Math.max(0, (targetMs - new Date(match.start_time).getTime()) / 1000);
    } else {
      const nextAfter = allSegs.find((seg) => new Date(seg.start_time).getTime() >= targetMs);
      match = nextAfter || allSegs[allSegs.length - 1];
      offsetSec = 0;
      const matchStartSec = Math.max(
        0,
        Math.floor((new Date(match.start_time).getTime() - dayStartMs) / 1000)
      );
      setCurrentSecOfDay(matchStartSec);
    }

    const shouldPlay = autoPlayOverride !== undefined ? autoPlayOverride : isPlayingRef.current;
    const curSlot = activeSlotRef.current;
    const standbySlot: 0 | 1 = curSlot === 0 ? 1 : 0;
    const curSeg = slotSegmentsRef.current[curSlot];
    const standbySeg = slotSegmentsRef.current[standbySlot];

    setVideoFileMissing(false);

    // Case A: Already loaded in active video slot
    if (curSeg && curSeg.id === match.id) {
      const activeVideo = videoRefs.current[curSlot];
      if (activeVideo && activeVideo.readyState >= 1) {
        const maxDur = Number.isFinite(activeVideo.duration) ? activeVideo.duration : offsetSec;
        activeVideo.currentTime = Math.min(offsetSec, Math.max(0, maxDur - 0.1));
        if (shouldPlay) {
          safePlay(activeVideo);
          setIsPlaying(true);
        }
      } else {
        pendingSeekRef.current[curSlot] = { segId: match.id, offsetSec, shouldPlay };
      }
      return;
    }

    // Case B: Already preloaded in standby video slot -> instant zero-gap swap!
    if (standbySeg && standbySeg.id === match.id) {
      pauseSlot(curSlot);
      const standbyVideo = videoRefs.current[standbySlot];
      setActiveSlot(standbySlot);
      if (standbyVideo && standbyVideo.readyState >= 1) {
        const maxDur = Number.isFinite(standbyVideo.duration) ? standbyVideo.duration : offsetSec;
        standbyVideo.currentTime = Math.min(offsetSec, Math.max(0, maxDur - 0.1));
        if (shouldPlay) {
          safePlay(standbyVideo);
          setIsPlaying(true);
        }
      } else {
        pendingSeekRef.current[standbySlot] = { segId: match.id, offsetSec, shouldPlay };
      }
      return;
    }

    // Case C: Load target segment into standby slot, seek on metadata, and swap seamlessly
    pauseSlot(curSlot);
    pendingSeekRef.current[standbySlot] = { segId: match.id, offsetSec, shouldPlay };
    setSlotSegments((prev) => {
      const next: [RecordingSegment | null, RecordingSegment | null] = [prev[0], prev[1]];
      next[standbySlot] = match!;
      return next;
    });
    setActiveSlot(standbySlot);
    if (shouldPlay) {
      setIsPlaying(true);
    }
  };

  // Triggered automatically when the currently playing segment reaches its end -> immediately plays next segment!
  const handleSegmentEnded = async (slot: 0 | 1) => {
    if (slot !== activeSlotRef.current) return;

    const curSeg = slotSegmentsRef.current[slot];
    if (!curSeg) return;

    let allSegs = segmentsRef.current;
    let curIdx = allSegs.findIndex((s) => s.id === curSeg.id);

    // If we reached the end of the latest known segment, poll immediately to see if a fresh segment has started
    if (curIdx < 0 || curIdx + 1 >= allSegs.length) {
      allSegs = await loadTimeline(true);
      curIdx = allSegs.findIndex((s) => s.id === curSeg.id);
    }

    if (curIdx >= 0 && curIdx + 1 < allSegs.length) {
      const nextSeg = allSegs[curIdx + 1];
      const standbySlot: 0 | 1 = slot === 0 ? 1 : 0;
      const standbySeg = slotSegmentsRef.current[standbySlot];
      const dayStartMs = new Date(`${selectedDate}T00:00:00`).getTime();
      const nextStartSec = Math.max(
        0,
        Math.floor((new Date(nextSeg.start_time).getTime() - dayStartMs) / 1000)
      );

      setCurrentSecOfDay(nextStartSec);
      setTransitionNotice(`Melanjutkan ke segmen #${nextSeg.id}`);
      setTimeout(() => setTransitionNotice(''), 2000);

      if (standbySeg && standbySeg.id === nextSeg.id) {
        const standbyVideo = videoRefs.current[standbySlot];
        setActiveSlot(standbySlot);
        if (standbyVideo && standbyVideo.readyState >= 1) {
          standbyVideo.currentTime = 0;
          safePlay(standbyVideo);
          setIsPlaying(true);
        } else {
          pendingSeekRef.current[standbySlot] = {
            segId: nextSeg.id,
            offsetSec: 0,
            shouldPlay: true,
          };
        }
      } else {
        pendingSeekRef.current[standbySlot] = {
          segId: nextSeg.id,
          offsetSec: 0,
          shouldPlay: true,
        };
        setSlotSegments((prev) => {
          const next: [RecordingSegment | null, RecordingSegment | null] = [prev[0], prev[1]];
          next[standbySlot] = nextSeg;
          return next;
        });
        setActiveSlot(standbySlot);
      }
    } else {
      // Truly reached the end of all recorded footage for this date
      setIsPlaying(false);
    }
  };

  const handleLoadedMetadata = (slot: 0 | 1) => {
    const videoEl = videoRefs.current[slot];
    const seg = slotSegmentsRef.current[slot];
    if (!videoEl || !seg) return;

    videoEl.playbackRate = playbackSpeedRef.current;
    videoEl.muted = mutedRef.current;

    const pending = pendingSeekRef.current[slot];
    if (pending && pending.segId === seg.id) {
      pendingSeekRef.current[slot] = null;
      const maxDur = Number.isFinite(videoEl.duration) ? videoEl.duration : pending.offsetSec;
      videoEl.currentTime = Math.min(pending.offsetSec, Math.max(0, maxDur - 0.1));
      if (pending.shouldPlay && slot === activeSlotRef.current) {
        safePlay(videoEl);
      }
    } else if (slot === activeSlotRef.current && isPlayingRef.current) {
      safePlay(videoEl);
    }
  };

  const handleTogglePlayPause = () => {
    if (videoFileMissing) {
      setIsPlaying((p) => !p);
      return;
    }
    const activeVideo = videoRefs.current[activeSlot];
    if (!activeVideo) return;
    if (isPlaying) {
      activeVideo.pause();
      setIsPlaying(false);
    } else {
      safePlay(activeVideo);
      setIsPlaying(true);
    }
  };

  const handleSkipSeconds = (deltaSec: number) => {
    seekToSecondOfDay(currentSecOfDay + deltaSec, isPlaying);
  };

  const handleJumpToMotion = (ev: MotionEvent) => {
    const dayStartMs = new Date(`${selectedDate}T00:00:00`).getTime();
    const sec = Math.max(0, Math.floor((new Date(ev.start_time).getTime() - dayStartMs) / 1000));
    seekToSecondOfDay(sec, true);
  };

  const handleFullscreen = () => {
    const el = playerContainerRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      el.requestFullscreen().catch(() => {});
    }
  };

  const handleTakeSnapshot = () => {
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = 1280;
    tempCanvas.height = 720;
    const ctx = tempCanvas.getContext('2d');
    if (!ctx) return;

    const activeVideo = videoRefs.current[activeSlot];
    if (activeVideo && !videoFileMissing && activeVideo.readyState >= 2) {
      ctx.drawImage(activeVideo, 0, 0, tempCanvas.width, tempCanvas.height);
    } else if (canvasRef.current) {
      ctx.drawImage(canvasRef.current, 0, 0, tempCanvas.width, tempCanvas.height);
    }

    const link = document.createElement('a');
    link.download = `snapshot_cam${selectedCamId}_${selectedDate}_${currentSecOfDay}.png`;
    link.href = tempCanvas.toDataURL('image/png');
    link.click();
  };

  const handleDownloadMP4 = () => {
    if (!activeSegment) return;
    const token = getToken() || '';
    const url = `/api/playback/video/${activeSegment.id}?download=1&token=${encodeURIComponent(token)}`;
    window.open(url, '_blank');
  };

  const handleSeedDemo = async () => {
    if (!selectedCamId) return;
    await apiFetch('/api/playback/demo-seed', {
      method: 'POST',
      body: JSON.stringify({ camera_id: selectedCamId, date: selectedDate }),
    });
    await loadTimeline(false);
  };

  const formatHMS = (sec: number): string => {
    const s = Math.max(0, Math.min(86399, Math.floor(sec)));
    const hrs = Math.floor(s / 3600)
      .toString()
      .padStart(2, '0');
    const mins = Math.floor((s % 3600) / 60)
      .toString()
      .padStart(2, '0');
    const secs = (s % 60).toString().padStart(2, '0');
    return `${hrs}:${mins}:${secs}`;
  };

  const token = getToken() || '';
  const getVideoSrc = (seg: RecordingSegment | null) =>
    seg ? `/api/playback/video/${seg.id}?token=${encodeURIComponent(token)}` : undefined;

  return (
    <div className="space-y-5">
      {/* Top Filter Bar: Camera Selector, Date Picker, Speed, Snapshot & Download */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200/90 rounded-2xl px-5 py-3.5 shadow-xs">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-blue-50 flex items-center justify-center">
              <Film className="w-4 h-4 text-blue-600" />
            </div>
            <h2 className="text-base font-bold text-slate-900">Playback & Timeline 24 Jam</h2>
          </div>

          <Dropdown
            value={String(selectedCamId)}
            onChange={(val) => setSelectedCamId(Number(val))}
            placeholder="Belum ada kamera"
            icon={<CameraIcon className="w-3.5 h-3.5" />}
            className="min-w-[210px]"
            disabled={cameras.length === 0}
            options={cameras.map((cam) => ({
              value: String(cam.id),
              label: cam.name,
              sublabel: `${cam.ip_address || 'RTSP'} • ${cam.status.toUpperCase()}`,
            }))}
          />

          <div className="relative flex items-center">
            <Calendar className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="pl-9 pr-3 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-800 focus:outline-none focus:bg-white focus:border-blue-600"
            />
          </div>
        </div>

        {/* Speed Controller (1x, 2x, 4x, 8x, 16x) + Export Actions */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex items-center bg-slate-100 border border-slate-200/80 rounded-xl p-1">
            <span className="text-[11px] text-slate-500 font-medium px-2 flex items-center gap-1">
              <FastForward className="w-3.5 h-3.5 text-blue-600" />
              Speed:
            </span>
            {SPEED_OPTIONS.map((spd) => (
              <button
                key={spd}
                type="button"
                onClick={() => setPlaybackSpeed(spd)}
                className={`px-2.5 py-1 rounded-lg text-xs font-mono font-semibold transition-all ${
                  playbackSpeed === spd
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {spd}x
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleTakeSnapshot}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-700 text-xs font-semibold transition-colors"
            title="Simpan Snapshot Gambar (PNG) dari frame saat ini"
          >
            <CameraIcon className="w-4 h-4 text-blue-600" />
            Snapshot
          </button>

          <button
            type="button"
            disabled={!activeSegment || videoFileMissing}
            onClick={handleDownloadMP4}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white text-xs font-semibold shadow-sm shadow-blue-600/20 transition-all"
            title="Unduh klip MP4 pada posisi waktu saat ini"
          >
            <Download className="w-4 h-4" />
            Download Klip MP4
          </button>
        </div>
      </div>

      {/* Main Viewport + Motion Events Jump List */}
      <div className="grid grid-cols-1 lg:grid-cols-4 gap-5">
        {/* Dual-Buffer Seamless Continuous Video Player */}
        <div
          ref={playerContainerRef}
          className="lg:col-span-3 bg-white border border-slate-200/90 rounded-2xl overflow-hidden flex flex-col shadow-xs"
        >
          <div
            onClick={handleTogglePlayPause}
            className="relative aspect-video bg-slate-950 flex items-center justify-center cursor-pointer group overflow-hidden"
          >
            {activeSegment && !videoFileMissing ? (
              <>
                {([0, 1] as const).map((slot) => {
                  const seg = slotSegments[slot];
                  const isActive = slot === activeSlot;
                  return (
                    <video
                      key={slot}
                      ref={(el) => {
                        videoRefs.current[slot] = el;
                      }}
                      src={getVideoSrc(seg)}
                      preload="auto"
                      playsInline
                      muted={muted}
                      onLoadedMetadata={() => handleLoadedMetadata(slot)}
                      onPlay={() => {
                        if (slot === activeSlotRef.current) setIsPlaying(true);
                      }}
                      onPause={() => {
                        if (slot === activeSlotRef.current) setIsPlaying(false);
                      }}
                      onEnded={() => handleSegmentEnded(slot)}
                      onError={() => {
                        if (slot === activeSlotRef.current) {
                          setVideoFileMissing(true);
                        }
                      }}
                      onTimeUpdate={() => {
                        if (slot !== activeSlotRef.current) return;
                        const videoEl = videoRefs.current[slot];
                        const curSeg = slotSegmentsRef.current[slot];
                        if (!videoEl || !curSeg) return;
                        const dayStartMs = new Date(`${selectedDate}T00:00:00`).getTime();
                        const segStartSec =
                          (new Date(curSeg.start_time).getTime() - dayStartMs) / 1000;
                        setCurrentSecOfDay(Math.floor(segStartSec + videoEl.currentTime));
                      }}
                      className={`absolute inset-0 w-full h-full object-contain transition-opacity duration-150 ${
                        isActive ? 'opacity-100 z-10' : 'opacity-0 z-0 pointer-events-none'
                      }`}
                    />
                  );
                })}

                {/* Live Continuous OSD Clock Overlay */}
                <div className="absolute top-3 left-3 z-20 px-3 py-1.5 rounded-lg bg-slate-950/75 backdrop-blur-xs border border-white/10 text-white font-mono text-xs font-semibold flex items-center gap-2 pointer-events-none">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      isPlaying ? 'bg-blue-400 animate-pulse' : 'bg-slate-400'
                    }`}
                  />
                  <span>
                    {selectedDate} {formatHMS(currentSecOfDay)}
                  </span>
                  <span className="text-blue-300">{playbackSpeed}x</span>
                </div>

                {/* Seamless Auto-Next Indicator */}
                {transitionNotice && (
                  <div className="absolute top-3 right-3 z-20 px-2.5 py-1 rounded-lg bg-blue-600/90 text-white text-[11px] font-medium pointer-events-none shadow">
                    {transitionNotice}
                  </div>
                )}

                {/* Center Play Icon when paused */}
                {!isPlaying && (
                  <div className="absolute inset-0 z-20 flex items-center justify-center bg-slate-950/25 pointer-events-none">
                    <div className="w-16 h-16 rounded-full bg-blue-600/90 text-white flex items-center justify-center shadow-xl">
                      <Play className="w-7 h-7 ml-1" />
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="relative w-full h-full flex items-center justify-center">
                <canvas
                  ref={canvasRef}
                  width={960}
                  height={540}
                  className="w-full h-full object-cover"
                />
                {segments.length === 0 && !loading && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="absolute inset-0 bg-white/95 backdrop-blur-xs flex flex-col items-center justify-center p-6 text-center cursor-default"
                  >
                    <div className="w-12 h-12 rounded-2xl bg-blue-50 flex items-center justify-center mb-3">
                      <Film className="w-6 h-6 text-blue-600" />
                    </div>
                    <p className="text-sm font-bold text-slate-900">
                      Belum Ada Rekaman pada Tanggal {selectedDate}
                    </p>
                    <p className="text-xs text-slate-500 max-w-md mt-1 mb-4">
                      Worker perekaman 24/7 otomatis menyimpan segmen MP4 setiap 1 menit saat kamera
                      RTSP terhubung dan langsung muncul di sini.
                    </p>
                    {isAdmin && selectedCamId > 0 && (
                      <button
                        type="button"
                        onClick={handleSeedDemo}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-50 border border-blue-200 text-blue-600 hover:bg-blue-100/70 text-xs font-semibold transition-colors"
                      >
                        <Sparkles className="w-4 h-4" />
                        Generate Simulasi Data Timeline & Marker Gerakan (Demo)
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Unified Continuous Player Control Bar */}
          <div className="px-5 py-3 bg-white border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!activeSegment}
                onClick={handleTogglePlayPause}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white font-semibold shadow-xs transition-colors"
              >
                {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                {isPlaying ? 'Pause' : 'Play'}
              </button>

              <button
                type="button"
                disabled={!activeSegment}
                onClick={() => handleSkipSeconds(-10)}
                title="Mundur 10 detik"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200/80 disabled:opacity-40 text-slate-700 font-semibold transition-colors"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                -10s
              </button>

              <button
                type="button"
                disabled={!activeSegment}
                onClick={() => handleSkipSeconds(10)}
                title="Maju 10 detik"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200/80 disabled:opacity-40 text-slate-700 font-semibold transition-colors"
              >
                +10s
                <RotateCw className="w-3.5 h-3.5" />
              </button>

              <button
                type="button"
                disabled={!activeSegment}
                onClick={() => setMuted((m) => !m)}
                title={muted ? 'Unmute Audio' : 'Mute Audio'}
                className={`p-1.5 rounded-xl border transition-colors ${
                  !muted
                    ? 'bg-blue-50 border-blue-200 text-blue-600'
                    : 'bg-slate-100 border-transparent text-slate-500 hover:text-slate-900'
                }`}
              >
                {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>

              <button
                type="button"
                disabled={!activeSegment}
                onClick={handleFullscreen}
                title="Layar Penuh (Fullscreen)"
                className="p-1.5 rounded-xl bg-slate-100 hover:bg-slate-200/80 disabled:opacity-40 text-slate-600 hover:text-slate-900 transition-colors"
              >
                <Maximize2 className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-blue-50 text-blue-600 border border-blue-200/70 font-semibold text-[11px]">
                <Repeat className="w-3 h-3" />
                Pemutaran Berlanjut Aktif
              </span>

              {activeSegment && (
                <div className="text-slate-500 font-mono text-[11px]">
                  Segmen {activeSegIndex + 1}/{segments.length} ({formatBytes(activeSegment.size_bytes)})
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Motion Markers & Quick Jump Sidebar */}
        <div className="bg-white border border-slate-200/90 rounded-2xl p-4 flex flex-col max-h-[520px] shadow-xs">
          <div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-amber-500" />
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800">
                Marker Gerakan ({motionEvents.length})
              </h3>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto space-y-2 pr-1">
            {motionEvents.length === 0 ? (
              <p className="text-xs text-slate-400 py-8 text-center">
                Tidak ada marker gerakan tercatat pada tanggal ini.
              </p>
            ) : (
              motionEvents.map((ev) => {
                const timeStr = new Date(ev.start_time).toLocaleTimeString('id-ID');
                return (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => handleJumpToMotion(ev)}
                    className="w-full text-left p-3 rounded-xl bg-slate-50 hover:bg-blue-50/60 border border-slate-200/80 hover:border-blue-300 transition-all flex items-center justify-between"
                  >
                    <div>
                      <div className="text-xs font-mono font-bold text-slate-900">{timeStr}</div>
                      <div className="text-[11px] text-slate-500">
                        Gerakan Terdeteksi (Sub-Stream)
                      </div>
                    </div>
                    <span className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded-md bg-blue-50 text-blue-600 border border-blue-200">
                      Loncat →
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Continuous Zoomable 24-Hour Interactive Timeline Scrubber */}
      <Timeline24h
        date={selectedDate}
        segments={segments}
        motionEvents={motionEvents}
        currentSecondsOfDay={currentSecOfDay}
        onScrub={(sec) => seekToSecondOfDay(sec)}
      />
    </div>
  );
};
