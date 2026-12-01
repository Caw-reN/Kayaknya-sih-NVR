package motion

import (
	"bufio"
	"context"
	"fmt"
	"nvr-system/internal/config"
	"nvr-system/internal/db"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

var sceneScoreRegex = regexp.MustCompile(`lavfi\.scene_score=([0-9.]+)`)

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
	ticker := time.NewTicker(20 * time.Second)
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
	if _, err := exec.LookPath(m.cfg.FFmpegBinary); err != nil {
		return
	}

	cameras, err := m.db.ListCameras()
	if err != nil {
		return
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	activeIDs := make(map[int64]bool)
	for _, cam := range cameras {
		if cam.Enabled && cam.MotionEnabled {
			activeIDs[cam.ID] = true
			if _, exists := m.workers[cam.ID]; !exists {
				ctx, cancel := context.WithCancel(context.Background())
				m.workers[cam.ID] = cancel
				go m.runMotionDetector(ctx, cam)
			}
		}
	}

	for camID, cancel := range m.workers {
		if !activeIDs[camID] {
			cancel()
			delete(m.workers, camID)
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

// runMotionDetector reads the low-res Sub-Stream at 2 FPS using FFmpeg's scene filter
// and logs motion markers into SQLite whenever the scene change exceeds sensitivity.
func (m *Manager) runMotionDetector(ctx context.Context, cam db.Camera) {
	for {
		select {
		case <-ctx.Done():
			return
		default:
		}

		latest, err := m.db.GetCamera(cam.ID)
		if err != nil || !latest.Enabled || !latest.MotionEnabled {
			return
		}
		cam = *latest

		streamURL := strings.TrimSpace(cam.SubStreamURL)
		if streamURL == "" {
			streamURL = cam.MainStreamURL
		}
		threshold := cam.MotionSensitivity
		if threshold <= 0 || threshold >= 1 {
			threshold = 0.08
		}

		filter := fmt.Sprintf("fps=2,select='gt(scene,%.3f)',metadata=print:file=-", threshold)
		args := []string{
			"-hide_banner", "-loglevel", "info",
			"-rtsp_transport", "tcp",
			"-i", streamURL,
			"-vf", filter,
			"-an", "-f", "null", "-",
		}

		cmd := exec.CommandContext(ctx, m.cfg.FFmpegBinary, args...)
		stdout, err := cmd.StdoutPipe()
		if err != nil {
			time.Sleep(10 * time.Second)
			continue
		}
		if err := cmd.Start(); err != nil {
			time.Sleep(10 * time.Second)
			continue
		}

		var lastEventEnd time.Time
		scanner := bufio.NewScanner(stdout)
		for scanner.Scan() {
			line := scanner.Text()
			matches := sceneScoreRegex.FindStringSubmatch(line)
			if len(matches) == 2 {
				score, _ := strconv.ParseFloat(matches[1], 64)
				now := time.Now()
				// Coalesce motion markers within 10 seconds to keep timeline clean
				if now.After(lastEventEnd) {
					ev := &db.MotionEvent{
						CameraID:  cam.ID,
						StartTime: now,
						EndTime:   now.Add(10 * time.Second),
						Intensity: score,
					}
					_ = m.db.InsertMotionEvent(ev)
					lastEventEnd = ev.EndTime
				}
			}
		}
		_ = cmd.Wait()

		select {
		case <-time.After(10 * time.Second):
		case <-ctx.Done():
			return
		}
	}
}

