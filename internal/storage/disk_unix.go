//go:build !windows

package storage

import (
	"os"
	"path/filepath"
	"syscall"
)

func getVolumeSpace(path string) (total uint64, free uint64) {
	var stat syscall.Statfs_t
	if err := syscall.Statfs(path, &stat); err != nil {
		return 0, 0
	}
	total = stat.Blocks * uint64(stat.Bsize)
	free = stat.Bavail * uint64(stat.Bsize)
	return total, free
}

func detectSystemDisks() []DiskInfo {
	candidates := []struct {
		mount string
		label string
		kind  string
	}{
		{"/", "Root Volume (/)", "Local Disk"},
		{"/mnt", "Mounted Storage (/mnt)", "External / Mount"},
		{"/media", "Removable Media (/media)", "External / USB"},
	}

	seen := make(map[string]bool)
	disks := []DiskInfo{}

	for _, c := range candidates {
		if _, err := os.Stat(c.mount); err != nil {
			continue
		}
		if seen[c.mount] {
			continue
		}
		seen[c.mount] = true
		total, free := getVolumeSpace(c.mount)
		if total == 0 {
			continue
		}
		used := uint64(0)
		if total >= free {
			used = total - free
		}
		pct := (float64(used) / float64(total)) * 100.0
		suggested := filepath.Join(c.mount, "litenvr-storage")
		if c.mount == "/" {
			suggested = "/var/lib/litenvr/storage"
		}
		disks = append(disks, DiskInfo{
			Mount:         c.mount,
			Label:         c.label,
			Type:          c.kind,
			SuggestedPath: suggested,
			TotalBytes:    total,
			FreeBytes:     free,
			UsedPercent:   pct,
		})
	}
	return disks
}
