// Package places builds and queries the portable search index in a trip pack.
package places

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"unicode"

	"golang.org/x/sys/unix"
	_ "modernc.org/sqlite"
)

const (
	maxInput           = 32 << 20
	maxCachedSearchDBs = 8
)

type Place struct {
	Name      string  `json:"name"`
	Category  string  `json:"category"`
	Longitude float64 `json:"longitude"`
	Latitude  float64 `json:"latitude"`
}

const schema = `
 PRAGMA user_version = 1;
 CREATE TABLE places (
   id INTEGER PRIMARY KEY,
   name TEXT NOT NULL,
   category TEXT NOT NULL,
   longitude REAL NOT NULL,
   latitude REAL NOT NULL
 );
 CREATE VIRTUAL TABLE place_search USING fts5(name, category, content='places', content_rowid='id', tokenize='unicode61 remove_diacritics 2', prefix='2 3');
 CREATE VIRTUAL TABLE place_bounds USING rtree(id, west, east, south, north);
`

const (
	// Names outweigh categories so "park" finds Park before every parking lot.
	unboundedSearchSQL = `SELECT p.name,p.category,p.longitude,p.latitude FROM place_search
 JOIN places p ON p.id=place_search.rowid WHERE place_search MATCH ?
 ORDER BY bm25(place_search, 10.0, 1.0), p.name, p.id LIMIT ?`

	// The text match drives this query, so filter its hits directly. Going
	// through place_bounds first would visit every place in the box.
	boundedSearchSQL = `SELECT p.name,p.category,p.longitude,p.latitude FROM place_search
 JOIN places p ON p.id=place_search.rowid WHERE place_search MATCH ?
 AND p.longitude BETWEEN ? AND ? AND p.latitude BETWEEN ? AND ?
 ORDER BY bm25(place_search, 10.0, 1.0), p.name, p.id LIMIT ?`
)

// optionalString decodes JSON string values and ignores non-string values
// (numbers, booleans, null, arrays, objects) to match map[string]any.(string)
// semantics without allocating a generic map for every GeoJSON feature.
type optionalString string

func (s *optionalString) UnmarshalJSON(data []byte) error {
	if len(data) < 2 || data[0] != '"' || data[len(data)-1] != '"' {
		*s = ""
		return nil
	}
	inner := data[1 : len(data)-1]
	if bytes.IndexByte(inner, '\\') < 0 {
		*s = optionalString(inner)
		return nil
	}
	var decoded string
	if err := json.Unmarshal(data, &decoded); err != nil {
		return err
	}
	*s = optionalString(decoded)
	return nil
}

type placeProperties struct {
	Name        optionalString `json:"name"`
	Amenity     optionalString `json:"amenity"`
	Tourism     optionalString `json:"tourism"`
	Leisure     optionalString `json:"leisure"`
	Place       optionalString `json:"place"`
	Shop        optionalString `json:"shop"`
	Natural     optionalString `json:"natural"`
	Information optionalString `json:"information"`
}

func (p *placeProperties) category() string {
	for _, value := range [7]optionalString{
		p.Amenity, p.Tourism, p.Leisure, p.Place, p.Shop, p.Natural, p.Information,
	} {
		if value != "" {
			return strings.ReplaceAll(string(value), "_", " ")
		}
	}
	return ""
}

// isStrictJSONNumber checks RFC 8259 number syntax so strconv.ParseFloat
// cannot accept Go-only extensions (NaN, Inf, leading +, underscores, hex).
func isStrictJSONNumber(b []byte) bool {
	if len(b) == 0 {
		return false
	}
	i := 0
	if b[i] == '-' {
		i++
		if i == len(b) {
			return false
		}
	}
	if b[i] == '0' {
		i++
	} else if b[i] >= '1' && b[i] <= '9' {
		for i < len(b) && b[i] >= '0' && b[i] <= '9' {
			i++
		}
	} else {
		return false
	}
	if i < len(b) && b[i] == '.' {
		i++
		digitsStart := i
		for i < len(b) && b[i] >= '0' && b[i] <= '9' {
			i++
		}
		if i == digitsStart {
			return false
		}
	}
	if i < len(b) && (b[i] == 'e' || b[i] == 'E') {
		i++
		if i < len(b) && (b[i] == '+' || b[i] == '-') {
			i++
		}
		digitsStart := i
		for i < len(b) && b[i] >= '0' && b[i] <= '9' {
			i++
		}
		if i == digitsStart {
			return false
		}
	}
	return i == len(b)
}

