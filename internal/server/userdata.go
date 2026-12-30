package server

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"math"
	"mime"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/danielgtaylor/huma/v2"
	"github.com/danielgtaylor/huma/v2/adapters/humachi"
	_ "modernc.org/sqlite"
)

const (
	userDBFilename   = "user.sqlite"
	maxGPXTrackBytes = 8 << 20  // 8 MiB
	maxDocumentBytes = 16 << 20 // 16 MiB

	maxDocumentFilenameBytes = 120
	maxMultipartMemory       = 4 << 20

	maxIdempotencyKeyBytes = 128
	idempotencyTTL         = 7 * 24 * time.Hour

	// Huma's 5 s default rejects multi-megabyte uploads over slow rig Wi-Fi.
	largeUploadReadTimeout = 5 * time.Minute
)

// The driver replaces a connection whose query was interrupted, for example by a
// client that hung up, so these settings belong in the DSN and not on one connection.
// synchronous=FULL: an acknowledged waypoint must survive a power cut.
const (
	userDBOptions          = "mode=rwc&_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(FULL)&_pragma=foreign_keys(ON)"
	userDBReadOnlyOptions  = "mode=ro&_pragma=query_only(1)&_pragma=busy_timeout(5000)"
	userDBImmutableOptions = "mode=ro&immutable=1&_pragma=query_only(1)"
)

const userDataSchema = `
PRAGMA user_version = 1;

CREATE TABLE IF NOT EXISTS waypoints (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	lat REAL NOT NULL,
	lon REAL NOT NULL,
	notes TEXT NOT NULL DEFAULT '',
	category TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tracks (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	gpx TEXT NOT NULL,
	west REAL NOT NULL,
	south REAL NOT NULL,
	east REAL NOT NULL,
	north REAL NOT NULL,
	points INTEGER NOT NULL,
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS documents (
	id TEXT PRIMARY KEY,
	title TEXT NOT NULL,
	filename TEXT NOT NULL,
	content_type TEXT NOT NULL,
	bytes INTEGER NOT NULL,
	payload BLOB NOT NULL,
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS advisories (
	id TEXT PRIMARY KEY,
	title TEXT NOT NULL,
	source TEXT NOT NULL,
	body TEXT NOT NULL,
	issued_at TEXT NOT NULL,
	expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
	key TEXT NOT NULL,
	method TEXT NOT NULL,
	path TEXT NOT NULL,
	request_hash TEXT NOT NULL,
	status_code INTEGER NOT NULL,
	content_type TEXT NOT NULL,
	response_body BLOB NOT NULL,
	created_at TEXT NOT NULL,
	PRIMARY KEY (key, method, path)
);
`

type UserWaypoint struct {
	ID        string  `json:"id"`
	Name      string  `json:"name"`
	Lat       float64 `json:"lat"`
	Lon       float64 `json:"lon"`
	Notes     string  `json:"notes"`
	Category  string  `json:"category,omitempty"`
	CreatedAt string  `json:"createdAt"`
}

type UserTrack struct {
	ID        string     `json:"id"`
	Name      string     `json:"name"`
	GPX       string     `json:"gpx"`
	Bounds    [4]float64 `json:"bounds"`
	Points    int        `json:"points"`
	CreatedAt string     `json:"createdAt"`
}

type UserDocument struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Filename    string `json:"filename"`
	ContentType string `json:"contentType"`
	Bytes       int64  `json:"bytes"`
	CreatedAt   string `json:"createdAt"`
}

type UserAdvisory struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Source    string `json:"source"`
	Body      string `json:"body"`
	IssuedAt  string `json:"issuedAt"`
	ExpiresAt string `json:"expiresAt"`
	Expired   bool   `json:"expired"`
}

type errValidation struct{ msg string }

func (e errValidation) Error() string { return e.msg }

var errUserItemNotFound = errors.New("item not found")

type idempotencyLockEntry struct {
	mu   sync.Mutex
	refs int
}

type idempotencyRecord struct {
	RequestHash  string
	StatusCode   int
	ContentType  string
	ResponseBody []byte
	CreatedAt    string
}

type userStore struct {
	mu            sync.Mutex
	stateDir      string
	db            *sql.DB
	roDB          *sql.DB
	roHasCategory bool

	idempMu    sync.Mutex
	idempLocks map[string]*idempotencyLockEntry
}

func newUserStore(stateDir string) *userStore {
	return &userStore{stateDir: stateDir}
}

func (s *userStore) dbPath() (string, error) {
	if strings.TrimSpace(s.stateDir) == "" {
		return "", errors.New("state directory is not configured")
	}
	abs, err := filepath.Abs(s.stateDir)
	if err != nil {
		return "", err
	}
	return filepath.Join(abs, userDBFilename), nil
}

func (s *userStore) openWritable(ctx context.Context) (*sql.DB, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.db != nil {
		return s.db, nil
	}
	path, err := s.dbPath()
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return nil, err
	}
	uri := url.URL{Scheme: "file", Path: path, RawQuery: userDBOptions}
	db, err := sql.Open("sqlite", uri.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1) // Serialize writers cleanly over WAL; SQLite handles busy_timeout across processes.
	if _, err := db.ExecContext(ctx, userDataSchema); err != nil {
		_ = db.Close()
		return nil, err
	}
	if err := ensureWaypointCategoryColumn(ctx, db); err != nil {
		_ = db.Close()
		return nil, err
	}
	if s.roDB != nil {
		_ = s.roDB.Close()
		s.roDB = nil
	}
	s.db = db
	return db, nil
}

func tableHasColumn(ctx context.Context, db *sql.DB, table, column string) (bool, error) {
	rows, err := db.QueryContext(ctx, `PRAGMA table_info(`+table+`);`)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	for rows.Next() {
		var cid, notNull, pk int
		var name, colType string
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &colType, &notNull, &dflt, &pk); err != nil {
			return false, err
		}
		if strings.EqualFold(name, column) {
			return true, nil
		}
	}
	return false, rows.Err()
}

func ensureWaypointCategoryColumn(ctx context.Context, db *sql.DB) error {
	hasCategory, err := tableHasColumn(ctx, db, "waypoints", "category")
	if err != nil || hasCategory {
		return err
	}
	_, err = db.ExecContext(ctx, `ALTER TABLE waypoints ADD COLUMN category TEXT NOT NULL DEFAULT '';`)
	return err
}

func probeSQLiteReadOnly(ctx context.Context, path, rawQuery string) (*sql.DB, error) {
	uri := url.URL{Scheme: "file", Path: path, RawQuery: rawQuery}
	db, err := sql.Open("sqlite", uri.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(2)
	var dummy int
	err = db.QueryRowContext(ctx, `SELECT 1 FROM sqlite_master LIMIT 1;`).Scan(&dummy)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		_ = db.Close()
		return nil, err
	}
	return db, nil
}

func (s *userStore) openReadOnly(ctx context.Context, path string) (*sql.DB, bool, error) {
	s.mu.Lock()
	if s.db != nil {
		db := s.db
		s.mu.Unlock()
		return db, true, nil
	}
	if s.roDB != nil {
		db, hasCat := s.roDB, s.roHasCategory
		s.mu.Unlock()
		return db, hasCat, nil
	}
	s.mu.Unlock()

	db, err := probeSQLiteReadOnly(ctx, path, userDBReadOnlyOptions)
	if err != nil {
		// On a read-only directory SQLite cannot create -shm for a WAL DB unless immutable=1 is set.
		db, err = probeSQLiteReadOnly(ctx, path, userDBImmutableOptions)
		if err != nil {
			return nil, false, err
		}
	}
	hasCat, catErr := tableHasColumn(ctx, db, "waypoints", "category")
	if catErr != nil {
		_ = db.Close()
		return nil, false, catErr
	}

	s.mu.Lock()
	if s.db != nil {
		existing := s.db
		s.mu.Unlock()
		_ = db.Close()
		return existing, true, nil
	}
	if s.roDB != nil {
		existing, existingCat := s.roDB, s.roHasCategory
		s.mu.Unlock()
		_ = db.Close()
		return existing, existingCat, nil
	}
	s.roDB = db
	s.roHasCategory = hasCat
	s.mu.Unlock()
	return db, hasCat, nil
}

