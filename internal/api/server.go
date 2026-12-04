package api

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"net/http/httputil"
	"net/url"
	"nvr-system/internal/auth"
	"nvr-system/internal/backup"
	"nvr-system/internal/config"
	"nvr-system/internal/db"
	"nvr-system/internal/media"
	"nvr-system/internal/motion"
	"nvr-system/internal/recorder"
	"nvr-system/internal/storage"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type contextKey string

const claimsKey contextKey = "claims"

type Server struct {
	cfg      *config.Config
	db       *db.DB
	media    *media.Manager
	recorder *recorder.Manager
	motion   *motion.Manager
	storage  *storage.Manager
	backup   *backup.Manager
}

func NewServer(
	cfg *config.Config,
	database *db.DB,
	mediaMgr *media.Manager,
	recMgr *recorder.Manager,
	motMgr *motion.Manager,
	storeMgr *storage.Manager,
	backupMgr *backup.Manager,
) *Server {
	return &Server{
		cfg:      cfg,
		db:       database,
		media:    mediaMgr,
		recorder: recMgr,
		motion:   motMgr,
		storage:  storeMgr,
		backup:   backupMgr,
	}
}

func (s *Server) Router(staticDir string, embeddedUI ...fs.FS) http.Handler {
	mux := http.NewServeMux()
	var webFS fs.FS
	if len(embeddedUI) > 0 {
		webFS = embeddedUI[0]
	}

	// Auth endpoints
	mux.HandleFunc("/api/auth/login", s.handleLogin)
	mux.HandleFunc("/api/auth/me", s.withAuth(s.handleMe))

	// System & Storage endpoints
	mux.HandleFunc("/api/system/status", s.withAuth(s.handleSystemStatus))
	mux.HandleFunc("/api/storage/cleanup", s.withAdmin(s.handleManualCleanup))
	mux.HandleFunc("/api/storage/disks", s.withAdmin(s.handleStorageDisks))
	mux.HandleFunc("/api/storage/path", s.withAdmin(s.handleStoragePath))
	mux.HandleFunc("/api/storage/browse", s.withAdmin(s.handleStorageBrowse))

	// Camera endpoints
	mux.HandleFunc("/api/cameras/presets", s.withAuth(s.handleCameraPresets))
	mux.HandleFunc("/api/cameras/test", s.withAdmin(s.handleTestCameraConnection))
	mux.HandleFunc("/api/cameras", s.withAuth(s.handleCameras))
	mux.HandleFunc("/api/cameras/", s.withAuth(s.handleCameraByID))

	// Playback & Timeline endpoints
	mux.HandleFunc("/api/playback/timeline", s.withAuth(s.handlePlaybackTimeline))
	mux.HandleFunc("/api/playback/video/", s.withAuth(s.handleStreamSegmentVideo))
	mux.HandleFunc("/api/playback/export", s.withAuth(s.handleExportPlayback))
	mux.HandleFunc("/api/playback/demo-seed", s.withAdmin(s.handleSeedDemoTimeline))

	// User management (Admin only)
	mux.HandleFunc("/api/users", s.withAdmin(s.handleUsers))
	mux.HandleFunc("/api/users/", s.withAdmin(s.handleUserByID))

	// Google Drive Backup via Rclone (Admin only)
	mux.HandleFunc("/api/backup/gdrive/status", s.withAdmin(s.handleGDriveStatus))
	mux.HandleFunc("/api/backup/gdrive/settings", s.withAdmin(s.handleGDriveSettings))
	mux.HandleFunc("/api/backup/gdrive/auth/start", s.withAdmin(s.handleGDriveAuthStart))
	mux.HandleFunc("/api/backup/gdrive/auth/status", s.withAdmin(s.handleGDriveAuthStatus))
	mux.HandleFunc("/api/backup/gdrive/auth/cancel", s.withAdmin(s.handleGDriveAuthCancel))
	mux.HandleFunc("/api/backup/gdrive/auth/token", s.withAdmin(s.handleGDriveManualToken))
	mux.HandleFunc("/api/backup/gdrive/disconnect", s.withAdmin(s.handleGDriveDisconnect))
	mux.HandleFunc("/api/backup/gdrive/run", s.withAdmin(s.handleGDriveRunNow))
	mux.HandleFunc("/api/backup/gdrive/cleanup", s.withAdmin(s.handleGDriveCleanupNow))

	// Same-origin HTTP + WebSocket Reverse Proxy to embedded go2rtc engine
	// Enables Live View from any LAN PC, phone, or remote client over port 8080 alone
	if targetURL, err := url.Parse(s.cfg.Go2RTCURL); err == nil && targetURL.Host != "" {
		proxy := httputil.NewSingleHostReverseProxy(targetURL)
		proxy.FlushInterval = -1
		origDirector := proxy.Director
		proxy.Director = func(req *http.Request) {
			origDirector(req)
			req.URL.Path = strings.TrimPrefix(req.URL.Path, "/go2rtc")
			if req.URL.Path == "" {
				req.URL.Path = "/"
			}
			req.Host = targetURL.Host
		}
		mux.Handle("/go2rtc/", proxy)
	}

	// Static SPA fallback with Gzip compression & immutable asset caching
	// Serves from disk staticDir if present (dev), otherwise falls back to embedded fs.FS (standalone Windows exe)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "endpoint not found"})
			return
		}
		isHashedAsset := strings.HasPrefix(r.URL.Path, "/assets/")

		// 1. Prefer disk web/dist when available (e.g. during development)
		if staticDir != "" {
			cleanPath := filepath.Clean(r.URL.Path)
			target := filepath.Join(staticDir, cleanPath)
			if info, err := os.Stat(target); err == nil && !info.IsDir() {
				serveStaticCompressed(w, r, target, isHashedAsset)
				return
			}
			indexFile := filepath.Join(staticDir, "index.html")
			if _, err := os.Stat(indexFile); err == nil {
				serveStaticCompressed(w, r, indexFile, false)
				return
			}
		}

		// 2. Serve from embedded web/dist inside single-binary nvr.exe
		if webFS != nil {
			relPath := strings.TrimPrefix(filepath.ToSlash(filepath.Clean(r.URL.Path)), "/")
			if relPath == "" || relPath == "." {
				relPath = "index.html"
			}
			if info, err := fs.Stat(webFS, relPath); err == nil && !info.IsDir() {
				serveEmbeddedCompressed(w, r, webFS, relPath, isHashedAsset)
				return
			}
			if _, err := fs.Stat(webFS, "index.html"); err == nil {
				serveEmbeddedCompressed(w, r, webFS, "index.html", false)
				return
			}
		}

		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("NVR API Server Running (Build web frontend into web/dist)"))
	})

	return corsMiddleware(mux)
}

