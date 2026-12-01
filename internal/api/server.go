package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"nvr-system/internal/auth"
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
}

func NewServer(
	cfg *config.Config,
	database *db.DB,
	mediaMgr *media.Manager,
	recMgr *recorder.Manager,
	motMgr *motion.Manager,
	storeMgr *storage.Manager,
) *Server {
	return &Server{
		cfg:      cfg,
		db:       database,
		media:    mediaMgr,
		recorder: recMgr,
		motion:   motMgr,
		storage:  storeMgr,
	}
}

func (s *Server) Router(staticDir string) http.Handler {
	mux := http.NewServeMux()

	// Auth endpoints
	mux.HandleFunc("/api/auth/login", s.handleLogin)
	mux.HandleFunc("/api/auth/me", s.withAuth(s.handleMe))

	// System & Storage endpoints
	mux.HandleFunc("/api/system/status", s.withAuth(s.handleSystemStatus))
	mux.HandleFunc("/api/storage/cleanup", s.withAdmin(s.handleManualCleanup))

	// Camera endpoints
	mux.HandleFunc("/api/cameras/presets", s.withAuth(s.handleCameraPresets))
	mux.HandleFunc("/api/cameras/test", s.withAdmin(s.handleTestCameraConnection))
	mux.HandleFunc("/api/cameras", s.withAuth(s.handleCameras))
	mux.HandleFunc("/api/cameras/", s.withAuth(s.handleCameraByID))

	// Playback & Timeline endpoints
	mux.HandleFunc("/api/playback/timeline", s.withAuth(s.handlePlaybackTimeline))
	mux.HandleFunc("/api/playback/video/", s.withAuth(s.handleStreamSegmentVideo))
	mux.HandleFunc("/api/playback/demo-seed", s.withAdmin(s.handleSeedDemoTimeline))

	// User management (Admin only)
	mux.HandleFunc("/api/users", s.withAdmin(s.handleUsers))
	mux.HandleFunc("/api/users/", s.withAdmin(s.handleUserByID))

	// Static SPA fallback
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "endpoint not found"})
			return
		}
		if staticDir == "" {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("NVR API Server Running"))
			return
		}
		cleanPath := filepath.Clean(r.URL.Path)
		target := filepath.Join(staticDir, cleanPath)
		if info, err := os.Stat(target); err == nil && !info.IsDir() {
			http.ServeFile(w, r, target)
			return
		}
		indexFile := filepath.Join(staticDir, "index.html")
		if _, err := os.Stat(indexFile); err == nil {
			http.ServeFile(w, r, indexFile)
			return
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("NVR API Server Running (Build web frontend into web/dist)"))
	})

	return corsMiddleware(mux)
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
		"go2rtc_url":       s.cfg.Go2RTCURL,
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
		w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=\"%s\"", filename))
	}
	http.ServeFile(w, r, seg.FilePath)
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
			FilePath:    filepath.Join(s.cfg.StoragePath, fmt.Sprintf("cam_%d", req.CameraID), req.Date, fmt.Sprintf("%s.mp4", st.Format("15-04-05"))),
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

func writeJSON(w http.ResponseWriter, status int, data any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}

