import React, { useRef, useState } from 'react';
import { ZoomIn, ZoomOut } from 'lucide-react';
import { MotionEvent, RecordingSegment } from '@/api';

interface Timeline24hProps {
  date: string;
  segments: RecordingSegment[];
  motionEvents: MotionEvent[];
  currentSecondsOfDay: number;
  onScrub: (secondsOfDay: number) => void;
  variant?: 'light' | 'fullscreen';
}

const SECONDS_IN_DAY = 86400;
type ZoomWindowHours = 24 | 6 | 1;

export const Timeline24h: React.FC<Timeline24hProps> = ({
  date,
  segments,
  motionEvents,
  currentSecondsOfDay,
  onScrub,
  variant = 'light',
}) => {
  const barRef = useRef<HTMLDivElement | null>(null);
  const [zoomHours, setZoomHours] = useState<ZoomWindowHours>(24);
  const [hoverSec, setHoverSec] = useState<number | null>(null);
  const [hoverXRatio, setHoverXRatio] = useState<number>(0);

  const isFs = variant === 'fullscreen';
  const dayStartMs = new Date(`${date}T00:00:00`).getTime();

  const windowDurationSec = zoomHours * 3600;
  let windowStartSec = 0;
  if (zoomHours < 24) {
    windowStartSec = Math.max(
      0,
      Math.min(SECONDS_IN_DAY - windowDurationSec, currentSecondsOfDay - windowDurationSec / 2)
    );
  }
  const windowEndSec = windowStartSec + windowDurationSec;

  const timeToSecOfDay = (isoString: string): number => {
    const ms = new Date(isoString).getTime();
    const diffSec = (ms - dayStartMs) / 1000;
    return Math.max(0, Math.min(SECONDS_IN_DAY, diffSec));
  };

  const formatSecondsToHMS = (sec: number): string => {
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

  const formatSecondsToHM = (sec: number): string => {
    const s = Math.max(0, Math.min(86400, Math.round(sec)));
    const hrs = Math.floor(s / 3600)
      .toString()
      .padStart(2, '0');
    const mins = Math.floor((s % 3600) / 60)
      .toString()
      .padStart(2, '0');
    return `${hrs}:${mins}`;
  };

  const getSecFromClientX = (clientX: number): { sec: number; ratio: number } => {
    if (!barRef.current) return { sec: currentSecondsOfDay, ratio: 0 };
    const rect = barRef.current.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const sec = Math.floor(windowStartSec + ratio * windowDurationSec);
    return { sec: Math.max(0, Math.min(86399, sec)), ratio };
  };

  const handlePointerScrub = (clientX: number) => {
    const { sec } = getSecFromClientX(clientX);
    onScrub(sec);
  };

  const secToPercent = (sec: number): number => {
    return ((sec - windowStartSec) / windowDurationSec) * 100;
  };

  const playheadPercent = secToPercent(currentSecondsOfDay);

  const tickCount = 12;
  const tickStepSec = windowDurationSec / tickCount;
  const ticks = Array.from({ length: tickCount + 1 }, (_, i) => windowStartSec + i * tickStepSec);

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className={
        isFs
          ? 'select-none'
          : 'bg-card border border-border/90 rounded-2xl p-3.5 sm:p-5 shadow-xs select-none'
      }
    >
      {/* Legend, Zoom Controls & Current Scrubber Time */}
      <div className={`flex flex-wrap items-center justify-between gap-2 ${isFs ? 'mb-2.5' : 'mb-3.5'}`}>
        <div className="flex flex-wrap items-center gap-4 text-[11px]">
          <span className="inline-flex items-center gap-1.5 font-medium text-slate-600">
            <span className="w-2.5 h-2 rounded-full bg-blue-600 inline-block shadow-xs shadow-blue-600/30" />
            Rekaman 24/7
          </span>
          <span className="inline-flex items-center gap-1.5 font-semibold text-amber-600">
            <span className="w-2.5 h-2 rounded-full bg-amber-400 inline-block" />
            Gerakan ({motionEvents.length})
          </span>
        </div>

        <div className="flex items-center gap-2">
          {/* Zoom Controls */}
          <div className="inline-flex items-center rounded-full p-0.5 text-[11px] bg-slate-100 border border-slate-200/90">
            <span className="px-2 flex items-center gap-1 font-medium text-slate-500">
              {zoomHours === 24 ? (
                <ZoomOut className="w-3 h-3" />
              ) : (
                <ZoomIn className="w-3 h-3 text-blue-600" />
              )}
            </span>
            {([24, 6, 1] as ZoomWindowHours[]).map((hrs) => (
              <button
                key={hrs}
                type="button"
                onClick={() => setZoomHours(hrs)}
                className={`px-2.5 py-0.5 rounded-full font-semibold transition-all ${
                  zoomHours === hrs
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {hrs}j
              </button>
            ))}
          </div>

          {!isFs && (
            <div className="font-mono text-xs font-bold text-primary bg-accent border border-blue-200/80 px-3 py-1 rounded-full">
              {date} • {formatSecondsToHMS(currentSecondsOfDay)}
            </div>
          )}
        </div>
      </div>

      {/* Interactive Continuous Timeline Bar */}
      <div className="relative pt-1">
        {/* Hover Time Preview Bubble */}
        {hoverSec !== null && (
          <div
            style={{ left: `${hoverXRatio * 100}%` }}
            className="absolute -top-7 -translate-x-1/2 px-2.5 py-0.5 rounded-full bg-blue-600 text-white font-mono text-[10px] font-semibold pointer-events-none z-30 shadow-lg shadow-blue-600/30"
          >
            {formatSecondsToHMS(hoverSec)}
          </div>
        )}

        <div
          ref={barRef}
          onClick={(e) => handlePointerScrub(e.clientX)}
          onMouseMove={(e) => {
            const { sec, ratio } = getSecFromClientX(e.clientX);
            setHoverSec(sec);
            setHoverXRatio(ratio);
            if (e.buttons === 1) onScrub(sec);
          }}
          onMouseLeave={() => setHoverSec(null)}
          onTouchStart={(e) => {
            if (e.touches.length === 1) {
              const { sec, ratio } = getSecFromClientX(e.touches[0].clientX);
              setHoverSec(sec);
              setHoverXRatio(ratio);
              onScrub(sec);
            }
          }}
          onTouchMove={(e) => {
            if (e.touches.length === 1) {
              const { sec, ratio } = getSecFromClientX(e.touches[0].clientX);
              setHoverSec(sec);
              setHoverXRatio(ratio);
              onScrub(sec);
            }
          }}
          onTouchEnd={() => setHoverSec(null)}
          className={`relative rounded-xl cursor-ew-resize touch-none border bg-slate-100/95 border-slate-200 hover:border-blue-300 transition-colors ${
            isFs ? 'h-9' : 'h-11 sm:h-12'
          }`}
        >
          {/* Clipped Inner Track for Recording Segments, Motion Markers & Ticks */}
          <div className="absolute inset-0 rounded-[11px] overflow-hidden">
            {/* Continuous 24/7 Recording Segments Layer */}
            {segments.map((seg) => {
              const startSec = timeToSecOfDay(seg.start_time);
              const endSec = Math.max(startSec + 10, timeToSecOfDay(seg.end_time));
              if (endSec < windowStartSec || startSec > windowEndSec) return null;

              const clampedStart = Math.max(windowStartSec, startSec);
              const clampedEnd = Math.min(windowEndSec, endSec);
              const leftPct = secToPercent(clampedStart);
              const widthPct = Math.max(0.2, ((clampedEnd - clampedStart) / windowDurationSec) * 100);

              return (
                <div
                  key={seg.id}
                  style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                  className={`absolute transition-colors bg-blue-500/80 hover:bg-blue-600/90 ${
                    isFs ? 'top-2 bottom-2.5' : 'top-1.5 bottom-3'
                  }`}
                  title={`Rekaman: ${formatSecondsToHMS(startSec)} - ${formatSecondsToHMS(endSec)}`}
                />
              );
            })}

            {/* Motion Detection Markers Layer */}
            {motionEvents.map((ev) => {
              const startSec = timeToSecOfDay(ev.start_time);
              const endSec = Math.max(startSec + 20, timeToSecOfDay(ev.end_time));
              if (endSec < windowStartSec || startSec > windowEndSec) return null;

              const clampedStart = Math.max(windowStartSec, startSec);
              const clampedEnd = Math.min(windowEndSec, endSec);
              const leftPct = secToPercent(clampedStart);
              const widthPct = Math.max(0.3, ((clampedEnd - clampedStart) / windowDurationSec) * 100);
              return (
                <div
                  key={ev.id}
                  style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                  className="absolute top-1 bottom-2.5 bg-amber-400 rounded-xs shadow-xs z-10"
                  title={`Deteksi Gerakan pada ${formatSecondsToHMS(startSec)}`}
                />
              );
            })}

            {/* Subtle Tick Marks */}
            {ticks.map((tickSec, idx) => {
              const leftPct = (idx / tickCount) * 100;
              return (
                <div
                  key={idx}
                  style={{ left: `${leftPct}%` }}
                  className="absolute bottom-0 h-2 border-l border-slate-300 pointer-events-none"
                />
              );
            })}
          </div>

          {/* Unclipped Playhead Cursor */}
          {playheadPercent >= 0 && playheadPercent <= 100 && (
            <div
              style={{ left: `${playheadPercent}%` }}
              className="absolute inset-y-0 w-[2px] z-20 pointer-events-none bg-blue-600"
            >
              <div className="w-3.5 h-3.5 -ml-[6px] -top-1.5 relative rounded-full shadow-md ring-2 bg-blue-600 ring-white shadow-blue-600/30" />
            </div>
          )}
        </div>
      </div>

      {/* Time Labels below bar (show every 2nd label on narrow mobile screens to avoid overlap) */}
      <div className="relative h-4 mt-1.5 text-[10px] font-mono flex justify-between px-0.5 text-slate-500">
        {ticks.map((tickSec, idx) => (
          <span key={idx} className={idx % 2 === 1 ? 'hidden sm:inline' : 'inline'}>
            {formatSecondsToHM(tickSec)}
          </span>
        ))}
      </div>
    </div>
  );
};