func parsePointCoordinates(raw []byte) (lon, lat float64, ok bool) {
	b := bytes.TrimSpace(raw)
	if len(b) < 5 || b[0] != '[' || b[len(b)-1] != ']' {
		return 0, 0, false
	}
	inner := b[1 : len(b)-1]
	firstComma := bytes.IndexByte(inner, ',')
	if firstComma < 0 {
		return 0, 0, false
	}
	// Fast path for standard 2-element [lon, lat] GeoJSON points.
	if bytes.IndexByte(inner[firstComma+1:], ',') < 0 {
		lonRaw := bytes.TrimSpace(inner[:firstComma])
		latRaw := bytes.TrimSpace(inner[firstComma+1:])
		if !isStrictJSONNumber(lonRaw) || !isStrictJSONNumber(latRaw) {
			return 0, 0, false
		}
		var err error
		lon, err = strconv.ParseFloat(string(lonRaw), 64)
		if err != nil || math.IsNaN(lon) || math.IsInf(lon, 0) {
			return 0, 0, false
		}
		lat, err = strconv.ParseFloat(string(latRaw), 64)
		if err != nil || math.IsNaN(lat) || math.IsInf(lat, 0) {
			return 0, 0, false
		}
		return lon, lat, true
	}
	// Fallback for 3D points [lon, lat, elev] or additional array elements.
	var point []*float64
	if err := json.Unmarshal(b, &point); err != nil || len(point) < 2 || point[0] == nil || point[1] == nil {
		return 0, 0, false
	}
	return *point[0], *point[1], true
}

// fileIdentity changes whenever a search index file is replaced or rewritten.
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
	return fileIdentity{
		dev:   uint64(st.Dev),
		ino:   st.Ino,
		size:  st.Size,
		mtime: st.Mtim,
		ctime: st.Ctim,
	}, nil
}

type cachedSearchDB struct {
	identity      fileIdentity
	db            *sql.DB
	unboundedStmt *sql.Stmt
	boundedStmt   *sql.Stmt
	lastUsed      uint64
	refs          int
	retired       bool
}

func (e *cachedSearchDB) close() {
	if e.unboundedStmt != nil {
		_ = e.unboundedStmt.Close()
	}
	if e.boundedStmt != nil {
		_ = e.boundedStmt.Close()
	}
	if e.db != nil {
		_ = e.db.Close()
	}
}

// searchDBCache keeps a small LRU pool of read-only SQLite handles and
// pre-prepared FTS5 statements keyed by canonical file path and validated
// against on-disk file identity, avoiding per-query SQLite open/schema/close
// overhead while never serving stale data after an index replacement.
type searchDBCache struct {
	mu      sync.Mutex
	maxSize int
	tick    uint64
	entries map[string]*cachedSearchDB
}

var defaultSearchDBCache = &searchDBCache{maxSize: maxCachedSearchDBs}

func (c *searchDBCache) acquire(path string) (*cachedSearchDB, error) {
	absPath, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	before, err := identifyFile(absPath)
	if err != nil {
		c.invalidatePath(absPath)
		return nil, err
	}

	var toClose []*cachedSearchDB
	c.mu.Lock()
	if hit, ok := c.entries[absPath]; ok {
		if hit.identity == before {
			c.tick++
			hit.lastUsed = c.tick
			hit.refs++
			c.mu.Unlock()
			return hit, nil
		}
		delete(c.entries, absPath)
		hit.retired = true
		if hit.refs == 0 {
			toClose = append(toClose, hit)
		}
	}
	c.mu.Unlock()

	for _, old := range toClose {
		old.close()
	}

	opened, err := openReadOnlyCached(absPath, before)
	if err != nil {
		return nil, err
	}

	after, statErr := identifyFile(absPath)
	var postClose []*cachedSearchDB

	c.mu.Lock()
	if statErr == nil && after == before {
		if existing, ok := c.entries[absPath]; ok && existing.identity == before {
			c.tick++
			existing.lastUsed = c.tick
			existing.refs++
			postClose = append(postClose, opened)
			c.mu.Unlock()
			for _, old := range postClose {
				old.close()
			}
			return existing, nil
		}
		if c.entries == nil {
			c.entries = make(map[string]*cachedSearchDB, c.maxSize)
		}
		if prev, ok := c.entries[absPath]; ok {
			prev.retired = true
			if prev.refs == 0 {
				postClose = append(postClose, prev)
			}
		}
		c.tick++
		opened.lastUsed = c.tick
		opened.refs = 1
		c.entries[absPath] = opened

		limit := c.maxSize
		if limit <= 0 {
			limit = maxCachedSearchDBs
		}
		for len(c.entries) > limit {
			var victimKey string
			var victim *cachedSearchDB
			for k, v := range c.entries {
				if k == absPath {
					continue
				}
				if victim == nil || v.lastUsed < victim.lastUsed {
					victimKey = k
					victim = v
				}
			}
			if victim == nil {
				break
			}
			delete(c.entries, victimKey)
			victim.retired = true
			if victim.refs == 0 {
				postClose = append(postClose, victim)
			}
		}
		c.mu.Unlock()
		for _, old := range postClose {
			old.close()
		}
		return opened, nil
	}

	// File changed while opening: use this handle for the single query and
	// close it immediately upon release without caching.
	opened.retired = true
	opened.refs = 1
	c.mu.Unlock()
	return opened, nil
}

