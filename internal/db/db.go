package db

import (
	"database/sql"
	"fmt"
	"nvr-system/internal/auth"
	"time"

	_ "modernc.org/sqlite"
)

type DB struct {
	Conn *sql.DB
}

type User struct {
	ID           int64     `json:"id"`
	Username     string    `json:"username"`
	PasswordHash string    `json:"-"`
	Role         string    `json:"role"` // "admin" | "viewer"
	CreatedAt    time.Time `json:"created_at"`
}

type Camera struct {
	ID                int64     `json:"id"`
	Name              string    `json:"name"`
	BrandPreset       string    `json:"brand_preset"`
	IPAddress         string    `json:"ip_address"`
	RTSPPort          int       `json:"rtsp_port"`
	RTSPUsername      string    `json:"rtsp_username"`
	RTSPPassword      string    `json:"rtsp_password"`
	MainStreamURL     string    `json:"main_stream_url"`
	SubStreamURL      string    `json:"sub_stream_url"`
	Enabled           bool      `json:"enabled"`
	RecordEnabled     bool      `json:"record_enabled"`
	MotionEnabled     bool      `json:"motion_enabled"`
	MotionSensitivity float64   `json:"motion_sensitivity"`
	RetentionDays     int       `json:"retention_days"`
	Status            string    `json:"status"` // "online" | "offline" | "recording"
	AudioEnabled      bool      `json:"audio_enabled"`
	LastSeenAt        string    `json:"last_seen_at"`
	CreatedAt         time.Time `json:"created_at"`
}

type RecordingSegment struct {
	ID          int64     `json:"id"`
	CameraID    int64     `json:"camera_id"`
	FilePath    string    `json:"file_path"`
	StartTime   time.Time `json:"start_time"`
	EndTime     time.Time `json:"end_time"`
	DurationSec float64   `json:"duration_sec"`
	SizeBytes   int64     `json:"size_bytes"`
}

type MotionEvent struct {
	ID        int64     `json:"id"`
	CameraID  int64     `json:"camera_id"`
	StartTime time.Time `json:"start_time"`
	EndTime   time.Time `json:"end_time"`
	Intensity float64   `json:"intensity"`
}

func Open(dbPath string) (*DB, error) {
	conn, err := sql.Open("sqlite", dbPath+"?_pragma=journal_mode(WAL)&_pragma=busy_timeout(5000)&_pragma=foreign_keys(1)")
	if err != nil {
		return nil, err
	}
	if err := conn.Ping(); err != nil {
		return nil, err
	}

	d := &DB{Conn: conn}
	if err := d.migrate(); err != nil {
		return nil, err
	}
	if err := d.seedDefaults(); err != nil {
		return nil, err
	}
	return d, nil
}

func (d *DB) migrate() error {
	schema := `
	CREATE TABLE IF NOT EXISTS users (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		username TEXT NOT NULL UNIQUE,
		password_hash TEXT NOT NULL,
		role TEXT NOT NULL CHECK(role IN ('admin', 'viewer')),
		created_at DATETIME DEFAULT CURRENT_TIMESTAMP
	);

	CREATE TABLE IF NOT EXISTS cameras (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		name TEXT NOT NULL,
		brand_preset TEXT NOT NULL DEFAULT 'custom',
		ip_address TEXT NOT NULL DEFAULT '',
		rtsp_port INTEGER NOT NULL DEFAULT 554,
		rtsp_username TEXT NOT NULL DEFAULT '',
		rtsp_password TEXT NOT NULL DEFAULT '',
		main_stream_url TEXT NOT NULL,
		sub_stream_url TEXT NOT NULL,
		enabled INTEGER NOT NULL DEFAULT 1,
		record_enabled INTEGER NOT NULL DEFAULT 1,
		motion_enabled INTEGER NOT NULL DEFAULT 1,
		motion_sensitivity REAL NOT NULL DEFAULT 0.08,
		retention_days INTEGER NOT NULL DEFAULT 7,
		status TEXT NOT NULL DEFAULT 'offline',
		audio_enabled INTEGER NOT NULL DEFAULT 1,
		last_seen_at TEXT NOT NULL DEFAULT '',
		created_at DATETIME DEFAULT CURRENT_TIMESTAMP
	);

	CREATE TABLE IF NOT EXISTS recording_segments (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		camera_id INTEGER NOT NULL,
		file_path TEXT NOT NULL,
		start_time DATETIME NOT NULL,
		end_time DATETIME NOT NULL,
		duration_sec REAL NOT NULL,
		size_bytes INTEGER NOT NULL DEFAULT 0,
		FOREIGN KEY(camera_id) REFERENCES cameras(id) ON DELETE CASCADE
	);
	CREATE INDEX IF NOT EXISTS idx_segments_cam_time ON recording_segments(camera_id, start_time, end_time);

	CREATE TABLE IF NOT EXISTS motion_events (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		camera_id INTEGER NOT NULL,
		start_time DATETIME NOT NULL,
		end_time DATETIME NOT NULL,
		intensity REAL NOT NULL DEFAULT 0.1,
		FOREIGN KEY(camera_id) REFERENCES cameras(id) ON DELETE CASCADE
	);
	CREATE INDEX IF NOT EXISTS idx_motion_cam_time ON motion_events(camera_id, start_time, end_time);
	`
	_, err := d.Conn.Exec(schema)
	return err
}

