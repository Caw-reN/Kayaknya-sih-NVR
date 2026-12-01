import React, { useEffect, useState } from 'react';
import { HardDrive, Trash2, UserPlus, Users, Shield, Eye, RefreshCw } from 'lucide-react';
import { apiFetch, formatBytes, SystemStatus, User } from '../api';
import { Dropdown } from '../components/Dropdown';

interface UsersPageProps {
  systemStatus: SystemStatus | null;
  onRefreshStatus: () => void;
}

export const UsersPage: React.FC<UsersPageProps> = ({ systemStatus, onRefreshStatus }) => {
  const [users, setUsers] = useState<User[]>([]);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'admin' | 'viewer'>('viewer');
  const [error, setError] = useState('');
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

  useEffect(() => {
    loadUsers();
  }, []);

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

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {/* User & Role Management (Admin & Viewer) */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-6 space-y-5 shadow-xs">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-blue-50 flex items-center justify-center shrink-0">
            <Users className="w-5 h-5 text-blue-600" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Manajemen Pengguna (Role Admin & Viewer)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              <strong>Admin</strong> memiliki akses penuh konfigurasi kamera & storage.{' '}
              <strong>Viewer</strong> hanya dapat memantau Live View & memutar Playback.
            </p>
          </div>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-600 text-xs font-medium">
            {error}
          </div>
        )}

        <form onSubmit={handleCreateUser} className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 text-xs">
          <input
            type="text"
            required
            placeholder="Username baru"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            className="px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:bg-white focus:border-blue-600"
          />
          <input
            type="password"
            required
            placeholder="Password (min 4)"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:bg-white focus:border-blue-600"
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
          <button
            type="submit"
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold shadow-sm shadow-blue-600/20 transition-all"
          >
            <UserPlus className="w-4 h-4" />
            Tambah
          </button>
        </form>

        <div className="divide-y divide-slate-100 border border-slate-200/80 rounded-xl overflow-hidden text-xs">
          {users.map((u) => (
            <div
              key={u.id}
              className="flex items-center justify-between px-4 py-3 bg-white hover:bg-slate-50/80 transition-colors"
            >
              <div className="flex items-center gap-3">
                <div
                  className={`w-8 h-8 rounded-lg flex items-center justify-center ${
                    u.role === 'admin' ? 'bg-blue-50 text-blue-600' : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {u.role === 'admin' ? (
                    <Shield className="w-4 h-4" />
                  ) : (
                    <Eye className="w-4 h-4" />
                  )}
                </div>
                <div>
                  <div className="font-bold text-slate-900">{u.username}</div>
                  <div className="text-[11px] text-slate-500 uppercase font-mono">{u.role}</div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => handleDeleteUser(u)}
                className="p-2 rounded-xl bg-red-50 hover:bg-red-100 text-red-600 transition-colors"
                title="Hapus User"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Storage Disk Capacity & Retention Policies */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-6 space-y-5 shadow-xs">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-blue-50 flex items-center justify-center shrink-0">
            <HardDrive className="w-5 h-5 text-blue-600" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Kapasitas Storage Disk & Pemeliharaan Retensi
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Informasi ruang penyimpanan disk lokal tempat segmen MP4 5 menit disimpan.
            </p>
          </div>
        </div>

        {disk && (
          <div className="p-5 rounded-2xl bg-slate-50/80 border border-slate-200/80 space-y-3.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-500 font-mono truncate max-w-[70%]">{disk.path}</span>
              <span className="font-bold text-blue-600">
                {disk.used_percent.toFixed(1)}% Terpakai
              </span>
            </div>

            <div className="w-full h-3 bg-slate-200 rounded-full overflow-hidden">
              <div
                style={{ width: `${Math.min(100, disk.used_percent)}%` }}
                className={`h-full rounded-full transition-all ${
                  disk.used_percent > 85 ? 'bg-red-500' : 'bg-blue-600'
                }`}
              />
            </div>

            <div className="grid grid-cols-3 gap-3 pt-1 text-xs">
              <div className="p-3 rounded-xl bg-white border border-slate-200/80">
                <div className="text-[11px] text-slate-500">Total Kapasitas</div>
                <div className="text-sm font-bold text-slate-900 mt-0.5">
                  {formatBytes(disk.total_bytes)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-white border border-slate-200/80">
                <div className="text-[11px] text-slate-500">Sisa Ruang (Free)</div>
                <div className="text-sm font-bold text-emerald-600 mt-0.5">
                  {formatBytes(disk.free_bytes)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-white border border-slate-200/80">
                <div className="text-[11px] text-slate-500">Rekaman NVR</div>
                <div className="text-sm font-bold text-blue-600 mt-0.5">
                  {formatBytes(disk.nvr_used_bytes)}
                </div>
              </div>
            </div>
          </div>
        )}

        <div className="p-4 rounded-2xl bg-slate-50/80 border border-slate-200/80 flex items-center justify-between gap-4">
          <div className="text-xs">
            <div className="font-bold text-slate-900">Pembersihan Retensi Otomatis</div>
            <div className="text-slate-500 mt-0.5">
              Worker berjalan setiap 10 menit untuk menghapus segmen MP4 yang melewati batas hari
              retensi tiap kamera.
            </div>
          </div>
          <button
            type="button"
            disabled={cleaning}
            onClick={handleRunCleanup}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white border border-slate-200 hover:border-blue-300 text-blue-600 text-xs font-semibold shadow-2xs shrink-0 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${cleaning ? 'animate-spin' : ''}`} />
            Jalankan Cleanup Sekarang
          </button>
        </div>

        {cleanupMsg && (
          <div className="p-3 rounded-xl bg-blue-50 border border-blue-200 text-blue-700 text-xs font-medium">
            {cleanupMsg}
          </div>
        )}
      </div>
    </div>
  );
};
