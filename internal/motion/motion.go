package motion

import (
	"bufio"
	"context"
	"encoding/binary"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"net/url"
	"nvr-system/internal/config"
	"nvr-system/internal/db"
	"nvr-system/internal/media"
	"nvr-system/internal/procutil"
	"os"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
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
	ticker := time.NewTicker(15 * time.Second)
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

func (m *Manager) isFFmpegInstalled() bool {
	if _, err := exec.LookPath(m.cfg.FFmpegBinary); err == nil {
		return true
	}
	if info, err := os.Stat(m.cfg.FFmpegBinary); err == nil && !info.IsDir() {
		return true
	}
	return false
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

		if m.isFFmpegInstalled() {
			m.runFFmpegMotion(ctx, cam)
		} else {
			m.runGo2RTCPFrameMotion(ctx, cam)
		}

		select {
		case <-time.After(8 * time.Second):
		case <-ctx.Done():
			return
		}
	}
}

// runGo2RTCPFrameMotion analyzes H.264 P-frame byte sizes from the low-resolution sub-stream via go2rtc.
// Zero video decoding (< 0.1% CPU) and zero external FFmpeg required.
// When objects move in the frame, H.264 inter-frame (P-frame) sizes surge significantly above the quiet baseline.
func (m *Manager) runGo2RTCPFrameMotion(ctx context.Context, cam db.Camera) {
	streamName := media.StreamNameSub(cam.ID)
	baseURL := strings.TrimRight(m.cfg.Go2RTCURL, "/")
	streamURL := fmt.Sprintf("%s/api/stream.mp4?src=%s", baseURL, url.QueryEscape(streamName))

	streamCtx, streamCancel := context.WithCancel(ctx)
	defer streamCancel()

	// Use a dedicated HTTP client with response header timeout so initial connect cannot hang forever
	client := &http.Client{
		Transport: &http.Transport{
			ResponseHeaderTimeout: 15 * time.Second,
		},
	}

	req, err := http.NewRequestWithContext(streamCtx, http.MethodGet, streamURL, nil)
	if err != nil {
		return
	}

	resp, err := client.Do(req)
	if err != nil {
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return
	}

	// Anti-stall watchdog: if go2rtc stops delivering frames for > 20s (e.g. silent camera RTSP hiccup),
	// force-close resp.Body so io.ReadFull immediately unblocks and the worker reconnects cleanly.
	var lastActivityUnix int64
	atomic.StoreInt64(&lastActivityUnix, time.Now().Unix())
	watchdogDone := make(chan struct{})
	defer close(watchdogDone)

	go func() {
		ticker := time.NewTicker(5 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-watchdogDone:
				return
			case <-streamCtx.Done():
				_ = resp.Body.Close()
				return
			case <-ticker.C:
				last := atomic.LoadInt64(&lastActivityUnix)
				if time.Now().Unix()-last > 20 {
					log.Printf("[motion] cam %d sub-stream stalled (>20s without frames) — reconnecting...", cam.ID)
					streamCancel()
					_ = resp.Body.Close()
					return
				}
			}
		}
	}()

	log.Printf("[motion] cam %d started lightweight Pure-Go sub-stream motion detector (sensitivity=%.2f)",
		cam.ID, cam.MotionSensitivity)

	// Map camera sensitivity (0.04=Tinggi, 0.08=Sedang, 0.15=Rendah) to P-frame surge threshold
	surgeMultiplier := 1.45 // Sedang default (+45% above quiet baseline)
	if cam.MotionSensitivity <= 0.05 {
		surgeMultiplier = 1.25 // Tinggi (+25%)
	} else if cam.MotionSensitivity >= 0.12 {
		surgeMultiplier = 1.80 // Rendah (+80%)
	}

	var (
		headerBuf       [8]byte
		videoTrackID    uint32 = 1 // auto-updated from moov box if audio/video tracks swap
		windowSum       int64
		windowCount     int64
		windowStart     = time.Now()
		warmupSeconds   = 0
		baseline        = 0.0
		consecutiveHits = 0
		lastEventEnd    time.Time
		lastTrackID     uint32
		lastIsPFrame    bool
		expectingMdat   bool
	)

	for {
		if _, err := io.ReadFull(resp.Body, headerBuf[:]); err != nil {
			return
		}
		atomic.StoreInt64(&lastActivityUnix, time.Now().Unix())

		boxSize := int64(binary.BigEndian.Uint32(headerBuf[0:4]))
		boxType := string(headerBuf[4:8])
		if boxSize < 8 {
			return
		}
		payloadSize := boxSize - 8

		switch boxType {
		case "moov":
			if payloadSize > 256*1024 {
				if _, err := io.CopyN(io.Discard, resp.Body, payloadSize); err != nil {
					return
				}
				expectingMdat = false
				continue
			}
			moovBody := make([]byte, payloadSize)
			if _, err := io.ReadFull(resp.Body, moovBody); err != nil {
				return
			}
			if detected := parseMoovVideoTrackID(moovBody); detected > 0 {
				videoTrackID = detected
			}
			expectingMdat = false

		case "moof":
			if payloadSize > 64*1024 {
				if _, err := io.CopyN(io.Discard, resp.Body, payloadSize); err != nil {
					return
				}
				expectingMdat = false
				continue
			}
			moofBody := make([]byte, payloadSize)
			if _, err := io.ReadFull(resp.Body, moofBody); err != nil {
				return
			}
			tid, isKeyframe := parseMoofTrackAndKeyframe(moofBody)
			lastTrackID = tid
			lastIsPFrame = !isKeyframe
			expectingMdat = true

		case "mdat":
			if _, err := io.CopyN(io.Discard, resp.Body, payloadSize); err != nil {
				return
			}
			if expectingMdat && lastTrackID == videoTrackID && lastIsPFrame && payloadSize > 0 {
				windowSum += payloadSize
				windowCount++
			}
			expectingMdat = false

		default:
			if _, err := io.CopyN(io.Discard, resp.Body, payloadSize); err != nil {
				return
			}
			expectingMdat = false
		}

		// Evaluate once per second
		now := time.Now()
		if now.Sub(windowStart) >= time.Second {
			if windowCount >= 3 {
				avgBytes := float64(windowSum) / float64(windowCount)
				warmupSeconds++

				if warmupSeconds <= 5 {
					// Initial baseline calibration (5 seconds)
					if baseline == 0 {
						baseline = avgBytes
					} else {
						// Favor lower quiet frames during warmup
						baseline = math.Min(baseline, avgBytes)*0.6 + avgBytes*0.4
					}
				} else if baseline > 0 {
					ratio := avgBytes / baseline

					// Require meaningful surge ratio + at least 120B frame & 80B delta above quiet baseline
					// (catches quiet low-bitrate rooms like Server room while still ignoring tiny OSD clock ticks)
					if ratio >= surgeMultiplier && avgBytes >= 120 && (avgBytes-baseline) >= 80 {
						consecutiveHits++
						// Require 2 consecutive seconds of elevated P-frame activity to ignore flicker
						if consecutiveHits >= 2 && now.After(lastEventEnd) {
							intensity := math.Min(1.0, (ratio-1.0)/2.0)
							ev := &db.MotionEvent{
								CameraID:  cam.ID,
								StartTime: now.Add(-1 * time.Second),
								EndTime:   now.Add(10 * time.Second),
								Intensity: math.Round(intensity*100) / 100,
							}
							if err := m.db.InsertMotionEvent(ev); err == nil {
								log.Printf("[motion] cam %d detected movement (ratio=%.2fx, avg=%.0fB vs base=%.0fB)",
									cam.ID, ratio, avgBytes, baseline)
							}
							lastEventEnd = now.Add(12 * time.Second)
						}
						// Adapt baseline very slowly during sustained motion
						baseline = baseline*0.99 + avgBytes*0.01
					} else {
						consecutiveHits = 0
						// Adapt baseline faster downward when scene settles, smoothly upward on minor lighting drift
						if avgBytes < baseline {
							baseline = baseline*0.85 + avgBytes*0.15
						} else {
							baseline = baseline*0.95 + avgBytes*0.05
						}
					}
				}
			}

			windowSum = 0
			windowCount = 0
			windowStart = now

			// Periodically reload camera sensitivity setting every ~15s
			if warmupSeconds%15 == 0 {
				if latest, err := m.db.GetCamera(cam.ID); err == nil {
					if !latest.Enabled || !latest.MotionEnabled {
						return
					}
					if latest.MotionSensitivity <= 0.05 {
						surgeMultiplier = 1.25
					} else if latest.MotionSensitivity >= 0.12 {
						surgeMultiplier = 1.80
					} else {
						surgeMultiplier = 1.45
					}
				}
			}
		}
	}
}