// openForRead initializes the DB if writable, falls back to read-only access
// when an existing user.sqlite resides on a read-only mount, or returns
// (nil, nil) if the DB file does not exist yet on a read-only mount so GET
// endpoints degrade cleanly.
func (s *userStore) openForRead(ctx context.Context) (*sql.DB, error) {
	db, _, err := s.openForReadMeta(ctx)
	return db, err
}

func (s *userStore) openForReadMeta(ctx context.Context) (*sql.DB, bool, error) {
	s.mu.Lock()
	if s.db != nil {
		db := s.db
		s.mu.Unlock()
		return db, true, nil
	}
	s.mu.Unlock()

	path, err := s.dbPath()
	if err != nil {
		return nil, false, nil
	}
	if _, statErr := os.Stat(path); os.IsNotExist(statErr) {
		db, openErr := s.openWritable(ctx)
		if openErr != nil {
			// Uninitialized read-only container without state volume: return empty lists cleanly.
			return nil, false, nil
		}
		return db, true, nil
	}
	db, openErr := s.openWritable(ctx)
	if openErr == nil {
		return db, true, nil
	}
	roDB, hasCat, roErr := s.openReadOnly(ctx, path)
	if roErr == nil {
		return roDB, hasCat, nil
	}
	return nil, false, openErr
}

func (s *userStore) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	var err error
	if s.db != nil {
		err = errors.Join(err, s.db.Close())
		s.db = nil
	}
	if s.roDB != nil {
		err = errors.Join(err, s.roDB.Close())
		s.roDB = nil
	}
	return err
}

func (s *userStore) documentStorageStats(ctx context.Context) (int, int64) {
	if s == nil {
		return 0, 0
	}
	s.mu.Lock()
	db := s.db
	s.mu.Unlock()
	if db == nil {
		path, err := s.dbPath()
		if err != nil {
			return 0, 0
		}
		if _, statErr := os.Stat(path); os.IsNotExist(statErr) {
			return 0, 0
		}
		db, err = s.openForRead(ctx)
		if err != nil || db == nil {
			return 0, 0
		}
	}
	var count int
	var totalBytes int64
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*), COALESCE(SUM(bytes), 0) FROM documents`).Scan(&count, &totalBytes); err != nil {
		return 0, 0
	}
	return count, totalBytes
}

func newRecordID(prefix string) string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return prefix + "-" + hex.EncodeToString(b[:])
}

func validWGS84Point(lat, lon float64) bool {
	return !math.IsNaN(lat) && !math.IsInf(lat, 0) && lat >= -90 && lat <= 90 &&
		!math.IsNaN(lon) && !math.IsInf(lon, 0) && lon >= -180 && lon <= 180
}

var validWaypointCategories = map[string]bool{
	"":          true,
	"camp":      true,
	"trailhead": true,
	"water":     true,
	"hazard":    true,
	"fuel":      true,
	"pass":      true,
}

func normalizeWaypointCategory(raw string) (string, error) {
	cat := strings.ToLower(strings.TrimSpace(raw))
	if !validWaypointCategories[cat] {
		return "", errValidation{"waypoint category must be one of camp, trailhead, water, hazard, fuel, or pass"}
	}
	return cat, nil
}

func (s *userStore) listWaypoints(ctx context.Context) ([]UserWaypoint, error) {
	db, hasCategory, err := s.openForReadMeta(ctx)
	if err != nil || db == nil {
		return []UserWaypoint{}, err
	}
	query := `SELECT id, name, lat, lon, notes, category, created_at FROM waypoints ORDER BY created_at DESC, id DESC`
	if !hasCategory {
		query = `SELECT id, name, lat, lon, notes, '' AS category, created_at FROM waypoints ORDER BY created_at DESC, id DESC`
	}
	rows, err := db.QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []UserWaypoint{}
	for rows.Next() {
		var w UserWaypoint
		if err := rows.Scan(&w.ID, &w.Name, &w.Lat, &w.Lon, &w.Notes, &w.Category, &w.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, w)
	}
	return out, rows.Err()
}

func (s *userStore) createWaypoint(ctx context.Context, name string, lat, lon *float64, notes, category string) (UserWaypoint, error) {
	name = strings.TrimSpace(name)
	notes = strings.TrimSpace(notes)
	if name == "" || utf8.RuneCountInString(name) > 200 {
		return UserWaypoint{}, errValidation{"waypoint name must be 1–200 characters"}
	}
	if utf8.RuneCountInString(notes) > 4000 {
		return UserWaypoint{}, errValidation{"waypoint notes must not exceed 4000 characters"}
	}
	cat, err := normalizeWaypointCategory(category)
	if err != nil {
		return UserWaypoint{}, err
	}
	if lat == nil || lon == nil || !validWGS84Point(*lat, *lon) {
		return UserWaypoint{}, errValidation{"valid WGS84 lat (-90..90) and lon (-180..180) are required"}
	}
	db, err := s.openWritable(ctx)
	if err != nil {
		return UserWaypoint{}, err
	}
	item := UserWaypoint{
		ID:        newRecordID("wpt"),
		Name:      name,
		Lat:       *lat,
		Lon:       *lon,
		Notes:     notes,
		Category:  cat,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	if _, err := db.ExecContext(ctx,
		`INSERT INTO waypoints(id, name, lat, lon, notes, category, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		item.ID, item.Name, item.Lat, item.Lon, item.Notes, item.Category, item.CreatedAt,
	); err != nil {
		return UserWaypoint{}, err
	}
	return item, nil
}

func (s *userStore) updateWaypoint(ctx context.Context, id string, name, notes, category *string) (UserWaypoint, error) {
	id = strings.TrimSpace(id)
	if id == "" {
		return UserWaypoint{}, errUserItemNotFound
	}
	if name != nil {
		trimmed := strings.TrimSpace(*name)
		if trimmed == "" || utf8.RuneCountInString(trimmed) > 200 {
			return UserWaypoint{}, errValidation{"waypoint name must be 1–200 characters"}
		}
		name = &trimmed
	}
	if notes != nil {
		trimmed := strings.TrimSpace(*notes)
		if utf8.RuneCountInString(trimmed) > 4000 {
			return UserWaypoint{}, errValidation{"waypoint notes must not exceed 4000 characters"}
		}
		notes = &trimmed
	}
	if category != nil {
		cat, err := normalizeWaypointCategory(*category)
		if err != nil {
			return UserWaypoint{}, err
		}
		category = &cat
	}
	db, err := s.openWritable(ctx)
	if err != nil {
		return UserWaypoint{}, err
	}
	// One statement with RETURNING so two people editing different fields both
	// keep their change without a second SQLite round-trip.
	var item UserWaypoint
	err = db.QueryRowContext(ctx,
		`UPDATE waypoints SET name = COALESCE(?, name), notes = COALESCE(?, notes), category = COALESCE(?, category) WHERE id = ? RETURNING id, name, lat, lon, notes, category, created_at`,
		name, notes, category, id,
	).Scan(&item.ID, &item.Name, &item.Lat, &item.Lon, &item.Notes, &item.Category, &item.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return UserWaypoint{}, errUserItemNotFound
	}
	return item, err
}

