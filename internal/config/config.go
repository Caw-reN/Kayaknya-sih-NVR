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
	AppDir         string
	DataDir        string
	DBPath         string
	LogPath        string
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

	// Determine where binaries (bin/go2rtc.exe, bin/rclone.exe) live.
	// In dev mode (go.mod exists in cwd), use cwd.
	// In installed Windows mode (e.g. C:\Program Files\LiteNVR\nvr.exe), always use the executable's directory
	// so Startup / Task Scheduler works regardless of working directory.
	appDir := cwd
	if _, statErr := os.Stat(filepath.Join(cwd, "go.mod")); statErr != nil {
		if exePath, exeErr := os.Executable(); exeErr == nil {
			appDir = filepath.Dir(exePath)
		}
	}

	// Determine writable root directory for database, configs, logs, and default storage.
	// If installed into a read-only folder like C:\Program Files\LiteNVR, automatically use %ProgramData%\LiteNVR.
	dataRoot := os.Getenv("NVR_DATA_DIR")
	if dataRoot == "" {
		if isDirWritable(appDir) {
			dataRoot = appDir
		} else if runtime.GOOS == "windows" {
			progData := os.Getenv("ProgramData")
			if progData == "" {
				progData = `C:\ProgramData`
			}
			dataRoot = filepath.Join(progData, "LiteNVR")
		} else if cfgDir, cfgErr := os.UserConfigDir(); cfgErr == nil {
			dataRoot = filepath.Join(cfgDir, "LiteNVR")
		} else {
			dataRoot = appDir
		}
	}

	port := getEnv("NVR_PORT", "8080")
	dbPath := getEnv("NVR_DB_PATH", filepath.Join(dataRoot, "data", "nvr.db"))
	logPath := getEnv("NVR_LOG_PATH", filepath.Join(dataRoot, "data", "nvr.log"))
	storagePath := getEnv("NVR_STORAGE_PATH", filepath.Join(dataRoot, "storage"))
	jwtSecret := getEnv("NVR_JWT_SECRET", "nvr-local-secret-key-change-in-production")
	go2rtcURL := getEnv("NVR_GO2RTC_URL", "http://127.0.0.1:1984")
	go2rtcConfig := getEnv("NVR_GO2RTC_CONFIG", filepath.Join(dataRoot, "configs", "go2rtc.yaml"))
	go2rtcBin := resolveBinary("NVR_GO2RTC_BIN", appDir, cwd, "go2rtc")
	ffmpegBin := resolveBinary("NVR_FFMPEG_BIN", appDir, cwd, "ffmpeg")
	rcloneBin := resolveBinary("NVR_RCLONE_BIN", appDir, cwd, "rclone")
	rcloneConfig := getEnv("NVR_RCLONE_CONFIG", filepath.Join(dataRoot, "data", "rclone.conf"))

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
		AppDir:         appDir,
		DataDir:        dataRoot,
		DBPath:         dbPath,
		LogPath:        logPath,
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

func isDirWritable(dir string) bool {
	probe := filepath.Join(dir, ".litenvr_probe_tmp")
	f, err := os.OpenFile(probe, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0644)
	if err != nil {
		return false
	}
	_ = f.Close()
	_ = os.Remove(probe)
	return true
}

func resolveBinary(envKey, appDir, cwd, baseName string) string {
	if v := os.Getenv(envKey); v != "" {
		return v
	}
	ext := ""
	if runtime.GOOS == "windows" {
		ext = ".exe"
	}
	for _, root := range []string{appDir, cwd} {
		if root == "" {
			continue
		}
		localBin := filepath.Join(root, "bin", baseName+ext)
		if info, err := os.Stat(localBin); err == nil && !info.IsDir() {
			return localBin
		}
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