func serveEmbeddedCompressed(w http.ResponseWriter, r *http.Request, fsys fs.FS, relPath string, immutable bool) {
	if immutable {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "no-cache")
	}

	data, err := fs.ReadFile(fsys, relPath)
	if err != nil {
		http.NotFound(w, r)
		return
	}

	ext := strings.ToLower(filepath.Ext(relPath))
	if ctype := mime.TypeByExtension(ext); ctype != "" {
		w.Header().Set("Content-Type", ctype)
	}

	compressible := ext == ".js" || ext == ".css" || ext == ".html" || ext == ".svg" || ext == ".json"
	if compressible && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") && r.Method == http.MethodGet {
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Set("Vary", "Accept-Encoding")
		w.WriteHeader(http.StatusOK)
		gz := gzip.NewWriter(w)
		defer gz.Close()
		_, _ = gz.Write(data)
		return
	}

	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

func serveStaticCompressed(w http.ResponseWriter, r *http.Request, filePath string, immutable bool) {
	if immutable {
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		w.Header().Set("Cache-Control", "no-cache")
	}

	ext := strings.ToLower(filepath.Ext(filePath))
	compressible := ext == ".js" || ext == ".css" || ext == ".html" || ext == ".svg" || ext == ".json"
	if !compressible || !strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") || r.Method != http.MethodGet {
		http.ServeFile(w, r, filePath)
		return
	}

	f, err := os.Open(filePath)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()

	if ctype := mime.TypeByExtension(ext); ctype != "" {
		w.Header().Set("Content-Type", ctype)
	}
	w.Header().Set("Content-Encoding", "gzip")
	w.Header().Set("Vary", "Accept-Encoding")
	w.WriteHeader(http.StatusOK)

	gz := gzip.NewWriter(w)
	defer gz.Close()
	_, _ = io.Copy(gz, f)
}

func corsMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) withAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		token := extractToken(r)
		if token == "" {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Autentikasi diperlukan"})
			return
		}
		claims, err := auth.VerifyToken(s.cfg.JWTSecret, token)
		if err != nil {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Sesi tidak valid atau kadaluarsa"})
			return
		}
		ctx := context.WithValue(r.Context(), claimsKey, claims)
		next(w, r.WithContext(ctx))
	}
}

func (s *Server) withAdmin(next http.HandlerFunc) http.HandlerFunc {
	return s.withAuth(func(w http.ResponseWriter, r *http.Request) {
		claims := getClaims(r)
		if claims == nil || claims.Role != "admin" {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "Akses ditolak: Hanya Role Admin yang diizinkan"})
			return
		}
		next(w, r)
	})
}

func extractToken(r *http.Request) string {
	authHeader := r.Header.Get("Authorization")
	if strings.HasPrefix(authHeader, "Bearer ") {
		return strings.TrimPrefix(authHeader, "Bearer ")
	}
	return r.URL.Query().Get("token")
}

func getClaims(r *http.Request) *auth.Claims {
	if v, ok := r.Context().Value(claimsKey).(*auth.Claims); ok {
		return v
	}
	return nil
}

// Handlers
func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request body"})
		return
	}
	user, err := s.db.GetUserByUsername(strings.TrimSpace(req.Username))
	if err != nil || !auth.VerifyPassword(req.Password, user.PasswordHash) {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Username atau password salah"})
		return
	}
	token, err := auth.GenerateToken(s.cfg.JWTSecret, user.ID, user.Username, user.Role, 7*24*time.Hour)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "gagal membuat token"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"token": token,
		"user":  user,
	})
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) {
	claims := getClaims(r)
	writeJSON(w, http.StatusOK, map[string]any{
		"id":       claims.UserID,
		"username": claims.Username,
		"role":     claims.Role,
	})
}

func (s *Server) handleSystemStatus(w http.ResponseWriter, r *http.Request) {
	disk := s.storage.GetDiskStats()
	cameras, _ := s.db.ListCameras()
	onlineCount := 0
	recordingCount := 0
	for _, c := range cameras {
		if c.Status == "online" || c.Status == "recording" {
			onlineCount++
		}
		if c.Status == "recording" {
			recordingCount++
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"storage":          disk,
		"go2rtc_url":       "/go2rtc",
		"go2rtc_available": s.media.IsGo2RTCAvailable(),
		"ffmpeg_installed": s.recorder.IsFFmpegInstalled(),
		"segment_minutes":  s.cfg.SegmentMinutes,
		"cameras_total":    len(cameras),
		"cameras_online":   onlineCount,
		"cameras_rec":      recordingCount,
		"server_time":      time.Now().Format(time.RFC3339),
	})
}

func (s *Server) handleManualCleanup(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	deleted := s.storage.RunCleanup()
	writeJSON(w, http.StatusOK, map[string]any{
		"deleted_segments": deleted,
		"storage":          s.storage.GetDiskStats(),
	})
}

func (s *Server) handleStorageDisks(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"current_path": s.cfg.GetStoragePath(),
		"disks":        s.storage.ListDisks(),
	})
}

