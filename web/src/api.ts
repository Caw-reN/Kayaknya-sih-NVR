export interface User {
  id: number;
  username: string;
  role: 'admin' | 'viewer';
  created_at?: string;
}

export interface Camera {
  id: number;
  name: string;
  brand_preset: string;
  ip_address: string;
  rtsp_port: number;
  rtsp_username: string;
  rtsp_password?: string;
  main_stream_url: string;
  sub_stream_url: string;
  enabled: boolean;
  record_enabled: boolean;
  motion_enabled: boolean;
  motion_sensitivity: number;
  retention_days: number;
  status: 'online' | 'offline' | 'recording';
  audio_enabled: boolean;
  last_seen_at: string;
}

export interface BrandPreset {
  id: string;
  name: string;
  default_port: number;
  main_template: string;
  sub_template: string;
  description: string;
}

export interface DiskStats {
  path: string;
  total_bytes: number;
  used_bytes: number;
  free_bytes: number;
  nvr_used_bytes: number;
  used_percent: number;
}

export interface DiskInfo {
  mount: string;
  label: string;
  type: string;
  suggested_path: string;
  total_bytes: number;
  free_bytes: number;
  used_percent: number;
}

export interface DirEntry {
  name: string;
  path: string;
}

export interface BrowseResult {
  current_path: string;
  parent_path: string;
  directories: DirEntry[];
}

export interface SystemStatus {
  storage: DiskStats;
  go2rtc_url: string;
  go2rtc_available: boolean;
  ffmpeg_installed: boolean;
  segment_minutes: number;
  cameras_total: number;
  cameras_online: number;
  cameras_rec: number;
  server_time: string;
}

export interface RecordingSegment {
  id: number;
  camera_id: number;
  file_path: string;
  start_time: string;
  end_time: string;
  duration_sec: number;
  size_bytes: number;
}

export interface MotionEvent {
  id: number;
  camera_id: number;
  start_time: string;
  end_time: string;
  intensity: number;
}

export interface TimelineResponse {
  camera_id: number;
  date: string;
  day_start: string;
  day_end: string;
  segments: RecordingSegment[];
  motion_events: MotionEvent[];
}

export interface GDriveSettings {
  enabled: boolean;
  folder_name: string;
  retention_days: number;
  chunk_minutes: number;
  camera_ids: number[];
  bw_limit_mb: number;
}

export interface DriveQuota {
  total: number;
  used: number;
  free: number;
  trashed: number;
}

export interface GDriveAuthState {
  status: 'idle' | 'waiting' | 'success' | 'error';
  auth_url: string;
  error: string;
}

export interface BackupJob {
  id: number;
  camera_id: number;
  camera_name: string;
  window_start: string;
  window_end: string;
  remote_path: string;
  file_size: number;
  segment_count: number;
  status: string;
  error_msg: string;
  created_at: string;
}

export interface GDriveStatusReport {
  rclone_installed: boolean;
  rclone_version: string;
  connected: boolean;
  settings: GDriveSettings;
  quota?: DriveQuota;
  is_running: boolean;
  current_task: string;
  last_run_at: string;
  last_cleanup_at: string;
  last_error: string;
  total_uploaded_files: number;
  total_uploaded_bytes: number;
  recent_jobs: BackupJob[];
  auth: GDriveAuthState;
}

const TOKEN_KEY = 'litenvr_token';

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
}

export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const res = await fetch(path, { ...options, headers });
  if (res.status === 401) {
    clearToken();
    throw new Error('Unauthorized');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `HTTP Error ${res.status}`);
  }
  return data as T;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 GB';
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) {
    return `${gb.toFixed(1)} GB`;
  }
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} MB`;
}

