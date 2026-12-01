package media

import (
	"bytes"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"nvr-system/internal/config"
	"nvr-system/internal/db"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"
)

type BrandPreset struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	DefaultPort int    `json:"default_port"`
	MainTpl     string `json:"main_template"`
	SubTpl      string `json:"sub_template"`
	Description string `json:"description"`
}

func GetBrandPresets() []BrandPreset {
	return []BrandPreset{
		{
			ID:          "hikvision",
			Name:        "Hikvision / HiLook",
			DefaultPort: 554,
			MainTpl:     "rtsp://{user}:{pass}@{ip}:{port}/Streaming/Channels/101",
			SubTpl:      "rtsp://{user}:{pass}@{ip}:{port}/Streaming/Channels/102",
			Description: "Channel 101 (Main HD) & Channel 102 (Sub SD)",
		},
		{
			ID:          "dahua",
			Name:        "Dahua / Imou",
			DefaultPort: 554,
			MainTpl:     "rtsp://{user}:{pass}@{ip}:{port}/cam/realmonitor?channel=1&subtype=0",
			SubTpl:      "rtsp://{user}:{pass}@{ip}:{port}/cam/realmonitor?channel=1&subtype=1",
			Description: "Subtype 0 (Main Stream) & Subtype 1 (Sub Stream)",
		},
		{
			ID:          "tapo",
			Name:        "TP-Link Tapo / Vigi",
			DefaultPort: 554,
			MainTpl:     "rtsp://{user}:{pass}@{ip}:{port}/stream1",
			SubTpl:      "rtsp://{user}:{pass}@{ip}:{port}/stream2",
			Description: "/stream1 (1080p/2K Main) & /stream2 (360p Sub)",
		},
		{
			ID:          "ezviz",
			Name:        "EZVIZ",
			DefaultPort: 554,
			MainTpl:     "rtsp://{user}:{pass}@{ip}:{port}/h264/ch1/main/av_stream",
			SubTpl:      "rtsp://{user}:{pass}@{ip}:{port}/h264/ch1/sub/av_stream",
			Description: "Password biasanya berupa 6 digit Verification Code di label kamera",
		},
		{
			ID:          "reolink",
			Name:        "Reolink",
			DefaultPort: 554,
			MainTpl:     "rtsp://{user}:{pass}@{ip}:{port}/h264Preview_01_main",
			SubTpl:      "rtsp://{user}:{pass}@{ip}:{port}/h264Preview_01_sub",
			Description: "Preview_01_main & Preview_01_sub",
		},
		{
			ID:          "custom",
			Name:        "Custom RTSP URL",
			DefaultPort: 554,
			MainTpl:     "rtsp://{ip}:{port}/live/main",
			SubTpl:      "rtsp://{ip}:{port}/live/sub",
			Description: "Input bebas URL RTSP Main-Stream dan Sub-Stream",
		},
	}
}

type Manager struct {
	cfg       *config.Config
	db        *db.DB
	client    *http.Client
	mu        sync.Mutex
	go2rtcCmd *exec.Cmd
}

func NewManager(cfg *config.Config, database *db.DB) *Manager {
	return &Manager{
		cfg: cfg,
		db:  database,
		client: &http.Client{
			Timeout: 3 * time.Second,
		},
	}
}

func StreamNameMain(camID int64) string {
	return fmt.Sprintf("cam_%d_main", camID)
}

func StreamNameSub(camID int64) string {
	return fmt.Sprintf("cam_%d_sub", camID)
}

// StartGo2RTC launches the local go2rtc binary as a managed background process if it isn't already running.
func (m *Manager) StartGo2RTC(stopCh <-chan struct{}) {
	_ = m.SyncGo2RTC()

	if m.IsGo2RTCAvailable() {
		log.Printf("[media] Connected to existing go2rtc engine at %s", m.cfg.Go2RTCURL)
		_ = m.SyncGo2RTC()
		return
	}

	binPath, err := exec.LookPath(m.cfg.Go2RTCBinary)
	if err != nil {
		if info, statErr := os.Stat(m.cfg.Go2RTCBinary); statErr == nil && !info.IsDir() {
			binPath = m.cfg.Go2RTCBinary
		} else {
			log.Printf("[media] go2rtc binary not found at %s (place go2rtc.exe in ./bin/go2rtc.exe)", m.cfg.Go2RTCBinary)
			return
		}
	}

	go func() {
		for {
			select {
			case <-stopCh:
				m.StopGo2RTC()
				return
			default:
			}

			if !m.IsGo2RTCAvailable() {
				cmd := exec.Command(binPath, "-c", m.cfg.Go2RTCConfig)
				m.mu.Lock()
				m.go2rtcCmd = cmd
				m.mu.Unlock()

				if err := cmd.Start(); err != nil {
					log.Printf("[media] Failed to start go2rtc (%s): %v", binPath, err)
					time.Sleep(5 * time.Second)
					continue
				}
				log.Printf("[media] Started embedded go2rtc stream engine (PID %d) on %s", cmd.Process.Pid, m.cfg.Go2RTCURL)

				// Wait briefly for API readiness and sync all active camera streams
				go func() {
					time.Sleep(1200 * time.Millisecond)
					_ = m.SyncGo2RTC()
				}()

				_ = cmd.Wait()
			}

			select {
			case <-stopCh:
				m.StopGo2RTC()
				return
			case <-time.After(3 * time.Second):
			}
		}
	}()
}

