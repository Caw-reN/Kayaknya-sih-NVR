package config

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"sync"
)

type Config struct {
	mu             sync.RWMutex
	Port           string
	DBPath         string
	StoragePath    string
	JWTSecret      string
	Go2RTCURL      string
	Go2RTCConfig   string
	Go2RTCBinary   string
	FFmpegBinary   string
	RcloneBinary   string
	RcloneConfig   string
	SegmentMinutes int
}

func (c *Config) GetStoragePath() string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.StoragePath
}

func (c *Config) SetStoragePath(p string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.StoragePath = p
}

func Load() *Config {
	cwd, err := os.Getwd()
	if err != nil {
		cwd = "."
	}

	port := getEnv("NVR_PORT", "8080")
	dbPath := getEnv("NVR_DB_PATH", filepath.Join(cwd, "data", "nvr.db"))
	storagePath := getEnv("NVR_STORAGE_PATH", filepath.Join(cwd, "storage"))
	jwtSecret := getEnv("NVR_JWT_SECRET", "nvr-local-secret-key-change-in-production")
	go2rtcURL := getEnv("NVR_GO2RTC_URL", "http://127.0.0.1:1984")
	go2rtcConfig := getEnv("NVR_GO2RTC_CONFIG", filepath.Join(cwd, "configs", "go2rtc.yaml"))
	go2rtcBin := resolveBinary("NVR_GO2RTC_BIN", cwd, "go2rtc")
	ffmpegBin := resolveBinary("NVR_FFMPEG_BIN", cwd, "ffmpeg")
	rcloneBin := resolveBinary("NVR_RCLONE_BIN", cwd, "rclone")
	rcloneConfig := getEnv("NVR_RCLONE_CONFIG", filepath.Join(cwd, "data", "rclone.conf"))

	segMin := 1
	if v := os.Getenv("NVR_SEGMENT_MINUTES"); v != "" {
		if parsed, err := strconv.Atoi(v); err == nil && parsed > 0 {
			segMin = parsed
		}
	}

	_ = os.MkdirAll(filepath.Dir(dbPath), 0755)
	_ = os.MkdirAll(storagePath, 0755)
	_ = os.MkdirAll(filepath.Dir(go2rtcConfig), 0755)

	return &Config{
		Port:           port,
		DBPath:         dbPath,
		StoragePath:    storagePath,
		JWTSecret:      jwtSecret,
		Go2RTCURL:      go2rtcURL,
		Go2RTCConfig:   go2rtcConfig,
		Go2RTCBinary:   go2rtcBin,
		FFmpegBinary:   ffmpegBin,
		RcloneBinary:   rcloneBin,
		RcloneConfig:   rcloneConfig,
		SegmentMinutes: segMin,
	}
}

func resolveBinary(envKey, cwd, baseName string) string {
	if v := os.Getenv(envKey); v != "" {
		return v
	}
	ext := ""
	if runtime.GOOS == "windows" {
		ext = ".exe"
	}
	localBin := filepath.Join(cwd, "bin", baseName+ext)
	if info, err := os.Stat(localBin); err == nil && !info.IsDir() {
		return localBin
	}
	if path, err := exec.LookPath(baseName + ext); err == nil {
		return path
	}
	return baseName
}

func getEnv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
