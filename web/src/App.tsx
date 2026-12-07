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
} from '@/api';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { LoginPage } from '@/pages/LoginPage';
import { LiveViewPage } from '@/pages/LiveViewPage';
import { PlaybackPage } from '@/pages/PlaybackPage';
import { CamerasPage } from '@/pages/CamerasPage';
import { UsersPage } from '@/pages/UsersPage';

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
      <div className="min-h-screen bg-background flex items-center justify-center text-muted-foreground text-sm font-medium">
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
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      {/* Top Header — Clean on Mobile, Full Navigation on Desktop */}
      <header className="bg-card/95 border-b border-border/80 sticky top-0 z-30 backdrop-blur-md">
        <div className="max-w-[1600px] mx-auto px-4 sm:px-6 h-14 sm:h-16 flex items-center justify-between gap-3">
          {/* Brand & Desktop Navigation Tabs */}
          <div className="flex items-center gap-6 lg:gap-8 min-w-0">
            <div className="flex items-center gap-2.5 shrink-0">
              <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-primary flex items-center justify-center shadow-sm shadow-primary/20">
                <ShieldCheck className="w-4 h-4 sm:w-5 sm:h-5 text-primary-foreground" />
              </div>
              <div>
                <div className="text-sm font-bold text-foreground leading-tight flex items-center gap-1.5">
                  LiteNVR
                  <Badge variant="default" className="px-1.5 py-0 text-[10px] font-mono rounded-md">
                    v1.0.1
                  </Badge>
                </div>
                <div className="text-[11px] text-muted-foreground hidden sm:block">
                  Smart Video Recorder
                </div>
              </div>
            </div>

            {/* Desktop Nav (hidden on mobile; mobile uses Bottom Nav Bar) */}
            <nav className="hidden md:flex items-center gap-1.5">
              <Button
                type="button"
                variant={activeTab === 'live' ? 'default' : 'ghost'}
                size="sm"
                onClick={() => setActiveTab('live')}
                className="h-9 px-3.5 rounded-xl"
              >
                <Video className="w-4 h-4" />
                Live View
              </Button>

              <Button
                type="button"
                variant={activeTab === 'playback' ? 'default' : 'ghost'}
                size="sm"
                onClick={() => setActiveTab('playback')}
                className="h-9 px-3.5 rounded-xl"
              >
                <Film className="w-4 h-4" />
                Playback 24h
              </Button>

              {isAdmin && (
                <>
                  <Button
                    type="button"
                    variant={activeTab === 'cameras' ? 'default' : 'ghost'}
                    size="sm"
                    onClick={() => setActiveTab('cameras')}
                    className="h-9 px-3.5 rounded-xl"
                  >
                    <Settings className="w-4 h-4" />
                    Kamera ({cameras.length}/8)
                  </Button>

                  <Button
                    type="button"
                    variant={activeTab === 'users' ? 'default' : 'ghost'}
                    size="sm"
                    onClick={() => setActiveTab('users')}
                    className="h-9 px-3.5 rounded-xl"
                  >
                    <Users className="w-4 h-4" />
                    Users &amp; Storage
                  </Button>
                </>
              )}
            </nav>
          </div>

          {/* Storage Disk Capacity & User Profile */}
          <div className="flex items-center gap-2.5 sm:gap-4">
            {/* Compact Mobile Storage Pill */}
            {disk && (
              <div className="flex md:hidden items-center gap-1.5 bg-secondary/70 border border-border rounded-lg px-2 py-1 text-[10px] font-mono font-semibold text-foreground">
                <HardDrive className="w-3 h-3 text-primary shrink-0" />
                <span>{formatBytes(disk.free_bytes)}</span>
              </div>
            )}

            {/* Desktop Storage Bar */}
            {disk && (
              <div
                className="hidden md:flex items-center gap-3 bg-secondary/60 border border-border/80 rounded-xl px-3.5 py-1.5"
                title={`Lokasi Storage: ${disk.path} | Rekaman NVR: ${formatBytes(
                  disk.nvr_used_bytes
                )}`}
              >
                <HardDrive className="w-4 h-4 text-primary shrink-0" />
                <div className="w-36">
                  <div className="flex items-center justify-between text-[10px] mb-1">
                    <span className="text-muted-foreground font-medium">Storage</span>
                    <span className="font-mono text-foreground font-semibold">
                      Sisa {formatBytes(disk.free_bytes)}
                    </span>
                  </div>
                  <Progress
                    value={disk.used_percent}
                    className="h-1.5 bg-slate-200"
                    indicatorClassName={disk.used_percent > 85 ? 'bg-destructive' : 'bg-primary'}
                  />
                </div>
              </div>
            )}

            <div className="flex items-center gap-2 sm:gap-3 pl-2 sm:pl-3 border-l border-border">
              <div className="text-right hidden sm:block">
                <div className="text-xs font-semibold text-foreground">{user.username}</div>
                <div
                  className={`text-[10px] font-mono uppercase font-semibold ${
                    isAdmin ? 'text-primary' : 'text-emerald-600'
                  }`}
                >
                  {user.role}
                </div>
              </div>
              <Button
                type="button"
                variant="secondary"
                size="icon"
                onClick={handleLogout}
                title="Keluar (Logout)"
                className="h-8 w-8 sm:h-9 sm:w-9 rounded-xl"
              >
                <LogOut className="w-4 h-4" />
              </Button>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content Workspace (extra bottom padding on mobile for fixed Bottom Nav) */}
      <main className="flex-1 max-w-[1600px] w-full mx-auto px-3 py-3 sm:p-6 pb-20 md:pb-6 flex flex-col">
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
          <UsersPage
            cameras={cameras}
            systemStatus={systemStatus}
            onRefreshStatus={loadDashboardData}
          />
        )}
      </main>

      {/* Mobile Fixed Bottom Navigation Bar */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-card border-t border-border shadow-lg px-2 py-1.5">
        <div className={`grid gap-1 ${isAdmin ? 'grid-cols-4' : 'grid-cols-2'}`}>
          <button
            type="button"
            onClick={() => setActiveTab('live')}
            className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[10px] font-semibold transition-colors ${
              activeTab === 'live'
                ? 'bg-accent text-primary'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Video className="w-4 h-4" />
            <span>Live</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('playback')}
            className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[10px] font-semibold transition-colors ${
              activeTab === 'playback'
                ? 'bg-accent text-primary'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Film className="w-4 h-4" />
            <span>Playback</span>
          </button>

          {isAdmin && (
            <>
              <button
                type="button"
                onClick={() => setActiveTab('cameras')}
                className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[10px] font-semibold transition-colors ${
                  activeTab === 'cameras'
                    ? 'bg-accent text-primary'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Settings className="w-4 h-4" />
                <span>Kamera</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('users')}
                className={`flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[10px] font-semibold transition-colors ${
                  activeTab === 'users'
                    ? 'bg-accent text-primary'
                    : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Users className="w-4 h-4" />
                <span>Users</span>
              </button>
            </>
          )}
        </div>
      </nav>
    </div>
  );
};
