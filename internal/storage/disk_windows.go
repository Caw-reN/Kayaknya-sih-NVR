//go:build windows

package storage

import (
	"fmt"
	"path/filepath"
	"syscall"
	"unsafe"
)

func getVolumeSpace(path string) (total uint64, free uint64) {
	absPath, err := filepath.Abs(path)
	if err != nil {
		absPath = path
	}
	kernel32 := syscall.NewLazyDLL("kernel32.dll")
	getDiskFreeSpaceEx := kernel32.NewProc("GetDiskFreeSpaceExW")

	var freeBytesAvailable, totalNumberOfBytes, totalNumberOfFreeBytes uint64
	pathPtr, err := syscall.UTF16PtrFromString(absPath)
	if err != nil {
		return 0, 0
	}

	r1, _, _ := getDiskFreeSpaceEx.Call(
		uintptr(unsafe.Pointer(pathPtr)),
		uintptr(unsafe.Pointer(&freeBytesAvailable)),
		uintptr(unsafe.Pointer(&totalNumberOfBytes)),
		uintptr(unsafe.Pointer(&totalNumberOfFreeBytes)),
	)
	if r1 == 0 {
		return 0, 0
	}
	return totalNumberOfBytes, totalNumberOfFreeBytes
}

func detectSystemDisks() []DiskInfo {
	kernel32 := syscall.NewLazyDLL("kernel32.dll")
	getLogicalDrives := kernel32.NewProc("GetLogicalDrives")
	getDriveType := kernel32.NewProc("GetDriveTypeW")

	mask, _, _ := getLogicalDrives.Call()
	disks := []DiskInfo{}

	for i := 0; i < 26; i++ {
		if (mask & (1 << uint(i))) == 0 {
			continue
		}
		letter := fmt.Sprintf("%c:\\", 'A'+i)
		ptr, err := syscall.UTF16PtrFromString(letter)
		if err != nil {
			continue
		}
		driveTypeCode, _, _ := getDriveType.Call(uintptr(unsafe.Pointer(ptr)))
		// 2 = Removable (USB), 3 = Fixed (HDD/SSD), 4 = Remote (Network)
		var driveLabel string
		switch driveTypeCode {
		case 2:
			driveLabel = "External / USB"
		case 3:
			driveLabel = "Local Disk"
		case 4:
			driveLabel = "Network Drive"
		default:
			continue
		}

		total, free := getVolumeSpace(letter)
		if total == 0 {
			continue
		}
		used := uint64(0)
		if total >= free {
			used = total - free
		}
		pct := (float64(used) / float64(total)) * 100.0

		disks = append(disks, DiskInfo{
			Mount:         letter,
			Label:         fmt.Sprintf("Drive %c: (%s)", 'A'+i, driveLabel),
			Type:          driveLabel,
			SuggestedPath: filepath.Join(letter, "LiteNVR_Storage"),
			TotalBytes:    total,
			FreeBytes:     free,
			UsedPercent:   pct,
		})
	}
	return disks
}
