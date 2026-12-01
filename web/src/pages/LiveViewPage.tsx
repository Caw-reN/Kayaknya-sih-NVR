import React, { useState } from 'react';
import { Grid, LayoutGrid, Square, PlusCircle, Video } from 'lucide-react';
import { Camera, SystemStatus } from '../api';
import { LiveStreamTile } from '../components/LiveStreamTile';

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
  const [maximizedCamId, setMaximizedCamId] = useState<number | null>(null);

  const enabledCameras = cameras.filter((c) => c.enabled);
  const maximizedCam = enabledCameras.find((c) => c.id === maximizedCamId) || null;

  const gridColsClass = () => {
    if (maximizedCam || gridLayout === 1) return 'grid-cols-1';
    if (gridLayout === 4) return 'grid-cols-1 md:grid-cols-2';
    return 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3';
  };

  const visibleCameras = maximizedCam
    ? [maximizedCam]
    : enabledCameras.slice(0, gridLayout);

  return (
    <div className="flex flex-col h-full space-y-5">
      {/* Toolbar: Grid Switcher & Status Summary */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-slate-200/80 rounded-2xl px-5 py-3.5 shadow-xs">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-blue-50 flex items-center justify-center">
              <Video className="w-4 h-4 text-blue-600" />
            </div>
            <h2 className="text-base font-bold text-slate-900">Live Monitoring</h2>
          </div>
          <span className="text-xs text-slate-500 hidden sm:inline">
            • {enabledCameras.length} / 8 Kamera Aktif (Sub-stream di Grid, Main-stream saat diperbesar)
          </span>
        </div>

        <div className="flex items-center gap-2.5">
          {maximizedCam && (
            <button
              type="button"
              onClick={() => setMaximizedCamId(null)}
              className="px-3.5 py-1.5 rounded-xl bg-blue-50 border border-blue-200 text-blue-600 text-xs font-semibold hover:bg-blue-100/70 transition-colors"
            >
              Kembali ke Tampilan Grid
            </button>
          )}

          <div className="inline-flex rounded-xl bg-slate-100 p-1 border border-slate-200/80">
            <button
              type="button"
              onClick={() => {
                setMaximizedCamId(null);
                setGridLayout(1);
              }}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium transition-all ${
                !maximizedCam && gridLayout === 1
                  ? 'bg-blue-600 text-white font-semibold shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
              title="Grid 1x1 (1 Kamera Main-Stream)"
            >
              <Square className="w-3.5 h-3.5" />
              1x1
            </button>
            <button
              type="button"
              onClick={() => {
                setMaximizedCamId(null);
                setGridLayout(4);
              }}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium transition-all ${
                !maximizedCam && gridLayout === 4
                  ? 'bg-blue-600 text-white font-semibold shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
              title="Grid 2x2 (4 Kamera Sub-Stream)"
            >
              <Grid className="w-3.5 h-3.5" />
              2x2
            </button>
            <button
              type="button"
              onClick={() => {
                setMaximizedCamId(null);
                setGridLayout(9);
              }}
              className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-medium transition-all ${
                !maximizedCam && gridLayout === 9
                  ? 'bg-blue-600 text-white font-semibold shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
              title="Grid 3x3 (Hingga 8-9 Kamera Sub-Stream)"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              3x3
            </button>
          </div>
        </div>
      </div>

      {/* Camera Grid Viewport */}
      {enabledCameras.length === 0 ? (
        <div className="flex-1 min-h-[420px] bg-white border border-dashed border-slate-300 rounded-2xl flex flex-col items-center justify-center p-8 text-center shadow-xs">
          <div className="w-14 h-14 rounded-2xl bg-blue-50 flex items-center justify-center mb-3">
            <Video className="w-7 h-7 text-blue-600" />
          </div>
          <h3 className="text-lg font-bold text-slate-900">Belum Ada Kamera RTSP Terdaftar</h3>
          <p className="text-xs text-slate-500 max-w-md mt-1 mb-5">
            Tambahkan hingga 8 IP Camera (Hikvision, Dahua, Tapo, Ezviz, Reolink, atau Custom RTSP)
            dengan dukungan Dual-Stream dan perekaman 24/7.
          </p>
          {isAdmin && (
            <button
              type="button"
              onClick={onNavigateCameras}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold text-sm shadow-sm shadow-blue-600/20 transition-all"
            >
              <PlusCircle className="w-4 h-4" />
              Tambah Kamera Pertama
            </button>
          )}
        </div>
      ) : (
        <div className={`grid ${gridColsClass()} gap-5 flex-1 auto-rows-fr`}>
          {visibleCameras.map((cam) => {
            const isMax = maximizedCam?.id === cam.id || gridLayout === 1;
            return (
              <LiveStreamTile
                key={cam.id}
                camera={cam}
                go2rtcUrl={systemStatus?.go2rtc_url || 'http://127.0.0.1:1984'}
                go2rtcAvailable={Boolean(systemStatus?.go2rtc_available)}
                isMaximized={isMax}
                onToggleMaximize={() =>
                  setMaximizedCamId((prev) => (prev === cam.id ? null : cam.id))
                }
              />
            );
          })}
        </div>
      )}
    </div>
  );
};