func (c *searchDBCache) release(entry *cachedSearchDB) {
	if entry == nil {
		return
	}
	c.mu.Lock()
	entry.refs--
	shouldClose := entry.refs == 0 && entry.retired
	c.mu.Unlock()
	if shouldClose {
		entry.close()
	}
}

func (c *searchDBCache) invalidate(path string) {
	absPath, err := filepath.Abs(path)
	if err != nil {
		return
	}
	c.invalidatePath(absPath)
}

func (c *searchDBCache) invalidatePath(absPath string) {
	var toClose *cachedSearchDB
	c.mu.Lock()
	if hit, ok := c.entries[absPath]; ok {
		delete(c.entries, absPath)
		hit.retired = true
		if hit.refs == 0 {
			toClose = hit
		}
	}
	c.mu.Unlock()
	if toClose != nil {
		toClose.close()
	}
}

func (c *searchDBCache) reset() {
	var toClose []*cachedSearchDB
	c.mu.Lock()
	for k, hit := range c.entries {
		delete(c.entries, k)
		hit.retired = true
		if hit.refs == 0 {
			toClose = append(toClose, hit)
		}
	}
	c.mu.Unlock()
	for _, old := range toClose {
		old.close()
	}
}

func (c *searchDBCache) cachedCount() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.entries)
}

