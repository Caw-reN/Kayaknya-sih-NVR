package recorder

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"nvr-system/internal/config"
	"nvr-system/internal/db"
	"nvr-system/internal/media"
	"nvr-system/internal/procutil"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type Manager struct {
	cfg     *config.Config
	db      *db.DB
	mu      sync.Mutex
	workers map[int64]context.CancelFunc
}

func NewManager(cfg *config.Config, database *db.DB) *Manager {
	return &Manager{
		cfg:     cfg,
		db:      database,
		workers: make(map[int64]context.CancelFunc),
	}
}

func (m *Manager) Start(stopCh <-chan struct{}) {
	m.SyncWorkers()
	ticker := time.NewTicker(10 * time.Second)
	go func() {
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				m.SyncWorkers()
			case <-stopCh:
				m.StopAll()
				return
			}
		}
	}()
}

func (m *Manager) SyncWorkers() {
	cameras, err := m.db.ListCameras()
	if err != nil {
		return
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	activeIDs := make(map[int64]bool)
	for _, cam := range cameras {
		if cam.Enabled && cam.RecordEnabled {
			activeIDs[cam.ID] = true
			if _, exists := m.workers[cam.ID]; !exists {
				ctx, cancel := context.WithCancel(context.Background())
				m.workers[cam.ID] = cancel
				go m.runCameraRecorder(ctx, cam)
			}
		}
	}

	for camID, cancel := range m.workers {
		if !activeIDs[camID] {
			cancel()
			delete(m.workers, camID)
			_ = m.db.UpdateCameraStatus(camID, "offline")
		}
	}
}

func (m *Manager) StopAll() {
	m.mu.Lock()
	defer m.mu.Unlock()
	for id, cancel := range m.workers {
		cancel()
		delete(m.workers, id)
	}
}

func (m *Manager) IsFFmpegInstalled() bool {
	_, err := exec.LookPath(m.cfg.FFmpegBinary)
	if err == nil {
		return true
	}
	if info, statErr := os.Stat(m.cfg.FFmpegBinary); statErr == nil && !info.IsDir() {
		return true
	}
	return false
}

func (m *Manager) runCameraRecorder(ctx context.Context, cam db.Camera) {
	segDuration := time.Duration(m.cfg.SegmentMinutes) * time.Minute
	if segDuration <= 0 {
		segDuration = 1 * time.Minute
	}

	for {
		select {
		case <-ctx.Done():
			return
		default:
		}

		// Reload latest camera settings
		latestCam, err := m.db.GetCamera(cam.ID)
		if err != nil || !latestCam.Enabled || !latestCam.RecordEnabled {
			return
		}
		cam = *latestCam

		probe := media.ProbeRTSP(cam.MainStreamURL, 2500*time.Millisecond)
		if !probe.Reachable {
			_ = m.db.UpdateCameraStatus(cam.ID, "offline")
			select {
			case <-time.After(10 * time.Second):
				continue
			case <-ctx.Done():
				return
			}
		}

		startTime := time.Now()
		dateFolder := startTime.Format("2006-01-02")
		camDir := filepath.Join(m.cfg.GetStoragePath(), fmt.Sprintf("cam_%d", cam.ID), dateFolder)
		_ = os.MkdirAll(camDir, 0755)
		fileName := fmt.Sprintf("%s.mp4", startTime.Format("15-04-05"))
		filePath := filepath.Join(camDir, fileName)

		var segID int64
		var recErr error
		if m.IsFFmpegInstalled() {
			segID, recErr = m.recordWithFFmpegLive(ctx, cam, filePath, startTime, segDuration)
		} else {
			// Real-time go2rtc fMP4 stream recorder with instant timeline indexing
			segID, recErr = m.recordWithGo2RTCLive(ctx, cam, filePath, startTime, segDuration)
		}

		endTime := time.Now()
		if info, statErr := os.Stat(filePath); statErr == nil && info.Size() > 16*1024 {
			dur := endTime.Sub(startTime).Seconds()
			if segID > 0 {
				_ = m.db.UpdateSegmentProgress(segID, endTime, dur, info.Size())
			} else {
				_ = m.db.InsertSegment(&db.RecordingSegment{
					CameraID:    cam.ID,
					FilePath:    filePath,
					StartTime:   startTime,
					EndTime:     endTime,
					DurationSec: dur,
					SizeBytes:   info.Size(),
				})
			}
			log.Printf("[recorder] cam %d finalized segment %s (%.1f MB, %.0fs)",
				cam.ID, fileName, float64(info.Size())/(1024*1024), dur)
		} else {
			if segID > 0 {
				_ = m.db.DeleteSegmentByID(segID)
			}
			_ = os.Remove(filePath)
			// Camera RTSP was reachable, but recording failed (e.g., go2rtc restarting) — don't falsely show REC 24/7
			_ = m.db.UpdateCameraStatus(cam.ID, "online")
			if recErr != nil && ctx.Err() == nil {
				log.Printf("[recorder] cam %d segment recording retry: %v", cam.ID, recErr)
			}
			select {
			case <-time.After(4 * time.Second):
			case <-ctx.Done():
				return
			}
		}
	}
}

// recordWithGo2RTCLive streams fMP4 from go2rtc, inserts the segment into SQLite as soon as the first video bytes arrive (~1s),
// and updates the segment's end_time & size_bytes every 3 seconds while recording.
func (m *Manager) recordWithGo2RTCLive(
	ctx context.Context,
	cam db.Camera,
	filePath string,
	startTime time.Time,
	duration time.Duration,
) (int64, error) {
	streamName := media.StreamNameMain(cam.ID)
	baseURL := strings.TrimRight(m.cfg.Go2RTCURL, "/")
	streamURL := fmt.Sprintf("%s/api/stream.mp4?src=%s", baseURL, url.QueryEscape(streamName))

	segCtx, cancel := context.WithTimeout(ctx, duration)
	defer cancel()

	req, err := http.NewRequestWithContext(segCtx, http.MethodGet, streamURL, nil)
	if err != nil {
		return 0, err
	}

	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return 0, fmt.Errorf("go2rtc returned status %d", resp.StatusCode)
	}

	outFile, err := os.Create(filePath)
	if err != nil {
		return 0, err
	}
	defer outFile.Close()

	buf := make([]byte, 32*1024)
	var totalBytes int64
	var segID int64
	lastDBUpdate := time.Now()

	for {
		n, readErr := resp.Body.Read(buf)
		if n > 0 {
			if _, wErr := outFile.Write(buf[:n]); wErr != nil {
				return segID, wErr
			}
			totalBytes += int64(n)
			now := time.Now()

			// Register segment in SQLite immediately once we receive at least 32KB (~1 second of video)
			if segID == 0 && totalBytes >= 32*1024 {
				seg := &db.RecordingSegment{
					CameraID:    cam.ID,
					FilePath:    filePath,
					StartTime:   startTime,
					EndTime:     now,
					DurationSec: now.Sub(startTime).Seconds(),
					SizeBytes:   totalBytes,
				}
				if err := m.db.InsertSegment(seg); err == nil {
					segID = seg.ID
					lastDBUpdate = now
					_ = m.db.UpdateCameraStatus(cam.ID, "recording")
				}
			} else if segID > 0 && now.Sub(lastDBUpdate) >= 3*time.Second {
				_ = m.db.UpdateSegmentProgress(segID, now, now.Sub(startTime).Seconds(), totalBytes)
				lastDBUpdate = now
			}
		}

		if readErr != nil {
			if segCtx.Err() == context.DeadlineExceeded {
				return segID, nil
			}
			return segID, readErr
		}
	}
}

