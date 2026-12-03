import React, { useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  Clock,
  Edit3,
  Link2,
  Plus,
  Radio,
  Settings2,
  SlidersHorizontal,
  Trash2,
  Video,
  Volume2,
  Wifi,
  XCircle,
} from 'lucide-react';
import { apiFetch, BrandPreset, Camera } from '@/api';
import { Dropdown } from '@/components/Dropdown';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { Switch } from '@/components/ui/switch';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

function extractStreamPath(rawUrl: string): string {
  if (!rawUrl) return '-';
  try {
    const parsed = new URL(rawUrl);
    return parsed.pathname + parsed.search || '/';
  } catch {
    return rawUrl.replace(/rtsp:\/\/[^@]+@/, 'rtsp://');
  }
}

interface CamerasPageProps {
  cameras: Camera[];
  onRefresh: () => void;
}

export const CamerasPage: React.FC<CamerasPageProps> = ({ cameras, onRefresh }) => {
  const [presets, setPresets] = useState<BrandPreset[]>([]);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [showForm, setShowForm] = useState<boolean>(false);
  const [modalTab, setModalTab] = useState<'connection' | 'settings'>('connection');
  const [inputMode, setInputMode] = useState<'wizard' | 'manual'>('wizard');
  const [showUrlPreview, setShowUrlPreview] = useState<boolean>(false);

  // Form states
  const [name, setName] = useState('');
  const [brandPreset, setBrandPreset] = useState('hikvision');
  const [ipAddress, setIpAddress] = useState('192.168.1.64');
  const [rtspPort, setRtspPort] = useState(554);
  const [rtspUsername, setRtspUsername] = useState('admin');
  const [rtspPassword, setRtspPassword] = useState('');
  const [mainStreamUrl, setMainStreamUrl] = useState('');
  const [subStreamUrl, setSubStreamUrl] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [recordEnabled, setRecordEnabled] = useState(true);
  const [motionEnabled, setMotionEnabled] = useState(true);
  const [motionSensitivity, setMotionSensitivity] = useState(0.08);
  const [retentionDays, setRetentionDays] = useState(7);
  const [audioEnabled, setAudioEnabled] = useState(true);

  const [testLoading, setTestLoading] = useState(false);
  const [testResult, setTestResult] = useState<any | null>(null);
  const [formError, setFormError] = useState('');

  useEffect(() => {
    apiFetch<BrandPreset[]>('/api/cameras/presets')
      .then(setPresets)
      .catch(() => {});
  }, []);

  const applyBrandTemplate = (
    presetId: string,
    ip: string,
    port: number,
    user: string,
    pass: string
  ) => {
    const p = presets.find((x) => x.id === presetId);
    if (!p || presetId === 'custom') return;

    const buildUrl = (tpl: string) =>
      tpl
        .replace('{user}', encodeURIComponent(user || 'admin'))
        .replace('{pass}', encodeURIComponent(pass || 'password'))
        .replace('{ip}', ip || '192.168.1.100')
        .replace('{port}', String(port || p.default_port || 554));

    setMainStreamUrl(buildUrl(p.main_template));
    setSubStreamUrl(buildUrl(p.sub_template));
  };

  const openAddModal = () => {
    setEditingId(null);
    setModalTab('connection');
    setInputMode('wizard');
    setShowUrlPreview(false);
    setName(`Kamera ${cameras.length + 1}`);
    setBrandPreset('hikvision');
    setIpAddress('192.168.1.64');
    setRtspPort(554);
    setRtspUsername('admin');
    setRtspPassword('');
    setEnabled(true);
    setRecordEnabled(true);
    setMotionEnabled(true);
    setMotionSensitivity(0.08);
    setRetentionDays(7);
    setAudioEnabled(true);
    setTestResult(null);
    setFormError('');
    setShowForm(true);

    setMainStreamUrl('rtsp://admin:password@192.168.1.64:554/Streaming/Channels/101');
    setSubStreamUrl('rtsp://admin:password@192.168.1.64:554/Streaming/Channels/102');
  };

  const openEditModal = (cam: Camera) => {
    setEditingId(cam.id);
    setModalTab('connection');
    setInputMode(cam.brand_preset === 'custom' ? 'manual' : 'wizard');
    setShowUrlPreview(false);
    setName(cam.name);
    setBrandPreset(cam.brand_preset || 'custom');
    setIpAddress(cam.ip_address);
    setRtspPort(cam.rtsp_port || 554);
    setRtspUsername(cam.rtsp_username);
    setRtspPassword(cam.rtsp_password || '');
    setMainStreamUrl(cam.main_stream_url);
    setSubStreamUrl(cam.sub_stream_url);
    setEnabled(cam.enabled);
    setRecordEnabled(cam.record_enabled);
    setMotionEnabled(cam.motion_enabled);
    setMotionSensitivity(cam.motion_sensitivity || 0.08);
    setRetentionDays(cam.retention_days || 7);
    setAudioEnabled(cam.audio_enabled);
    setTestResult(null);
    setFormError('');
    setShowForm(true);
  };

  const handleTestConnection = async () => {
    setTestLoading(true);
    setTestResult(null);
    try {
      const res = await apiFetch('/api/cameras/test', {
        method: 'POST',
        body: JSON.stringify({
          main_stream_url: mainStreamUrl,
          sub_stream_url: subStreamUrl,
        }),
      });
      setTestResult(res);
    } catch (err: any) {
      setFormError(err.message);
    } finally {
      setTestLoading(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    const payload = {
      name,
      brand_preset: brandPreset,
      ip_address: ipAddress,
      rtsp_port: Number(rtspPort),
      rtsp_username: rtspUsername,
      rtsp_password: rtspPassword,
      main_stream_url: mainStreamUrl,
      sub_stream_url: subStreamUrl,
      enabled,
      record_enabled: recordEnabled,
      motion_enabled: motionEnabled,
      motion_sensitivity: Number(motionSensitivity),
      retention_days: Number(retentionDays),
      audio_enabled: audioEnabled,
    };

    try {
      if (editingId) {
        await apiFetch(`/api/cameras/${editingId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/api/cameras', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setShowForm(false);
      onRefresh();
    } catch (err: any) {
      setFormError(err.message || 'Gagal menyimpan kamera');
    }
  };

  const handleDelete = async (cam: Camera) => {
    if (!window.confirm(`Hapus kamera "${cam.name}" beserta konfigurasinya?`)) return;
    try {
      await apiFetch(`/api/cameras/${cam.id}`, { method: 'DELETE' });
      onRefresh();
    } catch (err: any) {
      alert(err.message);
    }
  };

  const recordingCount = cameras.filter((c) => c.status === 'recording').length;
  const onlineCount = cameras.filter((c) => c.status === 'online' || c.status === 'recording').length;
  const offlineCount = cameras.length - onlineCount;

  return (
    <div className="space-y-5">
      {/* Header Bar */}
      <Card className="px-4 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-accent border border-blue-100 flex items-center justify-center shrink-0">
            <Settings2 className="w-5 h-5 text-primary" />
          </div>
          <div>
            <h2 className="text-sm sm:text-base font-bold text-foreground">Manajemen Kamera RTSP</h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Kelola sumber Dual-Stream, retensi penyimpanan, dan deteksi gerakan.
            </p>
          </div>
        </div>

        <Button
          type="button"
          disabled={cameras.length >= 8}
          onClick={openAddModal}
          className="w-full sm:w-auto"
        >
          <Plus className="w-4 h-4" />
          Tambah Kamera RTSP
        </Button>
      </Card>

      {/* Main 2-Column Layout: Left Stats Sidebar Card + Right Camera Table */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left Sidebar: Unified Vertical Stats Card */}
        <Card className="xl:col-span-3 overflow-hidden">
          <div className="px-5 py-3.5 bg-secondary/50 border-b border-border/80">
            <h3 className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
              Ringkasan Kamera
            </h3>
          </div>

          <div className="divide-y divide-border/70 grid grid-cols-1 sm:grid-cols-3 xl:grid-cols-1 sm:divide-y-0 sm:divide-x xl:divide-x-0 xl:divide-y">
            {/* Stat 1: Kapasitas Kamera */}
            <div className="p-5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Kapasitas Slot
                </span>
                <span className="text-[11px] font-medium text-primary">
                  Tersisa {Math.max(0, 8 - cameras.length)}
                </span>
              </div>
              <div className="text-2xl font-bold text-foreground">
                {cameras.length}{' '}
                <span className="text-xs font-medium text-muted-foreground">/ 8 Kamera</span>
              </div>
              <Progress value={(cameras.length / 8) * 100} className="h-2" />
            </div>

            {/* Stat 2: Perekaman 24/7 Aktif */}
            <div className="p-5 flex items-center justify-between gap-3">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Rekam 24/7 Aktif
                </div>
                <div className="text-2xl font-bold text-foreground mt-1">
                  {recordingCount}{' '}
                  <span className="text-xs font-medium text-muted-foreground">Kamera</span>
                </div>
              </div>
              <div className="w-10 h-10 rounded-xl bg-red-50 border border-red-100 flex items-center justify-center shrink-0">
                <Radio className="w-5 h-5 text-red-500" />
              </div>
            </div>

            {/* Stat 3: Koneksi Jaringan */}
            <div className="p-5 flex items-center justify-between gap-3">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Koneksi Jaringan
                </div>
                <div className="flex flex-col gap-1 mt-1.5 text-xs font-semibold">
                  <span className="inline-flex items-center gap-1.5 text-emerald-700">
                    <span className="w-2 h-2 rounded-full bg-emerald-500" />
                    {onlineCount} Online
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                    <span className="w-2 h-2 rounded-full bg-slate-300" />
                    {offlineCount} Offline
                  </span>
                </div>
              </div>
              <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-100 flex items-center justify-center shrink-0">
                <Wifi className="w-5 h-5 text-emerald-600" />
              </div>
            </div>
          </div>
        </Card>

        {/* Right Main Column: Camera Table (Desktop) / Camera Cards (Mobile) */}
        <div className="xl:col-span-9 min-w-0">
          {/* Mobile / Tablet Card List (Zero horizontal scroll on phones!) */}
          <div className="lg:hidden space-y-3">
        {cameras.length === 0 ? (
          <Card className="p-8 text-center">
            <div className="w-12 h-12 rounded-2xl bg-secondary flex items-center justify-center mx-auto mb-3">
              <Video className="w-6 h-6 text-muted-foreground" />
            </div>
            <p className="text-sm font-semibold text-foreground">Belum ada kamera RTSP terdaftar</p>
            <p className="text-xs text-muted-foreground mt-1">
              Tekan tombol &quot;Tambah Kamera RTSP&quot; di atas untuk menambahkan kamera.
            </p>
          </Card>
        ) : (
          cameras.map((cam) => {
            const isActive = cam.status === 'recording' || cam.status === 'online';
            return (
              <Card key={cam.id} className="p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border ${
                        isActive
                          ? 'bg-accent border-blue-100 text-primary'
                          : 'bg-secondary border-border text-muted-foreground'
                      }`}
                    >
                      <Video className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="font-bold text-foreground text-sm truncate">{cam.name}</div>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        <Badge
                          variant="default"
                          className="uppercase text-[10px] px-1.5 py-0 rounded-md"
                        >
                          {cam.brand_preset || 'custom'}
                        </Badge>
                        <span className="text-[11px] font-mono text-muted-foreground">
                          {cam.ip_address || '-'}:{cam.rtsp_port || 554}
                        </span>
                      </div>
                    </div>
                  </div>

                  {cam.status === 'recording' ? (
                    <Badge variant="destructive" className="shrink-0">
                      <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
                      REC
                    </Badge>
                  ) : cam.status === 'online' ? (
                    <Badge variant="success" className="shrink-0">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                      ONLINE
                    </Badge>
                  ) : (
                    <Badge variant="secondary" className="shrink-0">
                      OFFLINE
                    </Badge>
                  )}
                </div>

                <div className="p-2.5 rounded-xl bg-secondary/40 border border-border/70 space-y-1 font-mono text-[11px]">
                  <div className="flex items-center gap-1.5 text-muted-foreground">
                    <span className="px-1.5 rounded bg-accent text-primary font-semibold text-[10px] shrink-0">
                      MAIN
                    </span>
                    <span className="truncate">{extractStreamPath(cam.main_stream_url)}</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-muted-foreground/80">
                    <span className="px-1.5 rounded bg-secondary text-secondary-foreground font-semibold text-[10px] shrink-0">
                      SUB
                    </span>
                    <span className="truncate">{extractStreamPath(cam.sub_stream_url)}</span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge variant="outline" className="text-[10px] rounded-md">
                      <Clock className="w-3 h-3 text-primary" />
                      {cam.retention_days} Hari
                    </Badge>
                    {cam.record_enabled && (
                      <Badge variant="secondary" className="text-[10px] rounded-md">
                        24/7
                      </Badge>
                    )}
                    {cam.motion_enabled && (
                      <Badge variant="warning" className="text-[10px] rounded-md">
                        Motion
                      </Badge>
                    )}
                    {cam.audio_enabled && (
                      <Badge variant="default" className="text-[10px] rounded-md">
                        Audio
                      </Badge>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 pt-2 border-t border-border/60">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => openEditModal(cam)}
                    className="w-full"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    Edit
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleDelete(cam)}
                    className="w-full text-destructive hover:bg-red-50 hover:border-red-200"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Hapus
                  </Button>
                </div>
              </Card>
            );
          })
        )}
      </div>

      {/* Desktop shadcn/ui Table */}
      <Card className="hidden lg:block overflow-hidden">
        <Table className="min-w-[740px]">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="pl-6 w-[23%]">Kamera</TableHead>
              <TableHead className="w-[29%]">Alamat & Jalur Stream</TableHead>
              <TableHead className="w-[22%]">Retensi & Fitur</TableHead>
              <TableHead className="w-[13%]">Status</TableHead>
              <TableHead className="pr-6 w-[13%] text-right">Aksi</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {cameras.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={5} className="py-14 text-center">
                  <div className="w-12 h-12 rounded-2xl bg-secondary flex items-center justify-center mx-auto mb-3">
                    <Video className="w-6 h-6 text-muted-foreground" />
                  </div>
                  <p className="text-sm font-semibold text-foreground">
                    Belum ada kamera RTSP terdaftar
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">
                    Klik tombol &quot;Tambah Kamera RTSP&quot; di kanan atas untuk mulai menambahkan
                    kamera.
                  </p>
                </TableCell>
              </TableRow>
            ) : (
              cameras.map((cam) => {
                const isActive = cam.status === 'recording' || cam.status === 'online';
                return (
                  <TableRow key={cam.id}>
                    <TableCell className="pl-6">
                      <div className="flex items-center gap-3">
                        <div
                          className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border ${
                            isActive
                              ? 'bg-accent border-blue-100 text-primary'
                              : 'bg-secondary border-border text-muted-foreground'
                          }`}
                        >
                          <Video className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="font-bold text-foreground text-sm truncate">
                            {cam.name}
                          </div>
                          <div className="flex items-center gap-1.5 mt-0.5">
                            <Badge variant="default" className="uppercase text-[10px] px-1.5 py-0 rounded-md">
                              {cam.brand_preset || 'custom'}
                            </Badge>
                            <span className="text-[11px] text-muted-foreground font-mono">
                              #{cam.id}
                            </span>
                          </div>
                        </div>
                      </div>
                    </TableCell>

                    <TableCell>
                      <div className="font-mono font-semibold text-foreground text-xs">
                        {cam.ip_address || '-'}
                        <span className="text-muted-foreground">:{cam.rtsp_port || 554}</span>
                      </div>
                      <div className="mt-1.5 space-y-1 font-mono text-[11px]">
                        <div className="flex items-center gap-1.5 text-muted-foreground">
                          <span className="px-1.5 py-0.2 rounded bg-accent text-primary font-semibold text-[10px] shrink-0">
                            MAIN
                          </span>
                          <span className="truncate" title={extractStreamPath(cam.main_stream_url)}>
                            {extractStreamPath(cam.main_stream_url)}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 text-muted-foreground/80">
                          <span className="px-1.5 py-0.2 rounded bg-secondary text-secondary-foreground font-semibold text-[10px] shrink-0">
                            SUB
                          </span>
                          <span className="truncate" title={extractStreamPath(cam.sub_stream_url)}>
                            {extractStreamPath(cam.sub_stream_url)}
                          </span>
                        </div>
                      </div>
                    </TableCell>

                    <TableCell>
                      <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground mb-1.5">
                        <Clock className="w-3.5 h-3.5 text-primary" />
                        Retensi {cam.retention_days} Hari
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge
                          variant={cam.record_enabled ? 'secondary' : 'outline'}
                          className={`text-[10px] px-2 py-0 rounded-md ${
                            !cam.record_enabled ? 'line-through opacity-50' : ''
                          }`}
                        >
                          24/7
                        </Badge>
                        <Badge
                          variant={cam.motion_enabled ? 'warning' : 'outline'}
                          className={`text-[10px] px-2 py-0 rounded-md ${
                            !cam.motion_enabled ? 'line-through opacity-50' : ''
                          }`}
                        >
                          <Activity className="w-3 h-3" />
                          Motion
                        </Badge>
                        <Badge
                          variant={cam.audio_enabled ? 'default' : 'outline'}
                          className={`text-[10px] px-2 py-0 rounded-md ${
                            !cam.audio_enabled ? 'line-through opacity-50' : ''
                          }`}
                        >
                          <Volume2 className="w-3 h-3" />
                          Audio
                        </Badge>
                      </div>
                    </TableCell>

                    <TableCell>
                      {cam.status === 'recording' ? (
                        <Badge variant="destructive">
                          <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
                          REC 24/7
                        </Badge>
                      ) : cam.status === 'online' ? (
                        <Badge variant="success">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                          ONLINE
                        </Badge>
                      ) : (
                        <Badge variant="secondary">
                          <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
                          OFFLINE
                        </Badge>
                      )}
                    </TableCell>

                    <TableCell className="pr-6 text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => openEditModal(cam)}
                          className="h-8 px-3"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          Edit
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          onClick={() => handleDelete(cam)}
                          title="Hapus Kamera"
                          className="h-8 w-8 text-muted-foreground hover:text-destructive hover:border-red-200 hover:bg-red-50"
                        >
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>

        <div className="px-6 py-3 bg-secondary/40 border-t border-border/70 flex items-center text-[11px] text-muted-foreground">
          <span>
            Menampilkan <strong className="text-foreground">{cameras.length}</strong> dari maksimal{' '}
            <strong className="text-foreground">8</strong> kamera
          </span>
        </div>
      </Card>
        </div>
      </div>

      {/* Clean, Simple 2-Tab shadcn/ui Dialog Modal for Add / Edit Camera */}
      <Dialog open={showForm} onOpenChange={setShowForm}>
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>{editingId ? 'Edit Kamera' : 'Tambah Kamera Baru'}</DialogTitle>
            <DialogDescription>
              {editingId
                ? 'Perbarui koneksi kamera atau pengaturan perekaman.'
                : 'Cukup masukkan nama, merek, dan akun RTSP kamera Anda.'}
            </DialogDescription>
          </DialogHeader>

          {/* Clean 2-Tab Switcher */}
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-secondary border border-border/80">
            <button
              type="button"
              onClick={() => setModalTab('connection')}
              className={`flex items-center justify-center gap-2 py-2 rounded-lg text-xs font-semibold transition-all ${
                modalTab === 'connection'
                  ? 'bg-card text-primary shadow-xs border border-border/60'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <Wifi className="w-3.5 h-3.5" />
              1. Koneksi Kamera
            </button>
            <button
              type="button"
              onClick={() => setModalTab('settings')}
              className={`flex items-center justify-center gap-2 py-2 rounded-lg text-xs font-semibold transition-all ${
                modalTab === 'settings'
                  ? 'bg-card text-primary shadow-xs border border-border/60'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              2. Perekaman &amp; Fitur
            </button>
          </div>

          {formError && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-600 text-xs font-medium">
              {formError}
            </div>
          )}

          <form onSubmit={handleSave} className="space-y-4 text-xs">
            {modalTab === 'connection' ? (
              <div className="space-y-4">
                {/* Camera Name */}
                <div className="space-y-1.5">
                  <Label htmlFor="cam-name">Nama Kamera</Label>
                  <Input
                    id="cam-name"
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Contoh: Teras Depan, Garasi, Ruang Tamu"
                  />
                </div>

                {/* Input Method Toggle: Automatic by Brand vs Manual RTSP URL */}
                <div className="space-y-2">
                  <Label>Cara Menghubungkan</Label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setInputMode('wizard');
                        const nextBrand = brandPreset === 'custom' ? 'hikvision' : brandPreset;
                        setBrandPreset(nextBrand);
                        applyBrandTemplate(nextBrand, ipAddress, rtspPort, rtspUsername, rtspPassword);
                      }}
                      className={`p-3 rounded-xl border text-left transition-all ${
                        inputMode === 'wizard'
                          ? 'bg-accent border-primary ring-2 ring-primary/15'
                          : 'bg-secondary/40 border-border hover:border-blue-300'
                      }`}
                    >
                      <div className="font-bold text-foreground">Pilih Merek (Mudah)</div>
                      <div className="text-[11px] text-muted-foreground mt-0.5">
                        Cukup isi IP, Username &amp; Password
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setInputMode('manual');
                        setBrandPreset('custom');
                      }}
                      className={`p-3 rounded-xl border text-left transition-all ${
                        inputMode === 'manual'
                          ? 'bg-accent border-primary ring-2 ring-primary/15'
                          : 'bg-secondary/40 border-border hover:border-blue-300'
                      }`}
                    >
                      <div className="font-bold text-foreground">Manual URL RTSP</div>
                      <div className="text-[11px] text-muted-foreground mt-0.5">
                        Tempel link rtsp:// sendiri
                      </div>
                    </button>
                  </div>
                </div>

                {/* Mode A: Simple Brand Wizard */}
                {inputMode === 'wizard' ? (
                  <div className="p-4 rounded-xl bg-secondary/40 border border-border space-y-3.5">
                    <div className="space-y-1.5">
                      <Label>Merek CCTV</Label>
                      <Dropdown
                        value={brandPreset === 'custom' ? 'hikvision' : brandPreset}
                        onChange={(val) => {
                          setBrandPreset(val);
                          applyBrandTemplate(val, ipAddress, rtspPort, rtspUsername, rtspPassword);
                        }}
                        placeholder="Pilih merek kamera..."
                        options={presets
                          .filter((p) => p.id !== 'custom')
                          .map((p) => ({
                            value: p.id,
                            label: p.name,
                            sublabel: p.description,
                          }))}
                      />
                    </div>

                    <div className="grid grid-cols-3 gap-3">
                      <div className="col-span-2 space-y-1.5">
                        <Label htmlFor="cam-ip">IP Address Kamera</Label>
                        <Input
                          id="cam-ip"
                          type="text"
                          required
                          placeholder="192.168.1.64"
                          value={ipAddress}
                          onChange={(e) => {
                            setIpAddress(e.target.value);
                            applyBrandTemplate(
                              brandPreset,
                              e.target.value,
                              rtspPort,
                              rtspUsername,
                              rtspPassword
                            );
                          }}
                          className="bg-card font-mono"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="cam-port">Port</Label>
                        <Input
                          id="cam-port"
                          type="number"
                          value={rtspPort}
                          onChange={(e) => {
                            const port = Number(e.target.value);
                            setRtspPort(port);
                            applyBrandTemplate(
                              brandPreset,
                              ipAddress,
                              port,
                              rtspUsername,
                              rtspPassword
                            );
                          }}
                          className="bg-card font-mono"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <Label htmlFor="cam-user">Username</Label>
                        <Input
                          id="cam-user"
                          type="text"
                          placeholder="admin"
                          value={rtspUsername}
                          onChange={(e) => {
                            setRtspUsername(e.target.value);
                            applyBrandTemplate(
                              brandPreset,
                              ipAddress,
                              rtspPort,
                              e.target.value,
                              rtspPassword
                            );
                          }}
                          className="bg-card"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="cam-pass">Password</Label>
                        <Input
                          id="cam-pass"
                          type="password"
                          placeholder="Password RTSP kamera"
                          value={rtspPassword}
                          onChange={(e) => {
                            setRtspPassword(e.target.value);
                            applyBrandTemplate(
                              brandPreset,
                              ipAddress,
                              rtspPort,
                              rtspUsername,
                              e.target.value
                            );
                          }}
                          className="bg-card"
                        />
                      </div>
                    </div>

                    {/* Optional Collapsible Preview of Auto-Generated URLs */}
                    <div className="pt-1 border-t border-border/70">
                      <button
                        type="button"
                        onClick={() => setShowUrlPreview((v) => !v)}
                        className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground hover:text-primary transition-colors"
                      >
                        <Link2 className="w-3.5 h-3.5" />
                        {showUrlPreview
                          ? 'Sembunyikan URL RTSP otomatis'
                          : 'Lihat URL RTSP yang dibuat otomatis'}
                        <ChevronDown
                          className={`w-3.5 h-3.5 transition-transform ${
                            showUrlPreview ? 'rotate-180' : ''
                          }`}
                        />
                      </button>

                      {showUrlPreview && (
                        <div className="mt-2.5 space-y-2">
                          <div className="space-y-1">
                            <Label className="text-[11px] text-muted-foreground">
                              Main-Stream (HD)
                            </Label>
                            <Input
                              type="text"
                              value={mainStreamUrl}
                              onChange={(e) => setMainStreamUrl(e.target.value)}
                              className="h-8 bg-card font-mono text-[11px] text-primary"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label className="text-[11px] text-muted-foreground">
                              Sub-Stream (Grid Ringan)
                            </Label>
                            <Input
                              type="text"
                              value={subStreamUrl}
                              onChange={(e) => setSubStreamUrl(e.target.value)}
                              className="h-8 bg-card font-mono text-[11px]"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  /* Mode B: Direct Manual RTSP URLs */
                  <div className="p-4 rounded-xl bg-secondary/40 border border-border space-y-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="cam-main-url">Main-Stream URL (Kualitas HD)</Label>
                      <Input
                        id="cam-main-url"
                        type="text"
                        required
                        placeholder="rtsp://user:pass@192.168.1.64:554/stream1"
                        value={mainStreamUrl}
                        onChange={(e) => setMainStreamUrl(e.target.value)}
                        className="bg-card font-mono text-primary"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="cam-sub-url">Sub-Stream URL (Kualitas Rendah / Opsional)</Label>
                      <Input
                        id="cam-sub-url"
                        type="text"
                        placeholder="rtsp://user:pass@192.168.1.64:554/stream2"
                        value={subStreamUrl}
                        onChange={(e) => setSubStreamUrl(e.target.value)}
                        className="bg-card font-mono"
                      />
                    </div>
                  </div>
                )}

                {/* Connection Tester */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 rounded-xl bg-card border border-border">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleTestConnection}
                    disabled={testLoading || !mainStreamUrl}
                    className="text-primary"
                  >
                    <Wifi className="w-3.5 h-3.5" />
                    {testLoading ? 'Menguji Koneksi...' : 'Test Koneksi Kamera'}
                  </Button>

                  {testResult ? (
                    testResult.main_stream?.reachable ? (
                      <Badge variant="success">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {testResult.main_stream.message}
                      </Badge>
                    ) : (
                      <Badge variant="warning">
                        <XCircle className="w-3.5 h-3.5" />
                        {testResult.main_stream?.message || 'Tidak terjangkau'}
                      </Badge>
                    )
                  ) : (
                    <span className="text-[11px] text-muted-foreground">
                      Opsional: cek apakah kamera bisa dihubungi
                    </span>
                  )}
                </div>
              </div>
            ) : (
              /* Tab 2: Clean Recording & Feature Settings */
              <div className="space-y-4">
                <div className="divide-y divide-border/70 border border-border rounded-xl overflow-hidden bg-card">
                  <div className="flex items-center justify-between gap-4 px-4 py-3">
                    <div>
                      <div className="font-semibold text-foreground">Aktifkan Kamera</div>
                      <div className="text-[11px] text-muted-foreground">
                        Tampilkan kamera di Live View dan aktifkan pemantauan
                      </div>
                    </div>
                    <Switch checked={enabled} onCheckedChange={setEnabled} />
                  </div>

                  <div className="flex items-center justify-between gap-4 px-4 py-3">
                    <div>
                      <div className="font-semibold text-foreground">Rekam 24/7 Otomatis</div>
                      <div className="text-[11px] text-muted-foreground">
                        Simpan rekaman menerus per segmen 1 menit ke storage lokal
                      </div>
                    </div>
                    <Switch checked={recordEnabled} onCheckedChange={setRecordEnabled} />
                  </div>

                  <div className="flex items-center justify-between gap-4 px-4 py-3">
                    <div>
                      <div className="font-semibold text-foreground">Penanda Gerakan (Motion)</div>
                      <div className="text-[11px] text-muted-foreground">
                        Tandai momen gerakan berwarna kuning pada timeline playback
                      </div>
                    </div>
                    <Switch checked={motionEnabled} onCheckedChange={setMotionEnabled} />
                  </div>

                  <div className="flex items-center justify-between gap-4 px-4 py-3">
                    <div>
                      <div className="font-semibold text-foreground">Rekam Suara (Audio)</div>
                      <div className="text-[11px] text-muted-foreground">
                        Sertakan suara mikrofon kamera saat live &amp; rekaman
                      </div>
                    </div>
                    <Switch checked={audioEnabled} onCheckedChange={setAudioEnabled} />
                  </div>
                </div>

                {/* Retention Days with Simple Presets */}
                <div className="p-4 rounded-xl bg-secondary/40 border border-border space-y-2.5">
                  <div className="flex items-center justify-between">
                    <Label>Simpan Rekaman Selama</Label>
                    <span className="text-[11px] font-semibold text-primary">
                      Otomatis hapus &gt; {retentionDays} hari
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {[3, 7, 14, 30].map((d) => (
                      <Button
                        key={d}
                        type="button"
                        variant={retentionDays === d ? 'default' : 'outline'}
                        size="sm"
                        onClick={() => setRetentionDays(d)}
                      >
                        {d} Hari
                      </Button>
                    ))}
                    <div className="flex items-center gap-1.5 ml-auto">
                      <Input
                        type="number"
                        min={1}
                        max={365}
                        value={retentionDays}
                        onChange={(e) => setRetentionDays(Number(e.target.value))}
                        className="w-20 h-8 bg-card text-center font-mono"
                      />
                      <span className="text-[11px] text-muted-foreground">hari</span>
                    </div>
                  </div>
                </div>

                {/* Motion Sensitivity — Easy 3-Level Selector (Only shown if Motion is ON) */}
                {motionEnabled && (
                  <div className="p-4 rounded-xl bg-secondary/40 border border-border space-y-2.5">
                    <Label>Sensitivitas Deteksi Gerakan</Label>
                    <div className="grid grid-cols-3 gap-2">
                      {[
                        { label: 'Rendah', desc: 'Gerakan besar saja', val: 0.15 },
                        { label: 'Sedang', desc: 'Rekomendasi', val: 0.08 },
                        { label: 'Tinggi', desc: 'Sangat peka', val: 0.04 },
                      ].map((opt) => {
                        const isSelected =
                          (opt.val === 0.15 && motionSensitivity >= 0.12) ||
                          (opt.val === 0.08 &&
                            motionSensitivity > 0.05 &&
                            motionSensitivity < 0.12) ||
                          (opt.val === 0.04 && motionSensitivity <= 0.05);
                        return (
                          <button
                            key={opt.label}
                            type="button"
                            onClick={() => setMotionSensitivity(opt.val)}
                            className={`p-2.5 rounded-xl border text-center transition-all ${
                              isSelected
                                ? 'bg-accent border-primary text-primary font-bold'
                                : 'bg-card border-border text-foreground hover:border-blue-300'
                            }`}
                          >
                            <div className="text-xs font-semibold">{opt.label}</div>
                            <div className="text-[10px] text-muted-foreground mt-0.5">
                              {opt.desc}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            <DialogFooter>
              <Button type="button" variant="secondary" onClick={() => setShowForm(false)}>
                Batal
              </Button>
              <Button type="submit">Simpan Kamera</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
};
