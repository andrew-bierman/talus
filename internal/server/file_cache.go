package server

import (
	"os"
	"sync"

	"golang.org/x/sys/unix"
)

// fileIdentity changes whenever a file is replaced or written. ctime also
// catches a write that puts the old mtime back.
type fileIdentity struct {
	dev, ino     uint64
	size         int64
	mtime, ctime unix.Timespec
}

func identifyFile(path string) (fileIdentity, error) {
	var st unix.Stat_t
	if err := unix.Stat(path, &st); err != nil {
		return fileIdentity{}, &os.PathError{Op: "stat", Path: path, Err: err}
	}
	return fileIdentity{dev: uint64(st.Dev), ino: st.Ino, size: st.Size, mtime: st.Mtim, ctime: st.Ctim}, nil
}

// fileCache remembers one derived value per path until the file changes.
// Loads run one at a time, so simultaneous requests share a single read.
type fileCache[T any] struct {
	mu      sync.Mutex
	entries map[string]fileCacheEntry[T]
}

type fileCacheEntry[T any] struct {
	identity fileIdentity
	value    T
}

func (c *fileCache[T]) get(path string, load func() (T, error)) (T, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	before, err := identifyFile(path)
	if err != nil {
		delete(c.entries, path)
		var zero T
		return zero, err
	}
	if hit, ok := c.entries[path]; ok && hit.identity == before {
		return hit.value, nil
	}
	value, err := load()
	if err != nil {
		return value, err
	}
	// Do not remember a value read while the file was changing.
	if after, statErr := identifyFile(path); statErr == nil && after == before {
		if c.entries == nil {
			c.entries = map[string]fileCacheEntry[T]{}
		}
		c.entries[path] = fileCacheEntry[T]{identity: before, value: value}
	}
	return value, nil
}
