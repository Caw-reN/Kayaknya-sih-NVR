package main

import (
	"io"
	"log"
	"net/http"
	"nvr-system/internal/api"
	"nvr-system/internal/backup"
	"nvr-system/internal/config"
	"nvr-system/internal/db"
	"nvr-system/internal/media"
	"nvr-system/internal/motion"
	"nvr-system/internal/recorder"
	"nvr-system/internal/storage"
	"nvr-system/web"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
)

// bestEffortMultiWriter writes to every destination without aborting if one fails
// (critical on Windows -H=windowsgui builds where os.Stderr has no console handle).
type bestEffortMultiWriter struct {
	writers []io.Writer
}

func (w *bestEffortMultiWriter) Write(p []byte) (int, error) {
	for _, dst := range w.writers {
		_, _ = dst.Write(p)
	}
	return len(p), nil
}

func setupLogging(logPath string) *os.File {
	if logPath == "" {
		return nil
	}
	_ = os.MkdirAll(filepath.Dir(logPath), 0755)
	// Rotate log file automatically if it grows beyond 10 MB
	if info, err := os.Stat(logPath); err == nil && info.Size() > 10*1024*1024 {
		_ = os.Remove(logPath + ".old")
		_ = os.Rename(logPath, logPath+".old")
	}
	f, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0644)
	if err != nil {
		return nil
	}
	log.SetOutput(&bestEffortMultiWriter{writers: []io.Writer{f, os.Stderr}})
	return f
}

func main() {
	cfg := config.Load()

	if logFile := setupLogging(cfg.LogPath); logFile != nil {
		defer logFile.Close()
	}

	database, err := db.Open(cfg.DBPath)
	if err != nil {
		log.Fatalf("[nvr] failed to open database: %v", err)
	}
	defer database.Conn.Close()

	// Load custom storage path if previously configured by Admin
	if savedPath, err := database.GetSetting("storage_path"); err == nil && savedPath != "" {
		if mkErr := os.MkdirAll(savedPath, 0755); mkErr == nil {
			cfg.SetStoragePath(savedPath)
		}
	}

	mediaMgr := media.NewManager(cfg, database)
	recMgr := recorder.NewManager(cfg, database)
	motMgr := motion.NewManager(cfg, database)
	storeMgr := storage.NewManager(cfg, database)
	backupMgr := backup.NewManager(cfg, database)

	stopCh := make(chan struct{})
	mediaMgr.StartGo2RTC(stopCh)
	recMgr.Start(stopCh)
	motMgr.Start(stopCh)
	storeMgr.StartRetentionWorker(stopCh)
	backupMgr.Start(stopCh)

	staticDir := filepath.Join(cfg.AppDir, "web", "dist")
	embeddedUI := web.DistFS()

	srv := api.NewServer(cfg, database, mediaMgr, recMgr, motMgr, storeMgr, backupMgr)
	addr := ":" + cfg.Port
	log.Printf("[nvr] LiteNVR Server starting on http://localhost%s", addr)
	log.Printf("[nvr] Data directory: %s | Storage directory: %s", cfg.DataDir, cfg.GetStoragePath())
	log.Printf("[nvr] Default accounts -> Admin: admin / admin123 | Viewer: viewer / viewer123")

	go func() {
		sigCh := make(chan os.Signal, 1)
		signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
		<-sigCh
		log.Println("[nvr] Shutting down workers...")
		close(stopCh)
		mediaMgr.StopGo2RTC()
		os.Exit(0)
	}()

	if err := http.ListenAndServe(addr, srv.Router(staticDir, embeddedUI)); err != nil {
		log.Fatalf("[nvr] HTTP server error: %v", err)
	}
}
