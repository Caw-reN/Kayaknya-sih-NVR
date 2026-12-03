import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  CloudOff,
  CloudUpload,
  ExternalLink,
  FolderSync,
  KeyRound,
  Loader2,
  RefreshCw,
  Save,
  Trash2,
  Unlink,
} from 'lucide-react';
import {
  apiFetch,
  Camera,
  formatBytes,
  GDriveAuthState,
  GDriveSettings,
  GDriveStatusReport,
} from '@/api';
import { Dropdown } from '@/components/Dropdown';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Progress } from '@/components/ui/progress';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

interface GoogleDriveBackupCardProps {
  cameras: Camera[];
}

export const GoogleDriveBackupCard: React.FC<GoogleDriveBackupCardProps> = ({ cameras }) => {
  const [status, setStatus] = useState<GDriveStatusReport | null>(null);
  const [loading, setLoading] = useState(true);

  // Editable settings state
  const [enabled, setEnabled] = useState(false);
  const [folderName, setFolderName] = useState('LiteNVR_Backup');
  const [retentionDays, setRetentionDays] = useState(14);
  const [chunkMinutes, setChunkMinutes] = useState(15);
  const [bwLimitMB, setBwLimitMB] = useState(0);
  const [selectedCamIds, setSelectedCamIds] = useState<number[]>([]);
  const [initializedForm, setInitializedForm] = useState(false);

  // Actions & feedback state
  const [saving, setSaving] = useState(false);
  const [runningNow, setRunningNow] = useState(false);
  const [cleaningDrive, setCleaningDrive] = useState(false);
  const [authStarting, setAuthStarting] = useState(false);
  const [authState, setAuthState] = useState<GDriveAuthState>({
    status: 'idle',
    auth_url: '',
    error: '',
  });
  const [showManualToken, setShowManualToken] = useState(false);
  const [manualToken, setManualToken] = useState('');
  const [savingToken, setSavingToken] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const authPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const loadStatus = async (syncForm = false) => {
    try {
      const res = await apiFetch<GDriveStatusReport>('/api/backup/gdrive/status');
      setStatus(res);
      setAuthState(res.auth);
      if (syncForm || !initializedForm) {
        setEnabled(res.settings.enabled);
        setFolderName(res.settings.folder_name || 'LiteNVR_Backup');
        setRetentionDays(res.settings.retention_days || 14);
        setChunkMinutes(res.settings.chunk_minutes || 15);
        setBwLimitMB(res.settings.bw_limit_mb || 0);
        setSelectedCamIds(res.settings.camera_ids || []);
        setInitializedForm(true);
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadStatus(true);
  }, []);

  // Poll status smoothly while backup worker is actively uploading
  useEffect(() => {
    if (!status?.is_running) return;
    const timer = setInterval(() => {
      loadStatus(false);
    }, 3500);
    return () => clearInterval(timer);
  }, [status?.is_running]);

  // Poll OAuth completion while waiting for browser sign-in
  useEffect(() => {
    if (authState.status !== 'waiting') {
      if (authPollRef.current) {
        clearInterval(authPollRef.current);
        authPollRef.current = null;
      }
      return;
    }

    authPollRef.current = setInterval(async () => {
      try {
        const res = await apiFetch<{ auth: GDriveAuthState; connected: boolean }>(
          '/api/backup/gdrive/auth/status'
        );
        setAuthState(res.auth);
        if (res.connected || res.auth.status === 'success') {
          if (authPollRef.current) {
            clearInterval(authPollRef.current);
            authPollRef.current = null;
          }
          setFeedback({ type: 'ok', text: 'Google Drive berhasil terhubung!' });
          loadStatus(true);
        } else if (res.auth.status === 'error') {
          if (authPollRef.current) {
            clearInterval(authPollRef.current);
            authPollRef.current = null;
          }
          setFeedback({ type: 'err', text: res.auth.error || 'Login Google gagal.' });
        }
      } catch {
        // ignore transient errors
      }
    }, 2000);

    return () => {
      if (authPollRef.current) {
        clearInterval(authPollRef.current);
        authPollRef.current = null;
      }
    };
  }, [authState.status]);

  const handleStartOAuth = async () => {
    setAuthStarting(true);
    setFeedback(null);
    try {
      const state = await apiFetch<GDriveAuthState>('/api/backup/gdrive/auth/start', {
        method: 'POST',
      });
      setAuthState(state);
      if (state.auth_url) {
        window.open(state.auth_url, '_blank', 'noopener,noreferrer');
      }
    } catch (err: any) {
      setFeedback({ type: 'err', text: err.message || 'Gagal memulai login Google Drive' });
    } finally {
      setAuthStarting(false);
    }
  };

  const handleCancelOAuth = async () => {
    try {
      await apiFetch('/api/backup/gdrive/auth/cancel', { method: 'POST' });
    } catch {
      // ignore
    }
    setAuthState({ status: 'idle', auth_url: '', error: '' });
  };

  const handleSaveManualToken = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualToken.trim()) return;
    setSavingToken(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ message: string }>('/api/backup/gdrive/auth/token', {
        method: 'POST',
        body: JSON.stringify({ token: manualToken.trim() }),
      });
      setManualToken('');
      setShowManualToken(false);
      setFeedback({ type: 'ok', text: res.message });
      loadStatus(true);
    } catch (err: any) {
      setFeedback({ type: 'err', text: err.message || 'Token tidak valid' });
    } finally {
      setSavingToken(false);
    }
  };

  const handleDisconnect = async () => {
    if (!window.confirm('Putuskan koneksi Google Drive? File yang sudah diunggah di Drive tetap aman.')) {
      return;
    }
    setFeedback(null);
    try {
      const res = await apiFetch<{ message: string }>('/api/backup/gdrive/disconnect', {
        method: 'POST',
      });
      setFeedback({ type: 'ok', text: res.message });
      loadStatus(true);
    } catch (err: any) {
      setFeedback({ type: 'err', text: err.message });
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const payload: GDriveSettings = {
        enabled,
        folder_name: folderName.trim() || 'LiteNVR_Backup',
        retention_days: Math.max(1, Math.min(365, Number(retentionDays) || 14)),
        chunk_minutes: chunkMinutes,
        camera_ids: selectedCamIds,
        bw_limit_mb: bwLimitMB,
      };
      const res = await apiFetch<{ settings: GDriveSettings; message: string }>(
        '/api/backup/gdrive/settings',
        {
          method: 'PUT',
          body: JSON.stringify(payload),
        }
      );
      setFolderName(res.settings.folder_name);
      setRetentionDays(res.settings.retention_days);
      setFeedback({ type: 'ok', text: res.message });
      loadStatus(false);
    } catch (err: any) {
      setFeedback({ type: 'err', text: err.message || 'Gagal menyimpan pengaturan backup' });
    } finally {
      setSaving(false);
    }
  };

  const handleRunBackupNow = async () => {
    setRunningNow(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ message: string }>('/api/backup/gdrive/run', {
        method: 'POST',
      });
      setFeedback({ type: 'ok', text: res.message });
      setTimeout(() => loadStatus(false), 1000);
    } catch (err: any) {
      setFeedback({ type: 'err', text: err.message || 'Gagal menjalankan backup' });
    } finally {
      setRunningNow(false);
    }
  };

  const handleCleanupDriveNow = async () => {
    if (
      !window.confirm(
        `Hapus permanen semua rekaman backup di Google Drive yang lebih tua dari ${retentionDays} hari?`
      )
    ) {
      return;
    }
    setCleaningDrive(true);
    setFeedback(null);
    try {
      const res = await apiFetch<{ message: string }>('/api/backup/gdrive/cleanup', {
        method: 'POST',
      });
      setFeedback({ type: 'ok', text: res.message });
      loadStatus(false);
    } catch (err: any) {
      setFeedback({ type: 'err', text: err.message || 'Gagal membersihkan Google Drive' });
    } finally {
      setCleaningDrive(false);
    }
  };

  const toggleCameraSelection = (camId: number) => {
    setSelectedCamIds((prev) =>
      prev.includes(camId) ? prev.filter((id) => id !== camId) : [...prev, camId]
    );
  };

  const connected = Boolean(status?.connected);
  const quota = status?.quota;
  const quotaPct =
    quota && quota.total > 0 ? Math.min(100, (quota.used / quota.total) * 100) : 0;

  return (
    <Card className="lg:col-span-2">
      <CardHeader className="pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-accent border border-blue-100 flex items-center justify-center shrink-0">
              <Cloud className="w-5 h-5 text-primary" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle>Backup Otomatis ke Google Drive</CardTitle>
                {connected ? (
                  <Badge variant="success" className="gap-1">
                    <CheckCircle2 className="w-3 h-3" />
                    Terhubung
                  </Badge>
                ) : (
                  <Badge variant="secondary" className="gap-1">
                    <CloudOff className="w-3 h-3" />
                    Belum Terhubung
                  </Badge>
                )}
                {status?.rclone_version && (
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {status.rclone_version}
                  </Badge>
                )}
              </div>
              <CardDescription className="mt-1">
                Otomatis menggabungkan segmen rekaman menjadi MP4 siap putar, mengunggahnya ke
                Google Drive via Rclone, dan membersihkan rekaman lama sesuai batas retensi (default
                14 hari).
              </CardDescription>
            </div>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => loadStatus(false)}
            disabled={loading}
            className="text-xs text-muted-foreground"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
        </div>
      </CardHeader>

      <CardContent className="space-y-6">
        {feedback && (
          <div
            className={`p-3 rounded-xl border text-xs font-medium flex items-center gap-2 ${
              feedback.type === 'ok'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                : 'bg-red-50 border-red-200 text-red-700'
            }`}
          >
            {feedback.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        {!status?.rclone_installed && !loading && (
          <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs">
            Binary <code>bin/rclone.exe</code> belum ditemukan. Letakkan <code>rclone.exe</code> di
            folder <code>bin/</code> agar fitur backup Google Drive dapat digunakan.
          </div>
        )}

        {/* Section 1: Google Drive Connection & Quota */}
        <div className="p-4 rounded-2xl bg-secondary/40 border border-border/80 space-y-4">
          {!connected ? (
            <div className="space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h4 className="text-xs font-bold text-foreground">
                    1. Hubungkan Akun Google Drive
                  </h4>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    Klik tombol di samping untuk login akun Google Anda langsung di browser (tanpa
                    perlu membuat proyek Google Cloud Console).
                  </p>
                </div>

                {authState.status !== 'waiting' ? (
                  <Button
                    type="button"
                    onClick={handleStartOAuth}
                    disabled={authStarting || !status?.rclone_installed}
                    className="shrink-0"
                  >
                    {authStarting ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <CloudUpload className="w-4 h-4" />
                    )}
                    Hubungkan Google Drive
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleCancelOAuth}
                    className="shrink-0"
                  >
                    Batal
                  </Button>
                )}
              </div>

              {authState.status === 'waiting' && (
                <div className="p-3.5 rounded-xl bg-accent/60 border border-blue-200 space-y-2.5">
                  <div className="flex items-center gap-2 text-xs font-semibold text-primary">
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                    Menunggu Anda menyelesaikan login Google di tab browser...
                  </div>
                  {authState.auth_url && (
                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href={authState.auth_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        Buka Halaman Login Google
                      </a>
                      <span className="text-[11px] text-muted-foreground">
                        (Gunakan link ini jika tab browser tidak terbuka otomatis)
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* Manual token fallback for remote LAN administration */}
              <div className="pt-2 border-t border-border/60">
                <button
                  type="button"
                  onClick={() => setShowManualToken((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground hover:text-primary transition-colors"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  {showManualToken
                    ? 'Sembunyikan input token manual'
                    : 'Akses Admin dari PC lain? Tempel token rclone manual'}
                </button>

                {showManualToken && (
                  <form onSubmit={handleSaveManualToken} className="mt-2.5 space-y-2">
                    <p className="text-[11px] text-muted-foreground">
                      Jika login browser <code>127.0.0.1</code> tidak terbuka karena Anda membuka
                      dashboard dari PC lain, jalankan{' '}
                      <code className="px-1.5 py-0.5 rounded bg-card border border-border text-foreground">
                        bin\rclone.exe authorize &quot;drive&quot;
                      </code>{' '}
                      di PC server lalu tempel JSON token hasilnya di bawah:
                    </p>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <Input
                        type="text"
                        value={manualToken}
                        onChange={(e) => setManualToken(e.target.value)}
                        placeholder='{"access_token":"...","refresh_token":"..."}'
                        className="font-mono text-xs flex-1"
                      />
                      <Button type="submit" size="sm" disabled={savingToken || !manualToken.trim()}>
                        {savingToken ? 'Memverifikasi...' : 'Simpan Token'}
                      </Button>
                    </div>
                  </form>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-bold text-foreground flex items-center gap-2">
                    <FolderSync className="w-4 h-4 text-primary" />
                    Akun Google Drive Terhubung
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-0.5">
                    Total rekaman ter-backup:{' '}
                    <strong className="text-foreground">{status?.total_uploaded_files || 0}</strong>{' '}
                    file MP4 ({formatBytes(status?.total_uploaded_bytes || 0)})
                    {status?.last_run_at && (
                      <>
                        {' '}
                        • Cek terakhir:{' '}
                        <span className="font-mono">
                          {new Date(status.last_run_at).toLocaleTimeString('id-ID')}
                        </span>
                      </>
                    )}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleRunBackupNow}
                    disabled={runningNow || Boolean(status?.is_running)}
                  >
                    {runningNow || status?.is_running ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <CloudUpload className="w-3.5 h-3.5" />
                    )}
                    Backup Sekarang
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleCleanupDriveNow}
                    disabled={cleaningDrive}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {cleaningDrive ? 'Membersihkan...' : `Bersihkan > ${retentionDays} Hari`}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleDisconnect}
                    className="text-muted-foreground hover:text-destructive hover:border-red-200 hover:bg-red-50"
                  >
                    <Unlink className="w-3.5 h-3.5" />
                    Putuskan
                  </Button>
                </div>
              </div>

              {quota && quota.total > 0 && (
                <div className="p-3 rounded-xl bg-card border border-border/80 space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-foreground">Kuota Google Drive</span>
                    <span className="font-mono text-muted-foreground">
                      Terpakai <strong className="text-foreground">{formatBytes(quota.used)}</strong>{' '}
                      / {formatBytes(quota.total)} • Sisa{' '}
                      <strong className="text-primary">{formatBytes(quota.free)}</strong>
                    </span>
                  </div>
                  <Progress
                    value={quotaPct}
                    className="h-2 bg-slate-200"
                    indicatorClassName={quotaPct > 85 ? 'bg-destructive' : 'bg-primary'}
                  />
                </div>
              )}

              {status?.is_running && status.current_task && (
                <div className="p-3 rounded-xl bg-accent/60 border border-blue-200 flex items-center gap-2 text-xs text-primary font-medium">
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  <span>{status.current_task}</span>
                </div>
              )}

              {status?.last_error && !status.is_running && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 flex items-center gap-2 text-xs text-red-700">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>Error terakhir: {status.last_error}</span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Section 2: Backup Policy Settings */}
        <form onSubmit={handleSaveSettings} className="space-y-5">
          <div className="flex items-center justify-between p-4 rounded-2xl bg-card border border-border">
            <div>
              <div className="text-xs font-bold text-foreground">
                Aktifkan Backup Otomatis ke Google Drive
              </div>
              <p className="text-[11px] text-muted-foreground mt-0.5">
                Jika aktif, LiteNVR otomatis memeriksa setiap 2 menit dan mengunggah rekaman yang
                sudah selesai ke Google Drive secara berkala.
              </p>
            </div>
            <Switch
              checked={enabled}
              onCheckedChange={setEnabled}
              disabled={!connected}
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="gdrive-folder" className="text-xs font-semibold">
                Nama Folder di Google Drive
              </Label>
              <Input
                id="gdrive-folder"
                type="text"
                value={folderName}
                onChange={(e) => setFolderName(e.target.value)}
                placeholder="LiteNVR_Backup"
                className="font-mono text-xs"
              />
              <p className="text-[11px] text-muted-foreground">
                Struktur:{' '}
                <code className="text-foreground">
                  {folderName || 'LiteNVR_Backup'}/Nama_Kamera/2026-12-02/13-00_sd_13-15.mp4
                </code>
              </p>
            </div>

            <div className="space-y-2">
              <Label htmlFor="gdrive-retention" className="text-xs font-semibold">
                Lama Penyimpanan di Google Drive (Hari)
              </Label>
              <div className="flex items-center gap-2">
                <Input
                  id="gdrive-retention"
                  type="number"
                  min={1}
                  max={365}
                  value={retentionDays}
                  onChange={(e) => setRetentionDays(Number(e.target.value))}
                  className="w-24 font-mono text-xs"
                />
                <div className="flex items-center gap-1.5">
                  {[7, 14, 30].map((d) => (
                    <Button
                      key={d}
                      type="button"
                      size="sm"
                      variant={retentionDays === d ? 'default' : 'outline'}
                      onClick={() => setRetentionDays(d)}
                      className="h-8 px-2.5 text-[11px]"
                    >
                      {d} Hari
                    </Button>
                  ))}
                </div>
              </div>
              <p className="text-[11px] text-muted-foreground">
                File di Google Drive yang lebih tua dari <strong>{retentionDays} hari</strong>{' '}
                otomatis dihapus permanen setiap jam agar kuota Drive tidak penuh.
              </p>
            </div>

            <div className="space-y-2">
              <Label className="text-xs font-semibold">Durasi Gabungan Video per File MP4</Label>
              <Dropdown
                value={String(chunkMinutes)}
                onChange={(val) => setChunkMinutes(Number(val))}
                options={[
                  {
                    value: '15',
                    label: 'Gabung per 15 Menit (Direkomendasikan)',
                    sublabel: 'Cepat ter-backup & tetap rapi (96 file/hari/kamera)',
                  },
                  {
                    value: '30',
                    label: 'Gabung per 30 Menit',
                    sublabel: 'Seimbang antara kecepatan backup & jumlah file',
                  },
                  {
                    value: '60',
                    label: 'Gabung per 1 Jam',
                    sublabel: 'Paling rapi di Drive (24 file/hari/kamera)',
                  },
                ]}
              />
            </div>

            <div className="space-y-2">
              <Label className="text-xs font-semibold">Batas Kecepatan Upload (Bandwidth)</Label>
              <Dropdown
                value={String(bwLimitMB)}
                onChange={(val) => setBwLimitMB(Number(val))}
                options={[
                  {
                    value: '0',
                    label: 'Tanpa Batas (Maksimal)',
                    sublabel: 'Gunakan seluruh kecepatan upload internet',
                  },
                  {
                    value: '1',
                    label: 'Maksimal 1 MB/s (~8 Mbps)',
                    sublabel: 'Sangat hemat bandwidth internet',
                  },
                  {
                    value: '2',
                    label: 'Maksimal 2 MB/s (~16 Mbps)',
                    sublabel: 'Aman agar jaringan tetap lancar',
                  },
                  {
                    value: '5',
                    label: 'Maksimal 5 MB/s (~40 Mbps)',
                    sublabel: 'Cepat untuk koneksi fiber',
                  },
                  {
                    value: '10',
                    label: 'Maksimal 10 MB/s (~80 Mbps)',
                    sublabel: 'Kecepatan tinggi',
                  },
                ]}
              />
            </div>
          </div>

          {/* Camera filter chips */}
          {cameras.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold">Kamera yang Di-backup</Label>
                <span className="text-[11px] text-muted-foreground">
                  {selectedCamIds.length === 0
                    ? 'Semua kamera aktif akan di-backup'
                    : `${selectedCamIds.length} kamera dipilih`}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedCamIds([])}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-all ${
                    selectedCamIds.length === 0
                      ? 'bg-primary text-primary-foreground border-primary'
                      : 'bg-card text-muted-foreground border-border hover:border-blue-300'
                  }`}
                >
                  Semua Kamera
                </button>
                {cameras.map((cam) => {
                  const active = selectedCamIds.includes(cam.id);
                  return (
                    <button
                      key={cam.id}
                      type="button"
                      onClick={() => toggleCameraSelection(cam.id)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-all ${
                        active
                          ? 'bg-accent text-primary border-blue-400'
                          : 'bg-card text-foreground border-border hover:border-blue-300'
                      }`}
                    >
                      {cam.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex items-center justify-end pt-2 border-t border-border/70">
            <Button type="submit" disabled={saving}>
              <Save className="w-4 h-4" />
              {saving ? 'Menyimpan...' : 'Simpan Pengaturan Backup'}
            </Button>
          </div>
        </form>

        {/* Section 3: Recent Backup History */}
        <div className="space-y-2.5 pt-2 border-t border-border/70">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
              Riwayat Upload Google Drive Terakhir
            </h4>
            <span className="text-[11px] text-muted-foreground">
              Menampilkan maksimal 20 file terbaru
            </span>
          </div>

          {!status?.recent_jobs || status.recent_jobs.length === 0 ? (
            <div className="p-6 rounded-xl border border-dashed border-border text-center text-xs text-muted-foreground">
              Belum ada riwayat upload ke Google Drive. Hubungkan akun Google &amp; aktifkan backup
              otomatis di atas untuk mulai mencadangkan rekaman.
            </div>
          ) : (
            <div className="rounded-xl border border-border overflow-hidden">
              <Table>
                <TableHeader>
                  <TableRow className="bg-secondary/40 hover:bg-secondary/40">
                    <TableHead className="text-[11px]">Kamera</TableHead>
                    <TableHead className="text-[11px]">Rentang Rekaman</TableHead>
                    <TableHead className="text-[11px]">Lokasi di Google Drive</TableHead>
                    <TableHead className="text-[11px]">Ukuran</TableHead>
                    <TableHead className="text-[11px] text-right">Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {status.recent_jobs.map((job) => {
                    const start = new Date(job.window_start);
                    const end = new Date(job.window_end);
                    const dateStr = start.toLocaleDateString('id-ID', {
                      day: '2-digit',
                      month: 'short',
                    });
                    const rangeStr = `${start.toLocaleTimeString('id-ID', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}–${end.toLocaleTimeString('id-ID', {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}`;
                    return (
                      <TableRow key={job.id}>
                        <TableCell className="text-xs font-semibold text-foreground">
                          {job.camera_name || `Kamera #${job.camera_id}`}
                        </TableCell>
                        <TableCell className="text-xs font-mono text-muted-foreground whitespace-nowrap">
                          {dateStr} • {rangeStr}
                        </TableCell>
                        <TableCell
                          className="text-[11px] font-mono text-muted-foreground max-w-[260px] truncate"
                          title={job.remote_path}
                        >
                          {job.remote_path}
                        </TableCell>
                        <TableCell className="text-xs font-mono text-foreground whitespace-nowrap">
                          {formatBytes(job.file_size)}
                        </TableCell>
                        <TableCell className="text-right">
                          {job.status === 'uploaded' ? (
                            <Badge variant="success" className="text-[10px]">
                              Terunggah
                            </Badge>
                          ) : (
                            <Badge
                              variant="destructive"
                              className="text-[10px]"
                              title={job.error_msg}
                            >
                              Gagal
                            </Badge>
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
};

