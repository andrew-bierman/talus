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
// Simultaneous requests for the same path share a single load, while cache hits and loads for distinct paths run concurrently.
type fileCache[T any] struct {
	mu       sync.Mutex
	entries  map[string]fileCacheEntry[T]
	inflight map[string]*fileCacheFlight[T]
	limit    int // 0 means maxFileCacheEntries
	clock    uint64
}

type fileCacheFlight[T any] struct {
	identity fileIdentity
	done     chan struct{}
	value    T
	err      error
	panicked bool
}

type fileCacheEntry[T any] struct {
	identity fileIdentity
	value    T
	used     uint64
}

func (c *fileCache[T]) get(path string, load func() (T, error)) (T, error) {
	for {
		before, err := identifyFile(path)
		if err != nil {
			c.mu.Lock()
			delete(c.entries, path)
			c.mu.Unlock()
			var zero T
			return zero, err
		}

		c.mu.Lock()
		if hit, ok := c.entries[path]; ok && hit.identity == before {
			c.clock++
			hit.used = c.clock
			c.entries[path] = hit
			c.mu.Unlock()
			return hit.value, nil
		}
		if flight, ok := c.inflight[path]; ok {
			sameIdentity := flight.identity == before
			c.mu.Unlock()
			<-flight.done
			if sameIdentity && !flight.panicked {
				return flight.value, flight.err
			}
			continue
		}
		flight := &fileCacheFlight[T]{
			identity: before,
			done:     make(chan struct{}),
		}
		if c.inflight == nil {
			c.inflight = map[string]*fileCacheFlight[T]{}
		}
		c.inflight[path] = flight
		c.mu.Unlock()

		return c.runFlight(path, before, flight, load)
	}
}

func (c *fileCache[T]) runFlight(path string, before fileIdentity, flight *fileCacheFlight[T], load func() (T, error)) (value T, err error) {
	completed := false
	defer func() {
		if !completed {
			flight.panicked = true
			c.mu.Lock()
			if c.inflight[path] == flight {
				delete(c.inflight, path)
			}
			c.mu.Unlock()
			close(flight.done)
		}
	}()

	value, err = load()
	var after fileIdentity
	var statErr error
	if err == nil {
		after, statErr = identifyFile(path)
	}

	c.mu.Lock()
	// Do not remember a value read while the file was changing.
	if err == nil && statErr == nil && after == before {
		c.put(path, fileCacheEntry[T]{identity: before, value: value})
	}
	flight.value = value
	flight.err = err
	if c.inflight[path] == flight {
		delete(c.inflight, path)
	}
	completed = true
	c.mu.Unlock()
	close(flight.done)
	return value, err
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
