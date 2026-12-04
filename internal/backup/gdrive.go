package backup

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"nvr-system/internal/config"
	"nvr-system/internal/db"
	"nvr-system/internal/media"
	"nvr-system/internal/procutil"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const remoteName = "gdrive"

var (
	authURLRegex      = regexp.MustCompile(`https?://127\.0\.0\.1:\d+/auth\S*`)
	unsafeFolderChars = regexp.MustCompile(`[^a-zA-Z0-9_\- ]+`)
)

type Settings struct {
	Enabled          bool    `json:"enabled"`
	FolderName       string  `json:"folder_name"`
	RetentionDays    int     `json:"retention_days"`
	ChunkMinutes     int     `json:"chunk_minutes"`
	CameraIDs        []int64 `json:"camera_ids"`
	BandwidthLimitMB int     `json:"bw_limit_mb"`
}

type DriveQuota struct {
	Total   int64 `json:"total"`
	Used    int64 `json:"used"`
	Free    int64 `json:"free"`
	Trashed int64 `json:"trashed"`
}

type AuthState struct {
	Status  string `json:"status"` // idle | waiting | success | error
	AuthURL string `json:"auth_url"`
	Error   string `json:"error"`
}

type StatusReport struct {
	RcloneInstalled  bool           `json:"rclone_installed"`
	RcloneVersion    string         `json:"rclone_version"`
	Connected        bool           `json:"connected"`
	Settings         Settings       `json:"settings"`
	Quota            *DriveQuota    `json:"quota,omitempty"`
	IsRunning        bool           `json:"is_running"`
	CurrentTask      string         `json:"current_task"`
	LastRunAt        string         `json:"last_run_at"`
	LastCleanupAt    string         `json:"last_cleanup_at"`
	LastError        string         `json:"last_error"`
	TotalUploaded    int            `json:"total_uploaded_files"`
	TotalBytes       int64          `json:"total_uploaded_bytes"`
	RecentJobs       []db.BackupJob `json:"recent_jobs"`
	Auth             AuthState      `json:"auth"`
}

type Manager struct {
	cfg *config.Config
	db  *db.DB

	mu            sync.Mutex
	isRunning     bool
	currentTask   string
	lastRunAt     time.Time
	lastCleanupAt time.Time
	lastError     string

	quotaMu      sync.Mutex
	cachedQuota  *DriveQuota
	quotaFetched time.Time

	authMu     sync.Mutex
	authState  AuthState
	authCancel context.CancelFunc

	triggerCh chan struct{}
}

func NewManager(cfg *config.Config, database *db.DB) *Manager {
	return &Manager{
		cfg:       cfg,
		db:        database,
		authState: AuthState{Status: "idle"},
		triggerCh: make(chan struct{}, 1),
	}
}

func (m *Manager) Start(stopCh <-chan struct{}) {
	backupTicker := time.NewTicker(2 * time.Minute)
	cleanupTicker := time.NewTicker(1 * time.Hour)

	go func() {
		defer backupTicker.Stop()
		defer cleanupTicker.Stop()

		// Slight initial delay so cameras & recorder settle first
		select {
		case <-time.After(25 * time.Second):
			m.runBackupCycle()
			m.runRetentionCleanup()
		case <-stopCh:
			return
		}

		for {
			select {
			case <-backupTicker.C:
				m.runBackupCycle()
			case <-m.triggerCh:
				m.runBackupCycle()
			case <-cleanupTicker.C:
				m.runRetentionCleanup()
			case <-stopCh:
				m.CancelAuth()
				return
			}
		}
	}()
}

func (m *Manager) TriggerBackupNow() {
	select {
	case m.triggerCh <- struct{}{}:
	default:
	}
}

func (m *Manager) resolveRcloneBin() (string, bool) {
	if m.cfg.RcloneBinary != "" {
		if info, err := os.Stat(m.cfg.RcloneBinary); err == nil && !info.IsDir() {
			return m.cfg.RcloneBinary, true
		}
		if path, err := exec.LookPath(m.cfg.RcloneBinary); err == nil {
			return path, true
		}
	}
	if path, err := exec.LookPath("rclone"); err == nil {
		return path, true
	}
	return "", false
}

