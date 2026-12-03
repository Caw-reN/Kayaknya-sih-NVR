import React, { useEffect, useMemo, useState } from 'react';
import {
  Clock,
  Download,
  Film,
  HardDrive,
  Scissors,
  AlertCircle,
  Layers,
} from 'lucide-react';
import { formatBytes, getToken, RecordingSegment } from '@/api';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Dropdown } from '@/components/Dropdown';

export type DownloadMode = 'range' | 'current' | 'full';

interface DownloadDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  cameraId: number;
  cameraName: string;
  date: string;
  segments: RecordingSegment[];
  activeSegment: RecordingSegment | null;
  currentSecOfDay: number;
  portalContainer?: HTMLElement | null;
}

const HOURS_OPTIONS = Array.from({ length: 24 }, (_, h) => {
  const val = String(h).padStart(2, '0');
  return { value: val, label: `${val} jam` };
});

const MINUTES_OPTIONS = Array.from({ length: 60 }, (_, m) => {
  const val = String(m).padStart(2, '0');
  return { value: val, label: `:${val}` };
});

function secToHM(sec: number): { h: string; m: string } {
  const clamped = Math.max(0, Math.min(86399, Math.floor(sec)));
  const h = String(Math.floor(clamped / 3600)).padStart(2, '0');
  const m = String(Math.floor((clamped % 3600) / 60)).padStart(2, '0');
  return { h, m };
}

function formatDuration(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) return `${hrs} jam ${mins} menit`;
  if (mins > 0) return `${mins} menit ${secs > 0 ? `${secs} dtk` : ''}`.trim();
  return `${secs} detik`;
}

