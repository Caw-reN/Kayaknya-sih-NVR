import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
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
  Minimize2,
  Repeat,
  ZoomIn,
  ZoomOut,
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
import { Timeline24h } from '@/components/Timeline24h';
import { Dropdown } from '@/components/Dropdown';
import { DatePicker } from '@/components/DatePicker';
import { DownloadDialog } from '@/components/DownloadDialog';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useVideoZoom } from '@/hooks/useVideoZoom';

interface PlaybackPageProps {
  cameras: Camera[];
  isAdmin: boolean;
}

interface PendingSeek {
  segId: number;
  offsetSec: number;
  shouldPlay: boolean;
}

const SPEED_OPTIONS = [0.5, 1, 2, 4, 8, 16];

export const PlaybackPage: React.FC<PlaybackPageProps> = ({ cameras, isAdmin }) => {
  const todayStr = new Date().toISOString().slice(0, 10);
  const [selectedCamId, setSelectedCamId] = useState<number>(cameras[0]?.id || 0);
  const [selectedDate, setSelectedDate] = useState<string>(todayStr);
  const [segments, setSegments] = useState<RecordingSegment[]>([]);
  const [motionEvents, setMotionEvents] = useState<MotionEvent[]>([]);

  // Sort motion markers so the latest event is always at the top
  const sortedMotionEvents = useMemo(
    () =>
      [...motionEvents].sort((a, b) => {
        const diff = new Date(b.start_time).getTime() - new Date(a.start_time).getTime();
        return diff !== 0 ? diff : b.id - a.id;
      }),
    [motionEvents]
  );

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
  const [seekToast, setSeekToast] = useState<string>('');
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [fsControlsVisible, setFsControlsVisible] = useState<boolean>(true);
  const [showDownloadDialog, setShowDownloadDialog] = useState<boolean>(false);

  const playerContainerRef = useRef<HTMLDivElement | null>(null);
  const videoRefs = useRef<[HTMLVideoElement | null, HTMLVideoElement | null]>([null, null]);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const zoomCtrl = useVideoZoom({
    minZoom: 1,
    maxZoom: 8,
    allowPlainWheel: true,
  });
  const fsHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seekToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isHoveringFsDockRef = useRef<boolean>(false);

  // Synced refs to avoid stale closures inside media & keyboard event handlers
  const segmentsRef = useRef<RecordingSegment[]>([]);
  const slotSegmentsRef = useRef<[RecordingSegment | null, RecordingSegment | null]>([null, null]);
  const activeSlotRef = useRef<0 | 1>(0);
  const isPlayingRef = useRef<boolean>(false);
  const playbackSpeedRef = useRef<number>(1);
  const mutedRef = useRef<boolean>(false);
  const currentSecOfDayRef = useRef<number>(8 * 3600);
  const pendingSeekRef = useRef<[PendingSeek | null, PendingSeek | null]>([null, null]);

  segmentsRef.current = segments;
  slotSegmentsRef.current = slotSegments;
  activeSlotRef.current = activeSlot;
  isPlayingRef.current = isPlaying;
  playbackSpeedRef.current = playbackSpeed;
  mutedRef.current = muted;
  currentSecOfDayRef.current = currentSecOfDay;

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
    zoomCtrl.resetZoom();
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
    const nextSec = currentSecOfDayRef.current + deltaSec;
    seekToSecondOfDay(nextSec, isPlayingRef.current);

    if (seekToastTimerRef.current) clearTimeout(seekToastTimerRef.current);
    setSeekToast(deltaSec < 0 ? `« ${deltaSec} detik` : `+${deltaSec} detik »`);
    seekToastTimerRef.current = setTimeout(() => setSeekToast(''), 900);
  };

  // Sync fullscreen state with browser fullscreenchange event
  useEffect(() => {
    const onFsChange = () => {
      const active = document.fullscreenElement === playerContainerRef.current;
      setIsFullscreen(active);
      setFsControlsVisible(true);
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Show Full Screen HUD controls on mouse move and auto-hide after 3s of inactivity
  const bumpFullscreenControls = () => {
    if (!isFullscreen) return;
    setFsControlsVisible(true);
    if (fsHideTimerRef.current) clearTimeout(fsHideTimerRef.current);
    fsHideTimerRef.current = setTimeout(() => {
      if (!isHoveringFsDockRef.current) {
        setFsControlsVisible(false);
      }
    }, 3000);
  };

  // Keyboard shortcuts: ArrowLeft (-10s / Shift -30s), ArrowRight (+10s / Shift +30s), Space (Play/Pause)
  const keyActionsRef = useRef({
    skip: handleSkipSeconds,
    togglePlay: handleTogglePlayPause,
    bumpFs: bumpFullscreenControls,
  });
  keyActionsRef.current = {
    skip: handleSkipSeconds,
    togglePlay: handleTogglePlayPause,
    bumpFs: bumpFullscreenControls,
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (segmentsRef.current.length === 0) return;

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        keyActionsRef.current.skip(e.shiftKey ? -30 : -10);
        keyActionsRef.current.bumpFs();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        keyActionsRef.current.skip(e.shiftKey ? 30 : 10);
        keyActionsRef.current.bumpFs();
      } else if (e.key === ' ') {
        e.preventDefault();
        keyActionsRef.current.togglePlay();
        keyActionsRef.current.bumpFs();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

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
    if (segments.length === 0) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
    setShowDownloadDialog(true);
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
      <Card className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 p-3.5 sm:px-5 sm:py-3.5">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-accent flex items-center justify-center shrink-0">
              <Film className="w-4 h-4 text-primary" />
            </div>
            <h2 className="text-sm sm:text-base font-bold text-foreground">
              Playback &amp; Timeline 24 Jam
            </h2>
          </div>

          <div className="grid grid-cols-2 sm:flex items-center gap-2">
            <Dropdown
              value={String(selectedCamId)}
              onChange={(val) => setSelectedCamId(Number(val))}
              placeholder="Belum ada kamera"
              icon={<CameraIcon className="w-3.5 h-3.5" />}
              className="w-full sm:w-[200px]"
              disabled={cameras.length === 0}
              options={cameras.map((cam) => ({
                value: String(cam.id),
                label: cam.name,
                sublabel: `${cam.ip_address || 'RTSP'} • ${cam.status.toUpperCase()}`,
              }))}
            />

            <DatePicker
              value={selectedDate}
              onChange={setSelectedDate}
              className="w-full sm:w-auto"
            />
          </div>
        </div>

        {/* Speed Controller (1x, 2x, 4x, 8x, 16x) + Export Actions */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
          <div className="inline-flex items-center justify-between sm:justify-start bg-secondary border border-border/80 rounded-xl p-1 gap-0.5 overflow-x-auto">
            <span className="text-[11px] text-muted-foreground font-medium px-2 flex items-center gap-1 shrink-0">
              <FastForward className="w-3.5 h-3.5 text-primary" />
              <span className="hidden sm:inline">Speed:</span>
            </span>
            <div className="flex items-center gap-0.5">
              {SPEED_OPTIONS.map((spd) => (
                <Button
                  key={spd}
                  type="button"
                  variant={playbackSpeed === spd ? 'default' : 'ghost'}
                  size="sm"
                  onClick={() => setPlaybackSpeed(spd)}
                  className="h-7 px-2 sm:px-2.5 rounded-lg font-mono"
                >
                  {spd}x
                </Button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              onClick={handleTakeSnapshot}
              className="w-full sm:w-auto"
              title="Simpan Snapshot Gambar (PNG) dari frame saat ini"
            >
              <CameraIcon className="w-4 h-4 text-primary" />
              Snapshot
            </Button>

            <Button
              type="button"
              disabled={segments.length === 0}
              onClick={handleDownloadMP4}
              className="w-full sm:w-auto"
              title="Pilih rentang waktu (per bagian) atau download rekaman full hari ini"
            >
              <Download className="w-4 h-4" />
              Download MP4
            </Button>
          </div>
        </div>
      </Card>

      {/* Main Viewport + Timeline + Motion Events (Mobile: Video -> Timeline -> Marker; Desktop: Video+Marker -> Timeline) */}
      <div className="grid grid-cols-1 lg:grid-cols-4 gap-4 lg:gap-5">
        {/* Dual-Buffer Seamless Continuous Video Player */}
        <div
          ref={playerContainerRef}
          onMouseMove={bumpFullscreenControls}
          onTouchStart={bumpFullscreenControls}
          className={
            isFullscreen
              ? 'relative w-screen h-screen bg-black flex flex-col justify-center overflow-hidden select-none'
              : 'order-1 lg:order-1 lg:col-span-3 bg-white border border-slate-200/90 rounded-2xl overflow-hidden flex flex-col shadow-xs'
          }
        >
          <div
            ref={zoomCtrl.containerRef}
            {...zoomCtrl.handlers}
            onClick={() => {
              if (zoomCtrl.consumeDidDrag()) return;
              handleTogglePlayPause();
            }}
            onDoubleClick={() => {
              if (zoomCtrl.isZoomed) {
                zoomCtrl.resetZoom();
                return;
              }
              handleFullscreen();
            }}
            className={`relative bg-black flex items-center justify-center group overflow-hidden ${
              isFullscreen ? 'w-full h-full flex-1' : 'aspect-video bg-slate-950'
            } ${
              zoomCtrl.isZoomed
                ? zoomCtrl.isDragging
                  ? 'cursor-grabbing touch-none'
                  : 'cursor-grab touch-none'
                : 'cursor-pointer'
            }`}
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
                      style={zoomCtrl.transformStyle}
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
                      className={`absolute inset-0 w-full h-full object-contain pointer-events-none ${
                        isActive ? 'opacity-100 z-10' : 'opacity-0 z-0'
                      }`}
                    />
                  );
                })}

                {/* Zoom Level Pill + 1-Click Reset when zoomed in */}
                {zoomCtrl.isZoomed && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                    className={`absolute left-3 z-20 inline-flex items-center gap-2 px-2.5 py-1 rounded-full bg-white border border-slate-200 shadow-md text-[11px] font-semibold text-slate-800 ${
                      isFullscreen ? 'top-20 sm:top-20' : 'bottom-3'
                    }`}
                  >
                    <span className="font-mono text-primary font-bold">
                      {zoomCtrl.zoom.toFixed(1)}x
                    </span>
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

                {/* Normal Mode OSD Clock Overlay */}
                {!isFullscreen && (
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
                )}

                {/* Keyboard / Button Seek Feedback Toast (-10s / +10s) */}
                {seekToast && (
                  <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-30 px-4 py-2 rounded-2xl bg-white border border-slate-200 text-slate-900 font-mono text-sm font-bold shadow-2xl pointer-events-none">
                    {seekToast}
                  </div>
                )}

                {/* Seamless Auto-Next Indicator */}
                {transitionNotice && !isFullscreen && (
                  <div className="absolute top-3 right-3 z-20 px-2.5 py-1 rounded-lg bg-blue-600/90 text-white text-[11px] font-medium pointer-events-none shadow">
                    {transitionNotice}
                  </div>
                )}

                {/* Center Play Icon when paused */}
                {!isPlaying && !seekToast && (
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

            {/* FULL SCREEN TOP FLOATING WHITE GLASS PILL */}
            {isFullscreen && (
              <div
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                className={`absolute top-3 sm:top-5 inset-x-0 z-30 flex justify-center px-3 sm:px-6 pointer-events-none transition-all duration-300 ${
                  fsControlsVisible ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-2'
                }`}
              >
                <div
                  onMouseEnter={() => {
                    isHoveringFsDockRef.current = true;
                    setFsControlsVisible(true);
                  }}
                  onMouseLeave={() => {
                    isHoveringFsDockRef.current = false;
                  }}
                  className="pointer-events-auto w-full max-w-5xl rounded-2xl bg-white border border-slate-200 px-3.5 sm:px-5 py-2 sm:py-2.5 shadow-2xl flex flex-wrap items-center justify-between gap-2"
                >
                  {/* Left: Camera Identity & Live Clock */}
                  <div className="flex items-center gap-3">
                    <span
                      className={`w-2.5 h-2.5 rounded-full ${
                        isPlaying ? 'bg-blue-600 animate-pulse' : 'bg-slate-400'
                      }`}
                    />
                    <span className="text-sm font-bold text-slate-900 tracking-tight">
                      {cameras.find((c) => c.id === selectedCamId)?.name ||
                        `Kamera #${selectedCamId}`}
                    </span>
                    <span className="h-4 w-px bg-slate-200" />
                    <span className="font-mono text-xs text-slate-500 tracking-wide">
                      {selectedDate}{' '}
                      <span className="text-slate-900 font-bold">{formatHMS(currentSecOfDay)}</span>
                    </span>
                    {playbackSpeed !== 1 && (
                      <Badge variant="default" className="font-mono text-[10px]">
                        {playbackSpeed}x
                      </Badge>
                    )}
                  </div>

                  {/* Right: Clean White & Blue Actions */}
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={handleTakeSnapshot}
                    >
                      <CameraIcon className="w-3.5 h-3.5 text-primary" />
                      Snapshot
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={!activeSegment || videoFileMissing}
                      onClick={handleDownloadMP4}
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download MP4
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleFullscreen}
                      title="Keluar Full Screen (Esc)"
                      className="hover:bg-red-50 hover:text-red-600 hover:border-red-200"
                    >
                      <Minimize2 className="w-3.5 h-3.5" />
                      Keluar
                    </Button>
                  </div>
                </div>
              </div>
            )}

            {/* FULL SCREEN BOTTOM FLOATING WHITE GLASS DECK + EMBEDDED 24H TIMELINE */}
            {isFullscreen && (
              <div
                onClick={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                className={`absolute bottom-3 sm:bottom-5 inset-x-0 z-30 flex justify-center px-3 sm:px-6 pointer-events-none transition-all duration-300 ${
                  fsControlsVisible ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-3'
                }`}
              >
                <div
                  onMouseEnter={() => {
                    isHoveringFsDockRef.current = true;
                    setFsControlsVisible(true);
                  }}
                  onMouseLeave={() => {
                    isHoveringFsDockRef.current = false;
                  }}
                  className="pointer-events-auto w-full max-w-5xl rounded-2xl bg-white border border-slate-200 px-3.5 sm:px-5 pt-3 sm:pt-4 pb-3 shadow-2xl space-y-2.5 sm:space-y-3"
                >
                  {/* Interactive Zoomable 24-Hour Timeline */}
                  <Timeline24h
                    date={selectedDate}
                    segments={segments}
                    motionEvents={motionEvents}
                    currentSecondsOfDay={currentSecOfDay}
                    onScrub={(sec) => seekToSecondOfDay(sec)}
                    variant="fullscreen"
                  />

                  {/* Balanced 3-Column Transport & Speed Controls */}
                  <div className="pt-2.5 border-t border-slate-200/80 grid grid-cols-1 sm:grid-cols-3 items-center gap-3 text-xs">
                    {/* Left: Audio, Zoom & Segment Progress */}
                    <div className="flex items-center gap-2 justify-center sm:justify-start">
                      <button
                        type="button"
                        disabled={!activeSegment}
                        onClick={() => setMuted((m) => !m)}
                        title={muted ? 'Unmute Audio' : 'Mute Audio'}
                        className={`w-8 h-8 rounded-full flex items-center justify-center border transition-all ${
                          !muted
                            ? 'bg-blue-50 border-blue-200 text-blue-600'
                            : 'bg-slate-100 border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-200/80'
                        }`}
                      >
                        {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                      </button>

                      {/* Zoom Pill inside Full Screen Playback */}
                      <div className="inline-flex items-center rounded-full bg-slate-100 border border-slate-200 p-0.5">
                        <button
                          type="button"
                          disabled={zoomCtrl.zoom <= 1}
                          onClick={() => zoomCtrl.zoomOut()}
                          title="Zoom Out (-)"
                          className="w-6 h-6 rounded-full flex items-center justify-center text-slate-600 hover:text-blue-600 disabled:opacity-40"
                        >
                          <ZoomOut className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => zoomCtrl.resetZoom()}
                          title="Reset Zoom ke 1x"
                          className="px-1.5 text-[10px] font-mono font-bold text-slate-800 hover:text-blue-600"
                        >
                          {zoomCtrl.zoom.toFixed(1)}x
                        </button>
                        <button
                          type="button"
                          disabled={zoomCtrl.zoom >= 8}
                          onClick={() => zoomCtrl.zoomIn()}
                          title="Zoom In (+)"
                          className="w-6 h-6 rounded-full flex items-center justify-center text-slate-600 hover:text-blue-600 disabled:opacity-40"
                        >
                          <ZoomIn className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      {activeSegment && (
                        <span className="hidden md:inline text-slate-500 font-mono text-[11px]">
                          Segmen <span className="text-slate-900 font-bold">{activeSegIndex + 1}</span>/{segments.length}
                        </span>
                      )}
                    </div>

                    {/* Center: Hero Transport Controls (-30s, -10s, Play/Pause, +10s, +30s) */}
                    <div className="flex items-center justify-center gap-2">
                      <button
                        type="button"
                        disabled={!activeSegment}
                        onClick={() => handleSkipSeconds(-30)}
                        title="Mundur 30 detik (Shift + ←)"
                        className="px-2.5 py-1.5 rounded-full bg-slate-100 hover:bg-blue-50 hover:text-blue-600 disabled:opacity-40 text-slate-600 font-mono text-[11px] font-semibold transition-all"
                      >
                        -30s
                      </button>

                      <button
                        type="button"
                        disabled={!activeSegment}
                        onClick={() => handleSkipSeconds(-10)}
                        title="Mundur 10 detik (←)"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-slate-100 hover:bg-blue-50 hover:text-blue-600 disabled:opacity-40 text-slate-800 font-mono text-[11px] font-semibold transition-all"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        10
                      </button>

                      <button
                        type="button"
                        disabled={!activeSegment}
                        onClick={handleTogglePlayPause}
                        title="Play / Pause (Spasi)"
                        className="w-10 h-10 rounded-full bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white flex items-center justify-center shadow-lg shadow-blue-600/30 hover:scale-105 active:scale-95 transition-all"
                      >
                        {isPlaying ? (
                          <Pause className="w-4 h-4" />
                        ) : (
                          <Play className="w-4 h-4 ml-0.5" />
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={!activeSegment}
                        onClick={() => handleSkipSeconds(10)}
                        title="Maju 10 detik (→)"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-slate-100 hover:bg-blue-50 hover:text-blue-600 disabled:opacity-40 text-slate-800 font-mono text-[11px] font-semibold transition-all"
                      >
                        10
                        <RotateCw className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        disabled={!activeSegment}
                        onClick={() => handleSkipSeconds(30)}
                        title="Maju 30 detik (Shift + →)"
                        className="px-2.5 py-1.5 rounded-full bg-slate-100 hover:bg-blue-50 hover:text-blue-600 disabled:opacity-40 text-slate-600 font-mono text-[11px] font-semibold transition-all"
                      >
                        +30s
                      </button>
                    </div>

                    {/* Right: Sleek White & Blue Pill Speed Selector */}
                    <div className="flex items-center justify-center sm:justify-end">
                      <div className="inline-flex items-center bg-slate-100 border border-slate-200/90 rounded-full p-0.5">
                        {SPEED_OPTIONS.map((spd) => (
                          <button
                            key={spd}
                            type="button"
                            onClick={() => setPlaybackSpeed(spd)}
                            className={`px-2.5 py-1 rounded-full text-[11px] font-mono font-semibold transition-all ${
                              playbackSpeed === spd
                                ? 'bg-blue-600 text-white shadow-xs'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            {spd}x
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Normal Mode Control Bar (hidden while in Full Screen) */}
          {!isFullscreen && (
            <div className="px-3.5 sm:px-5 py-2.5 sm:py-3 bg-card border-t border-border/70 flex flex-wrap items-center justify-between gap-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={!activeSegment}
                  onClick={handleTogglePlayPause}
                >
                  {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  {isPlaying ? 'Pause' : 'Play'}
                </Button>

                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={!activeSegment}
                  onClick={() => handleSkipSeconds(-10)}
                  title="Mundur 10 detik (Panah Kiri ←)"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  -10s
                </Button>

                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={!activeSegment}
                  onClick={() => handleSkipSeconds(10)}
                  title="Maju 10 detik (Panah Kanan →)"
                >
                  +10s
                  <RotateCw className="w-3.5 h-3.5" />
                </Button>

                <Button
                  type="button"
                  variant={!muted ? 'outline' : 'secondary'}
                  size="icon"
                  disabled={!activeSegment}
                  onClick={() => setMuted((m) => !m)}
                  title={muted ? 'Unmute Audio' : 'Mute Audio'}
                  className={!muted ? 'bg-accent border-blue-200 text-primary' : ''}
                >
                  {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                </Button>

                {/* Zoom Pill in Normal Playback Control Bar */}
                <div className="inline-flex items-center rounded-xl bg-secondary border border-border/70 p-0.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={!activeSegment || zoomCtrl.zoom <= 1}
                    onClick={() => zoomCtrl.zoomOut()}
                    title="Zoom Out (-)"
                    className="h-7 w-7 rounded-lg"
                  >
                    <ZoomOut className="w-3.5 h-3.5" />
                  </Button>
                  <button
                    type="button"
                    disabled={!activeSegment}
                    onClick={() => zoomCtrl.resetZoom()}
                    title="Klik untuk Reset Zoom ke 1x"
                    className="px-1.5 text-[11px] font-mono font-bold text-foreground hover:text-primary disabled:opacity-40"
                  >
                    {zoomCtrl.zoom.toFixed(1)}x
                  </button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={!activeSegment || zoomCtrl.zoom >= 8}
                    onClick={() => zoomCtrl.zoomIn()}
                    title="Zoom In (+)"
                    className="h-7 w-7 rounded-lg"
                  >
                    <ZoomIn className="w-3.5 h-3.5" />
                  </Button>
                </div>

                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={!activeSegment}
                  onClick={handleFullscreen}
                  title="Layar Penuh (Full Screen + Timeline)"
                  className="hover:bg-accent hover:text-primary"
                >
                  <Maximize2 className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Full Screen</span>
                </Button>
              </div>

              <div className="flex items-center gap-2.5">
                <Badge variant="default" className="hidden sm:inline-flex rounded-lg py-1">
                  <Repeat className="w-3 h-3" />
                  Pemutaran Berlanjut Aktif
                </Badge>

                {activeSegment && (
                  <div className="text-muted-foreground font-mono text-[11px]">
                    Segmen {activeSegIndex + 1}/{segments.length}
                    <span className="hidden sm:inline"> ({formatBytes(activeSegment.size_bytes)})</span>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Motion Markers & Quick Jump Sidebar (Bottom on Mobile, Right Sidebar on Desktop) */}
        <Card className="order-3 lg:order-2 lg:col-span-1 p-4 flex flex-col max-h-[260px] lg:max-h-[520px]">
          <div className="flex items-center justify-between pb-3 mb-3 border-b border-border/70">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-amber-500" />
              <h3 className="text-xs font-bold uppercase tracking-wider text-foreground">
                Marker Gerakan ({motionEvents.length})
              </h3>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto space-y-2 pr-1">
            {motionEvents.length === 0 ? (
              <p className="text-xs text-muted-foreground py-8 text-center">
                Tidak ada marker gerakan tercatat pada tanggal ini.
              </p>
            ) : (
              sortedMotionEvents.map((ev) => {
                const timeStr = new Date(ev.start_time).toLocaleTimeString('id-ID');
                return (
                  <button
                    key={ev.id}
                    type="button"
                    onClick={() => handleJumpToMotion(ev)}
                    className="w-full text-left p-3 rounded-xl bg-secondary/40 hover:bg-accent/60 border border-border hover:border-blue-300 transition-all flex items-center justify-between"
                  >
                    <div>
                      <div className="text-xs font-mono font-bold text-foreground">{timeStr}</div>
                      <div className="text-[11px] text-muted-foreground">
                        Gerakan Terdeteksi (Sub-Stream)
                      </div>
                    </div>
                    <Badge variant="default" className="rounded-md font-mono text-[10px]">
                      Loncat →
                    </Badge>
                  </button>
                );
              })
            )}
          </div>
        </Card>

        {/* Continuous Zoomable 24-Hour Timeline (Directly under Video on Mobile, Full-width bottom on Desktop) */}
        <div className="order-2 lg:order-3 lg:col-span-4">
          <Timeline24h
            date={selectedDate}
            segments={segments}
            motionEvents={motionEvents}
            currentSecondsOfDay={currentSecOfDay}
            onScrub={(sec) => seekToSecondOfDay(sec)}
          />
        </div>
      </div>

      {/* Download Range / Full MP4 Dialog */}
      <DownloadDialog
        open={showDownloadDialog}
        onOpenChange={setShowDownloadDialog}
        cameraId={selectedCamId}
        cameraName={
          cameras.find((c) => c.id === selectedCamId)?.name || `Kamera #${selectedCamId}`
        }
        date={selectedDate}
        segments={segments}
        activeSegment={activeSegment}
        currentSecOfDay={currentSecOfDay}
      />
    </div>
  );
};