func (s *userStore) deleteByID(ctx context.Context, table, id string) error {
	id = strings.TrimSpace(id)
	if id == "" {
		return errUserItemNotFound
	}
	db, err := s.openWritable(ctx)
	if err != nil {
		return err
	}
	res, err := db.ExecContext(ctx, "DELETE FROM "+table+" WHERE id = ?", id)
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return errUserItemNotFound
	}
	return nil
}

var gpxEncodingPattern = regexp.MustCompile(`^\x{FEFF}?\s*<\?xml[^>]*?\sencoding\s*=\s*["']([^"']*)["']`)

// declareGPXUTF8 corrects the encoding a GPX document claims. It arrives in a
// JSON string, so it is UTF-8 by now, whatever the original file was.
func declareGPXUTF8(raw string) string {
	// Skip regex scanning on documents without an XML prolog, and bound any
	// match strictly to the prolog so multi-MiB GPX payloads are never scanned.
	i := 0
	if strings.HasPrefix(raw, "\xef\xbb\xbf") {
		i = 3
	}
	for i < len(raw) && (raw[i] == ' ' || raw[i] == '\t' || raw[i] == '\r' || raw[i] == '\n') {
		i++
	}
	if !strings.HasPrefix(raw[i:], "<?xml") {
		return raw
	}
	endRel := strings.IndexByte(raw[i:], '>')
	if endRel < 0 {
		return raw
	}
	prefix := raw[:i+endRel+1]
	loc := gpxEncodingPattern.FindStringSubmatchIndex(prefix)
	if loc == nil || strings.EqualFold(prefix[loc[2]:loc[3]], "utf-8") {
		return raw
	}
	return raw[:loc[2]] + "UTF-8" + raw[loc[3]:]
}

// canonicalGPXElement maps the few GPX element names inspected during validation
// to constant lowercase strings without allocating via strings.ToLower.
func canonicalGPXElement(local string) string {
	switch len(local) {
	case 3:
		if strings.EqualFold(local, "gpx") {
			return "gpx"
		}
		if strings.EqualFold(local, "wpt") {
			return "wpt"
		}
		if strings.EqualFold(local, "trk") {
			return "trk"
		}
		if strings.EqualFold(local, "rte") {
			return "rte"
		}
	case 4:
		if strings.EqualFold(local, "name") {
			return "name"
		}
	case 5:
		if strings.EqualFold(local, "trkpt") {
			return "trkpt"
		}
		if strings.EqualFold(local, "rtept") {
			return "rtept"
		}
	case 8:
		if strings.EqualFold(local, "metadata") {
			return "metadata"
		}
	}
	return ""
}

func parseAndValidateGPX(raw string) (derivedName string, bounds [4]float64, points int, err error) {
	_, derivedName, bounds, points, err = parseAndValidateGPXNormalized(raw)
	return derivedName, bounds, points, err
}

func parseAndValidateGPXNormalized(raw string) (normalized, derivedName string, bounds [4]float64, points int, err error) {
	bounds = [4]float64{180, 90, -180, -90}
	if len(raw) == 0 {
		return "", "", bounds, 0, errValidation{"GPX document is required"}
	}
	if len(raw) > maxGPXTrackBytes {
		return "", "", bounds, 0, errValidation{"GPX document exceeds 8 MiB limit"}
	}
	if !utf8.ValidString(raw) {
		return "", "", bounds, 0, errValidation{"GPX document must be valid UTF-8 XML"}
	}

	normalized = declareGPXUTF8(raw)
	dec := xml.NewDecoder(strings.NewReader(normalized))
	seenRoot := false
	depth := 0
	var stackBuf [16]string
	stack := stackBuf[:0]

	for {
		tok, decErr := dec.Token()
		if decErr == io.EOF {
			break
		}
		if decErr != nil {
			return "", "", bounds, 0, errValidation{"invalid GPX XML syntax"}
		}
		switch t := tok.(type) {
		case xml.StartElement:
			local := canonicalGPXElement(t.Name.Local)
			if depth == 0 {
				if seenRoot || local != "gpx" {
					return "", "", bounds, 0, errValidation{"expected a single <gpx> root element"}
				}
				seenRoot = true
			}
			depth++
			stack = append(stack, local)

			if local == "wpt" || local == "rtept" || local == "trkpt" {
				var latStr, lonStr string
				for _, attr := range t.Attr {
					if len(attr.Name.Local) != 3 {
						continue
					}
					if strings.EqualFold(attr.Name.Local, "lat") {
						latStr = strings.TrimSpace(attr.Value)
					} else if strings.EqualFold(attr.Name.Local, "lon") {
						lonStr = strings.TrimSpace(attr.Value)
					}
				}
				lat, latErr := strconv.ParseFloat(latStr, 64)
				lon, lonErr := strconv.ParseFloat(lonStr, 64)
				if latErr != nil || lonErr != nil || !validWGS84Point(lat, lon) {
					return "", "", bounds, 0, errValidation{fmt.Sprintf("invalid WGS84 coordinate on <%s>", local)}
				}
				bounds[0] = min(bounds[0], lon)
				bounds[1] = min(bounds[1], lat)
				bounds[2] = max(bounds[2], lon)
				bounds[3] = max(bounds[3], lat)
				points++
			}
		case xml.CharData:
			if derivedName == "" && len(stack) >= 2 && stack[len(stack)-1] == "name" {
				parent := stack[len(stack)-2]
				if parent == "metadata" || parent == "trk" || parent == "rte" || parent == "gpx" {
					if candidate := strings.TrimSpace(string(t)); candidate != "" {
						derivedName = candidate
					}
				}
			}
		case xml.EndElement:
			depth--
			if len(stack) > 0 {
				stack = stack[:len(stack)-1]
			}
		}
	}

	if !seenRoot || depth != 0 {
		return "", "", bounds, 0, errValidation{"incomplete GPX document"}
	}
	if points == 0 {
		return "", "", bounds, 0, errValidation{"GPX document contains no waypoints, route points, or track points"}
	}
	return normalized, derivedName, bounds, points, nil
}

const recentTracksOrder = `ORDER BY created_at DESC, id DESC`

func (s *userStore) listTracks(ctx context.Context) ([]UserTrack, error) {
	return s.queryTracks(ctx, recentTracksOrder)
}

