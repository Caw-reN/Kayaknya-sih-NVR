package api_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"nvr-system/internal/api"
	"nvr-system/internal/backup"
	"nvr-system/internal/config"
	"nvr-system/internal/db"
	"nvr-system/internal/media"
	"nvr-system/internal/motion"
	"nvr-system/internal/recorder"
	"nvr-system/internal/storage"
	"path/filepath"
	"testing"
)

func TestNVRWorkflow(t *testing.T) {
	tmpDir := t.TempDir()
	cfg := &config.Config{
		Port:           "8080",
		DBPath:         filepath.Join(tmpDir, "test.db"),
		StoragePath:    filepath.Join(tmpDir, "storage"),
		JWTSecret:      "test-secret",
		Go2RTCURL:      "http://127.0.0.1:1984",
		Go2RTCConfig:   filepath.Join(tmpDir, "go2rtc.yaml"),
		FFmpegBinary:   "ffmpeg",
		SegmentMinutes: 5,
	}

	database, err := db.Open(cfg.DBPath)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer database.Conn.Close()

	mediaMgr := media.NewManager(cfg, database)
	recMgr := recorder.NewManager(cfg, database)
	motMgr := motion.NewManager(cfg, database)
	storeMgr := storage.NewManager(cfg, database)
	backupMgr := backup.NewManager(cfg, database)

	srv := api.NewServer(cfg, database, mediaMgr, recMgr, motMgr, storeMgr, backupMgr)
	ts := httptest.NewServer(srv.Router(""))
	defer ts.Close()

	// 1. Login as default Admin
	loginBody := []byte(`{"username":"admin","password":"admin123"}`)
	resp, err := http.Post(ts.URL+"/api/auth/login", "application/json", bytes.NewReader(loginBody))
	if err != nil || resp.StatusCode != http.StatusOK {
		t.Fatalf("admin login failed: status=%v err=%v", resp.StatusCode, err)
	}
	var loginRes struct {
		Token string `json:"token"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&loginRes)
	resp.Body.Close()
	if loginRes.Token == "" {
		t.Fatal("expected jwt token")
	}

	// 2. Create a camera using RTSP Dual-Stream
	camPayload := []byte(`{
		"name": "Teras Depan",
		"brand_preset": "hikvision",
		"ip_address": "192.168.1.64",
		"rtsp_port": 554,
		"rtsp_username": "admin",
		"rtsp_password": "secret",
		"main_stream_url": "rtsp://admin:secret@192.168.1.64:554/Streaming/Channels/101",
		"sub_stream_url": "rtsp://admin:secret@192.168.1.64:554/Streaming/Channels/102",
		"enabled": true,
		"record_enabled": true,
		"motion_enabled": true,
		"motion_sensitivity": 0.08,
		"retention_days": 7,
		"audio_enabled": true
	}`)
	req, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/cameras", bytes.NewReader(camPayload))
	req.Header.Set("Authorization", "Bearer "+loginRes.Token)
	req.Header.Set("Content-Type", "application/json")
	camResp, err := http.DefaultClient.Do(req)
	if err != nil || camResp.StatusCode != http.StatusCreated {
		t.Fatalf("create camera failed: status=%v err=%v", camResp.StatusCode, err)
	}
	var createdCam db.Camera
	_ = json.NewDecoder(camResp.Body).Decode(&createdCam)
	camResp.Body.Close()

	// 3. Seed 24h timeline segments & motion markers and query them
	seedBody := []byte(`{"camera_id":1,"date":"2026-11-30"}`)
	seedReq, _ := http.NewRequest(http.MethodPost, ts.URL+"/api/playback/demo-seed", bytes.NewReader(seedBody))
	seedReq.Header.Set("Authorization", "Bearer "+loginRes.Token)
	seedResp, err := http.DefaultClient.Do(seedReq)
	if err != nil || seedResp.StatusCode != http.StatusOK {
		t.Fatalf("seed timeline failed: %v", err)
	}
	seedResp.Body.Close()

	tlReq, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/playback/timeline?camera_id=1&date=2026-11-30", nil)
	tlReq.Header.Set("Authorization", "Bearer "+loginRes.Token)
	tlResp, err := http.DefaultClient.Do(tlReq)
	if err != nil || tlResp.StatusCode != http.StatusOK {
		t.Fatalf("get timeline failed: %v", err)
	}
	var tlData struct {
		Segments     []db.RecordingSegment `json:"segments"`
		MotionEvents []db.MotionEvent      `json:"motion_events"`
	}
	_ = json.NewDecoder(tlResp.Body).Decode(&tlData)
	tlResp.Body.Close()
	if len(tlData.Segments) == 0 || len(tlData.MotionEvents) == 0 {
		t.Fatalf("expected seeded segments and motion events, got %d segs, %d motions", len(tlData.Segments), len(tlData.MotionEvents))
	}

	// 4. Verify Viewer RBAC cannot delete camera
	viewerBody := []byte(`{"username":"viewer","password":"viewer123"}`)
	vResp, _ := http.Post(ts.URL+"/api/auth/login", "application/json", bytes.NewReader(viewerBody))
	var viewerLogin struct {
		Token string `json:"token"`
	}
	_ = json.NewDecoder(vResp.Body).Decode(&viewerLogin)
	vResp.Body.Close()

	delReq, _ := http.NewRequest(http.MethodDelete, ts.URL+"/api/cameras/1", nil)
	delReq.Header.Set("Authorization", "Bearer "+viewerLogin.Token)
	delResp, _ := http.DefaultClient.Do(delReq)
	if delResp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 Forbidden for viewer deleting camera, got %d", delResp.StatusCode)
	}
	delResp.Body.Close()
}