func (s *Server) handleStoragePath(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPut && r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		Path string `json:"path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "format request tidak valid"})
		return
	}
	newPath, err := s.storage.UpdateStoragePath(req.Path)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"path":    newPath,
		"storage": s.storage.GetDiskStats(),
		"message": "Lokasi penyimpanan berhasil diperbarui. Rekaman segmen berikutnya akan langsung disimpan ke folder baru.",
	})
}

func (s *Server) handleStorageBrowse(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	dir := r.URL.Query().Get("dir")
	res, err := s.storage.BrowseDirectory(dir)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleCameraPresets(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, media.GetBrandPresets())
}

func (s *Server) handleTestCameraConnection(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		MainStreamURL string `json:"main_stream_url"`
		SubStreamURL  string `json:"sub_stream_url"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
		return
	}
	mainRes := media.ProbeRTSP(req.MainStreamURL, 3*time.Second)
	var subRes *media.ProbeResult
	if strings.TrimSpace(req.SubStreamURL) != "" {
		res := media.ProbeRTSP(req.SubStreamURL, 3*time.Second)
		subRes = &res
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"main_stream": mainRes,
		"sub_stream":  subRes,
	})
}

func (s *Server) handleCameras(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		cameras, err := s.db.ListCameras()
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		claims := getClaims(r)
		// Mask RTSP passwords for non-admin Viewer role
		if claims != nil && claims.Role != "admin" {
			for i := range cameras {
				cameras[i].RTSPPassword = ""
			}
		}
		writeJSON(w, http.StatusOK, cameras)

	case http.MethodPost:
		claims := getClaims(r)
		if claims == nil || claims.Role != "admin" {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "Hanya Admin yang dapat menambah kamera"})
			return
		}
		existing, _ := s.db.ListCameras()
		if len(existing) >= 8 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Batas maksimum skala personal (8 kamera) telah tercapai"})
			return
		}
		var cam db.Camera
		if err := json.NewDecoder(r.Body).Decode(&cam); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Data kamera tidak valid"})
			return
		}
		if strings.TrimSpace(cam.Name) == "" || strings.TrimSpace(cam.MainStreamURL) == "" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Nama kamera dan Main-Stream RTSP URL wajib diisi"})
			return
		}
		if strings.TrimSpace(cam.SubStreamURL) == "" {
			cam.SubStreamURL = cam.MainStreamURL
		}
		if err := s.db.CreateCamera(&cam); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		// Immediately probe connection status
		if probe := media.ProbeRTSP(cam.MainStreamURL, 1500*time.Millisecond); probe.Reachable {
			cam.Status = "online"
			_ = s.db.UpdateCameraStatus(cam.ID, "online")
		}
		_ = s.media.SyncGo2RTC()
		s.recorder.SyncWorkers()
		s.motion.SyncWorkers()
		writeJSON(w, http.StatusCreated, cam)

	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
	}
}

func (s *Server) handleCameraByID(w http.ResponseWriter, r *http.Request) {
	idStr := strings.TrimPrefix(r.URL.Path, "/api/cameras/")
	id, err := strconv.ParseInt(idStr, 10, 64)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "ID kamera tidak valid"})
		return
	}

	claims := getClaims(r)
	if r.Method != http.MethodGet && (claims == nil || claims.Role != "admin") {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "Hanya Admin yang dapat mengubah atau menghapus kamera"})
		return
	}

	switch r.Method {
	case http.MethodGet:
		cam, err := s.db.GetCamera(id)
		if err != nil {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "Kamera tidak ditemukan"})
			return
		}
		writeJSON(w, http.StatusOK, cam)

	case http.MethodPut:
		var cam db.Camera
		if err := json.NewDecoder(r.Body).Decode(&cam); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
			return
		}
		cam.ID = id
		if strings.TrimSpace(cam.SubStreamURL) == "" {
			cam.SubStreamURL = cam.MainStreamURL
		}
		if err := s.db.UpdateCamera(&cam); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		_ = s.media.SyncGo2RTC()
		s.recorder.SyncWorkers()
		s.motion.SyncWorkers()
		updated, _ := s.db.GetCamera(id)
		writeJSON(w, http.StatusOK, updated)

	case http.MethodDelete:
		if err := s.db.DeleteCamera(id); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		_ = s.media.SyncGo2RTC()
		s.recorder.SyncWorkers()
		s.motion.SyncWorkers()
		writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})

	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
	}
}

