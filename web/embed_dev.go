//go:build !embedui

package web

import "io/fs"

// DistFS returns nil in non-embedded dev builds so the server serves web/dist from disk.
func DistFS() fs.FS {
	return nil
}

