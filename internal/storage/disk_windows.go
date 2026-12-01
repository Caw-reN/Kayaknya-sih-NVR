//go:build windows

package storage

import (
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

