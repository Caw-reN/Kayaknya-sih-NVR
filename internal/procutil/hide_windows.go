//go:build windows

package procutil

import (
	"os/exec"
	"syscall"
)

// HideWindow prevents child CLI tools (go2rtc, rclone, ffmpeg) from flashing a black CMD window on Windows.
func HideWindow(cmd *exec.Cmd) {
	if cmd == nil {
		return
	}
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.HideWindow = true
}