func openReadOnlyCached(absPath string, identity fileIdentity) (*cachedSearchDB, error) {
	uri := url.URL{
		Scheme:   "file",
		Path:     absPath,
		RawQuery: "mode=ro&_pragma=query_only(1)&_pragma=temp_store(2)&_pragma=cache_size(-4096)",
	}
	db, err := sql.Open("sqlite", uri.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(4)
	db.SetMaxIdleConns(2)

	unboundedStmt, err := db.Prepare(unboundedSearchSQL)
	if err != nil {
		_ = db.Close()
		return nil, err
	}
	boundedStmt, err := db.Prepare(boundedSearchSQL)
	if err != nil {
		_ = unboundedStmt.Close()
		_ = db.Close()
		return nil, err
	}
	return &cachedSearchDB{
		identity:      identity,
		db:            db,
		unboundedStmt: unboundedStmt,
		boundedStmt:   boundedStmt,
	}, nil
}

// checkBounds rejects a box no query can honor. Every comparison against NaN
// is false, so a NaN box would quietly keep every point in Build and drop every
// hit in FindLimit, and an inverted box would answer with nothing at all.
func checkBounds(bounds [4]float64) error {
	west, south, east, north := bounds[0], bounds[1], bounds[2], bounds[3]
	if math.IsNaN(west) || math.IsNaN(south) || math.IsNaN(east) || math.IsNaN(north) {
		return errors.New("search bounds must be finite numbers")
	}
	if west < -180 || west > 180 || east < -180 || east > 180 || south < -90 || south > 90 || north < -90 || north > 90 {
		return errors.New("search bounds must lie within WGS84 (-180..180 longitude, -90..90 latitude)")
	}
	if west > east || south > north {
		return errors.New("search bounds must run west to east and south to north")
	}
	return nil
}

// Build indexes named points within the archive bounds. The caller supplies a
// fresh output path inside a staged directory.
func Build(ctx context.Context, source, output string, bounds [4]float64) (int, error) {
	// Check before touching the filesystem: a rejected build must not leave a
	// half-written index behind.
	if err := checkBounds(bounds); err != nil {
		return 0, err
	}
	file, err := os.Open(source)
	if err != nil {
		return 0, err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, maxInput+1))
	if err != nil {
		return 0, err
	}
	if len(data) > maxInput {
		return 0, errors.New("search input exceeds 32 MiB")
	}
	var input struct {
		Type     string `json:"type"`
		Features []struct {
			Type     string `json:"type"`
			Geometry struct {
				Type        string          `json:"type"`
				Coordinates json.RawMessage `json:"coordinates"`
			} `json:"geometry"`
			Properties placeProperties `json:"properties"`
		} `json:"features"`
	}
	if err := json.Unmarshal(data, &input); err != nil {
		return 0, err
	}
	if input.Type != "FeatureCollection" {
		return 0, errors.New("expected a GeoJSON FeatureCollection")
	}

	// A file this call created is removed again on any failure, so a reader
	// that probes the output path never opens a half-built index. A file that
	// already existed belongs to the caller and is left exactly as it was.
	_, statErr := os.Stat(output)
	created := os.IsNotExist(statErr)
	db, err := open(output, "rwc")
	if err != nil {
		return 0, err
	}
	committed := false
	defer func() {
		db.Close()
		if created && !committed {
			os.Remove(output)
		}
	}()
	if created {
		// Fresh staged index: keep the rollback journal in memory during bulk
		// load; callers (buildPack, buildSlicedPack) fsync the staged directory
		// before publishing.
		if _, err = db.ExecContext(ctx, `
			PRAGMA journal_mode = MEMORY;
			PRAGMA synchronous = OFF;
			PRAGMA temp_store = MEMORY;
		`); err != nil {
			return 0, err
		}
	}
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	if _, err = tx.ExecContext(ctx, schema); err != nil {
		return 0, err
	}
	insert, err := tx.PrepareContext(ctx, "INSERT INTO places(name,category,longitude,latitude) VALUES (?,?,?,?)")
	if err != nil {
		return 0, err
	}
	defer insert.Close()
	count := 0
	for i := range input.Features {
		feature := &input.Features[i]
		name := strings.TrimSpace(string(feature.Properties.Name))
		if feature.Type != "Feature" || feature.Geometry.Type != "Point" || name == "" {
			continue
		}
		lon, lat, ok := parsePointCoordinates(feature.Geometry.Coordinates)
		if !ok {
			return 0, fmt.Errorf("invalid coordinates for %q", name)
		}
		if lon < -180 || lon > 180 || lat < -90 || lat > 90 {
			return 0, fmt.Errorf("non-WGS84 coordinates for %q", name)
		}
		if lon < bounds[0] || lon > bounds[2] || lat < bounds[1] || lat > bounds[3] {
			continue
		}
		category := feature.Properties.category()
		if _, err := insert.ExecContext(ctx, name, category, lon, lat); err != nil {
			return 0, err
		}
		count++
	}
	if count == 0 {
		return 0, errors.New("no named points within map coverage")
	}
	if _, err = tx.ExecContext(ctx, `
   INSERT INTO place_search(place_search) VALUES ('rebuild');
   INSERT INTO place_bounds SELECT id,longitude,longitude,latitude,latitude FROM places;
 `); err != nil {
		return 0, err
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	if err := db.Close(); err != nil {
		return 0, err
	}
	committed = true
	defaultSearchDBCache.invalidate(output)
	return count, nil
}

func open(path, mode string) (*sql.DB, error) {
	absolute, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	uri := url.URL{Scheme: "file", Path: absolute, RawQuery: "mode=" + mode}
	return sql.Open("sqlite", uri.String())
}

// Find performs a token-prefix search and optionally limits results to a bbox.
// A bbox that is not a finite, ordered WGS84 box is an error, never an empty
// answer.
func Find(ctx context.Context, path, query string, bounds *[4]float64) ([]Place, error) {
	return FindLimit(ctx, path, query, bounds, 20)
}

// FindLimit performs a token-prefix search with an explicit result limit (1..50)
// and the same bbox rules as Find.
func FindLimit(ctx context.Context, path, query string, bounds *[4]float64, limit int) ([]Place, error) {
	if limit <= 0 || limit > 50 {
		return nil, errors.New("search limit must be between 1 and 50")
	}
	if bounds != nil {
		if err := checkBounds(*bounds); err != nil {
			return nil, err
		}
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	words := strings.FieldsFunc(query, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r) && !unicode.IsMark(r)
	})
	if len(words) == 0 || len(words) > 12 || len(query) > 256 {
		return nil, errors.New("search needs 1–12 words and at most 256 bytes")
	}
	for position, word := range words {
		words[position] = `"` + word + `"*`
	}
	matchExpr := strings.Join(words, " ")

	entry, err := defaultSearchDBCache.acquire(path)
	if err != nil {
		return nil, err
	}
	defer defaultSearchDBCache.release(entry)

	var rows *sql.Rows
	if bounds != nil {
		west, south, east, north := bounds[0], bounds[1], bounds[2], bounds[3]
		rows, err = entry.boundedStmt.QueryContext(ctx, matchExpr, west, east, south, north, limit)
	} else {
		rows, err = entry.unboundedStmt.QueryContext(ctx, matchExpr, limit)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	results := make([]Place, 0, min(limit, 20))
	for rows.Next() {
		var item Place
		if err := rows.Scan(&item.Name, &item.Category, &item.Longitude, &item.Latitude); err != nil {
			return nil, err
		}
		results = append(results, item)
	}
	// A scan that failed midway must not hand back the rows it did read: every
	// caller here treats a non-nil error as "no answer", and a truncated list
	// would pass for a complete one.
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return results, nil
}