func (s *Server) handlePlaybackTimeline(w http.ResponseWriter, r *http.Request) {
	camID, err := strconv.ParseInt(r.URL.Query().Get("camera_id"), 10, 64)
	if err != nil || camID <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "camera_id wajib diisi"})
		return
	}
	dateStr := r.URL.Query().Get("date") // YYYY-MM-DD
	if dateStr == "" {
		dateStr = time.Now().Format("2006-01-02")
	}
	dayStart, err := time.ParseInLocation("2006-01-02", dateStr, time.Local)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "format tanggal harus YYYY-MM-DD"})
		return
	}
	dayEnd := dayStart.Add(24*time.Hour - time.Nanosecond)

	segments, err := s.db.ListSegmentsByDate(camID, dayStart, dayEnd)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	motions, err := s.db.ListMotionEventsByDate(camID, dayStart, dayEnd)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"camera_id":     camID,
		"date":          dateStr,
		"day_start":     dayStart.Format(time.RFC3339),
		"day_end":       dayEnd.Format(time.RFC3339),
		"segments":      segments,
		"motion_events": motions,
	})
}

func (s *Server) handleStreamSegmentVideo(w http.ResponseWriter, r *http.Request) {
	idStr := strings.TrimPrefix(r.URL.Path, "/api/playback/video/")
	segID, err := strconv.ParseInt(idStr, 10, 64)
	if err != nil {
		http.Error(w, "invalid segment id", http.StatusBadRequest)
		return
	}
	seg, err := s.db.GetSegmentByID(segID)
	if err != nil {
		http.Error(w, "segment not found", http.StatusNotFound)
		return
	}
	if _, err := os.Stat(seg.FilePath); err != nil {
		http.Error(w, "video file not found on storage disk", http.StatusNotFound)
		return
	}
	if r.URL.Query().Get("download") == "1" {
		filename := fmt.Sprintf("cam%d_%s.mp4", seg.CameraID, seg.StartTime.Local().Format("20060102_150405"))
		s.serveMergedSeekableMP4(w, r, []string{seg.FilePath}, 0, filename)
		return
	}
	http.ServeFile(w, r, seg.FilePath)
}

func (s *Server) serveMergedSeekableMP4(w http.ResponseWriter, r *http.Request, paths []string, trimEndSec float64, filename string) {
	tmpFile, err := os.CreateTemp("", "litenvr-export-*.mp4")
	if err != nil {
		http.Error(w, "gagal menyiapkan file ekspor", http.StatusInternalServerError)
		return
	}
	tmpPath := tmpFile.Name()
	defer func() {
		_ = tmpFile.Close()
		_ = os.Remove(tmpPath)
	}()

	if err := media.MergeFMP4SegmentsToFile(tmpFile, paths, trimEndSec); err != nil {
		http.Error(w, "gagal menggabungkan segmen video: "+err.Error(), http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "video/mp4")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=\"%s\"", filename))
	http.ServeContent(w, r, filename, time.Now(), tmpFile)
}

