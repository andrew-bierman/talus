// Package places builds and queries the portable search index in a trip pack.
package places

import (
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
	"strings"
	"unicode"

	_ "modernc.org/sqlite"
)

const maxInput = 32 << 20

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
 CREATE VIRTUAL TABLE place_search USING fts5(name, category, content='places', content_rowid='id', prefix='2 3');
 CREATE VIRTUAL TABLE place_bounds USING rtree(id, west, east, south, north);
`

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
		Type     string
		Features []struct {
			Type     string
			Geometry struct {
				Type        string
				Coordinates json.RawMessage
			}
			Properties map[string]any
		}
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
	for _, feature := range input.Features {
		name, _ := feature.Properties["name"].(string)
		name = strings.TrimSpace(name)
		if feature.Type != "Feature" || feature.Geometry.Type != "Point" || name == "" {
			continue
		}
		var point []*float64
		if err := json.Unmarshal(feature.Geometry.Coordinates, &point); err != nil || len(point) < 2 || point[0] == nil || point[1] == nil {
			return 0, fmt.Errorf("invalid coordinates for %q", name)
		}
		lon, lat := *point[0], *point[1]
		if lon < -180 || lon > 180 || lat < -90 || lat > 90 {
			return 0, fmt.Errorf("non-WGS84 coordinates for %q", name)
		}
		if lon < bounds[0] || lon > bounds[2] || lat < bounds[1] || lat > bounds[3] {
			continue
		}
		category := ""
		for _, field := range []string{"amenity", "tourism", "leisure", "place", "shop", "natural", "information"} {
			if value, ok := feature.Properties[field].(string); ok && value != "" {
				category = strings.ReplaceAll(value, "_", " ")
				break
			}
		}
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
	committed = true
	return count, db.Close()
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
	words := strings.FieldsFunc(query, func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r) && !unicode.IsMark(r)
	})
	if len(words) == 0 || len(words) > 12 || len(query) > 256 {
		return nil, errors.New("search needs 1–12 words and at most 256 bytes")
	}
	for position, word := range words {
		words[position] = `"` + word + `"*`
	}
	db, err := open(path, "ro")
	if err != nil {
		return nil, err
	}
	defer db.Close()
	statement := `SELECT p.name,p.category,p.longitude,p.latitude FROM place_search
 JOIN places p ON p.id=place_search.rowid WHERE place_search MATCH ?`
	arguments := []any{strings.Join(words, " ")}
	if bounds != nil {
		// The text match drives this query, so filter its hits directly. Going
		// through place_bounds first would visit every place in the box.
		statement += ` AND p.longitude BETWEEN ? AND ? AND p.latitude BETWEEN ? AND ?`
		west, south, east, north := bounds[0], bounds[1], bounds[2], bounds[3]
		arguments = append(arguments, west, east, south, north)
	}
	// Names outweigh categories so "park" finds Park before every parking lot.
	statement += ` ORDER BY bm25(place_search, 10.0, 1.0), p.name, p.id LIMIT ?`
	arguments = append(arguments, limit)
	rows, err := db.QueryContext(ctx, statement, arguments...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	results := []Place{}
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
