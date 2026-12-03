import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronRight,
  CornerLeftUp,
  Eye,
  Folder,
  FolderOpen,
  HardDrive,
  RefreshCw,
  Save,
  Shield,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { apiFetch, BrowseResult, Camera, DiskInfo, formatBytes, SystemStatus, User } from '@/api';
import { Dropdown } from '@/components/Dropdown';
import { GoogleDriveBackupCard } from '@/components/GoogleDriveBackupCard';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

interface UsersPageProps {
  cameras: Camera[];
  systemStatus: SystemStatus | null;
  onRefreshStatus: () => void;
}

export const UsersPage: React.FC<UsersPageProps> = ({
  cameras,
  systemStatus,
  onRefreshStatus,
}) => {
  const [users, setUsers] = useState<User[]>([]);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'admin' | 'viewer'>('viewer');
  const [error, setError] = useState('');

  // Storage Disk & Custom Path state
  const [disks, setDisks] = useState<DiskInfo[]>([]);
  const [storagePathInput, setStoragePathInput] = useState('');
  const [savingPath, setSavingPath] = useState(false);
  const [pathFeedback, setPathFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null
  );

  // Visual Folder Browser Dialog state
  const [browseOpen, setBrowseOpen] = useState(false);
  const [browseData, setBrowseData] = useState<BrowseResult | null>(null);
  const [browseLoading, setBrowseLoading] = useState(false);
  const [browseError, setBrowseError] = useState('');

  const [cleaning, setCleaning] = useState(false);
  const [cleanupMsg, setCleanupMsg] = useState('');

  const loadUsers = async () => {
    try {
      const list = await apiFetch<User[]>('/api/users');
      setUsers(list);
    } catch {
      // ignore
    }
  };

  const loadDisks = async () => {
    try {
      const res = await apiFetch<{ current_path: string; disks: DiskInfo[] }>('/api/storage/disks');
      setDisks(res.disks || []);
      if (res.current_path) {
        setStoragePathInput((prev) => prev || res.current_path);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadUsers();
    loadDisks();
  }, []);

  useEffect(() => {
    if (systemStatus?.storage?.path && !storagePathInput) {
      setStoragePathInput(systemStatus.storage.path);
    }
  }, [systemStatus?.storage?.path]);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      await apiFetch('/api/users', {
        method: 'POST',
        body: JSON.stringify({ username, password, role }),
      });
      setUsername('');
      setPassword('');
      setRole('viewer');
      loadUsers();
    } catch (err: any) {
      setError(err.message || 'Gagal menambah user');
    }
  };

  const handleDeleteUser = async (u: User) => {
    if (!window.confirm(`Hapus akun "${u.username}" (${u.role})?`)) return;
    try {
      await apiFetch(`/api/users/${u.id}`, { method: 'DELETE' });
      loadUsers();
    } catch (err: any) {
      alert(err.message);
    }
  };

  const handleSaveStoragePath = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setSavingPath(true);
    setPathFeedback(null);
    try {
      const res = await apiFetch<{ path: string; message: string }>('/api/storage/path', {
        method: 'PUT',
        body: JSON.stringify({ path: storagePathInput }),
      });
      setStoragePathInput(res.path);
      setPathFeedback({ type: 'ok', text: res.message });
      onRefreshStatus();
      loadDisks();
    } catch (err: any) {
      setPathFeedback({ type: 'err', text: err.message || 'Gagal mengubah lokasi penyimpanan' });
    } finally {
      setSavingPath(false);
    }
  };

  const openFolderBrowser = async (targetDir?: string) => {
    setBrowseOpen(true);
    await fetchBrowseDir(targetDir || storagePathInput || systemStatus?.storage?.path || '');
  };

  const fetchBrowseDir = async (dir: string) => {
    setBrowseLoading(true);
    setBrowseError('');
    try {
      const res = await apiFetch<BrowseResult>(
        `/api/storage/browse?dir=${encodeURIComponent(dir)}`
      );
      setBrowseData(res);
    } catch (err: any) {
      setBrowseError(err.message || 'Tidak dapat membaca folder');
    } finally {
      setBrowseLoading(false);
    }
  };

  const handleRunCleanup = async () => {
    setCleaning(true);
    setCleanupMsg('');
    try {
      const res = await apiFetch<{ deleted_segments: number }>('/api/storage/cleanup', {
        method: 'POST',
      });
      setCleanupMsg(`Berhasil membersihkan ${res.deleted_segments} segmen rekaman kadaluarsa.`);
      onRefreshStatus();
    } catch (err: any) {
      setCleanupMsg(err.message);
    } finally {
      setCleaning(false);
    }
  };

  const disk = systemStatus?.storage;
  const activePathLower = (disk?.path || '').toLowerCase();

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {/* Left Column: User & Role Management */}
      <Card className="h-fit">
        <CardHeader className="pb-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-accent border border-blue-100 flex items-center justify-center shrink-0">
              <Users className="w-5 h-5 text-primary" />
            </div>
            <div>
              <CardTitle>Manajemen Pengguna (Role Admin &amp; Viewer)</CardTitle>
              <CardDescription className="mt-1">
                <strong>Admin</strong> memiliki akses penuh konfigurasi kamera &amp; storage.{' '}
                <strong>Viewer</strong> hanya dapat memantau Live View &amp; memutar Playback.
              </CardDescription>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-5">
          {error && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-600 text-xs font-medium">
              {error}
            </div>
          )}

          <form onSubmit={handleCreateUser} className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
            <Input
              type="text"
              required
              placeholder="Username baru"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
            <Input
              type="password"
              required
              placeholder="Password (min 4)"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <Dropdown
              value={role}
              onChange={(val) => setRole(val as 'admin' | 'viewer')}
              options={[
                {
                  value: 'viewer',
                  label: 'Role: Viewer',
                  sublabel: 'Hanya Live View & Playback',
                },
                {
                  value: 'admin',
                  label: 'Role: Admin',
                  sublabel: 'Akses penuh kamera & storage',
                },
              ]}
            />
            <Button type="submit" className="w-full">
              <UserPlus className="w-4 h-4" />
              Tambah
            </Button>
          </form>

          <div className="divide-y divide-border/70 border border-border rounded-xl overflow-hidden text-xs">
            {users.map((u) => (
              <div
                key={u.id}
                className="flex items-center justify-between px-4 py-3 bg-card hover:bg-secondary/40 transition-colors"
              >
                <div className="flex items-center gap-3">
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                      u.role === 'admin'
                        ? 'bg-accent text-primary'
                        : 'bg-secondary text-muted-foreground'
                    }`}
                  >
                    {u.role === 'admin' ? (
                      <Shield className="w-4 h-4" />
                    ) : (
                      <Eye className="w-4 h-4" />
                    )}
                  </div>
                  <div>
                    <div className="font-bold text-foreground">{u.username}</div>
                    <Badge
                      variant={u.role === 'admin' ? 'default' : 'secondary'}
                      className="mt-0.5 uppercase font-mono text-[10px] px-1.5 py-0 rounded-md"
                    >
                      {u.role}
                    </Badge>
                  </div>
                </div>

                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  onClick={() => handleDeleteUser(u)}
                  title="Hapus User"
                  className="text-muted-foreground hover:text-destructive hover:bg-red-50 hover:border-red-200"
                >
                  <Trash2 className="w-4 h-4" />
                </Button>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Right Column: Storage Disk Selection, Folder Path & Retention */}
      <Card>
        <CardHeader className="pb-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-accent border border-blue-100 flex items-center justify-center shrink-0">
              <HardDrive className="w-5 h-5 text-primary" />
            </div>
            <div>
              <CardTitle>Lokasi Penyimpanan Video &amp; Disk</CardTitle>
              <CardDescription className="mt-1">
                Pilih drive/disk atau folder tujuan tempat menyimpan rekaman MP4 24/7.
              </CardDescription>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-5">
          {/* Active Storage Capacity Summary */}
          {disk && (
            <div className="p-4 sm:p-5 rounded-2xl bg-secondary/50 border border-border space-y-3.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span
                  className="text-foreground font-mono font-semibold truncate"
                  title={disk.path}
                >
                  {disk.path}
                </span>
                <Badge variant={disk.used_percent > 85 ? 'destructive' : 'default'} className="shrink-0">
                  {disk.used_percent.toFixed(1)}% Terpakai
                </Badge>
              </div>

              <Progress
                value={disk.used_percent}
                className="h-2.5 bg-slate-200"
                indicatorClassName={disk.used_percent > 85 ? 'bg-destructive' : 'bg-primary'}
              />

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-1 text-xs">
                <div className="p-3 rounded-xl bg-card border border-border flex sm:block items-center justify-between">
                  <div className="text-[11px] text-muted-foreground">Total Kapasitas</div>
                  <div className="text-sm font-bold text-foreground sm:mt-0.5">
                    {formatBytes(disk.total_bytes)}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-card border border-border flex sm:block items-center justify-between">
                  <div className="text-[11px] text-muted-foreground">Sisa Ruang (Free)</div>
                  <div className="text-sm font-bold text-emerald-600 sm:mt-0.5">
                    {formatBytes(disk.free_bytes)}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-card border border-border flex sm:block items-center justify-between">
                  <div className="text-[11px] text-muted-foreground">Rekaman NVR</div>
                  <div className="text-sm font-bold text-primary sm:mt-0.5">
                    {formatBytes(disk.nvr_used_bytes)}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Available Disks Picker */}
          {disks.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <Label>Pilih Disk / Drive yang Tersedia</Label>
                <span className="text-[11px] text-muted-foreground">
                  Klik drive untuk memilih
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {disks.map((d) => {
                  const isCurrentDrive = activePathLower.startsWith(d.mount.toLowerCase());
                  const isSelectedInInput = storagePathInput
                    .toLowerCase()
                    .startsWith(d.mount.toLowerCase());
                  return (
                    <button
                      key={d.mount}
                      type="button"
                      onClick={() => {
                        setStoragePathInput(d.suggested_path);
                        setPathFeedback(null);
                      }}
                      className={`p-3 rounded-xl border text-left transition-all space-y-2 ${
                        isSelectedInInput
                          ? 'bg-accent border-primary ring-2 ring-primary/15'
                          : 'bg-card border-border hover:border-blue-300 hover:bg-secondary/30'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <HardDrive
                            className={`w-4 h-4 shrink-0 ${
                              isSelectedInInput ? 'text-primary' : 'text-muted-foreground'
                            }`}
                          />
                          <span className="text-xs font-bold text-foreground truncate">
                            {d.label}
                          </span>
                        </div>
                        {isCurrentDrive && (
                          <Badge variant="success" className="text-[10px] px-1.5 py-0">
                            Aktif
                          </Badge>
                        )}
                      </div>

                      <Progress
                        value={d.used_percent}
                        className="h-1.5 bg-slate-200"
                        indicatorClassName={d.used_percent > 85 ? 'bg-destructive' : 'bg-primary'}
                      />

                      <div className="flex items-center justify-between text-[10px] font-mono text-muted-foreground">
                        <span>Sisa {formatBytes(d.free_bytes)}</span>
                        <span>Total {formatBytes(d.total_bytes)}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Custom Folder Path Input + Browse + Save */}
          <form onSubmit={handleSaveStoragePath} className="space-y-2.5">
            <Label htmlFor="storage-path-input">Path Folder Penyimpanan Video</Label>
            <div className="flex flex-col sm:flex-row gap-2">
              <Input
                id="storage-path-input"
                type="text"
                required
                value={storagePathInput}
                onChange={(e) => setStoragePathInput(e.target.value)}
                placeholder="Contoh: D:\LiteNVR_Storage"
                className="font-mono flex-1"
              />
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => openFolderBrowser()}
                  className="flex-1 sm:flex-none"
                >
                  <FolderOpen className="w-4 h-4 text-primary" />
                  Jelajah
                </Button>
                <Button
                  type="submit"
                  disabled={savingPath || !storagePathInput.trim()}
                  className="flex-1 sm:flex-none"
                >
                  <Save className="w-4 h-4" />
                  {savingPath ? 'Menyimpan...' : 'Simpan'}
                </Button>
              </div>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Rekaman lama di lokasi sebelumnya tetap bisa diputar di Playback. Segmen rekaman
              berikutnya otomatis masuk ke folder baru.
            </p>

            {pathFeedback && (
              <div
                className={`p-3 rounded-xl text-xs font-medium flex items-center gap-2 border ${
                  pathFeedback.type === 'ok'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                    : 'bg-red-50 border-red-200 text-red-600'
                }`}
              >
                {pathFeedback.type === 'ok' && <CheckCircle2 className="w-4 h-4 shrink-0" />}
                <span>{pathFeedback.text}</span>
              </div>
            )}
          </form>

          {/* Retention Cleanup Box */}
          <div className="p-4 rounded-2xl bg-secondary/50 border border-border flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
            <div className="text-xs">
              <div className="font-bold text-foreground">Pembersihan Retensi Otomatis</div>
              <div className="text-muted-foreground mt-0.5">
                Worker berjalan setiap 10 menit untuk menghapus segmen MP4 yang melewati batas hari
                retensi tiap kamera.
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              disabled={cleaning}
              onClick={handleRunCleanup}
              className="text-primary shrink-0 w-full sm:w-auto"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${cleaning ? 'animate-spin' : ''}`} />
              Jalankan Cleanup
            </Button>
          </div>

          {cleanupMsg && (
            <div className="p-3 rounded-xl bg-accent border border-blue-200 text-accent-foreground text-xs font-medium">
              {cleanupMsg}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Full-width Bottom Card: Automatic Google Drive Backup (Rclone + 14-Day Retention) */}
      <GoogleDriveBackupCard cameras={cameras} />

      {/* Folder Browser Dialog (shadcn/ui) */}
      <Dialog open={browseOpen} onOpenChange={setBrowseOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FolderOpen className="w-5 h-5 text-primary" />
              Pilih Folder Penyimpanan
            </DialogTitle>
            <DialogDescription>
              Pilih drive atau telusuri subfolder di komputer server tempat menyimpan video rekaman.
            </DialogDescription>
          </DialogHeader>

          {/* Quick Drive Switcher Pills */}
          {disks.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {disks.map((d) => (
                <Button
                  key={d.mount}
                  type="button"
                  variant={
                    browseData?.current_path.toLowerCase().startsWith(d.mount.toLowerCase())
                      ? 'default'
                      : 'outline'
                  }
                  size="sm"
                  onClick={() => fetchBrowseDir(d.mount)}
                  className="h-7 px-2.5 font-mono text-[11px]"
                >
                  <HardDrive className="w-3 h-3" />
                  {d.mount} ({formatBytes(d.free_bytes)})
                </Button>
              ))}
            </div>
          )}

          {/* Current Path Bar + Up Button */}
          <div className="flex items-center gap-2 p-2.5 rounded-xl bg-secondary/60 border border-border">
            <Button
              type="button"
              variant="outline"
              size="icon"
              disabled={!browseData?.parent_path || browseLoading}
              onClick={() => browseData?.parent_path && fetchBrowseDir(browseData.parent_path)}
              title="Naik ke folder atas"
              className="h-7 w-7 shrink-0"
            >
              <CornerLeftUp className="w-3.5 h-3.5" />
            </Button>
            <div className="text-xs font-mono font-semibold text-foreground truncate">
              {browseData?.current_path || storagePathInput}
            </div>
          </div>

          {browseError && (
            <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-600 text-xs">
              {browseError}
            </div>
          )}

          {/* Subdirectory List */}
          <div className="border border-border rounded-xl max-h-60 overflow-y-auto divide-y divide-border/60 bg-card">
            {browseLoading ? (
              <div className="p-6 text-center text-xs text-muted-foreground">Memuat folder...</div>
            ) : browseData && browseData.directories.length === 0 ? (
              <div className="p-6 text-center text-xs text-muted-foreground">
                Tidak ada subfolder di dalam direktori ini.
              </div>
            ) : (
              browseData?.directories.map((dir) => (
                <button
                  key={dir.path}
                  type="button"
                  onClick={() => fetchBrowseDir(dir.path)}
                  className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-accent/60 transition-colors"
                >
                  <span className="flex items-center gap-2.5 min-w-0 text-xs font-medium text-foreground">
                    <Folder className="w-4 h-4 text-primary shrink-0" />
                    <span className="truncate">{dir.name}</span>
                  </span>
                  <ChevronRight className="w-4 h-4 text-muted-foreground shrink-0" />
                </button>
              ))
            )}
          </div>

          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => setBrowseOpen(false)}>
              Batal
            </Button>
            <Button
              type="button"
              disabled={!browseData?.current_path}
              onClick={() => {
                if (browseData?.current_path) {
                  setStoragePathInput(browseData.current_path);
                  setPathFeedback(null);
                  setBrowseOpen(false);
                }
              }}
            >
              Pilih Folder Ini
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