func (s *Server) handleExportPlayback(w http.ResponseWriter, r *http.Request) {
	camID, err := strconv.ParseInt(r.URL.Query().Get("camera_id"), 10, 64)
	if err != nil || camID <= 0 {
		http.Error(w, "camera_id wajib diisi", http.StatusBadRequest)
		return
	}
	dateStr := r.URL.Query().Get("date")
	if dateStr == "" {
		dateStr = time.Now().Format("2006-01-02")
	}
	dayStart, err := time.ParseInLocation("2006-01-02", dateStr, time.Local)
	if err != nil {
		http.Error(w, "format tanggal harus YYYY-MM-DD", http.StatusBadRequest)
		return
	}

	mode := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("mode")))
	if mode == "" {
		mode = "range"
	}

	rangeStart := dayStart
	rangeEnd := dayStart.Add(24*time.Hour - time.Nanosecond)
	filenameSuffix := "FULL"

	if mode == "range" {
		startStr := strings.TrimSpace(r.URL.Query().Get("start")) // HH:MM or HH:MM:SS
		endStr := strings.TrimSpace(r.URL.Query().Get("end"))
		if startStr == "" || endStr == "" {
			http.Error(w, "start dan end wajib diisi untuk mode range", http.StatusBadRequest)
			return
		}
		parsedStart, err1 := parseDayClock(dateStr, startStr)
		parsedEnd, err2 := parseDayClock(dateStr, endStr)
		if err1 != nil || err2 != nil {
			http.Error(w, "format waktu harus HH:MM atau HH:MM:SS", http.StatusBadRequest)
			return
		}
		if !parsedEnd.After(parsedStart) {
			http.Error(w, "waktu selesai harus lebih besar dari waktu mulai", http.StatusBadRequest)
			return
		}
		rangeStart = parsedStart
		rangeEnd = parsedEnd
		filenameSuffix = fmt.Sprintf("%s-%s",
			strings.ReplaceAll(startStr, ":", ""),
			strings.ReplaceAll(endStr, ":", ""),
		)
	}

	segments, err := s.db.ListSegmentsByDate(camID, rangeStart, rangeEnd)
	if err != nil {
		http.Error(w, "gagal mengambil daftar segmen", http.StatusInternalServerError)
		return
	}

	var validPaths []string
	var lastSeg db.RecordingSegment
	for _, seg := range segments {
		if info, statErr := os.Stat(seg.FilePath); statErr == nil && info.Size() > 1024 {
			validPaths = append(validPaths, seg.FilePath)
			lastSeg = seg
		}
	}

	if len(validPaths) == 0 {
		http.Error(w, "tidak ada rekaman pada rentang waktu yang dipilih", http.StatusNotFound)
		return
	}

	camName := fmt.Sprintf("cam%d", camID)
	if cam, err := s.db.GetCamera(camID); err == nil && cam != nil {
		safeName := strings.Map(func(r rune) rune {
			if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
				return r
			}
			if r == ' ' {
				return '_'
			}
			return -1
		}, cam.Name)
		if safeName != "" {
			camName = safeName
		}
	}

	filename := fmt.Sprintf("%s_%s_%s.mp4", camName, dateStr, filenameSuffix)

	trimEndSec := 0.0
	if mode == "range" && rangeEnd.Before(lastSeg.EndTime.Local()) {
		diff := rangeEnd.Sub(lastSeg.StartTime.Local()).Seconds()
		if diff > 1 {
			trimEndSec = diff
		}
	}

	s.serveMergedSeekableMP4(w, r, validPaths, trimEndSec, filename)
}

func parseDayClock(dateStr, clockStr string) (time.Time, error) {
	if len(clockStr) == 5 {
		clockStr = clockStr + ":00"
	}
	return time.ParseInLocation("2006-01-02 15:04:05", dateStr+" "+clockStr, time.Local)
}

// handleSeedDemoTimeline creates sample 24/7 segments and motion events for testing the 24h timeline scrubber UI.
func (s *Server) handleSeedDemoTimeline(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		CameraID int64  `json:"camera_id"`
		Date     string `json:"date"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	if req.CameraID <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "camera_id required"})
		return
	}
	if req.Date == "" {
		req.Date = time.Now().Format("2006-01-02")
	}
	dayStart, err := time.ParseInLocation("2006-01-02", req.Date, time.Local)
	if err != nil {
		dayStart = time.Now().Truncate(24 * time.Hour)
	}

	// Create 5-minute continuous segments from 08:00 to 14:00 and sample motion markers
	baseTime := dayStart.Add(8 * time.Hour)
	createdSegs := 0
	for i := 0; i < 36; i++ { // 3 hours of 5-min segments
		st := baseTime.Add(time.Duration(i*5) * time.Minute)
		et := st.Add(5 * time.Minute)
		_ = s.db.InsertSegment(&db.RecordingSegment{
			CameraID:    req.CameraID,
			FilePath:    filepath.Join(s.cfg.GetStoragePath(), fmt.Sprintf("cam_%d", req.CameraID), req.Date, fmt.Sprintf("%s.mp4", st.Format("15-04-05"))),
			StartTime:   st,
			EndTime:     et,
			DurationSec: 300,
			SizeBytes:   28 * 1024 * 1024,
		})
		createdSegs++
	}

	motionOffsetsMin := []int{12, 27, 45, 68, 95, 114, 142, 165}
	for _, off := range motionOffsetsMin {
		mst := baseTime.Add(time.Duration(off) * time.Minute)
		_ = s.db.InsertMotionEvent(&db.MotionEvent{
			CameraID:  req.CameraID,
			StartTime: mst,
			EndTime:   mst.Add(25 * time.Second),
			Intensity: 0.24,
		})
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"seeded_segments": createdSegs,
		"seeded_motions":  len(motionOffsetsMin),
	})
}

func (s *Server) handleUsers(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		users, err := s.db.ListUsers()
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		writeJSON(w, http.StatusOK, users)

	case http.MethodPost:
		var req struct {
			Username string `json:"username"`
			Password string `json:"password"`
			Role     string `json:"role"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid body"})
			return
		}
		req.Username = strings.TrimSpace(req.Username)
		if req.Username == "" || len(req.Password) < 4 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Username wajib diisi dan password minimal 4 karakter"})
			return
		}
		if req.Role != "admin" && req.Role != "viewer" {
			req.Role = "viewer"
		}
		user, err := s.db.CreateUser(req.Username, req.Password, req.Role)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Gagal membuat user (username mungkin sudah dipakai)"})
			return
		}
		writeJSON(w, http.StatusCreated, user)

	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
	}
}

