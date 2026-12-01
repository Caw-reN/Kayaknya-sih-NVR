import React, { useEffect, useState } from 'react';
import {
  Film,
  HardDrive,
  LogOut,
  Settings,
  ShieldCheck,
  Users,
  Video,
} from 'lucide-react';
import {
  apiFetch,
  Camera,
  clearToken,
  formatBytes,
  getToken,
  SystemStatus,
  User,
} from './api';
import { LoginPage } from './pages/LoginPage';
import { LiveViewPage } from './pages/LiveViewPage';
import { PlaybackPage } from './pages/PlaybackPage';
import { CamerasPage } from './pages/CamerasPage';
import { UsersPage } from './pages/UsersPage';

type TabKey = 'live' | 'playback' | 'cameras' | 'users';

export const App: React.FC = () => {
  const [user, setUser] = useState<User | null>(null);
  const [authChecking, setAuthChecking] = useState<boolean>(true);
  const [activeTab, setActiveTab] = useState<TabKey>('live');
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);

  const loadDashboardData = async () => {
    try {
      const [cams, status] = await Promise.all([
        apiFetch<Camera[]>('/api/cameras'),
        apiFetch<SystemStatus>('/api/system/status'),
      ]);
      setCameras(cams || []);
      setSystemStatus(status);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    const token = getToken();
    if (!token) {
      setAuthChecking(false);
      return;
    }
    apiFetch<User>('/api/auth/me')
      .then((u) => {
        setUser(u);
        loadDashboardData();
      })
      .catch(() => {
        clearToken();
        setUser(null);
      })
      .finally(() => setAuthChecking(false));
  }, []);

  useEffect(() => {
    if (!user) return;
    loadDashboardData();
    const interval = setInterval(loadDashboardData, 10000);
    return () => clearInterval(interval);
  }, [user]);

  const handleLogout = () => {
    clearToken();
    setUser(null);
    setActiveTab('live');
  };

  if (authChecking) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-slate-500 text-sm font-medium">
        Memuat LiteNVR Dashboard...
      </div>
    );
  }

  if (!user) {
    return <LoginPage onLoginSuccess={(u) => setUser(u)} />;
  }

  const isAdmin = user.role === 'admin';
  const disk = systemStatus?.storage;

  return (
    <div className="min-h-screen bg-slate-50/70 text-slate-800 flex flex-col">
      {/* Minimalist White Top Header with Blue Accents */}
      <header className="bg-white/95 border-b border-slate-200/80 sticky top-0 z-30 backdrop-blur-md">
        <div className="max-w-[1600px] mx-auto px-6 h-16 flex items-center justify-between gap-4">
          {/* Brand & Main Navigation Tabs */}
          <div className="flex items-center gap-8">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-blue-600 flex items-center justify-center shadow-sm shadow-blue-600/20">
                <ShieldCheck className="w-5 h-5 text-white" />
              </div>
              <div>
                <div className="text-sm font-bold text-slate-900 leading-tight flex items-center gap-1.5">
                  LiteNVR
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded-md bg-blue-50 text-blue-600 border border-blue-200/60 font-semibold">
                    v1.0
                  </span>
                </div>
                <div className="text-[11px] text-slate-500 hidden sm:block">
                  Smart Video Recorder
                </div>
              </div>
            </div>

            <nav className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setActiveTab('live')}
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all ${activeTab === 'live'
                    ? 'bg-blue-600 text-white shadow-sm shadow-blue-600/20'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                  }`}
              >
                <Video className="w-4 h-4" />
                Live View
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('playback')}
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all ${activeTab === 'playback'
                    ? 'bg-blue-600 text-white shadow-sm shadow-blue-600/20'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                  }`}
              >
                <Film className="w-4 h-4" />
                Playback 24h
              </button>

              {isAdmin && (
                <>
                  <button
                    type="button"
                    onClick={() => setActiveTab('cameras')}
                    className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all ${activeTab === 'cameras'
                        ? 'bg-blue-600 text-white shadow-sm shadow-blue-600/20'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                      }`}
                  >
                    <Settings className="w-4 h-4" />
                    Kamera ({cameras.length}/8)
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveTab('users')}
                    className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold transition-all ${activeTab === 'users'
                        ? 'bg-blue-600 text-white shadow-sm shadow-blue-600/20'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                      }`}
                  >
                    <Users className="w-4 h-4" />
                    Users & Storage
                  </button>
                </>
              )}
            </nav>
          </div>

          {/* Storage Disk Capacity Bar & User Profile */}
          <div className="flex items-center gap-4">
            {disk && (
              <div
                className="hidden md:flex items-center gap-3 bg-slate-50 border border-slate-200/80 rounded-xl px-3.5 py-1.5"
                title={`Lokasi Storage: ${disk.path} | Rekaman NVR: ${formatBytes(
                  disk.nvr_used_bytes
                )}`}
              >
                <HardDrive className="w-4 h-4 text-blue-600 shrink-0" />
                <div className="w-36">
                  <div className="flex items-center justify-between text-[10px] mb-1">
                    <span className="text-slate-500 font-medium">Storage</span>
                    <span className="font-mono text-slate-700 font-semibold">
                      Sisa {formatBytes(disk.free_bytes)}
                    </span>
                  </div>
                  <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                    <div
                      style={{ width: `${Math.min(100, disk.used_percent)}%` }}
                      className={`h-full rounded-full ${disk.used_percent > 85 ? 'bg-red-500' : 'bg-blue-600'
                        }`}
                    />
                  </div>
                </div>
              </div>
            )}

            <div className="flex items-center gap-3 pl-3 border-l border-slate-200">
              <div className="text-right hidden sm:block">
                <div className="text-xs font-semibold text-slate-900">{user.username}</div>
                <div
                  className={`text-[10px] font-mono uppercase font-semibold ${isAdmin ? 'text-blue-600' : 'text-emerald-600'
                    }`}
                >
                  {user.role}
                </div>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                title="Keluar (Logout)"
                className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200/80 text-slate-600 hover:text-slate-900 transition-colors"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content Workspace */}
      <main className="flex-1 max-w-[1600px] w-full mx-auto p-6 flex flex-col">
        {activeTab === 'live' && (
          <LiveViewPage
            cameras={cameras}
            systemStatus={systemStatus}
            isAdmin={isAdmin}
            onNavigateCameras={() => setActiveTab('cameras')}
          />
        )}

        {activeTab === 'playback' && <PlaybackPage cameras={cameras} isAdmin={isAdmin} />}

        {activeTab === 'cameras' && isAdmin && (
          <CamerasPage cameras={cameras} onRefresh={loadDashboardData} />
        )}

        {activeTab === 'users' && isAdmin && (
          <UsersPage systemStatus={systemStatus} onRefreshStatus={loadDashboardData} />
        )}
      </main>
    </div>
  );
};
