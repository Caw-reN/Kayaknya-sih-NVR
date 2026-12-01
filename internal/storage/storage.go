package storage

import (
	"log"
	"nvr-system/internal/config"
	"nvr-system/internal/db"
	"os"
	"path/filepath"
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
	total, free := getVolumeSpace(m.cfg.StoragePath)
	used := uint64(0)
	if total >= free {
		used = total - free
	}
	nvrUsed := calculateDirSize(m.cfg.StoragePath)
	pct := 0.0
	if total > 0 {
		pct = (float64(used) / float64(total)) * 100.0
	}
	return DiskStats{
		Path:         m.cfg.StoragePath,
		TotalBytes:   total,
		UsedBytes:    used,
		FreeBytes:    free,
		NVRUsedBytes: nvrUsed,
		UsedPercent:  pct,
	}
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