func (s *Server) handleUserByID(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	idStr := strings.TrimPrefix(r.URL.Path, "/api/users/")
	id, err := strconv.ParseInt(idStr, 10, 64)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid user id"})
		return
	}
	claims := getClaims(r)
	if claims != nil && claims.UserID == id {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Tidak dapat menghapus akun yang sedang digunakan login"})
		return
	}
	if err := s.db.DeleteUser(id); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

func (s *Server) handleGDriveStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	writeJSON(w, http.StatusOK, s.backup.GetStatus())
}

func (s *Server) handleGDriveSettings(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPut && r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req backup.Settings
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Format pengaturan tidak valid"})
		return
	}
	saved, err := s.backup.SaveSettings(req)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"settings": saved,
		"message":  fmt.Sprintf("Pengaturan backup Google Drive disimpan (retensi %d hari, gabungan per %d menit).", saved.RetentionDays, saved.ChunkMinutes),
	})
}

func (s *Server) handleGDriveAuthStart(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	state, err := s.backup.StartAuth()
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, state)
}

func (s *Server) handleGDriveAuthStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"auth":      s.backup.GetAuthState(),
		"connected": s.backup.IsConnected(),
	})
}

func (s *Server) handleGDriveAuthCancel(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	s.backup.CancelAuth()
	writeJSON(w, http.StatusOK, map[string]string{"status": "cancelled"})
}

func (s *Server) handleGDriveManualToken(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		Token string `json:"token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || strings.TrimSpace(req.Token) == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Token OAuth JSON wajib diisi"})
		return
	}
	if err := s.backup.SaveManualToken(req.Token); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"connected": true,
		"message":   "Google Drive berhasil terhubung!",
	})
}

func (s *Server) handleGDriveDisconnect(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	_ = s.backup.Disconnect()
	writeJSON(w, http.StatusOK, map[string]any{
		"connected": false,
		"message":   "Koneksi Google Drive telah diputuskan.",
	})
}

func (s *Server) handleGDriveRunNow(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	if !s.backup.IsConnected() {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Hubungkan Google Drive terlebih dahulu"})
		return
	}
	s.backup.TriggerBackupNow()
	writeJSON(w, http.StatusOK, map[string]string{
		"status":  "triggered",
		"message": "Proses backup ke Google Drive dimulai di latar belakang.",
	})
}

func (s *Server) handleGDriveCleanupNow(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	pruned, err := s.backup.RunRetentionCleanupNow()
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	days := s.backup.GetSettings().RetentionDays
	writeJSON(w, http.StatusOK, map[string]any{
		"pruned_logs": pruned,
		"message":     fmt.Sprintf("Pembersihan file Google Drive lebih lama dari %d hari selesai.", days),
	})
}

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}