// queryTracks appends fixed SQL clauses to the track SELECT; values go in args.
func (s *userStore) queryTracks(ctx context.Context, clauses string, args ...any) ([]UserTrack, error) {
	db, err := s.openForRead(ctx)
	if err != nil || db == nil {
		return []UserTrack{}, err
	}
	rows, err := db.QueryContext(ctx, `SELECT id, name, gpx, west, south, east, north, points, created_at FROM tracks `+clauses, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []UserTrack{}
	for rows.Next() {
		var tr UserTrack
		if err := rows.Scan(&tr.ID, &tr.Name, &tr.GPX, &tr.Bounds[0], &tr.Bounds[1], &tr.Bounds[2], &tr.Bounds[3], &tr.Points, &tr.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, tr)
	}
	return out, rows.Err()
}

func (s *userStore) createTrack(ctx context.Context, name, gpx string) (UserTrack, error) {
	normalizedGPX, derivedName, bounds, points, err := parseAndValidateGPXNormalized(gpx)
	if err != nil {
		return UserTrack{}, err
	}
	name = strings.TrimSpace(name)
	if name == "" {
		name = derivedName
	}
	if name == "" || utf8.RuneCountInString(name) > 200 {
		return UserTrack{}, errValidation{"track name must be 1–200 characters"}
	}
	db, err := s.openWritable(ctx)
	if err != nil {
		return UserTrack{}, err
	}
	item := UserTrack{
		ID:        newRecordID("trk"),
		Name:      name,
		GPX:       normalizedGPX,
		Bounds:    bounds,
		Points:    points,
		CreatedAt: time.Now().UTC().Format(time.RFC3339),
	}
	if _, err := db.ExecContext(ctx,
		`INSERT INTO tracks(id, name, gpx, west, south, east, north, points, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		item.ID, item.Name, item.GPX, item.Bounds[0], item.Bounds[1], item.Bounds[2], item.Bounds[3], item.Points, item.CreatedAt,
	); err != nil {
		return UserTrack{}, err
	}
	return item, nil
}

func sanitizeDocumentFilename(raw string) string {
	raw = strings.ReplaceAll(raw, "\\", "/")
	base := filepath.Base(strings.TrimSpace(raw))
	var b strings.Builder
	b.Grow(len(base))
	for _, r := range base {
		switch {
		case unicode.IsLetter(r) || unicode.IsMark(r) || unicode.IsDigit(r): // Marks are accents and vowel signs.
			b.WriteRune(r)
		case r == '.' || r == '-' || r == '_' || r == ' ':
			b.WriteRune(r)
		}
	}
	cleaned := strings.Trim(b.String(), " .")
	if cleaned == "" || cleaned == "." || cleaned == ".." {
		cleaned = "manual"
	}
	if len(cleaned) > maxDocumentFilenameBytes {
		// Keep the extension, which decides the stored content type, and whole runes.
		ext := filepath.Ext(cleaned)
		if len(ext) > 16 {
			ext = ""
		}
		stem := cleaned[:maxDocumentFilenameBytes-len(ext)]
		for !utf8.ValidString(stem) {
			stem = stem[:len(stem)-1]
		}
		cleaned = strings.TrimRight(stem, " .") + ext
	}
	return cleaned
}

var pdfHeaderMagic = []byte("%PDF-")

func classifyAndValidateDocument(filename, declaredType string, payload []byte) (string, string, error) {
	if len(payload) == 0 {
		return "", "", errValidation{"document payload must not be empty"}
	}
	if len(payload) > maxDocumentBytes {
		return "", "", errValidation{"document exceeds 16 MiB limit"}
	}

	safeName := sanitizeDocumentFilename(filename)
	ext := strings.ToLower(filepath.Ext(safeName))
	declaredMain, _, _ := strings.Cut(declaredType, ";")
	ct := strings.ToLower(strings.TrimSpace(declaredMain))

	hasPDFHeader := bytes.HasPrefix(payload, pdfHeaderMagic)
	isPDF := ct == "application/pdf" || ext == ".pdf" || hasPDFHeader
	if isPDF {
		if !hasPDFHeader {
			return "", "", errValidation{"PDF document must start with %PDF- header"}
		}
		if ext != ".pdf" {
			safeName += ".pdf"
		}
		return safeName, "application/pdf", nil
	}

	if ct == "text/html" || ct == "image/svg+xml" || ct == "application/javascript" || ct == "text/javascript" {
		return "", "", errValidation{fmt.Sprintf("unsupported document contentType %q; upload PDF, Markdown, or plain text", ct)}
	}
	if !utf8.Valid(payload) || bytes.IndexByte(payload, 0) != -1 {
		return "", "", errValidation{"non-PDF manual must be valid UTF-8 Markdown or plain text"}
	}

	if ct == "text/markdown" || ct == "text/x-markdown" || ext == ".md" || ext == ".markdown" {
		if ext == "" {
			safeName += ".md"
		}
		return safeName, "text/markdown; charset=utf-8", nil
	}
	if ct == "" || ct == "text/plain" || ext == ".txt" {
		if ext == "" {
			safeName += ".txt"
		}
		return safeName, "text/plain; charset=utf-8", nil
	}
	return "", "", errValidation{fmt.Sprintf("unsupported document contentType %q; upload PDF, Markdown, or plain text", ct)}
}

func (s *userStore) listDocuments(ctx context.Context) ([]UserDocument, error) {
	db, err := s.openForRead(ctx)
	if err != nil || db == nil {
		return []UserDocument{}, err
	}
	rows, err := db.QueryContext(ctx, `SELECT id, title, filename, content_type, bytes, created_at FROM documents ORDER BY created_at DESC, id DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []UserDocument{}
	for rows.Next() {
		var d UserDocument
		if err := rows.Scan(&d.ID, &d.Title, &d.Filename, &d.ContentType, &d.Bytes, &d.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

func (s *userStore) createDocument(ctx context.Context, title, filename, contentType string, payload []byte) (UserDocument, error) {
	safeName, normalizedType, err := classifyAndValidateDocument(filename, contentType, payload)
	if err != nil {
		return UserDocument{}, err
	}
	title = strings.TrimSpace(title)
	if title == "" {
		title = safeName
	}
	if utf8.RuneCountInString(title) > 200 {
		return UserDocument{}, errValidation{"document title must be 1–200 characters"}
	}

	db, err := s.openWritable(ctx)
	if err != nil {
		return UserDocument{}, err
	}
	doc := UserDocument{
		ID:          newRecordID("doc"),
		Title:       title,
		Filename:    safeName,
		ContentType: normalizedType,
		Bytes:       int64(len(payload)),
		CreatedAt:   time.Now().UTC().Format(time.RFC3339),
	}
	if _, err := db.ExecContext(ctx,
		`INSERT INTO documents(id, title, filename, content_type, bytes, payload, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		doc.ID, doc.Title, doc.Filename, doc.ContentType, doc.Bytes, payload, doc.CreatedAt,
	); err != nil {
		return UserDocument{}, err
	}
	return doc, nil
}

func (s *userStore) getDocumentPayload(ctx context.Context, id string) (UserDocument, []byte, error) {
	db, err := s.openForRead(ctx)
	if err != nil {
		return UserDocument{}, nil, err
	}
	if db == nil {
		return UserDocument{}, nil, errUserItemNotFound
	}
	var doc UserDocument
	var payload []byte
	err = db.QueryRowContext(ctx,
		`SELECT id, title, filename, content_type, bytes, payload, created_at FROM documents WHERE id = ?`,
		strings.TrimSpace(id),
	).Scan(&doc.ID, &doc.Title, &doc.Filename, &doc.ContentType, &doc.Bytes, &payload, &doc.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return UserDocument{}, nil, errUserItemNotFound
	}
	if err != nil {
		return UserDocument{}, nil, err
	}
	return doc, payload, nil
}

func parseRFC3339UTC(raw string) (time.Time, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return time.Time{}, errors.New("timestamp is empty")
	}
	t, err := time.Parse(time.RFC3339, raw)
	if err != nil {
		return time.Time{}, err
	}
	t = t.UTC()
	if t.Year() < 0 || t.Year() > 9999 {
		return time.Time{}, errors.New("timestamp has no RFC 3339 form in UTC")
	}
	return t, nil
}

func isAdvisoryExpired(expiresAt string, now time.Time) bool {
	exp, err := parseRFC3339UTC(expiresAt)
	if err != nil {
		return true
	}
	return !exp.After(now.UTC())
}

func (s *userStore) listAdvisories(ctx context.Context, now time.Time) ([]UserAdvisory, error) {
	db, err := s.openForRead(ctx)
	if err != nil || db == nil {
		return []UserAdvisory{}, err
	}
	rows, err := db.QueryContext(ctx, `SELECT id, title, source, body, issued_at, expires_at FROM advisories ORDER BY expires_at ASC, id DESC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []UserAdvisory{}
	nowUTC := now.UTC()
	for rows.Next() {
		var a UserAdvisory
		if err := rows.Scan(&a.ID, &a.Title, &a.Source, &a.Body, &a.IssuedAt, &a.ExpiresAt); err != nil {
			return nil, err
		}
		a.Expired = isAdvisoryExpired(a.ExpiresAt, nowUTC)
		out = append(out, a)
	}
	return out, rows.Err()
}

func (s *userStore) createAdvisory(ctx context.Context, title, source, body, issuedAtRaw, expiresAtRaw string, now time.Time) (UserAdvisory, error) {
	title = strings.TrimSpace(title)
	source = strings.TrimSpace(source)
	body = strings.TrimSpace(body)
	if title == "" || utf8.RuneCountInString(title) > 200 {
		return UserAdvisory{}, errValidation{"advisory title must be 1–200 characters"}
	}
	if source == "" || utf8.RuneCountInString(source) > 300 {
		return UserAdvisory{}, errValidation{"advisory source must be 1–300 characters"}
	}
	if body == "" || utf8.RuneCountInString(body) > 16000 {
		return UserAdvisory{}, errValidation{"advisory body must be 1–16000 characters"}
	}
	expiresTime, err := parseRFC3339UTC(expiresAtRaw)
	if err != nil {
		return UserAdvisory{}, errValidation{"expiresAt must be a valid RFC 3339 timestamp"}
	}
	nowUTC := now.UTC()
	issuedTime := nowUTC
	if strings.TrimSpace(issuedAtRaw) != "" {
		parsedIssued, err := parseRFC3339UTC(issuedAtRaw)
		if err != nil {
			return UserAdvisory{}, errValidation{"issuedAt must be a valid RFC 3339 timestamp"}
		}
		issuedTime = parsedIssued
	}

	db, err := s.openWritable(ctx)
	if err != nil {
		return UserAdvisory{}, err
	}
	item := UserAdvisory{
		ID:        newRecordID("adv"),
		Title:     title,
		Source:    source,
		Body:      body,
		IssuedAt:  issuedTime.Format(time.RFC3339),
		ExpiresAt: expiresTime.Format(time.RFC3339),
		Expired:   !expiresTime.After(nowUTC),
	}
	if _, err := db.ExecContext(ctx,
		`INSERT INTO advisories(id, title, source, body, issued_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
		item.ID, item.Title, item.Source, item.Body, item.IssuedAt, item.ExpiresAt,
	); err != nil {
		return UserAdvisory{}, err
	}
	return item, nil
}

// snapshotUserDatabase creates an atomic, consistent backup of user.sqlite at
// destPath using SQLite VACUUM INTO so live WAL readers/writers are unaffected.
func (s *userStore) snapshotUserDatabase(ctx context.Context, destPath string) error {
	db, err := s.openWritable(ctx)
	if err != nil {
		return err
	}
	absDest, err := filepath.Abs(destPath)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(absDest), 0700); err != nil {
		return err
	}
	_ = os.Remove(absDest)
	if _, err := db.ExecContext(ctx, `VACUUM INTO ?`, absDest); err != nil {
		return err
	}
	return verifyUserDatabaseFile(ctx, absDest)
}

func verifyUserDatabaseFile(ctx context.Context, path string) error {
	abs, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	uri := url.URL{Scheme: "file", Path: abs, RawQuery: "mode=ro"}
	db, err := sql.Open("sqlite", uri.String())
	if err != nil {
		return err
	}
	defer db.Close()
	var result string
	if err := db.QueryRowContext(ctx, `PRAGMA quick_check;`).Scan(&result); err != nil {
		return err
	}
	if !strings.EqualFold(strings.TrimSpace(result), "ok") {
		return fmt.Errorf("user.sqlite quick_check failed: %s", result)
	}
	return nil
}

// Huma v2 request & response envelopes

type listWaypointsResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         struct {
		Waypoints []UserWaypoint `json:"waypoints"`
	}
}

type createWaypointInput struct {
	Body struct {
		Name     string   `json:"name" doc:"Waypoint display name"`
		Lat      *float64 `json:"lat" doc:"WGS84 latitude (-90..90)"`
		Lon      *float64 `json:"lon" doc:"WGS84 longitude (-180..180)"`
		Notes    string   `json:"notes,omitempty" doc:"Optional field notes"`
		Category string   `json:"category,omitempty" doc:"Optional waypoint category (camp, trailhead, water, hazard, fuel, pass)"`
	}
}

type updateWaypointInput struct {
	ID   string `path:"id" doc:"Waypoint identifier"`
	Body struct {
		Name     *string `json:"name,omitempty" doc:"Updated waypoint display name"`
		Notes    *string `json:"notes,omitempty" doc:"Updated field notes"`
		Category *string `json:"category,omitempty" doc:"Updated waypoint category (camp, trailhead, water, hazard, fuel, pass, or empty string to clear)"`
	}
}

type waypointCreatedResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         UserWaypoint
}

type itemIDInput struct {
	ID string `path:"id" doc:"Item identifier"`
}

type listTracksResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         struct {
		Tracks []UserTrack `json:"tracks"`
	}
}

type createTrackInput struct {
	Body struct {
		Name string `json:"name,omitempty" doc:"Track display name (falls back to GPX <name>)"`
		GPX  string `json:"gpx" doc:"UTF-8 GPX 1.0/1.1 XML document (up to 8 MiB)"`
	}
}

type trackCreatedResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         UserTrack
}

type listDocumentsResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         struct {
		Documents []UserDocument `json:"documents"`
	}
}

type createDocumentInput struct {
	Body struct {
		Title       string `json:"title,omitempty" doc:"Display title (defaults to sanitized filename)"`
		Filename    string `json:"filename" doc:"Original filename (.pdf, .md, or .txt)"`
		ContentType string `json:"contentType,omitempty" doc:"MIME type (application/pdf, text/markdown, text/plain)"`
		Data        string `json:"data,omitempty" doc:"Base64-encoded (or data-URI) file bytes"`
		DataBase64  string `json:"dataBase64,omitempty" doc:"Alias for base64-encoded file bytes"`
		Text        string `json:"text,omitempty" doc:"Optional raw UTF-8 text for Markdown/plain-text manuals"`
	}
}

type documentCreatedResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         UserDocument
}

type listAdvisoriesResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         struct {
		Advisories []UserAdvisory `json:"advisories"`
	}
}

type createAdvisoryInput struct {
	Body struct {
		Title     string `json:"title" doc:"Advisory headline"`
		Source    string `json:"source" doc:"Issuing agency or bulletin source"`
		Body      string `json:"body" doc:"Advisory text"`
		IssuedAt  string `json:"issuedAt,omitempty" doc:"Optional RFC 3339 issue timestamp (defaults to current UTC)"`
		ExpiresAt string `json:"expiresAt" doc:"RFC 3339 expiration timestamp"`
	}
}

type advisoryCreatedResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         UserAdvisory
}

func mapUserStoreError(err error) error {
	if err == nil {
		return nil
	}
	var vErr errValidation
	if errors.As(err, &vErr) {
		return huma.Error422UnprocessableEntity(vErr.msg)
	}
	if errors.Is(err, errUserItemNotFound) {
		return huma.Error404NotFound(err.Error())
	}
	return huma.Error503ServiceUnavailable("User data store unavailable")
}

func decodeJSONDocumentBytes(dataField, dataBase64Field, textField string) ([]byte, error) {
	encoded := strings.TrimSpace(dataField)
	if encoded == "" {
		encoded = strings.TrimSpace(dataBase64Field)
	}
	if encoded == "" && textField != "" {
		return []byte(textField), nil
	}
	if encoded == "" {
		return nil, errValidation{"supply base64 document bytes in data/dataBase64 or UTF-8 text"}
	}
	// Strip optional data:...;base64, prefix from browser FileReader.readAsDataURL
	// without lowercasing the entire multi-megabyte base64 body.
	if len(encoded) >= 5 && strings.EqualFold(encoded[:5], "data:") {
		if idx := strings.Index(encoded[5:], ";base64,"); idx != -1 {
			encoded = encoded[5+idx+len(";base64,"):]
		}
	}

	const maxEncodedBytes = ((maxDocumentBytes * 4) / 3) + 16
	hasSpaceOrNonASCII := false
	for i := 0; i < len(encoded); i++ {
		b := encoded[i]
		if b == ' ' || b == '\t' || b == '\r' || b == '\n' || b == '\v' || b == '\f' || b >= 0x80 {
			hasSpaceOrNonASCII = true
			break
		}
	}
	if !hasSpaceOrNonASCII {
		if len(encoded) > maxEncodedBytes {
			return nil, errValidation{"document exceeds 16 MiB limit"}
		}
		decoded, err := base64.StdEncoding.DecodeString(encoded)
		if err != nil {
			decoded, err = base64.RawStdEncoding.DecodeString(encoded)
			if err != nil {
				return nil, errValidation{"invalid base64 document payload"}
			}
		}
		return decoded, nil
	}

	cleaned := make([]byte, 0, min(len(encoded), maxEncodedBytes))
	for _, r := range encoded {
		if unicode.IsSpace(r) {
			continue
		}
		if len(cleaned)+utf8.RuneLen(r) > maxEncodedBytes {
			return nil, errValidation{"document exceeds 16 MiB limit"}
		}
		cleaned = utf8.AppendRune(cleaned, r)
	}
	out := make([]byte, base64.StdEncoding.DecodedLen(len(cleaned)))
	n, err := base64.StdEncoding.Decode(out, cleaned)
	if err != nil {
		n, err = base64.RawStdEncoding.Decode(out, cleaned)
		if err != nil {
			return nil, errValidation{"invalid base64 document payload"}
		}
	}
	return out[:n], nil
}

func (s *userStore) acquireIdempotencyLock(key, method, path string) func() {
	flightKey := method + "\x00" + path + "\x00" + key
	s.idempMu.Lock()
	if s.idempLocks == nil {
		s.idempLocks = make(map[string]*idempotencyLockEntry)
	}
	entry, ok := s.idempLocks[flightKey]
	if !ok {
		entry = &idempotencyLockEntry{}
		s.idempLocks[flightKey] = entry
	}
	entry.refs++
	s.idempMu.Unlock()

	entry.mu.Lock()
	return func() {
		entry.mu.Unlock()
		s.idempMu.Lock()
		entry.refs--
		if entry.refs == 0 {
			delete(s.idempLocks, flightKey)
		}
		s.idempMu.Unlock()
	}
}

func (s *userStore) lookupIdempotencyKey(ctx context.Context, key, method, path string, now time.Time) (idempotencyRecord, bool, error) {
	db, err := s.openForRead(ctx)
	if err != nil || db == nil {
		return idempotencyRecord{}, false, err
	}
	var rec idempotencyRecord
	err = db.QueryRowContext(ctx,
		`SELECT request_hash, status_code, content_type, response_body, created_at FROM idempotency_keys WHERE key = ? AND method = ? AND path = ?`,
		key, method, path,
	).Scan(&rec.RequestHash, &rec.StatusCode, &rec.ContentType, &rec.ResponseBody, &rec.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return idempotencyRecord{}, false, nil
	}
	if err != nil {
		// Older read-only databases may not have an idempotency_keys table yet.
		if strings.Contains(err.Error(), "no such table") {
			return idempotencyRecord{}, false, nil
		}
		return idempotencyRecord{}, false, err
	}
	if created, parseErr := parseRFC3339UTC(rec.CreatedAt); parseErr == nil && !created.Add(idempotencyTTL).After(now.UTC()) {
		return idempotencyRecord{}, false, nil
	}
	return rec, true, nil
}

func (s *userStore) saveIdempotencyKey(ctx context.Context, key, method, path, requestHash string, statusCode int, contentType string, body []byte, now time.Time) error {
	db, err := s.openWritable(ctx)
	if err != nil {
		return err
	}
	nowUTC := now.UTC()
	cutoff := nowUTC.Add(-idempotencyTTL).Format(time.RFC3339)
	_, _ = db.ExecContext(ctx, `DELETE FROM idempotency_keys WHERE created_at <= ?`, cutoff)
	_, err = db.ExecContext(ctx,
		`INSERT OR REPLACE INTO idempotency_keys(key, method, path, request_hash, status_code, content_type, response_body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		key, method, path, requestHash, statusCode, contentType, body, nowUTC.Format(time.RFC3339),
	)
	return err
}

func validateIdempotencyKey(raw string) (string, error) {
	key := strings.TrimSpace(raw)
	if key == "" {
		return "", nil
	}
	if len(key) > maxIdempotencyKeyBytes {
		return "", errValidation{"Idempotency-Key must be at most 128 printable ASCII characters"}
	}
	for i := 0; i < len(key); i++ {
		b := key[i]
		if b < 0x21 || b > 0x7E {
			return "", errValidation{"Idempotency-Key must contain only printable ASCII characters without spaces"}
		}
	}
	return key, nil
}

func idempotentUserPostLimit(path string) (int64, bool) {
	switch path {
	case "/api/user/waypoints", "/api/user/advisories":
		return 1 << 20, true
	case "/api/user/tracks":
		return maxGPXTrackBytes + (1 << 20), true
	case "/api/user/documents":
		return 24 << 20, true
	default:
		return 0, false
	}
}

func hashIdempotentRequest(r *http.Request, body []byte) string {
	h := sha256.New()
	ct := strings.TrimSpace(r.Header.Get("Content-Type"))
	if mediaType, params, err := mime.ParseMediaType(ct); err == nil && strings.EqualFold(mediaType, "multipart/form-data") && params["boundary"] != "" {
		mr := multipart.NewReader(bytes.NewReader(body), params["boundary"])
		parsedAny := false
		for {
			part, partErr := mr.NextPart()
			if errors.Is(partErr, io.EOF) {
				if parsedAny {
					return hex.EncodeToString(h.Sum(nil))
				}
				break
			}
			if partErr != nil {
				break
			}
			parsedAny = true
			_, _ = h.Write([]byte(part.FormName()))
			_, _ = h.Write([]byte{0})
			_, _ = h.Write([]byte(part.FileName()))
			_, _ = h.Write([]byte{0})
			_, _ = h.Write([]byte(part.Header.Get("Content-Type")))
			_, _ = h.Write([]byte{0})
			_, _ = io.Copy(h, part)
			_, _ = h.Write([]byte{0})
			_ = part.Close()
		}
		h.Reset()
	}
	_, _ = h.Write(body)
	return hex.EncodeToString(h.Sum(nil))
}

type idempotencyRecorder struct {
	header http.Header
	status int
	body   bytes.Buffer
}

func newIdempotencyRecorder() *idempotencyRecorder {
	return &idempotencyRecorder{header: make(http.Header)}
}

func (r *idempotencyRecorder) Header() http.Header { return r.header }

func (r *idempotencyRecorder) WriteHeader(code int) {
	if r.status == 0 {
		r.status = code
	}
}

func (r *idempotencyRecorder) Write(p []byte) (int, error) {
	if r.status == 0 {
		r.status = http.StatusOK
	}
	return r.body.Write(p)
}

func writeUserProblem(w http.ResponseWriter, code int, detail string) {
	w.Header().Set("Content-Type", "application/problem+json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"title":  http.StatusText(code),
		"status": code,
		"detail": detail,
	})
}

func userIdempotencyMiddleware(store *userStore, nowFn func() time.Time) func(http.Handler) http.Handler {
	if nowFn == nil {
		nowFn = time.Now
	}
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodPost {
				next.ServeHTTP(w, r)
				return
			}
			maxBytes, ok := idempotentUserPostLimit(r.URL.Path)
			if !ok {
				next.ServeHTTP(w, r)
				return
			}
			rawKey := r.Header.Get("Idempotency-Key")
			if rawKey == "" {
				next.ServeHTTP(w, r)
				return
			}
			key, err := validateIdempotencyKey(rawKey)
			if err != nil {
				writeUserProblem(w, http.StatusUnprocessableEntity, err.Error())
				return
			}
			if key == "" {
				next.ServeHTTP(w, r)
				return
			}

			body, err := io.ReadAll(io.LimitReader(r.Body, maxBytes+1))
			if err != nil {
				writeUserProblem(w, http.StatusUnprocessableEntity, "failed to read request body")
				return
			}
			if int64(len(body)) > maxBytes {
				writeUserProblem(w, http.StatusRequestEntityTooLarge, "request body exceeds maximum allowed size")
				return
			}
			r.Body = io.NopCloser(bytes.NewReader(body))
			r.ContentLength = int64(len(body))
			reqHash := hashIdempotentRequest(r, body)

			unlock := store.acquireIdempotencyLock(key, r.Method, r.URL.Path)
			defer unlock()

			now := nowFn()
			if rec, found, lookupErr := store.lookupIdempotencyKey(r.Context(), key, r.Method, r.URL.Path, now); lookupErr == nil && found {
				if rec.RequestHash != reqHash {
					writeUserProblem(w, http.StatusConflict, "Idempotency-Key was already used with a different request payload")
					return
				}
				ct := rec.ContentType
				if ct == "" {
					ct = "application/json"
				}
				w.Header().Set("Content-Type", ct)
				w.Header().Set("Cache-Control", "no-store")
				w.Header().Set("Idempotency-Key", key)
				w.Header().Set("Idempotency-Replayed", "true")
				w.WriteHeader(rec.StatusCode)
				_, _ = w.Write(rec.ResponseBody)
				return
			}

			rec := newIdempotencyRecorder()
			next.ServeHTTP(rec, r)
			status := rec.status
			if status == 0 {
				status = http.StatusOK
			}
			for k, vals := range rec.header {
				w.Header()[k] = append([]string(nil), vals...)
			}
			if status >= 200 && status < 300 {
				ct := rec.header.Get("Content-Type")
				if ct == "" {
					ct = "application/json"
				}
				_ = store.saveIdempotencyKey(r.Context(), key, r.Method, r.URL.Path, reqHash, status, ct, rec.body.Bytes(), now)
				w.Header().Set("Idempotency-Key", key)
			}
			w.WriteHeader(status)
			_, _ = w.Write(rec.body.Bytes())
		})
	}
}

func registerUserDataRoutes(api huma.API, store *userStore, opts serveOptions) *userStore {
	nowFn := opts.Now
	if nowFn == nil {
		nowFn = time.Now
	}

	// Support multipart/form-data uploads transparently alongside typed JSON base64 uploads on POST /api/user/documents.
	api.UseMiddleware(func(ctx huma.Context, next func(huma.Context)) {
		r, w := humachi.Unwrap(ctx)
		if r.Method == http.MethodPost && r.URL.Path == "/api/user/documents" &&
			strings.HasPrefix(strings.ToLower(strings.TrimSpace(r.Header.Get("Content-Type"))), "multipart/form-data") {
			handleMultipartDocumentUpload(w, r, store)
			return
		}
		next(ctx)
	})

	huma.Get(api, "/api/user/waypoints", func(ctx context.Context, _ *struct{}) (*listWaypointsResponse, error) {
		items, err := store.listWaypoints(ctx)
		if err != nil {
			return nil, mapUserStoreError(err)
		}
		resp := &listWaypointsResponse{CacheControl: "no-store"}
		resp.Body.Waypoints = items
		return resp, nil
	}, func(op *huma.Operation) {
		op.OperationID = "listUserWaypoints"
		op.Summary = "List saved field waypoints from user.sqlite"
		op.Errors = []int{http.StatusServiceUnavailable}
	})

	huma.Register(api, huma.Operation{
		OperationID:   "createUserWaypoint",
		Method:        http.MethodPost,
		Path:          "/api/user/waypoints",
		Summary:       "Save a WGS84 field waypoint in user.sqlite",
		DefaultStatus: http.StatusCreated,
		Errors:        []int{http.StatusUnprocessableEntity, http.StatusServiceUnavailable},
	}, func(ctx context.Context, in *createWaypointInput) (*waypointCreatedResponse, error) {
		item, err := store.createWaypoint(ctx, in.Body.Name, in.Body.Lat, in.Body.Lon, in.Body.Notes, in.Body.Category)
		if err != nil {
			return nil, mapUserStoreError(err)
		}
		return &waypointCreatedResponse{CacheControl: "no-store", Body: item}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "updateUserWaypoint",
		Method:        http.MethodPatch,
		Path:          "/api/user/waypoints/{id}",
		Summary:       "Update a saved waypoint's name, notes, or category",
		DefaultStatus: http.StatusOK,
		Errors:        []int{http.StatusNotFound, http.StatusUnprocessableEntity, http.StatusServiceUnavailable},
	}, func(ctx context.Context, in *updateWaypointInput) (*waypointCreatedResponse, error) {
		item, err := store.updateWaypoint(ctx, in.ID, in.Body.Name, in.Body.Notes, in.Body.Category)
		if err != nil {
			return nil, mapUserStoreError(err)
		}
		return &waypointCreatedResponse{CacheControl: "no-store", Body: item}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "deleteUserWaypoint",
		Method:        http.MethodDelete,
		Path:          "/api/user/waypoints/{id}",
		Summary:       "Delete a saved waypoint by ID",
		DefaultStatus: http.StatusNoContent,
		Errors:        []int{http.StatusNotFound, http.StatusServiceUnavailable},
	}, func(ctx context.Context, in *itemIDInput) (*struct{}, error) {
		if err := store.deleteByID(ctx, "waypoints", in.ID); err != nil {
			return nil, mapUserStoreError(err)
		}
		return nil, nil
	})

	huma.Get(api, "/api/user/tracks", func(ctx context.Context, _ *struct{}) (*listTracksResponse, error) {
		items, err := store.listTracks(ctx)
		if err != nil {
			return nil, mapUserStoreError(err)
		}
		resp := &listTracksResponse{CacheControl: "no-store"}
		resp.Body.Tracks = items
		return resp, nil
	}, func(op *huma.Operation) {
		op.OperationID = "listUserTracks"
		op.Summary = "List saved GPX tracks from user.sqlite"
		op.Errors = []int{http.StatusServiceUnavailable}
	})

	huma.Register(api, huma.Operation{
		OperationID:     "createUserTrack",
		Method:          http.MethodPost,
		Path:            "/api/user/tracks",
		Summary:         "Validate and persist a GPX track in user.sqlite",
		DefaultStatus:   http.StatusCreated,
		MaxBodyBytes:    maxGPXTrackBytes + (1 << 20),
		BodyReadTimeout: largeUploadReadTimeout,
		Errors:          []int{http.StatusRequestEntityTooLarge, http.StatusUnprocessableEntity, http.StatusServiceUnavailable},
	}, func(ctx context.Context, in *createTrackInput) (*trackCreatedResponse, error) {
		item, err := store.createTrack(ctx, in.Body.Name, in.Body.GPX)
		if err != nil {
			return nil, mapUserStoreError(err)
		}
		return &trackCreatedResponse{CacheControl: "no-store", Body: item}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "deleteUserTrack",
		Method:        http.MethodDelete,
		Path:          "/api/user/tracks/{id}",
		Summary:       "Delete a saved GPX track by ID",
		DefaultStatus: http.StatusNoContent,
		Errors:        []int{http.StatusNotFound, http.StatusServiceUnavailable},
	}, func(ctx context.Context, in *itemIDInput) (*struct{}, error) {
		if err := store.deleteByID(ctx, "tracks", in.ID); err != nil {
			return nil, mapUserStoreError(err)
		}
		return nil, nil
	})

	huma.Get(api, "/api/user/documents", func(ctx context.Context, _ *struct{}) (*listDocumentsResponse, error) {
		items, err := store.listDocuments(ctx)
		if err != nil {
			return nil, mapUserStoreError(err)
		}
		resp := &listDocumentsResponse{CacheControl: "no-store"}
		resp.Body.Documents = items
		return resp, nil
	}, func(op *huma.Operation) {
		op.OperationID = "listUserDocuments"
		op.Summary = "List offline manuals and field documents stored in user.sqlite"
		op.Errors = []int{http.StatusServiceUnavailable}
	})

	huma.Register(api, huma.Operation{
		OperationID:     "createUserDocument",
		Method:          http.MethodPost,
		Path:            "/api/user/documents",
		Summary:         "Store an offline PDF, Markdown, or plain-text manual (JSON base64 or multipart/form-data)",
		DefaultStatus:   http.StatusCreated,
		MaxBodyBytes:    24 << 20,
		BodyReadTimeout: largeUploadReadTimeout,
		Errors:          []int{http.StatusRequestEntityTooLarge, http.StatusUnprocessableEntity, http.StatusServiceUnavailable},
	}, func(ctx context.Context, in *createDocumentInput) (*documentCreatedResponse, error) {
		payload, err := decodeJSONDocumentBytes(in.Body.Data, in.Body.DataBase64, in.Body.Text)
		if err != nil {
			return nil, mapUserStoreError(err)
		}
		doc, err := store.createDocument(ctx, in.Body.Title, in.Body.Filename, in.Body.ContentType, payload)
		if err != nil {
			return nil, mapUserStoreError(err)
		}
		return &documentCreatedResponse{CacheControl: "no-store", Body: doc}, nil
	})

	huma.Get(api, "/api/user/documents/{id}/download", func(ctx context.Context, in *itemIDInput) (*huma.StreamResponse, error) {
		doc, payload, err := store.getDocumentPayload(ctx, in.ID)
		if err != nil {
			return nil, mapUserStoreError(err)
		}
		return &huma.StreamResponse{
			Body: func(hctx huma.Context) {
				hctx.SetHeader("Content-Type", doc.ContentType)
				hctx.SetHeader("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, doc.Filename))
				hctx.SetHeader("Content-Length", strconv.FormatInt(doc.Bytes, 10))
				hctx.SetHeader("X-Content-Type-Options", "nosniff")
				hctx.SetHeader("Cache-Control", "no-store")
				hctx.SetStatus(http.StatusOK)
				_, _ = hctx.BodyWriter().Write(payload)
			},
		}, nil
	}, func(op *huma.Operation) {
		op.OperationID = "downloadUserDocument"
		op.Summary = "Download a stored offline manual with safe attachment headers"
		op.Errors = []int{http.StatusNotFound, http.StatusServiceUnavailable}
	})

	huma.Register(api, huma.Operation{
		OperationID:   "deleteUserDocument",
		Method:        http.MethodDelete,
		Path:          "/api/user/documents/{id}",
		Summary:       "Delete a stored manual by ID",
		DefaultStatus: http.StatusNoContent,
		Errors:        []int{http.StatusNotFound, http.StatusServiceUnavailable},
	}, func(ctx context.Context, in *itemIDInput) (*struct{}, error) {
		if err := store.deleteByID(ctx, "documents", in.ID); err != nil {
			return nil, mapUserStoreError(err)
		}
		return nil, nil
	})

	huma.Get(api, "/api/user/advisories", func(ctx context.Context, _ *struct{}) (*listAdvisoriesResponse, error) {
		items, err := store.listAdvisories(ctx, nowFn())
		if err != nil {
			return nil, mapUserStoreError(err)
		}
		resp := &listAdvisoriesResponse{CacheControl: "no-store"}
		resp.Body.Advisories = items
		return resp, nil
	}, func(op *huma.Operation) {
		op.OperationID = "listUserAdvisories"
		op.Summary = "List cached field advisories with dynamic UTC expiry evaluation"
		op.Errors = []int{http.StatusServiceUnavailable}
	})

	huma.Register(api, huma.Operation{
		OperationID:   "createUserAdvisory",
		Method:        http.MethodPost,
		Path:          "/api/user/advisories",
		Summary:       "Record a field advisory or closure notice with an expiration timestamp",
		DefaultStatus: http.StatusCreated,
		Errors:        []int{http.StatusUnprocessableEntity, http.StatusServiceUnavailable},
	}, func(ctx context.Context, in *createAdvisoryInput) (*advisoryCreatedResponse, error) {
		item, err := store.createAdvisory(ctx, in.Body.Title, in.Body.Source, in.Body.Body, in.Body.IssuedAt, in.Body.ExpiresAt, nowFn())
		if err != nil {
			return nil, mapUserStoreError(err)
		}
		return &advisoryCreatedResponse{CacheControl: "no-store", Body: item}, nil
	})

	huma.Register(api, huma.Operation{
		OperationID:   "deleteUserAdvisory",
		Method:        http.MethodDelete,
		Path:          "/api/user/advisories/{id}",
		Summary:       "Delete a stored field advisory by ID",
		DefaultStatus: http.StatusNoContent,
		Errors:        []int{http.StatusNotFound, http.StatusServiceUnavailable},
	}, func(ctx context.Context, in *itemIDInput) (*struct{}, error) {
		if err := store.deleteByID(ctx, "advisories", in.ID); err != nil {
			return nil, mapUserStoreError(err)
		}
		return nil, nil
	})

	return store
}

func handleMultipartDocumentUpload(w http.ResponseWriter, r *http.Request, store *userStore) {
	writeProblem := func(code int, detail string) {
		w.Header().Set("Content-Type", "application/problem+json")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(code)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"title":  http.StatusText(code),
			"status": code,
			"detail": detail,
		})
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxDocumentBytes+(1<<20))
	if err := r.ParseMultipartForm(maxMultipartMemory); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			writeProblem(http.StatusRequestEntityTooLarge, "document exceeds 16 MiB limit")
			return
		}
		writeProblem(http.StatusUnprocessableEntity, "invalid multipart upload")
		return
	}
	defer func() {
		if r.MultipartForm != nil {
			_ = r.MultipartForm.RemoveAll()
		}
	}()

	file, header, err := r.FormFile("file")
	if err != nil {
		writeProblem(http.StatusUnprocessableEntity, "multipart form must include a 'file' field")
		return
	}
	defer file.Close()

	payload, err := io.ReadAll(io.LimitReader(file, maxDocumentBytes+1))
	if err != nil {
		writeProblem(http.StatusUnprocessableEntity, "failed to read uploaded file")
		return
	}
	if len(payload) > maxDocumentBytes {
		writeProblem(http.StatusRequestEntityTooLarge, "document exceeds 16 MiB limit")
		return
	}

	title := r.FormValue("title")
	contentType := r.FormValue("contentType")
	if contentType == "" {
		contentType = header.Header.Get("Content-Type")
	}

	doc, err := store.createDocument(r.Context(), title, header.Filename, contentType, payload)
	if err != nil {
		var vErr errValidation
		if errors.As(err, &vErr) {
			writeProblem(http.StatusUnprocessableEntity, vErr.msg)
			return
		}
		writeProblem(http.StatusServiceUnavailable, "User data store unavailable")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(w).Encode(doc)
}