func (d *DB) seedDefaults() error {
	var count int
	if err := d.Conn.QueryRow("SELECT COUNT(*) FROM users").Scan(&count); err != nil {
		return err
	}
	if count == 0 {
		adminHash, err := auth.HashPassword("admin123")
		if err != nil {
			return err
		}
		viewerHash, err := auth.HashPassword("viewer123")
		if err != nil {
			return err
		}
		_, err = d.Conn.Exec(
			"INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?), (?, ?, ?)",
			"admin", adminHash, "admin",
			"viewer", viewerHash, "viewer",
		)
		if err != nil {
			return fmt.Errorf("seed users: %w", err)
		}
	}
	return nil
}

// User Queries
func (d *DB) GetUserByUsername(username string) (*User, error) {
	var u User
	err := d.Conn.QueryRow(
		"SELECT id, username, password_hash, role, created_at FROM users WHERE username = ?",
		username,
	).Scan(&u.ID, &u.Username, &u.PasswordHash, &u.Role, &u.CreatedAt)
	if err != nil {
		return nil, err
	}
	return &u, nil
}

func (d *DB) ListUsers() ([]User, error) {
	rows, err := d.Conn.Query("SELECT id, username, role, created_at FROM users ORDER BY id ASC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var users []User
	for rows.Next() {
		var u User
		if err := rows.Scan(&u.ID, &u.Username, &u.Role, &u.CreatedAt); err != nil {
			return nil, err
		}
		users = append(users, u)
	}
	return users, nil
}

func (d *DB) CreateUser(username, password, role string) (*User, error) {
	hash, err := auth.HashPassword(password)
	if err != nil {
		return nil, err
	}
	res, err := d.Conn.Exec("INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)", username, hash, role)
	if err != nil {
		return nil, err
	}
	id, _ := res.LastInsertId()
	return &User{ID: id, Username: username, Role: role, CreatedAt: time.Now()}, nil
}

func (d *DB) DeleteUser(id int64) error {
	_, err := d.Conn.Exec("DELETE FROM users WHERE id = ?", id)
	return err
}

// Camera Queries
func (d *DB) ListCameras() ([]Camera, error) {
	rows, err := d.Conn.Query(`
		SELECT id, name, brand_preset, ip_address, rtsp_port, rtsp_username, rtsp_password,
		       main_stream_url, sub_stream_url, enabled, record_enabled, motion_enabled,
		       motion_sensitivity, retention_days, status, audio_enabled, last_seen_at, created_at
		FROM cameras ORDER BY id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cameras := []Camera{}
	for rows.Next() {
		var c Camera
		var enabled, recEnabled, motEnabled, audEnabled int
		if err := rows.Scan(
			&c.ID, &c.Name, &c.BrandPreset, &c.IPAddress, &c.RTSPPort, &c.RTSPUsername, &c.RTSPPassword,
			&c.MainStreamURL, &c.SubStreamURL, &enabled, &recEnabled, &motEnabled,
			&c.MotionSensitivity, &c.RetentionDays, &c.Status, &audEnabled, &c.LastSeenAt, &c.CreatedAt,
		); err != nil {
			return nil, err
		}
		c.Enabled = enabled == 1
		c.RecordEnabled = recEnabled == 1
		c.MotionEnabled = motEnabled == 1
		c.AudioEnabled = audEnabled == 1
		cameras = append(cameras, c)
	}
	return cameras, nil
}

func (d *DB) GetCamera(id int64) (*Camera, error) {
	var c Camera
	var enabled, recEnabled, motEnabled, audEnabled int
	err := d.Conn.QueryRow(`
		SELECT id, name, brand_preset, ip_address, rtsp_port, rtsp_username, rtsp_password,
		       main_stream_url, sub_stream_url, enabled, record_enabled, motion_enabled,
		       motion_sensitivity, retention_days, status, audio_enabled, last_seen_at, created_at
		FROM cameras WHERE id = ?`, id).Scan(
		&c.ID, &c.Name, &c.BrandPreset, &c.IPAddress, &c.RTSPPort, &c.RTSPUsername, &c.RTSPPassword,
		&c.MainStreamURL, &c.SubStreamURL, &enabled, &recEnabled, &motEnabled,
		&c.MotionSensitivity, &c.RetentionDays, &c.Status, &audEnabled, &c.LastSeenAt, &c.CreatedAt,
	)
	if err != nil {
		return nil, err
	}
	c.Enabled = enabled == 1
	c.RecordEnabled = recEnabled == 1
	c.MotionEnabled = motEnabled == 1
	c.AudioEnabled = audEnabled == 1
	return &c, nil
}

func (d *DB) CreateCamera(c *Camera) error {
	if c.RetentionDays <= 0 {
		c.RetentionDays = 7
	}
	if c.MotionSensitivity <= 0 {
		c.MotionSensitivity = 0.08
	}
	if c.RTSPPort <= 0 {
		c.RTSPPort = 554
	}
	res, err := d.Conn.Exec(`
		INSERT INTO cameras (
			name, brand_preset, ip_address, rtsp_port, rtsp_username, rtsp_password,
			main_stream_url, sub_stream_url, enabled, record_enabled, motion_enabled,
			motion_sensitivity, retention_days, status, audio_enabled
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		c.Name, c.BrandPreset, c.IPAddress, c.RTSPPort, c.RTSPUsername, c.RTSPPassword,
		c.MainStreamURL, c.SubStreamURL, boolToInt(c.Enabled), boolToInt(c.RecordEnabled),
		boolToInt(c.MotionEnabled), c.MotionSensitivity, c.RetentionDays, "offline", boolToInt(c.AudioEnabled),
	)
	if err != nil {
		return err
	}
	id, _ := res.LastInsertId()
	c.ID = id
	return nil
}

func (d *DB) UpdateCamera(c *Camera) error {
	_, err := d.Conn.Exec(`
		UPDATE cameras SET
			name = ?, brand_preset = ?, ip_address = ?, rtsp_port = ?, rtsp_username = ?, rtsp_password = ?,
			main_stream_url = ?, sub_stream_url = ?, enabled = ?, record_enabled = ?, motion_enabled = ?,
			motion_sensitivity = ?, retention_days = ?, audio_enabled = ?
		WHERE id = ?`,
		c.Name, c.BrandPreset, c.IPAddress, c.RTSPPort, c.RTSPUsername, c.RTSPPassword,
		c.MainStreamURL, c.SubStreamURL, boolToInt(c.Enabled), boolToInt(c.RecordEnabled),
		boolToInt(c.MotionEnabled), c.MotionSensitivity, c.RetentionDays, boolToInt(c.AudioEnabled),
		c.ID,
	)
	return err
}

func (d *DB) UpdateCameraStatus(id int64, status string) error {
	lastSeen := ""
	if status == "online" || status == "recording" {
		lastSeen = time.Now().Format(time.RFC3339)
		_, err := d.Conn.Exec("UPDATE cameras SET status = ?, last_seen_at = ? WHERE id = ?", status, lastSeen, id)
		return err
	}
	_, err := d.Conn.Exec("UPDATE cameras SET status = ? WHERE id = ?", status, id)
	return err
}

func (d *DB) DeleteCamera(id int64) error {
	_, err := d.Conn.Exec("DELETE FROM cameras WHERE id = ?", id)
	return err
}

// Recording & Motion Queries
func (d *DB) InsertSegment(seg *RecordingSegment) error {
	res, err := d.Conn.Exec(`
		INSERT INTO recording_segments (camera_id, file_path, start_time, end_time, duration_sec, size_bytes)
		VALUES (?, ?, ?, ?, ?, ?)`,
		seg.CameraID, seg.FilePath, seg.StartTime.UTC(), seg.EndTime.UTC(), seg.DurationSec, seg.SizeBytes,
	)
	if err != nil {
		return err
	}
	seg.ID, _ = res.LastInsertId()
	return nil
}

func (d *DB) UpdateSegmentProgress(id int64, endTime time.Time, durationSec float64, sizeBytes int64) error {
	_, err := d.Conn.Exec(`
		UPDATE recording_segments
		SET end_time = ?, duration_sec = ?, size_bytes = ?
		WHERE id = ?`,
		endTime.UTC(), durationSec, sizeBytes, id,
	)
	return err
}

func (d *DB) ListSegmentsByDate(cameraID int64, dayStart, dayEnd time.Time) ([]RecordingSegment, error) {
	rows, err := d.Conn.Query(`
		SELECT id, camera_id, file_path, start_time, end_time, duration_sec, size_bytes
		FROM recording_segments
		WHERE camera_id = ? AND end_time >= ? AND start_time <= ?
		ORDER BY start_time ASC`,
		cameraID, dayStart.UTC(), dayEnd.UTC(),
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	segments := []RecordingSegment{}
	for rows.Next() {
		var s RecordingSegment
		if err := rows.Scan(&s.ID, &s.CameraID, &s.FilePath, &s.StartTime, &s.EndTime, &s.DurationSec, &s.SizeBytes); err != nil {
			return nil, err
		}
		segments = append(segments, s)
	}
	return segments, nil
}

func (d *DB) GetSegmentByID(id int64) (*RecordingSegment, error) {
	var s RecordingSegment
	err := d.Conn.QueryRow(`
		SELECT id, camera_id, file_path, start_time, end_time, duration_sec, size_bytes
		FROM recording_segments WHERE id = ?`, id,
	).Scan(&s.ID, &s.CameraID, &s.FilePath, &s.StartTime, &s.EndTime, &s.DurationSec, &s.SizeBytes)
	if err != nil {
		return nil, err
	}
	return &s, nil
}

func (d *DB) DeleteSegmentByID(id int64) error {
	_, err := d.Conn.Exec("DELETE FROM recording_segments WHERE id = ?", id)
	return err
}

func (d *DB) ListExpiredSegments(cameraID int64, cutoff time.Time) ([]RecordingSegment, error) {
	rows, err := d.Conn.Query(`
		SELECT id, camera_id, file_path, start_time, end_time, duration_sec, size_bytes
		FROM recording_segments
		WHERE camera_id = ? AND end_time < ?
		ORDER BY start_time ASC`,
		cameraID, cutoff.UTC(),
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []RecordingSegment
	for rows.Next() {
		var s RecordingSegment
		if err := rows.Scan(&s.ID, &s.CameraID, &s.FilePath, &s.StartTime, &s.EndTime, &s.DurationSec, &s.SizeBytes); err != nil {
			return nil, err
		}
		list = append(list, s)
	}
	return list, nil
}

func (d *DB) InsertMotionEvent(ev *MotionEvent) error {
	res, err := d.Conn.Exec(`
		INSERT INTO motion_events (camera_id, start_time, end_time, intensity)
		VALUES (?, ?, ?, ?)`,
		ev.CameraID, ev.StartTime.UTC(), ev.EndTime.UTC(), ev.Intensity,
	)
	if err != nil {
		return err
	}
	ev.ID, _ = res.LastInsertId()
	return nil
}

func (d *DB) ListMotionEventsByDate(cameraID int64, dayStart, dayEnd time.Time) ([]MotionEvent, error) {
	rows, err := d.Conn.Query(`
		SELECT id, camera_id, start_time, end_time, intensity
		FROM motion_events
		WHERE camera_id = ? AND end_time >= ? AND start_time <= ?
		ORDER BY start_time ASC`,
		cameraID, dayStart.UTC(), dayEnd.UTC(),
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	events := []MotionEvent{}
	for rows.Next() {
		var e MotionEvent
		if err := rows.Scan(&e.ID, &e.CameraID, &e.StartTime, &e.EndTime, &e.Intensity); err != nil {
			return nil, err
		}
		events = append(events, e)
	}
	return events, nil
}

func (d *DB) DeleteExpiredMotionEvents(cameraID int64, cutoff time.Time) error {
	_, err := d.Conn.Exec("DELETE FROM motion_events WHERE camera_id = ? AND end_time < ?", cameraID, cutoff.UTC())
	return err
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

