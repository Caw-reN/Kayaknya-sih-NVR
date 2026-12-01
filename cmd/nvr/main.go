package main

import (
	"log"
	"net/http"
	"nvr-system/internal/api"
	"nvr-system/internal/config"
	"nvr-system/internal/db"
	"nvr-system/internal/media"
	"nvr-system/internal/motion"
	"nvr-system/internal/recorder"
	"nvr-system/internal/storage"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
)

func main() {
	cfg := config.Load()

	database, err := db.Open(cfg.DBPath)
	if err != nil {
		log.Fatalf("[nvr] failed to open database: %v", err)
	}
	defer database.Conn.Close()

	mediaMgr := media.NewManager(cfg, database)

	recMgr := recorder.NewManager(cfg, database)
	motMgr := motion.NewManager(cfg, database)
	storeMgr := storage.NewManager(cfg, database)

	stopCh := make(chan struct{})
	mediaMgr.StartGo2RTC(stopCh)
	recMgr.Start(stopCh)
	motMgr.Start(stopCh)
	storeMgr.StartRetentionWorker(stopCh)

	cwd, _ := os.Getwd()
	staticDir := filepath.Join(cwd, "web", "dist")

	srv := api.NewServer(cfg, database, mediaMgr, recMgr, motMgr, storeMgr)
	addr := ":" + cfg.Port
	log.Printf("[nvr] Lightweight Web NVR Server starting on http://localhost%s", addr)
	log.Printf("[nvr] Storage directory: %s", cfg.StoragePath)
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

	if err := http.ListenAndServe(addr, srv.Router(staticDir)); err != nil {
		log.Fatalf("[nvr] HTTP server error: %v", err)
	}
}