func (m *Manager) IsRcloneInstalled() bool {
	_, ok := m.resolveRcloneBin()
	return ok
}

func hiddenCmd(ctx context.Context, name string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, name, args...)
	procutil.HideWindow(cmd)
	return cmd
}

func (m *Manager) RcloneVersion() string {
	bin, ok := m.resolveRcloneBin()
	if !ok {
		return ""
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	out, err := hiddenCmd(ctx, bin, "version").Output()
	if err != nil {
		return ""
	}
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	if len(lines) > 0 {
		return strings.TrimSpace(lines[0])
	}
	return ""
}

func (m *Manager) IsConnected() bool {
	bin, ok := m.resolveRcloneBin()
	if !ok {
		return false
	}
	if _, err := os.Stat(m.cfg.RcloneConfig); err != nil {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	out, err := hiddenCmd(ctx, bin, "listremotes", "--config", m.cfg.RcloneConfig).Output()
	if err != nil {
		return false
	}
	for _, line := range strings.Split(string(out), "\n") {
		if strings.TrimSpace(line) == remoteName+":" {
			return true
		}
	}
	return false
}

func (m *Manager) GetSettings() Settings {
	s := Settings{
		Enabled:          false,
		FolderName:       "LiteNVR_Backup",
		RetentionDays:    14,
		ChunkMinutes:     15,
		CameraIDs:        []int64{},
		BandwidthLimitMB: 0,
	}

	if v, err := m.db.GetSetting("gdrive_enabled"); err == nil {
		s.Enabled = v == "true" || v == "1"
	}
	if v, err := m.db.GetSetting("gdrive_folder"); err == nil && strings.TrimSpace(v) != "" {
		s.FolderName = sanitizeDriveFolder(v)
	}
	if v, err := m.db.GetSetting("gdrive_retention_days"); err == nil {
		if n, err := strconv.Atoi(v); err == nil && n >= 1 && n <= 365 {
			s.RetentionDays = n
		}
	}
	if v, err := m.db.GetSetting("gdrive_chunk_minutes"); err == nil {
		if n, err := strconv.Atoi(v); err == nil && (n == 15 || n == 30 || n == 60) {
			s.ChunkMinutes = n
		}
	}
	if v, err := m.db.GetSetting("gdrive_camera_ids"); err == nil && strings.TrimSpace(v) != "" {
		for _, part := range strings.Split(v, ",") {
			if id, err := strconv.ParseInt(strings.TrimSpace(part), 10, 64); err == nil && id > 0 {
				s.CameraIDs = append(s.CameraIDs, id)
			}
		}
	}
	if v, err := m.db.GetSetting("gdrive_bw_limit"); err == nil {
		if n, err := strconv.Atoi(v); err == nil && n >= 0 && n <= 1000 {
			s.BandwidthLimitMB = n
		}
	}
	return s
}

func (m *Manager) SaveSettings(s Settings) (Settings, error) {
	s.FolderName = sanitizeDriveFolder(s.FolderName)
	if s.FolderName == "" {
		s.FolderName = "LiteNVR_Backup"
	}
	if s.RetentionDays < 1 {
		s.RetentionDays = 14
	}
	if s.RetentionDays > 365 {
		s.RetentionDays = 365
	}
	if s.ChunkMinutes != 15 && s.ChunkMinutes != 30 && s.ChunkMinutes != 60 {
		s.ChunkMinutes = 15
	}
	if s.BandwidthLimitMB < 0 {
		s.BandwidthLimitMB = 0
	}

	enabledStr := "false"
	if s.Enabled {
		enabledStr = "true"
	}
	var idParts []string
	for _, id := range s.CameraIDs {
		if id > 0 {
			idParts = append(idParts, strconv.FormatInt(id, 10))
		}
	}

	pairs := map[string]string{
		"gdrive_enabled":        enabledStr,
		"gdrive_folder":         s.FolderName,
		"gdrive_retention_days": strconv.Itoa(s.RetentionDays),
		"gdrive_chunk_minutes":  strconv.Itoa(s.ChunkMinutes),
		"gdrive_camera_ids":     strings.Join(idParts, ","),
		"gdrive_bw_limit":       strconv.Itoa(s.BandwidthLimitMB),
	}
	for k, v := range pairs {
		if err := m.db.SetSetting(k, v); err != nil {
			return s, err
		}
	}

	if s.Enabled && m.IsConnected() {
		m.TriggerBackupNow()
	}
	return s, nil
}

// StartAuth spawns `rclone authorize "drive" --auth-no-open-browser`, extracts the local OAuth URL,
// and waits asynchronously for the user to finish signing in to Google in their browser.
func (m *Manager) StartAuth() (AuthState, error) {
	bin, ok := m.resolveRcloneBin()
	if !ok {
		return AuthState{Status: "error", Error: "rclone.exe tidak ditemukan di folder bin/"}, fmt.Errorf("rclone tidak ditemukan")
	}

	m.CancelAuth()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	cmd := hiddenCmd(ctx, bin, "authorize", "drive", "--auth-no-open-browser")

	stdoutPipe, err := cmd.StdoutPipe()
	if err != nil {
		cancel()
		return AuthState{}, err
	}
	stderrPipe, err := cmd.StderrPipe()
	if err != nil {
		cancel()
		return AuthState{}, err
	}

	if err := cmd.Start(); err != nil {
		cancel()
		return AuthState{}, fmt.Errorf("gagal menjalankan rclone authorize: %w", err)
	}

	m.authMu.Lock()
	m.authCancel = cancel
	m.authState = AuthState{Status: "waiting"}
	m.authMu.Unlock()

	urlFoundCh := make(chan string, 1)

	// Read stderr for the OAuth callback link
	go func() {
		scanner := bufio.NewScanner(stderrPipe)
		for scanner.Scan() {
			line := scanner.Text()
			if match := authURLRegex.FindString(line); match != "" {
				m.authMu.Lock()
				m.authState.AuthURL = match
				m.authMu.Unlock()
				select {
				case urlFoundCh <- match:
				default:
				}
			}
		}
	}()

	// Read stdout for the final OAuth token JSON and finish configuring remote
	go func() {
		defer cancel()
		outBytes, _ := io.ReadAll(stdoutPipe)
		waitErr := cmd.Wait()

		tokenJSON := extractOAuthTokenJSON(string(outBytes))
		if tokenJSON == "" {
			if ctx.Err() == context.Canceled {
				return
			}
			errMsg := "Proses login Google dibatalkan atau waktu habis (5 menit)."
			if waitErr != nil {
				errMsg = fmt.Sprintf("Login Google gagal: %v", waitErr)
			}
			m.authMu.Lock()
			if m.authState.Status == "waiting" {
				m.authState = AuthState{Status: "error", Error: errMsg}
			}
			m.authMu.Unlock()
			return
		}

		if err := m.SaveManualToken(tokenJSON); err != nil {
			m.authMu.Lock()
			m.authState = AuthState{Status: "error", Error: err.Error()}
			m.authMu.Unlock()
			return
		}

		m.authMu.Lock()
		m.authState = AuthState{Status: "success"}
		m.authMu.Unlock()
		log.Printf("[backup] Google Drive OAuth connected successfully via rclone")
	}()

	// Wait up to 4 seconds for rclone to print the OAuth URL so we can return it immediately to the UI
	select {
	case <-urlFoundCh:
	case <-time.After(4 * time.Second):
	}

	return m.GetAuthState(), nil
}

func (m *Manager) CancelAuth() {
	m.authMu.Lock()
	defer m.authMu.Unlock()
	if m.authCancel != nil {
		m.authCancel()
		m.authCancel = nil
	}
	if m.authState.Status == "waiting" {
		m.authState = AuthState{Status: "idle"}
	}
}

func (m *Manager) GetAuthState() AuthState {
	m.authMu.Lock()
	defer m.authMu.Unlock()
	return m.authState
}

// SaveManualToken configures the [gdrive] remote in data/rclone.conf using a pasted or captured OAuth token JSON.
func (m *Manager) SaveManualToken(rawToken string) error {
	bin, ok := m.resolveRcloneBin()
	if !ok {
		return fmt.Errorf("rclone.exe tidak ditemukan")
	}

	tokenJSON := extractOAuthTokenJSON(rawToken)
	if tokenJSON == "" {
		return fmt.Errorf("format token tidak valid — pastikan berupa JSON dari rclone authorize \"drive\"")
	}

	_ = os.MkdirAll(filepath.Dir(m.cfg.RcloneConfig), 0755)

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	// Remove existing remote first if present, then recreate cleanly
	_ = hiddenCmd(ctx, bin, "config", "delete", remoteName, "--config", m.cfg.RcloneConfig).Run()

	cmd := hiddenCmd(ctx, bin,
		"config", "create", remoteName, "drive",
		"scope", "drive",
		"token", tokenJSON,
		"--config", m.cfg.RcloneConfig,
		"--non-interactive",
	)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("gagal menyimpan kredensial Google Drive: %s", strings.TrimSpace(stderr.String()))
	}

	// Verify connection & refresh cached quota
	m.invalidateQuotaCache()
	if _, err := m.GetDriveQuota(true); err != nil {
		return fmt.Errorf("token tersimpan namun gagal memverifikasi akses Google Drive: %w", err)
	}
	return nil
}

func (m *Manager) Disconnect() error {
	m.CancelAuth()
	bin, ok := m.resolveRcloneBin()
	if ok {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = hiddenCmd(ctx, bin, "config", "delete", remoteName, "--config", m.cfg.RcloneConfig).Run()
	}
	_ = m.db.SetSetting("gdrive_enabled", "false")
	m.invalidateQuotaCache()
	m.authMu.Lock()
	m.authState = AuthState{Status: "idle"}
	m.authMu.Unlock()
	log.Printf("[backup] Google Drive disconnected")
	return nil
}

func (m *Manager) invalidateQuotaCache() {
	m.quotaMu.Lock()
	m.cachedQuota = nil
	m.quotaFetched = time.Time{}
	m.quotaMu.Unlock()
}

func (m *Manager) GetDriveQuota(force bool) (*DriveQuota, error) {
	if !m.IsConnected() {
		return nil, fmt.Errorf("Google Drive belum terhubung")
	}

	m.quotaMu.Lock()
	if !force && m.cachedQuota != nil && time.Since(m.quotaFetched) < 60*time.Second {
		q := *m.cachedQuota
		m.quotaMu.Unlock()
		return &q, nil
	}
	m.quotaMu.Unlock()

	bin, ok := m.resolveRcloneBin()
	if !ok {
		return nil, fmt.Errorf("rclone tidak ditemukan")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	out, err := hiddenCmd(ctx, bin, "about", remoteName+":", "--json", "--config", m.cfg.RcloneConfig).Output()
	if err != nil {
		return nil, fmt.Errorf("gagal mengecek kuota Drive: %w", err)
	}

	var q DriveQuota
	if err := json.Unmarshal(out, &q); err != nil {
		return nil, err
	}

	m.quotaMu.Lock()
	m.cachedQuota = &q
	m.quotaFetched = time.Now()
	m.quotaMu.Unlock()

	return &q, nil
}

func (m *Manager) GetStatus() StatusReport {
	settings := m.GetSettings()
	installed := m.IsRcloneInstalled()
	connected := installed && m.IsConnected()

	var quota *DriveQuota
	if connected {
		if q, err := m.GetDriveQuota(false); err == nil {
			quota = q
		}
	}

	totalFiles, totalBytes := m.db.GetBackupSummary()
	recentJobs, _ := m.db.ListRecentBackupJobs(20)
	if recentJobs == nil {
		recentJobs = []db.BackupJob{}
	}

	m.mu.Lock()
	report := StatusReport{
		RcloneInstalled: installed,
		RcloneVersion:   m.RcloneVersion(),
		Connected:       connected,
		Settings:        settings,
		Quota:           quota,
		IsRunning:       m.isRunning,
		CurrentTask:     m.currentTask,
		LastError:       m.lastError,
		TotalUploaded:   totalFiles,
		TotalBytes:      totalBytes,
		RecentJobs:      recentJobs,
		Auth:            m.GetAuthState(),
	}
	if !m.lastRunAt.IsZero() {
		report.LastRunAt = m.lastRunAt.Format(time.RFC3339)
	}
	if !m.lastCleanupAt.IsZero() {
		report.LastCleanupAt = m.lastCleanupAt.Format(time.RFC3339)
	}
	m.mu.Unlock()
	return report
}

func (m *Manager) runBackupCycle() {
	settings := m.GetSettings()
	if !settings.Enabled || !m.IsConnected() {
		return
	}

	m.mu.Lock()
	if m.isRunning {
		m.mu.Unlock()
		return
	}
	m.isRunning = true
	m.currentTask = "Memindai rekaman siap backup..."
	m.lastError = ""
	m.mu.Unlock()

	defer func() {
		m.mu.Lock()
		m.isRunning = false
		m.currentTask = ""
		m.lastRunAt = time.Now()
		m.mu.Unlock()
	}()

	cameras, err := m.db.ListCameras()
	if err != nil {
		m.setLastError(err.Error())
		return
	}

	allowedSet := make(map[int64]bool)
	for _, id := range settings.CameraIDs {
		allowedSet[id] = true
	}

	var targetCams []db.Camera
	for _, cam := range cameras {
		if !cam.Enabled {
			continue
		}
		if len(allowedSet) > 0 && !allowedSet[cam.ID] {
			continue
		}
		targetCams = append(targetCams, cam)
	}
	if len(targetCams) == 0 {
		return
	}

	chunkDur := time.Duration(settings.ChunkMinutes) * time.Minute
	now := time.Now()
	// Only process windows that fully completed at least 1 minute ago so the last 1-min segment is finalized
	safeEnd := now.Add(-1 * time.Minute).Truncate(chunkDur)
	lookbackDays := settings.RetentionDays
	if lookbackDays > 7 {
		lookbackDays = 7
	}
	earliest := now.AddDate(0, 0, -lookbackDays).Truncate(chunkDur)

	uploadedThisCycle := 0
	const maxUploadsPerCycle = 12

	// Walk newest completed windows first so recent recordings reach Google Drive immediately
	for winEnd := safeEnd; winEnd.After(earliest) && uploadedThisCycle < maxUploadsPerCycle; winEnd = winEnd.Add(-chunkDur) {
		winStart := winEnd.Add(-chunkDur)

		for _, cam := range targetCams {
			if uploadedThisCycle >= maxUploadsPerCycle {
				break
			}
			// Re-check enabled flag mid-cycle in case Admin paused backup
			if !m.GetSettings().Enabled {
				return
			}

			if m.db.HasUploadedBackupWindow(cam.ID, winStart, winEnd) {
				continue
			}

			segs, err := m.db.ListSegmentsStartingInRange(cam.ID, winStart, winEnd)
			if err != nil || len(segs) == 0 {
				continue
			}

			var validPaths []string
			var totalDurSec float64
			for _, seg := range segs {
				if info, statErr := os.Stat(seg.FilePath); statErr == nil && info.Size() > 16*1024 {
					validPaths = append(validPaths, seg.FilePath)
					if seg.DurationSec > 0 {
						totalDurSec += seg.DurationSec
					} else {
						totalDurSec += seg.EndTime.Sub(seg.StartTime).Seconds()
					}
				}
			}
			if len(validPaths) == 0 {
				continue
			}

			if err := m.mergeAndUploadWindow(cam, settings, winStart, winEnd, validPaths, totalDurSec); err != nil {
				m.setLastError(err.Error())
				log.Printf("[backup] cam %d (%s) upload failed: %v", cam.ID, winStart.Format("15:04"), err)
			} else {
				uploadedThisCycle++
			}
		}
	}

	if uploadedThisCycle > 0 {
		m.invalidateQuotaCache()
	}
}

func (m *Manager) mergeAndUploadWindow(
	cam db.Camera,
	settings Settings,
	winStart, winEnd time.Time,
	segPaths []string,
	totalDurSec float64,
) error {
	bin, ok := m.resolveRcloneBin()
	if !ok {
		return fmt.Errorf("rclone.exe tidak ditemukan")
	}

	localStart := winStart.Local()
	localEnd := winEnd.Local()
	camFolder := sanitizeDriveFolder(cam.Name)
	if camFolder == "" {
		camFolder = fmt.Sprintf("Cam_%d", cam.ID)
	}
	dateFolder := localStart.Format("2006-01-02")
	fileName := fmt.Sprintf("%s_sd_%s.mp4", localStart.Format("15-04"), localEnd.Format("15-04"))
	remotePath := fmt.Sprintf("%s/%s/%s/%s", settings.FolderName, camFolder, dateFolder, fileName)

	m.setCurrentTask(fmt.Sprintf("Menggabung %d segmen %s (%s–%s)...", len(segPaths), cam.Name, localStart.Format("15:04"), localEnd.Format("15:04")))

	tmpFile, err := os.CreateTemp("", fmt.Sprintf("litenvr_gdrive_cam%d_*.mp4", cam.ID))
	if err != nil {
		return err
	}
	tmpPath := tmpFile.Name()
	defer os.Remove(tmpPath)

	mergeErr := media.MergeFMP4SegmentsToFile(tmpFile, segPaths, totalDurSec)
	_ = tmpFile.Close()
	if mergeErr != nil {
		_ = m.db.UpsertBackupJob(&db.BackupJob{
			CameraID:     cam.ID,
			CameraName:   cam.Name,
			WindowStart:  winStart,
			WindowEnd:    winEnd,
			RemotePath:   remotePath,
			SegmentCount: len(segPaths),
			Status:       "failed",
			ErrorMsg:     fmt.Sprintf("Gagal gabung MP4: %v", mergeErr),
		})
		return mergeErr
	}

	info, err := os.Stat(tmpPath)
	if err != nil || info.Size() == 0 {
		return fmt.Errorf("hasil gabungan MP4 kosong")
	}

	m.setCurrentTask(fmt.Sprintf("Mengunggah %s (%.1f MB) ke Google Drive...", fileName, float64(info.Size())/(1024*1024)))

	args := []string{
		"copyto", tmpPath, fmt.Sprintf("%s:%s", remoteName, remotePath),
		"--config", m.cfg.RcloneConfig,
		"--transfers", "1",
		"--retries", "3",
		"--low-level-retries", "5",
	}
	if settings.BandwidthLimitMB > 0 {
		args = append(args, "--bwlimit", fmt.Sprintf("%dM", settings.BandwidthLimitMB))
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Minute)
	defer cancel()

	cmd := hiddenCmd(ctx, bin, args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		errText := strings.TrimSpace(stderr.String())
		if errText == "" {
			errText = err.Error()
		}
		_ = m.db.UpsertBackupJob(&db.BackupJob{
			CameraID:     cam.ID,
			CameraName:   cam.Name,
			WindowStart:  winStart,
			WindowEnd:    winEnd,
			RemotePath:   remotePath,
			FileSize:     info.Size(),
			SegmentCount: len(segPaths),
			Status:       "failed",
			ErrorMsg:     truncateString(errText, 240),
		})
		return fmt.Errorf("rclone upload error: %s", truncateString(errText, 200))
	}

	_ = m.db.UpsertBackupJob(&db.BackupJob{
		CameraID:     cam.ID,
		CameraName:   cam.Name,
		WindowStart:  winStart,
		WindowEnd:    winEnd,
		RemotePath:   remotePath,
		FileSize:     info.Size(),
		SegmentCount: len(segPaths),
		Status:       "uploaded",
		ErrorMsg:     "",
	})
	log.Printf("[backup] Uploaded %s (%.1f MB, %d segments) -> gdrive:%s",
		cam.Name, float64(info.Size())/(1024*1024), len(segPaths), remotePath)
	return nil
}

// RunRetentionCleanupNow deletes files older than retention_days (default 14d) on Google Drive
// permanently (--drive-use-trash=false) so Drive storage quota is reclaimed, and prunes empty date folders.
func (m *Manager) RunRetentionCleanupNow() (int64, error) {
	if !m.IsConnected() {
		return 0, fmt.Errorf("Google Drive belum terhubung")
	}
	bin, ok := m.resolveRcloneBin()
	if !ok {
		return 0, fmt.Errorf("rclone.exe tidak ditemukan")
	}

	settings := m.GetSettings()
	days := settings.RetentionDays
	if days < 1 {
		days = 14
	}

	remoteRoot := fmt.Sprintf("%s:%s", remoteName, settings.FolderName)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()

	// Permanently delete files older than retention_days so they don't linger in Google Drive Trash
	delCmd := hiddenCmd(ctx, bin,
		"delete", remoteRoot,
		"--min-age", fmt.Sprintf("%dd", days),
		"--drive-use-trash=false",
		"--config", m.cfg.RcloneConfig,
	)
	var stderr bytes.Buffer
	delCmd.Stderr = &stderr
	if err := delCmd.Run(); err != nil {
		// Ignore directory-not-found on fresh setups where no files have been uploaded yet
		errMsg := strings.TrimSpace(stderr.String())
		if !strings.Contains(strings.ToLower(errMsg), "directory not found") {
			return 0, fmt.Errorf("gagal membersihkan Google Drive: %s", truncateString(errMsg, 200))
		}
	}

	// Clean up empty old date directories while preserving the root backup folder
	_ = hiddenCmd(ctx, bin,
		"rmdirs", remoteRoot,
		"--leave-root",
		"--config", m.cfg.RcloneConfig,
	).Run()

	cutoff := time.Now().AddDate(0, 0, -days)
	deletedRows, _ := m.db.DeleteOldBackupJobs(cutoff)

	m.mu.Lock()
	m.lastCleanupAt = time.Now()
	m.mu.Unlock()
	m.invalidateQuotaCache()

	log.Printf("[backup] Google Drive retention cleanup finished (> %d days, pruned %d DB logs)", days, deletedRows)
	return deletedRows, nil
}

func (m *Manager) runRetentionCleanup() {
	settings := m.GetSettings()
	if !settings.Enabled || !m.IsConnected() {
		return
	}
	if _, err := m.RunRetentionCleanupNow(); err != nil {
		log.Printf("[backup] scheduled Drive retention cleanup error: %v", err)
	}
}

func (m *Manager) setCurrentTask(task string) {
	m.mu.Lock()
	m.currentTask = task
	m.mu.Unlock()
}

func (m *Manager) setLastError(msg string) {
	m.mu.Lock()
	m.lastError = msg
	m.mu.Unlock()
}

func sanitizeDriveFolder(name string) string {
	clean := strings.TrimSpace(name)
	clean = strings.ReplaceAll(clean, "\\", "/")
	parts := strings.Split(clean, "/")
	var valid []string
	for _, p := range parts {
		p = strings.TrimSpace(unsafeFolderChars.ReplaceAllString(p, "_"))
		p = strings.Trim(p, "._ ")
		if p != "" {
			valid = append(valid, p)
		}
	}
	return strings.Join(valid, "/")
}

func extractOAuthTokenJSON(raw string) string {
	// Find a JSON object containing "access_token"
	start := strings.Index(raw, `{"access_token"`)
	if start == -1 {
		// Fallback: find any brace block and validate JSON containing access_token
		start = strings.Index(raw, "{")
	}
	if start == -1 {
		return ""
	}
	end := strings.LastIndex(raw, "}")
	if end <= start {
		return ""
	}
	candidate := strings.TrimSpace(raw[start : end+1])
	var parsed map[string]any
	if err := json.Unmarshal([]byte(candidate), &parsed); err != nil {
		return ""
	}
	if _, ok := parsed["access_token"]; !ok {
		return ""
	}
	return candidate
}

func truncateString(s string, maxLen int) string {
	if len(s) <= maxLen {
		return s
	}
	return s[:maxLen] + "..."
}
