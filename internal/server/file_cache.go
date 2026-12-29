package server

import (
	"math"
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

// maxFileCacheEntries bounds each cache, so slicing and deleting packs for months cannot grow it forever. It is far
// above the file count of a real library: a scan over more files than this would recompute every value.
const maxFileCacheEntries = 4096

// fileCache remembers one derived value per path until the file changes. When full, it drops the least recently used.
// Loads run one at a time, so simultaneous requests share a single read.
type fileCache[T any] struct {
	mu      sync.Mutex
	entries map[string]fileCacheEntry[T]
	limit   int // 0 means maxFileCacheEntries
	clock   uint64
}

type fileCacheEntry[T any] struct {
	identity fileIdentity
	value    T
	used     uint64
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
		c.put(path, hit)
		return hit.value, nil
	}
	value, err := load()
	if err != nil {
		return value, err
	}
	// Do not remember a value read while the file was changing.
	if after, statErr := identifyFile(path); statErr == nil && after == before {
		c.put(path, fileCacheEntry[T]{identity: before, value: value})
	}
	return value, nil
}

// put stores an entry as the most recently used. The caller holds c.mu.
func (c *fileCache[T]) put(path string, entry fileCacheEntry[T]) {
	if c.entries == nil {
		c.entries = map[string]fileCacheEntry[T]{}
	}
	limit := c.limit
	if limit == 0 {
		limit = maxFileCacheEntries
	}
	if _, ok := c.entries[path]; !ok && len(c.entries) >= limit {
		oldest, age := "", uint64(math.MaxUint64)
		for key, candidate := range c.entries {
			if candidate.used < age {
				oldest, age = key, candidate.used
			}
		}
		delete(c.entries, oldest)
	}
	c.clock++
	entry.used = c.clock
	c.entries[path] = entry
}
