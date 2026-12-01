import React, { useRef, useState } from 'react';
import { ZoomIn, ZoomOut } from 'lucide-react';
import { MotionEvent, RecordingSegment } from '../api';

interface Timeline24hProps {
  date: string;
  segments: RecordingSegment[];
  motionEvents: MotionEvent[];
  currentSecondsOfDay: number;
  onScrub: (secondsOfDay: number) => void;
}

const SECONDS_IN_DAY = 86400;
type ZoomWindowHours = 24 | 6 | 1;

export const Timeline24h: React.FC<Timeline24hProps> = ({
  date,
  segments,
  motionEvents,
  currentSecondsOfDay,
  onScrub,
}) => {
  const barRef = useRef<HTMLDivElement | null>(null);
  const [zoomHours, setZoomHours] = useState<ZoomWindowHours>(24);
  const [hoverSec, setHoverSec] = useState<number | null>(null);
  const [hoverXRatio, setHoverXRatio] = useState<number>(0);

  const dayStartMs = new Date(`${date}T00:00:00`).getTime();

  // Compute visible window [windowStartSec, windowEndSec] based on zoom level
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

  // Build tick labels evenly distributed across visible window
  const tickCount = zoomHours === 24 ? 12 : zoomHours === 6 ? 12 : 12;
  const tickStepSec = windowDurationSec / tickCount;
  const ticks = Array.from({ length: tickCount + 1 }, (_, i) => windowStartSec + i * tickStepSec);

  return (
    <div className="bg-white border border-slate-200/90 rounded-2xl p-5 shadow-xs select-none">
      {/* Legend, Zoom Controls & Current Scrubber Time */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3.5">
        <div className="flex flex-wrap items-center gap-4 text-xs">
          <span className="inline-flex items-center gap-2 text-slate-600 font-medium">
            <span className="w-3.5 h-2.5 rounded-xs bg-blue-500/80 inline-block" />
            Rekaman 24/7 Berlanjut ({segments.length} segmen tersimpan)
          </span>
          <span className="inline-flex items-center gap-2 text-amber-600 font-semibold">
            <span className="w-3.5 h-2.5 rounded-xs bg-amber-400 inline-block" />
            Marker Gerakan ({motionEvents.length})
          </span>
        </div>

        <div className="flex items-center gap-2.5">
          {/* Zoom Controls */}
          <div className="inline-flex items-center bg-slate-100 border border-slate-200/80 rounded-xl p-0.5 text-[11px]">
            <span className="px-2 text-slate-500 flex items-center gap-1 font-medium">
              {zoomHours === 24 ? <ZoomOut className="w-3 h-3" /> : <ZoomIn className="w-3 h-3 text-blue-600" />}
              Skala:
            </span>
            {([24, 6, 1] as ZoomWindowHours[]).map((hrs) => (
              <button
                key={hrs}
                type="button"
                onClick={() => setZoomHours(hrs)}
                className={`px-2 py-1 rounded-lg font-semibold transition-all ${
                  zoomHours === hrs
                    ? 'bg-blue-600 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {hrs}j
              </button>
            ))}
          </div>

          <div className="font-mono text-xs font-bold text-blue-600 bg-blue-50 border border-blue-200/80 px-3 py-1 rounded-lg">
            {date} • {formatSecondsToHMS(currentSecondsOfDay)}
          </div>
        </div>
      </div>

      {/* Interactive Continuous Timeline Bar */}
      <div className="relative pt-1">
        {/* Hover Time Preview Tooltip */}
        {hoverSec !== null && (
          <div
            style={{ left: `${hoverXRatio * 100}%` }}
            className="absolute -top-6 -translate-x-1/2 px-2 py-0.5 rounded-md bg-slate-900 text-white font-mono text-[10px] font-semibold pointer-events-none z-30 shadow"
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
          className="relative h-12 bg-slate-100 border border-slate-200 rounded-xl overflow-hidden cursor-ew-resize"
        >
          {/* Continuous 24/7 Recording Segments Layer (Merged visually as seamless blue bar) */}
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
                className="absolute top-1.5 bottom-3.5 bg-blue-500/75 hover:bg-blue-600/85 transition-colors"
                title={`Rekaman: ${formatSecondsToHMS(startSec)} - ${formatSecondsToHMS(endSec)}`}
              />
            );
          })}

          {/* Motion Detection Markers Layer (Amber highlights) */}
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
                className="absolute top-0.5 bottom-3.5 bg-amber-400 rounded-xs shadow-xs z-10"
                title={`Deteksi Gerakan pada ${formatSecondsToHMS(startSec)}`}
              />
            );
          })}

          {/* Tick Marks */}
          {ticks.map((tickSec, idx) => {
            const leftPct = (idx / tickCount) * 100;
            return (
              <div
                key={idx}
                style={{ left: `${leftPct}%` }}
                className="absolute bottom-0 h-2.5 border-l border-slate-300 pointer-events-none"
              />
            );
          })}

          {/* Playhead Cursor */}
          {playheadPercent >= 0 && playheadPercent <= 100 && (
            <div
              style={{ left: `${playheadPercent}%` }}
              className="absolute inset-y-0 w-0.5 bg-blue-700 z-20 pointer-events-none"
            >
              <div className="w-3 h-3 -ml-[5px] -mt-1 rounded-full bg-blue-700 shadow ring-2 ring-white" />
            </div>
          )}
        </div>
      </div>

      {/* Time Labels below bar */}
      <div className="relative h-5 mt-1.5 text-[10px] font-mono text-slate-500 flex justify-between px-0.5">
        {ticks.map((tickSec, idx) => (
          <span key={idx}>{formatSecondsToHM(tickSec)}</span>
        ))}
      </div>
    </div>
  );
};