func (m *Manager) StopGo2RTC() {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.go2rtcCmd != nil && m.go2rtcCmd.Process != nil {
		_ = m.go2rtcCmd.Process.Kill()
		m.go2rtcCmd = nil
	}
}

// SyncGo2RTC writes the go2rtc.yaml config file and dynamically registers streams via go2rtc REST API if running.
func (m *Manager) SyncGo2RTC() error {
	cameras, err := m.db.ListCameras()
	if err != nil {
		return err
	}

	var buf bytes.Buffer
	buf.WriteString("api:\n  listen: \":1984\"\n  origin: \"*\"\n\nrtsp:\n  listen: \":8554\"\n\nwebrtc:\n  listen: \":8555\"\n\nstreams:\n")
	for _, cam := range cameras {
		if !cam.Enabled {
			continue
		}
		mainName := StreamNameMain(cam.ID)
		subName := StreamNameSub(cam.ID)
		subURL := cam.SubStreamURL
		if strings.TrimSpace(subURL) == "" {
			subURL = cam.MainStreamURL
		}
		buf.WriteString(fmt.Sprintf("  %s:\n    - %s\n", mainName, cam.MainStreamURL))
		buf.WriteString(fmt.Sprintf("  %s:\n    - %s\n", subName, subURL))

		// Attempt dynamic registration with running go2rtc instance
		m.registerDynamicStream(mainName, cam.MainStreamURL)
		m.registerDynamicStream(subName, subURL)
	}

	return os.WriteFile(m.cfg.Go2RTCConfig, buf.Bytes(), 0644)
}

func (m *Manager) registerDynamicStream(name, srcURL string) {
	if m.cfg.Go2RTCURL == "" {
		return
	}
	endpoint := fmt.Sprintf("%s/api/streams?src=%s&name=%s",
		strings.TrimRight(m.cfg.Go2RTCURL, "/"),
		url.QueryEscape(srcURL),
		url.QueryEscape(name),
	)
	req, err := http.NewRequest(http.MethodPut, endpoint, nil)
	if err != nil {
		return
	}
	resp, err := m.client.Do(req)
	if err == nil && resp != nil {
		resp.Body.Close()
	}
}

func (m *Manager) IsGo2RTCAvailable() bool {
	if m.cfg.Go2RTCURL == "" {
		return false
	}
	resp, err := m.client.Get(strings.TrimRight(m.cfg.Go2RTCURL, "/") + "/api")
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	return resp.StatusCode == http.StatusOK
}

type ProbeResult struct {
	Reachable bool   `json:"reachable"`
	Protocol  string `json:"protocol"`
	Host      string `json:"host"`
	LatencyMs int64  `json:"latency_ms"`
	Message   string `json:"message"`
}

// ProbeRTSP tests RTSP connectivity and OPTIONS handshake against the camera endpoint.
func ProbeRTSP(rawURL string, timeout time.Duration) ProbeResult {
	start := time.Now()
	u, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || u.Host == "" {
		return ProbeResult{
			Reachable: false,
			Message:   "Format URL RTSP tidak valid",
		}
	}

	host := u.Host
	if !strings.Contains(host, ":") {
		host = host + ":554"
	}

	conn, err := net.DialTimeout("tcp", host, timeout)
	if err != nil {
		return ProbeResult{
			Reachable: false,
			Protocol:  u.Scheme,
			Host:      host,
			LatencyMs: time.Since(start).Milliseconds(),
			Message:   fmt.Sprintf("Tidak dapat terhubung ke %s (%v)", host, err),
		}
	}
	defer conn.Close()

	_ = conn.SetDeadline(time.Now().Add(timeout))
	req := fmt.Sprintf("OPTIONS %s RTSP/1.0\r\nCSeq: 1\r\nUser-Agent: LightweightNVR/1.0\r\n\r\n", rawURL)
	_, _ = conn.Write([]byte(req))

	buf := make([]byte, 256)
	n, _ := conn.Read(buf)
	reply := string(buf[:n])
	latency := time.Since(start).Milliseconds()

	if strings.HasPrefix(reply, "RTSP/1.0") {
		firstLine := strings.Split(reply, "\r\n")[0]
		return ProbeResult{
			Reachable: true,
			Protocol:  "RTSP/1.0",
			Host:      host,
			LatencyMs: latency,
			Message:   fmt.Sprintf("Terhubung (%s) dalam %d ms", firstLine, latency),
		}
	}

	return ProbeResult{
		Reachable: true,
		Protocol:  strings.ToUpper(u.Scheme),
		Host:      host,
		LatencyMs: latency,
		Message:   fmt.Sprintf("Port TCP %s terbuka (%d ms)", host, latency),
	}
}
