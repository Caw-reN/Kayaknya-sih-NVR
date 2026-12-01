    # LiteNVR — Personal & Home Web-Based NVR (1–8 Cameras)

**LiteNVR** adalah sistem Network Video Recorder (NVR) berbasis web yang sangat ringan untuk skala rumah/personal (**1–8 kamera RTSP**). Dibangun menggunakan **Go (Golang)**, **SQLite (Pure-Go tanpa CGO)**, **React + TypeScript (Tailwind CSS)**, serta terintegrasi dengan **go2rtc** dan **FFmpeg**.

---

## Fitur Utama

1. **Dukungan RTSP Dual-Stream & Brand Wizard**:
   - Mendukung **Main-Stream** (resolusi penuh untuk rekaman 24/7 & tampilan 1 kamera diperbesar) dan **Sub-Stream** (resolusi rendah untuk Live Grid multi-kamera & deteksi gerakan hemat CPU).
   - Dilengkapi Wizard Template untuk **Hikvision, Dahua, TP-Link Tapo, EZVIZ, Reolink**, dan **Custom RTSP** beserta tombol **Test Connection**.
2. **Live View Monitoring**:
   - Pilihan tata letak grid **`1x1`**, **`2x2` (4 kamera)**, dan **`3x3` (hingga 8–9 kamera)**.
   - **Double-click (Klik ganda)** pada kotak kamera untuk memperbesar ke `Main-Stream` maupun mode Fullscreen.
   - Badge indikator status real-time (`ONLINE`, `OFFLINE`, `REC 24/7`) dan tombol **Mute/Unmute Audio**.
3. **Perekaman 24/7 & Motion Detection Ringan**:
   - Perekaman 24/7 kontinu dengan `FFmpeg -c:v copy` (direct stream copy tanpa re-encode) ke dalam segmen **MP4 5 menit** (`storage/cam_{id}/{YYYY-MM-DD}/{HH-mm-ss}.mp4`).
   - Deteksi gerakan ringan dari `Sub-Stream` menggunakan filter `scene` FFmpeg (~2 FPS, beban CPU < 2%) untuk mencatat **Marker Gerakan** di timeline.
4. **Playback & Timeline Scrubber 24 Jam**:
   - Baris waktu interaktif 24 jam dengan visualisasi blok rekaman 24/7 dan **penanda warna (marker) gerakan**.
   - Kontrol kecepatan putar (**`1x`, `2x`, `4x`, `8x`, `16x`**), tombol **Snapshot PNG**, dan **Download Klip MP4**.
5. **Manajemen Storage & Role-Based Access Control**:
   - Kebijakan retensi maksimum hari per kamera (hapus otomatis segmen yang lebih tua dari $X$ hari).
   - **Bar Indikator Kapasitas Storage Disk** (Total / Tersisa / Terpakai GB) langsung di header Dashboard.
   - Autentikasi 2 Role: **Admin** (`admin` / `admin123`) dan **Viewer** (`viewer` / `viewer123`).

---

## Cara Menjalankan

### 1. Menjalankan Secara Native (Windows / Linux)

Pastikan `ffmpeg` dan (opsional) `go2rtc` tersedia di `PATH` sistem Anda untuk perekaman dan relay live stream.

```powershell
# Build frontend (jika belum di-build)
cd web
npm install
npm run build
cd ..

# Build dan jalankan single binary Go
go build -o nvr.exe ./cmd/nvr
./nvr.exe
```

Buka browser di **`http://localhost:8080`**.

- **Akun Admin**: `admin` / `admin123`
- **Akun Viewer**: `viewer` / `viewer123`

### 2. Menjalankan via Docker Compose (Termasuk FFmpeg & go2rtc)

```bash
docker compose up -d --build
```

Dashboard Web UI dapat langsung diakses di **`http://localhost:8080`** dan engine `go2rtc` di **`http://localhost:1984`**.