func (m *Manager) recordWithFFmpegLive(
	ctx context.Context,
	cam db.Camera,
	filePath string,
	startTime time.Time,
	duration time.Duration,
) (int64, error) {
	segCtx, segCancel := context.WithTimeout(ctx, duration+15*time.Second)
	defer segCancel()

	args := []string{
		"-hide_banner", "-loglevel", "error",
		"-rtsp_transport", "tcp",
		"-i", cam.MainStreamURL,
		"-c:v", "copy",
	}
	if cam.AudioEnabled {
		args = append(args, "-c:a", "aac")
	} else {
		args = append(args, "-an")
	}
	args = append(args,
		"-t", fmt.Sprintf("%d", int(duration.Seconds())),
		"-movflags", "+frag_keyframe+empty_moov+default_base_moof",
		"-y", filePath,
	)

	cmd := exec.CommandContext(segCtx, m.cfg.FFmpegBinary, args...)
	procutil.HideWindow(cmd)
	if err := cmd.Start(); err != nil {
		return 0, err
	}

	var segID int64
	doneCh := make(chan error, 1)
	go func() {
		doneCh <- cmd.Wait()
	}()

	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()

	for {
		select {
		case err := <-doneCh:
			return segID, err
		case <-ticker.C:
			if info, statErr := os.Stat(filePath); statErr == nil && info.Size() >= 32*1024 {
				now := time.Now()
				if segID == 0 {
					seg := &db.RecordingSegment{
						CameraID:    cam.ID,
						FilePath:    filePath,
						StartTime:   startTime,
						EndTime:     now,
						DurationSec: now.Sub(startTime).Seconds(),
						SizeBytes:   info.Size(),
					}
					if iErr := m.db.InsertSegment(seg); iErr == nil {
						segID = seg.ID
						_ = m.db.UpdateCameraStatus(cam.ID, "recording")
					}
				} else {
					_ = m.db.UpdateSegmentProgress(segID, now, now.Sub(startTime).Seconds(), info.Size())
				}
			}
		}
	}
}