export const DownloadDialog: React.FC<DownloadDialogProps> = ({
  open,
  onOpenChange,
  cameraId,
  cameraName,
  date,
  segments,
  activeSegment,
  currentSecOfDay,
  portalContainer,
}) => {
  const [mode, setMode] = useState<DownloadMode>('range');
  const [startH, setStartH] = useState('08');
  const [startM, setStartM] = useState('00');
  const [endH, setEndH] = useState('08');
  const [endM, setEndM] = useState('15');

  const dayStartMs = useMemo(() => new Date(`${date}T00:00:00`).getTime(), [date]);

  // Initialize default 15-minute range from current playback position whenever modal opens
  useEffect(() => {
    if (!open) return;
    const baseSec = currentSecOfDay;
    const endSec = Math.min(86340, baseSec + 15 * 60);
    const st = secToHM(baseSec);
    const en = secToHM(endSec);
    setStartH(st.h);
    setStartM(st.m);
    setEndH(en.h);
    setEndM(en.m);
  }, [open, currentSecOfDay]);

  const applyQuickRange = (minutes: number) => {
    const startSec = currentSecOfDay;
    const endSec = Math.min(86340, startSec + minutes * 60);
    const st = secToHM(startSec);
    const en = secToHM(endSec);
    setStartH(st.h);
    setStartM(st.m);
    setEndH(en.h);
    setEndM(en.m);
  };

  const rangeStartSec = Number(startH) * 3600 + Number(startM) * 60;
  const rangeEndSec = Number(endH) * 3600 + Number(endM) * 60;
  const isRangeValid = rangeEndSec > rangeStartSec;

  const matchedSegments = useMemo(() => {
    if (mode === 'full') return segments;
    if (mode === 'current') return activeSegment ? [activeSegment] : [];
    if (!isRangeValid) return [];

    const startMs = dayStartMs + rangeStartSec * 1000;
    const endMs = dayStartMs + rangeEndSec * 1000;
    return segments.filter((seg) => {
      const st = new Date(seg.start_time).getTime();
      const et = new Date(seg.end_time).getTime();
      return et >= startMs && st <= endMs;
    });
  }, [mode, segments, activeSegment, isRangeValid, dayStartMs, rangeStartSec, rangeEndSec]);

  const totalSizeBytes = useMemo(
    () => matchedSegments.reduce((acc, s) => acc + (s.size_bytes || 0), 0),
    [matchedSegments]
  );

  const totalDurationSec = useMemo(
    () => matchedSegments.reduce((acc, s) => acc + (s.duration_sec || 60), 0),
    [matchedSegments]
  );

  const handleStartDownload = () => {
    if (matchedSegments.length === 0) return;
    const token = getToken() || '';

    let downloadUrl = '';
    if (mode === 'current' && activeSegment) {
      downloadUrl = `/api/playback/video/${activeSegment.id}?download=1&token=${encodeURIComponent(token)}`;
    } else if (mode === 'full') {
      downloadUrl = `/api/playback/export?camera_id=${cameraId}&date=${encodeURIComponent(
        date
      )}&mode=full&token=${encodeURIComponent(token)}`;
    } else {
      const startStr = `${startH}:${startM}`;
      const endStr = `${endH}:${endM}`;
      downloadUrl = `/api/playback/export?camera_id=${cameraId}&date=${encodeURIComponent(
        date
      )}&mode=range&start=${encodeURIComponent(startStr)}&end=${encodeURIComponent(
        endStr
      )}&token=${encodeURIComponent(token)}`;
    }

    const link = document.createElement('a');
    link.href = downloadUrl;
    link.setAttribute('download', '');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    onOpenChange(false);
  };

  // Helper for visual range bar preview
  const timeToPct = (iso: string) => {
    const sec = Math.max(0, Math.min(86400, (new Date(iso).getTime() - dayStartMs) / 1000));
    return (sec / 86400) * 100;
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent container={portalContainer} className="max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Download className="w-5 h-5 text-primary" />
            Download Rekaman MP4
          </DialogTitle>
          <DialogDescription>
            {cameraName} • Tanggal <strong className="text-foreground">{date}</strong> — Pilih
            unduh sebagian rentang waktu atau seluruh rekaman hari ini.
          </DialogDescription>
        </DialogHeader>

        {/* 3 Mode Selection Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <button
            type="button"
            onClick={() => setMode('range')}
            className={`p-3 rounded-xl border text-left transition-all ${
              mode === 'range'
                ? 'bg-accent border-primary ring-2 ring-primary/15'
                : 'bg-secondary/40 border-border hover:border-blue-300 hover:bg-card'
            }`}
          >
            <Scissors
              className={`w-4 h-4 mb-1.5 ${
                mode === 'range' ? 'text-primary' : 'text-muted-foreground'
              }`}
            />
            <div className="text-xs font-bold text-foreground">Per Bagian</div>
            <div className="text-[10px] text-muted-foreground mt-0.5">
              Pilih jam mulai &amp; selesai
            </div>
          </button>

          <button
            type="button"
            onClick={() => setMode('current')}
            disabled={!activeSegment}
            className={`p-3 rounded-xl border text-left transition-all disabled:opacity-45 ${
              mode === 'current'
                ? 'bg-accent border-primary ring-2 ring-primary/15'
                : 'bg-secondary/40 border-border hover:border-blue-300 hover:bg-card'
            }`}
          >
            <Film
              className={`w-4 h-4 mb-1.5 ${
                mode === 'current' ? 'text-primary' : 'text-muted-foreground'
              }`}
            />
            <div className="text-xs font-bold text-foreground">Segmen Saat Ini</div>
            <div className="text-[10px] text-muted-foreground mt-0.5">
              1 klip di posisi sekarang
            </div>
          </button>

          <button
            type="button"
            onClick={() => setMode('full')}
            className={`p-3 rounded-xl border text-left transition-all ${
              mode === 'full'
                ? 'bg-accent border-primary ring-2 ring-primary/15'
                : 'bg-secondary/40 border-border hover:border-blue-300 hover:bg-card'
            }`}
          >
            <Layers
              className={`w-4 h-4 mb-1.5 ${
                mode === 'full' ? 'text-primary' : 'text-muted-foreground'
              }`}
            />
            <div className="text-xs font-bold text-foreground">Download Full</div>
            <div className="text-[10px] text-muted-foreground mt-0.5">
              Semua rekaman hari ini
            </div>
          </button>
        </div>

        {/* Custom Time Range Picker (Shown when mode === 'range') */}
        {mode === 'range' && (
          <div className="p-4 rounded-xl bg-secondary/40 border border-border space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-foreground flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-primary" />
                Atur Rentang Waktu Unduhan
              </span>
              <div className="flex items-center gap-1">
                {[5, 15, 30, 60].map((mins) => (
                  <Button
                    key={mins}
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => applyQuickRange(mins)}
                    className="h-6 px-2 text-[10px] rounded-lg"
                  >
                    +{mins === 60 ? '1 Jam' : `${mins}m`}
                  </Button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label>Waktu Mulai (Dari)</Label>
                <div className="grid grid-cols-2 gap-2">
                  <Dropdown value={startH} onChange={setStartH} options={HOURS_OPTIONS} />
                  <Dropdown value={startM} onChange={setStartM} options={MINUTES_OPTIONS} />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label>Waktu Selesai (Sampai)</Label>
                <div className="grid grid-cols-2 gap-2">
                  <Dropdown value={endH} onChange={setEndH} options={HOURS_OPTIONS} />
                  <Dropdown value={endM} onChange={setEndM} options={MINUTES_OPTIONS} />
                </div>
              </div>
            </div>

            {/* Mini Visual 24-Hour Preview Strip */}
            <div className="space-y-1 pt-1">
              <div className="relative h-5 rounded-lg bg-slate-200/80 border border-border overflow-hidden">
                {segments.map((seg) => {
                  const l = timeToPct(seg.start_time);
                  const r = Math.max(l + 0.3, timeToPct(seg.end_time));
                  return (
                    <div
                      key={seg.id}
                      style={{ left: `${l}%`, width: `${r - l}%` }}
                      className="absolute inset-y-1 bg-slate-400/50"
                    />
                  );
                })}
                {isRangeValid && (
                  <div
                    style={{
                      left: `${(rangeStartSec / 86400) * 100}%`,
                      width: `${Math.max(0.6, ((rangeEndSec - rangeStartSec) / 86400) * 100)}%`,
                    }}
                    className="absolute inset-y-0 bg-blue-600/85 border-x border-blue-800"
                  />
                )}
              </div>
              <div className="flex justify-between text-[10px] font-mono text-muted-foreground">
                <span>00:00</span>
                <span>06:00</span>
                <span>12:00</span>
                <span>18:00</span>
                <span>24:00</span>
              </div>
            </div>
          </div>
        )}

        {/* Export Summary Box */}
        <div className="p-4 rounded-xl bg-card border border-border flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="text-[11px] text-muted-foreground font-medium">
              Ringkasan File Unduhan (1 File MP4 Utuh)
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="default" className="font-mono">
                {mode === 'full'
                  ? 'Full Hari Ini'
                  : mode === 'current'
                  ? 'Segmen Aktif'
                  : `${startH}:${startM} – ${endH}:${endM}`}
              </Badge>
              <span className="text-xs font-semibold text-foreground">
                {matchedSegments.length} segmen • {formatDuration(totalDurationSec)}
              </span>
            </div>
          </div>

          <div className="text-right">
            <div className="text-[10px] text-muted-foreground flex items-center justify-end gap-1">
              <HardDrive className="w-3 h-3 text-primary" />
              Estimasi Ukuran
            </div>
            <div className="text-sm font-bold text-primary font-mono">
              {formatBytes(totalSizeBytes)}
            </div>
          </div>
        </div>

        {/* Validation Warning if range invalid or empty */}
        {(!isRangeValid && mode === 'range') || matchedSegments.length === 0 ? (
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-700 text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>
              {!isRangeValid && mode === 'range'
                ? 'Waktu Selesai harus lebih besar dari Waktu Mulai.'
                : 'Tidak ditemukan rekaman video pada rentang waktu yang dipilih.'}
            </span>
          </div>
        ) : null}

        <DialogFooter>
          <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
            Batal
          </Button>
          <Button
            type="button"
            disabled={matchedSegments.length === 0 || (mode === 'range' && !isRangeValid)}
            onClick={handleStartDownload}
          >
            <Download className="w-4 h-4" />
            {mode === 'full'
              ? `Download Full (${formatBytes(totalSizeBytes)})`
              : mode === 'current'
              ? 'Download Segmen Ini'
              : `Download ${startH}:${startM}–${endH}:${endM}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

