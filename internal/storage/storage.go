package storage

import (
	"fmt"
	"log"
	"nvr-system/internal/config"
	"nvr-system/internal/db"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

type DiskStats struct {
	Path         string  `json:"path"`
	TotalBytes   uint64  `json:"total_bytes"`
	UsedBytes    uint64  `json:"used_bytes"`
	FreeBytes    uint64  `json:"free_bytes"`
	NVRUsedBytes uint64  `json:"nvr_used_bytes"`
	UsedPercent  float64 `json:"used_percent"`
}

type DiskInfo struct {
	Mount         string  `json:"mount"`
	Label         string  `json:"label"`
	Type          string  `json:"type"`
	SuggestedPath string  `json:"suggested_path"`
	TotalBytes    uint64  `json:"total_bytes"`
	FreeBytes     uint64  `json:"free_bytes"`
	UsedPercent   float64 `json:"used_percent"`
}

type DirEntry struct {
	Name string `json:"name"`
	Path string `json:"path"`
}

type BrowseResult struct {
	CurrentPath string     `json:"current_path"`
	ParentPath  string     `json:"parent_path"`
	Directories []DirEntry `json:"directories"`
}

type Manager struct {
	cfg *config.Config
	db  *db.DB
}

func NewManager(cfg *config.Config, database *db.DB) *Manager {
	return &Manager{cfg: cfg, db: database}
}

func (m *Manager) StartRetentionWorker(stopCh <-chan struct{}) {
	ticker := time.NewTicker(10 * time.Minute)
	go func() {
		defer ticker.Stop()
		m.RunCleanup()
		for {
			select {
			case <-ticker.C:
				m.RunCleanup()
			case <-stopCh:
				return
			}
		}
	}()
}

// RunCleanup deletes segments and motion events older than each camera's retention_days.
func (m *Manager) RunCleanup() int {
	cameras, err := m.db.ListCameras()
	if err != nil {
		log.Printf("[storage] list cameras error: %v", err)
		return 0
	}

	deletedCount := 0
	now := time.Now()
	for _, cam := range cameras {
		days := cam.RetentionDays
		if days <= 0 {
			days = 7
		}
		cutoff := now.AddDate(0, 0, -days)
		expired, err := m.db.ListExpiredSegments(cam.ID, cutoff)
		if err != nil {
			continue
		}
		for _, seg := range expired {
			_ = os.Remove(seg.FilePath)
			if err := m.db.DeleteSegmentByID(seg.ID); err == nil {
				deletedCount++
			}
		}
		_ = m.db.DeleteExpiredMotionEvents(cam.ID, cutoff)
	}
	if deletedCount > 0 {
		log.Printf("[storage] retention worker pruned %d expired recording segments", deletedCount)
	}
	return deletedCount
}

func (m *Manager) GetDiskStats() DiskStats {
	storagePath := m.cfg.GetStoragePath()
	total, free := getVolumeSpace(storagePath)
	used := uint64(0)
	if total >= free {
		used = total - free
	}
	nvrUsed := calculateDirSize(storagePath)
	nvrUsed := m.db.GetTotalRecordingBytes()
	pct := 0.0
	if total > 0 {
		pct = (float64(used) / float64(total)) * 100.0
	}
	return DiskStats{
		Path:         storagePath,
		TotalBytes:   total,
		UsedBytes:    used,
		FreeBytes:    free,
		NVRUsedBytes: nvrUsed,
		UsedPercent:  pct,
	}
}

func (m *Manager) ListDisks() []DiskInfo {
	return detectSystemDisks()
}

// UpdateStoragePath validates, creates, write-tests, persists, and activates a new storage directory.
func (m *Manager) UpdateStoragePath(rawPath string) (string, error) {
	cleaned := strings.TrimSpace(rawPath)
	if cleaned == "" {
		return "", fmt.Errorf("path folder penyimpanan wajib diisi")
	}
	absPath, err := filepath.Abs(cleaned)
	if err != nil {
		return "", fmt.Errorf("path tidak valid: %w", err)
	}
	if err := os.MkdirAll(absPath, 0755); err != nil {
		return "", fmt.Errorf("gagal membuat atau mengakses folder %s: %v", absPath, err)
	}

	// Verify write permissions with a temporary probe file
	probeFile := filepath.Join(absPath, ".litenvr_write_test")
	if err := os.WriteFile(probeFile, []byte("ok"), 0644); err != nil {
		return "", fmt.Errorf("folder %s tidak memiliki izin tulis (read-only): %v", absPath, err)
	}
	_ = os.Remove(probeFile)

	if err := m.db.SetSetting("storage_path", absPath); err != nil {
		return "", fmt.Errorf("gagal menyimpan konfigurasi ke database: %w", err)
	}
	m.cfg.SetStoragePath(absPath)
	log.Printf("[storage] active video storage directory changed to: %s", absPath)
	return absPath, nil
}

// BrowseDirectory returns subdirectories inside the given path for the Admin folder picker.
func (m *Manager) BrowseDirectory(rawDir string) (*BrowseResult, error) {
	target := strings.TrimSpace(rawDir)
	if target == "" {
		target = m.cfg.GetStoragePath()
	}
	absDir, err := filepath.Abs(target)
	if err != nil {
		return nil, err
	}

	entries, err := os.ReadDir(absDir)
	if err != nil {
		return nil, fmt.Errorf("tidak dapat membuka folder %s: %v", absDir, err)
	}

	dirs := []DirEntry{}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		name := entry.Name()
		// Skip hidden/system folders like $RECYCLE.BIN or System Volume Information
		if strings.HasPrefix(name, "$") || strings.HasPrefix(name, ".") || strings.EqualFold(name, "System Volume Information") {
			continue
		}
		dirs = append(dirs, DirEntry{
			Name: name,
			Path: filepath.Join(absDir, name),
		})
	}
	sort.Slice(dirs, func(i, j int) bool {
		return strings.ToLower(dirs[i].Name) < strings.ToLower(dirs[j].Name)
	})

	parent := filepath.Dir(absDir)
	if parent == absDir {
		parent = ""
	}

	return &BrowseResult{
		CurrentPath: absDir,
		ParentPath:  parent,
		Directories: dirs,
	}, nil
}

func calculateDirSize(root string) uint64 {
	var size uint64
	_ = filepath.Walk(root, func(_ string, info os.FileInfo, err error) error {
		if err == nil && info != nil && !info.IsDir() {
			size += uint64(info.Size())
		}
		return nil
	})
	return size
}