// parseMoovVideoTrackID inspects the MP4 moov box to find the track_id whose mdia/hdlr handler is "vide".
func parseMoovVideoTrackID(moovBody []byte) uint32 {
	pos := 0
	for pos+8 <= len(moovBody) {
		sz := int(binary.BigEndian.Uint32(moovBody[pos : pos+4]))
		tp := string(moovBody[pos+4 : pos+8])
		if sz < 8 || pos+sz > len(moovBody) {
			break
		}
		if tp == "trak" {
			trak := moovBody[pos+8 : pos+sz]
			var tid uint32
			var isVideo bool
			tpos := 0
			for tpos+8 <= len(trak) {
				tsz := int(binary.BigEndian.Uint32(trak[tpos : tpos+4]))
				ttp := string(trak[tpos+4 : tpos+8])
				if tsz < 8 || tpos+tsz > len(trak) {
					break
				}
				tbox := trak[tpos : tpos+tsz]
				if ttp == "tkhd" && len(tbox) >= 24 {
					version := tbox[8]
					if version == 1 && len(tbox) >= 32 {
						tid = binary.BigEndian.Uint32(tbox[28:32])
					} else {
						tid = binary.BigEndian.Uint32(tbox[20:24])
					}
				} else if ttp == "mdia" {
					mdia := tbox[8:]
					mpos := 0
					for mpos+8 <= len(mdia) {
						msz := int(binary.BigEndian.Uint32(mdia[mpos : mpos+4]))
						mtp := string(mdia[mpos+4 : mpos+8])
						if msz < 8 || mpos+msz > len(mdia) {
							break
						}
						if mtp == "hdlr" && msz >= 20 {
							if string(mdia[mpos+16:mpos+20]) == "vide" {
								isVideo = true
							}
						}
						mpos += msz
					}
				}
				tpos += tsz
			}
			if isVideo && tid > 0 {
				return tid
			}
		}
		pos += sz
	}
	return 0
}

