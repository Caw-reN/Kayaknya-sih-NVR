import React, { useEffect, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Clock,
  Edit3,
  Plus,
  Radio,
  Settings2,
  Trash2,
  Video,
  Volume2,
  Wifi,
  XCircle,
} from 'lucide-react';
import { apiFetch, BrandPreset, Camera } from '../api';
import { Dropdown } from '../components/Dropdown';

function extractStreamPath(rawUrl: string): string {
  if (!rawUrl) return '-';
  try {
    const parsed = new URL(rawUrl);
    return (parsed.pathname + parsed.search) || '/';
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

  // Automatically build Main-Stream & Sub-Stream RTSP URLs when using a Brand Preset wizard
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
    setName(`Kamera ${cameras.length + 1}`);
    setBrandPreset('hikvision');
    setIpAddress('192.168.1.64');
    setRtspPort(554);
    setRtspUsername('admin');
    setRtspPassword('12345');
    setEnabled(true);
    setRecordEnabled(true);
    setMotionEnabled(true);
    setMotionSensitivity(0.08);
    setRetentionDays(7);
    setAudioEnabled(true);
    setTestResult(null);
    setFormError('');
    setShowForm(true);

    setMainStreamUrl('rtsp://admin:12345@192.168.1.64:554/Streaming/Channels/101');
    setSubStreamUrl('rtsp://admin:12345@192.168.1.64:554/Streaming/Channels/102');
  };

  const openEditModal = (cam: Camera) => {
    setEditingId(cam.id);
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
      <div className="flex flex-wrap items-center justify-between gap-4 bg-white border border-slate-200/90 rounded-2xl px-6 py-4 shadow-xs">
        <div className="flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-blue-50 border border-blue-100 flex items-center justify-center shrink-0">
            <Settings2 className="w-5 h-5 text-blue-600" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">Manajemen Kamera RTSP</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Kelola sumber Dual-Stream (Main & Sub), kebijakan retensi penyimpanan, dan deteksi
              gerakan tiap kamera.
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={cameras.length >= 8}
          onClick={openAddModal}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white font-semibold text-xs shadow-sm shadow-blue-600/20 transition-all"
        >
          <Plus className="w-4 h-4" />
          Tambah Kamera RTSP
        </button>
      </div>

      {/* Compact Overview Metric Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-white border border-slate-200/90 rounded-2xl px-5 py-3.5 shadow-xs flex items-center justify-between">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              Kapasitas Kamera
            </div>
            <div className="text-lg font-bold text-slate-900 mt-0.5">
              {cameras.length}{' '}
              <span className="text-xs font-medium text-slate-400">/ 8 Slot</span>
            </div>
          </div>
          <div className="w-24">
            <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
              <div
                style={{ width: `${(cameras.length / 8) * 100}%` }}
                className="h-full bg-blue-600 rounded-full transition-all"
              />
            </div>
            <div className="text-[10px] text-slate-400 text-right mt-1">
              Tersisa {Math.max(0, 8 - cameras.length)} slot
            </div>
          </div>
        </div>

        <div className="bg-white border border-slate-200/90 rounded-2xl px-5 py-3.5 shadow-xs flex items-center justify-between">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              Perekaman 24/7 Aktif
            </div>
            <div className="text-lg font-bold text-slate-900 mt-0.5">
              {recordingCount}{' '}
              <span className="text-xs font-medium text-slate-400">Kamera</span>
            </div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-red-50 border border-red-100 flex items-center justify-center">
            <Radio className="w-5 h-5 text-red-500" />
          </div>
        </div>

        <div className="bg-white border border-slate-200/90 rounded-2xl px-5 py-3.5 shadow-xs flex items-center justify-between">
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
              Koneksi Jaringan
            </div>
            <div className="flex items-center gap-3 mt-1 text-xs font-semibold">
              <span className="inline-flex items-center gap-1.5 text-emerald-700">
                <span className="w-2 h-2 rounded-full bg-emerald-500" />
                {onlineCount} Online
              </span>
              <span className="inline-flex items-center gap-1.5 text-slate-400">
                <span className="w-2 h-2 rounded-full bg-slate-300" />
                {offlineCount} Offline
              </span>
            </div>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-100 flex items-center justify-center">
            <Wifi className="w-5 h-5 text-emerald-600" />
          </div>
        </div>
      </div>

      {/* Redesigned Structured Camera Table */}
      <div className="bg-white border border-slate-200/90 rounded-2xl overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse table-auto min-w-[820px]">
            <thead>
              <tr className="border-b border-slate-200/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500 bg-slate-50/90">
                <th className="py-3.5 pl-6 pr-4 w-[23%]">Kamera</th>
                <th className="py-3.5 px-4 w-[29%]">Alamat & Jalur Stream</th>
                <th className="py-3.5 px-4 w-[22%]">Retensi & Fitur</th>
                <th className="py-3.5 px-4 w-[13%]">Status</th>
                <th className="py-3.5 pl-4 pr-6 w-[13%] text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {cameras.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-14 text-center">
                    <div className="w-12 h-12 rounded-2xl bg-slate-100 flex items-center justify-center mx-auto mb-3">
                      <Video className="w-6 h-6 text-slate-400" />
                    </div>
                    <p className="text-sm font-semibold text-slate-700">
                      Belum ada kamera RTSP terdaftar
                    </p>
                    <p className="text-xs text-slate-400 mt-1">
                      Klik tombol &quot;Tambah Kamera RTSP&quot; di kanan atas untuk mulai menambahkan
                      kamera.
                    </p>
                  </td>
                </tr>
              ) : (
                cameras.map((cam) => {
                  const isActive = cam.status === 'recording' || cam.status === 'online';
                  return (
                    <tr
                      key={cam.id}
                      className="group hover:bg-blue-50/30 transition-colors align-middle"
                    >
                      {/* Column 1: Camera Identity */}
                      <td className="py-4 pl-6 pr-4">
                        <div className="flex items-center gap-3">
                          <div
                            className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border ${
                              isActive
                                ? 'bg-blue-50 border-blue-100 text-blue-600'
                                : 'bg-slate-100 border-slate-200 text-slate-400'
                            }`}
                          >
                            <Video className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="font-bold text-slate-900 text-sm truncate">
                              {cam.name}
                            </div>
                            <div className="flex items-center gap-1.5 mt-0.5">
                              <span className="uppercase text-[10px] font-semibold tracking-wide text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded">
                                {cam.brand_preset || 'custom'}
                              </span>
                              <span className="text-[11px] text-slate-400 font-mono">
                                #{cam.id}
                              </span>
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* Column 2: IP + Masked Stream Paths (No Plaintext Password Leak) */}
                      <td className="py-4 px-4">
                        <div className="font-mono font-semibold text-slate-800 text-xs">
                          {cam.ip_address || '-'}
                          <span className="text-slate-400">:{cam.rtsp_port || 554}</span>
                        </div>
                        <div className="mt-1.5 space-y-1 font-mono text-[11px]">
                          <div className="flex items-center gap-1.5 text-slate-500">
                            <span className="px-1.5 py-0.2 rounded bg-blue-50 text-blue-600 font-semibold text-[10px] shrink-0">
                              MAIN
                            </span>
                            <span className="truncate" title={extractStreamPath(cam.main_stream_url)}>
                              {extractStreamPath(cam.main_stream_url)}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 text-slate-400">
                            <span className="px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 font-semibold text-[10px] shrink-0">
                              SUB
                            </span>
                            <span className="truncate" title={extractStreamPath(cam.sub_stream_url)}>
                              {extractStreamPath(cam.sub_stream_url)}
                            </span>
                          </div>
                        </div>
                      </td>

                      {/* Column 3: Retention & Capabilities */}
                      <td className="py-4 px-4">
                        <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 mb-1.5">
                          <Clock className="w-3.5 h-3.5 text-blue-600" />
                          Retensi {cam.retention_days} Hari
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold border ${
                              cam.record_enabled
                                ? 'bg-slate-50 text-slate-700 border-slate-200'
                                : 'bg-slate-50 text-slate-400 border-slate-100 line-through'
                            }`}
                          >
                            24/7
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold border ${
                              cam.motion_enabled
                                ? 'bg-amber-50/70 text-amber-700 border-amber-200/80'
                                : 'bg-slate-50 text-slate-400 border-slate-100 line-through'
                            }`}
                          >
                            <Activity className="w-3 h-3" />
                            Motion
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-semibold border ${
                              cam.audio_enabled
                                ? 'bg-blue-50/70 text-blue-700 border-blue-200/70'
                                : 'bg-slate-50 text-slate-400 border-slate-100 line-through'
                            }`}
                          >
                            <Volume2 className="w-3 h-3" />
                            Audio
                          </span>
                        </div>
                      </td>

                      {/* Column 4: Clean Status Pill with Live Indicator */}
                      <td className="py-4 px-4">
                        {cam.status === 'recording' ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-red-50 text-red-600 border border-red-200/80">
                            <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
                            REC 24/7
                          </span>
                        ) : cam.status === 'online' ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200/80">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                            ONLINE
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-500 border border-slate-200">
                            <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
                            OFFLINE
                          </span>
                        )}
                      </td>

                      {/* Column 5: Crisp Actions */}
                      <td className="py-4 pl-4 pr-6 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditModal(cam)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-slate-200 hover:border-blue-300 hover:bg-blue-50 text-slate-700 hover:text-blue-600 font-semibold text-[11px] transition-all shadow-2xs"
                            title="Edit Konfigurasi Kamera"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDelete(cam)}
                            className="p-1.5 rounded-xl bg-white border border-slate-200 hover:border-red-200 hover:bg-red-50 text-slate-400 hover:text-red-600 transition-all shadow-2xs"
                            title="Hapus Kamera"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Clean Table Footer */}
        <div className="px-6 py-3 bg-slate-50/70 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
          <span>
            Menampilkan <strong className="text-slate-700">{cameras.length}</strong> dari maksimal{' '}
            <strong className="text-slate-700">8</strong> kamera (Skala Rumah / Personal)
          </span>
          <span className="text-slate-400">
            Kredensial RTSP disembunyikan di tabel demi keamanan — klik Edit untuk melihat/mengubah.
          </span>
        </div>
      </div>

      {/* Add / Edit Camera Modal with Brand Preset Wizard & Test Connection */}
      {showForm && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-2xl max-w-2xl w-full p-6 shadow-2xl my-8">
            <h3 className="text-lg font-bold text-slate-900 mb-1">
              {editingId ? 'Edit Konfigurasi Kamera RTSP' : 'Tambah Kamera Baru (RTSP Wizard)'}
            </h3>
            <p className="text-xs text-slate-500 mb-5">
              Pilih template merek CCTV untuk membuat URL Main-Stream & Sub-Stream otomatis, atau
              ketik URL RTSP secara manual.
            </p>

            {formError && (
              <div className="mb-4 p-3 rounded-xl bg-red-50 border border-red-200 text-red-600 text-xs font-medium">
                {formError}
              </div>
            )}

            <form onSubmit={handleSave} className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Nama Lokasi Kamera
                  </label>
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Contoh: Teras Depan / Garasi"
                    className="w-full px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 focus:outline-none focus:bg-white focus:border-blue-600"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Template Merek Kamera (Wizard)
                  </label>
                  <Dropdown
                    value={brandPreset}
                    onChange={(val) => {
                      setBrandPreset(val);
                      applyBrandTemplate(val, ipAddress, rtspPort, rtspUsername, rtspPassword);
                    }}
                    placeholder="Pilih merek kamera..."
                    options={presets.map((p) => ({
                      value: p.id,
                      label: p.name,
                      sublabel: p.description,
                    }))}
                  />
                </div>
              </div>

              {/* Wizard Parameters (IP, Port, Username, Password) */}
              {brandPreset !== 'custom' && (
                <div className="p-4 rounded-xl bg-blue-50/50 border border-blue-100 space-y-3">
                  <div className="text-[11px] text-blue-700 font-semibold">
                    Parameter Koneksi Kamera (Otomatis menyusun URL Main-Stream & Sub-Stream)
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        IP Address
                      </label>
                      <input
                        type="text"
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
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-slate-900 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        Port RTSP
                      </label>
                      <input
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
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-slate-900 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        Username
                      </label>
                      <input
                        type="text"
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
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        Password RTSP
                      </label>
                      <input
                        type="password"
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
                        className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-slate-900"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Explicit Dual-Stream URLs */}
              <div className="space-y-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Main-Stream RTSP URL (Resolusi Penuh — Untuk Rekaman 24/7 & Tampilan 1 Kamera)
                  </label>
                  <input
                    type="text"
                    required
                    value={mainStreamUrl}
                    onChange={(e) => setMainStreamUrl(e.target.value)}
                    className="w-full px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-blue-700 font-mono focus:outline-none focus:bg-white focus:border-blue-600"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Sub-Stream RTSP URL (Resolusi Rendah — Untuk Multi-Camera Live Grid & Deteksi
                    Gerakan Ringan)
                  </label>
                  <input
                    type="text"
                    value={subStreamUrl}
                    onChange={(e) => setSubStreamUrl(e.target.value)}
                    className="w-full px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-700 font-mono focus:outline-none focus:bg-white focus:border-blue-600"
                  />
                </div>
              </div>

              {/* Test RTSP Connection Button & Result */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                <button
                  type="button"
                  onClick={handleTestConnection}
                  disabled={testLoading || !mainStreamUrl}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-white border border-slate-200 hover:border-blue-300 text-blue-600 font-semibold shadow-2xs transition-colors"
                >
                  <Wifi className="w-3.5 h-3.5" />
                  {testLoading ? 'Menguji Koneksi RTSP...' : 'Test Connection (Main & Sub Stream)'}
                </button>

                {testResult && (
                  <div className="flex items-center gap-2 text-[11px] font-medium">
                    {testResult.main_stream?.reachable ? (
                      <span className="inline-flex items-center gap-1 text-emerald-600">
                        <CheckCircle2 className="w-4 h-4" />
                        {testResult.main_stream.message}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-amber-600">
                        <XCircle className="w-4 h-4" />
                        {testResult.main_stream?.message || 'Tidak terjangkau'}
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* Storage Retention & Motion Settings */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Retensi Maksimum Penyimpanan (Hari)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    value={retentionDays}
                    onChange={(e) => setRetentionDays(Number(e.target.value))}
                    className="w-full px-3.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-900"
                  />
                  <span className="text-[11px] text-slate-400">
                    Rekaman lebih tua dari {retentionDays} hari dihapus otomatis.
                  </span>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Threshold Sensitivitas Gerakan ({motionSensitivity})
                  </label>
                  <input
                    type="range"
                    min={0.02}
                    max={0.3}
                    step={0.01}
                    value={motionSensitivity}
                    onChange={(e) => setMotionSensitivity(Number(e.target.value))}
                    className="w-full accent-blue-600 mt-2"
                  />
                  <span className="text-[11px] text-slate-400">
                    Nilai lebih kecil = lebih sensitif mencatat marker gerakan di timeline.
                  </span>
                </div>
              </div>

              {/* Toggles */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
                <label className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                    className="accent-blue-600"
                  />
                  <span>Kamera Aktif</span>
                </label>

                <label className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={recordEnabled}
                    onChange={(e) => setRecordEnabled(e.target.checked)}
                    className="accent-blue-600"
                  />
                  <span>Rekam 24/7</span>
                </label>

                <label className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={motionEnabled}
                    onChange={(e) => setMotionEnabled(e.target.checked)}
                    className="accent-blue-600"
                  />
                  <span>Marker Gerakan</span>
                </label>

                <label className="flex items-center gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer font-medium text-slate-700">
                  <input
                    type="checkbox"
                    checked={audioEnabled}
                    onChange={(e) => setAudioEnabled(e.target.checked)}
                    className="accent-blue-600"
                  />
                  <span>Rekam Audio</span>
                </label>
              </div>

              <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowForm(false)}
                  className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold transition-colors"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-semibold shadow-sm shadow-blue-600/20 transition-all"
                >
                  Simpan Kamera
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