func parseMoofTrackAndKeyframe(moofBody []byte) (trackID uint32, isKeyframe bool) {
	isKeyframe = true
	pos := 0
	for pos+8 <= len(moofBody) {
		sz := int(binary.BigEndian.Uint32(moofBody[pos : pos+4]))
		tp := string(moofBody[pos+4 : pos+8])
		if sz < 8 || pos+sz > len(moofBody) {
			break
		}
		if tp == "traf" {
			traf := moofBody[pos : pos+sz]
			tpos := 8
			for tpos+8 <= len(traf) {
				tsz := int(binary.BigEndian.Uint32(traf[tpos : tpos+4]))
				ttp := string(traf[tpos+4 : tpos+8])
				if tsz < 8 || tpos+tsz > len(traf) {
					break
				}
				tbox := traf[tpos : tpos+tsz]
				if ttp == "tfhd" && len(tbox) >= 16 {
					flags := uint32(tbox[9])<<16 | uint32(tbox[10])<<8 | uint32(tbox[11])
					trackID = binary.BigEndian.Uint32(tbox[12:16])
					off := 16
					if flags&0x000001 != 0 {
						off += 8
					}
					if flags&0x000002 != 0 {
						off += 4
					}
					if flags&0x000008 != 0 {
						off += 4
					}
					if flags&0x000010 != 0 {
						off += 4
					}
					if flags&0x000020 != 0 && off+4 <= len(tbox) {
						sampleFlags := binary.BigEndian.Uint32(tbox[off : off+4])
						isKeyframe = (sampleFlags & 0x00010000) == 0
					}
					return trackID, isKeyframe
				}
				tpos += tsz
			}
		}
		pos += sz
	}
	return trackID, isKeyframe
}

// runFFmpegMotion uses FFmpeg's scene filter from Sub-Stream at 2 FPS when FFmpeg is installed.
func (m *Manager) runFFmpegMotion(ctx context.Context, cam db.Camera) {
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
	procutil.HideWindow(cmd)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return
	}
	if err := cmd.Start(); err != nil {
		return
	}

	var lastEventEnd time.Time
	scanner := bufio.NewScanner(stdout)
	for scanner.Scan() {
		line := scanner.Text()
		matches := sceneScoreRegex.FindStringSubmatch(line)
		if len(matches) == 2 {
			score, _ := strconv.ParseFloat(matches[1], 64)
			now := time.Now()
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
}
