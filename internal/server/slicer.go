package server

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/danielgtaylor/huma/v2"
	_ "modernc.org/sqlite"

	"talus/internal/places"
)

const (
	packsSubdirName   = "packs"
	defaultSliceBufKm = 5.0
	maxSliceBufKm     = 200.0
	maxPackNameBytes  = 160
)

var (
	packIDSlugPattern        = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,79}$`)
	packSummaryManifestCache fileCache[packManifest]
)

func isValidPackSlug(id string) bool {
	if len(id) == 0 || len(id) > 80 {
		return false
	}
	c0 := id[0]
	if !((c0 >= 'a' && c0 <= 'z') || (c0 >= '0' && c0 <= '9')) {
		return false
	}
	for i := 1; i < len(id); i++ {
		c := id[i]
		if !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-') {
			return false
		}
	}
	return true
}

const sliceSearchSchema = `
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

type PackSummary struct {
	ID          string     `json:"id"`
	Name        string     `json:"name"`
	Bounds      [4]float64 `json:"bounds"`
	Bytes       int64      `json:"bytes"`
	PlaceCount  int        `json:"placeCount"`
	ManifestURL string     `json:"manifestUrl"`
	CreatedAt   string     `json:"createdAt"`
	Signed      bool       `json:"signed"`
}

type slicePackOptions struct {
	LibraryRoot string
	ArchiveID   string
	Name        string
	TargetBBox  *[4]float64
	GPXXML      string
	BufferKm    float64
	PlacesPath  string
	PlacesMeta  struct {
		Source      string
		License     string
		Attribution string
	}
	OutDir string
}

func runPackSlice(ctx context.Context, args []string) error {
	flags := flag.NewFlagSet("pack slice", flag.ContinueOnError)
	root := flags.String("library", defaultLibraryRoot(), "source library directory")
	archiveID := flags.String("archive", "", "regional PMTiles basemap archive ID (defaults to primary basemap)")
	name := flags.String("name", "", "optional display name for sliced pack")
	bboxRaw := flags.String("bbox", "", "target west,south,east,north bounds in WGS84")
	gpxFile := flags.String("gpx", "", "path to GPX track/route/waypoint file for corridor slicing")
	bufferKm := flags.Float64("buffer-km", defaultSliceBufKm, "corridor buffer radius in kilometers around GPX geometry")
	placesPath := flags.String("places", "", "optional search.sqlite or GeoJSON points file to subset")
	source := flags.String("source", "", "optional place data source URL")
	license := flags.String("license", "", "optional place data license")
	attribution := flags.String("attribution", "", "optional place data attribution")
	out := flags.String("out", "", "destination pack directory")
	if err := parseCommandFlags(flags, args); err != nil {
		return err
	}
	if flags.NArg() != 0 || strings.TrimSpace(*out) == "" {
		return usageError("usage: talus pack slice -library <dir> [-archive <id>] (-bbox w,s,e,n | -gpx <file> [-buffer-km 5]) -out <dir> [-places <search.sqlite|geojson>]\nRun 'talus pack slice -h' for usage.")
	}
	if *source != "" && !webURL(strings.TrimSpace(*source)) {
		return usageError("-source must be an HTTP(S) URL\nRun 'talus pack slice -h' for usage.")
	}
	if (*bboxRaw == "" && *gpxFile == "") || (*bboxRaw != "" && *gpxFile != "") {
		return usageError("supply exactly one of -bbox or -gpx\nRun 'talus pack slice -h' for usage.")
	}

	var parsedBBox *[4]float64
	if *bboxRaw != "" {
		b, err := parseSearchBounds(*bboxRaw)
		if err != nil {
			return err
		}
		if b[0] == b[2] || b[1] == b[3] {
			return errors.New("slice bbox must have non-zero width and height")
		}
		parsedBBox = b
	}

	var gpxXML string
	if *gpxFile != "" {
		raw, err := os.ReadFile(*gpxFile)
		if err != nil {
			return err
		}
		gpxXML = string(raw)
	}

	opts := slicePackOptions{
		LibraryRoot: *root,
		ArchiveID:   strings.TrimSpace(*archiveID),
		Name:        strings.TrimSpace(*name),
		TargetBBox:  parsedBBox,
		GPXXML:      gpxXML,
		BufferKm:    *bufferKm,
		PlacesPath:  strings.TrimSpace(*placesPath),
		OutDir:      *out,
	}
	opts.PlacesMeta.Source = strings.TrimSpace(*source)
	opts.PlacesMeta.License = strings.TrimSpace(*license)
	opts.PlacesMeta.Attribution = strings.TrimSpace(*attribution)

	manifest, err := buildSlicedPack(ctx, opts)
	if err != nil {
		return err
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	return enc.Encode(manifest)
}

func computeTargetSliceBounds(bbox *[4]float64, gpxXML string, bufferKm float64) (string, [4]float64, error) {
	var zero [4]float64
	hasBBox := bbox != nil
	hasGPX := strings.TrimSpace(gpxXML) != ""
	if hasBBox == hasGPX {
		return "", zero, errValidation{"supply either bbox or gpx to slice a pack"}
	}
	if hasBBox {
		b := *bbox
		if math.IsNaN(b[0]) || math.IsNaN(b[1]) || math.IsNaN(b[2]) || math.IsNaN(b[3]) ||
			b[0] < -180 || b[2] > 180 || b[1] < -90 || b[3] > 90 || b[0] >= b[2] || b[1] >= b[3] {
			return "", zero, errValidation{"bbox must be [west, south, east, north] in WGS84 with west < east and south < north"}
		}
		return "", b, nil
	}

	if math.IsNaN(bufferKm) || math.IsInf(bufferKm, 0) || bufferKm < 0 || bufferKm > maxSliceBufKm {
		return "", zero, errValidation{"bufferKm must be between 0 and 200 km"}
	}
	if bufferKm == 0 {
		bufferKm = defaultSliceBufKm
	}
	derivedName, gpxBounds, _, err := parseAndValidateGPX(gpxXML)
	if err != nil {
		return "", zero, err
	}
	buffered := expandBoundsByKm(gpxBounds, bufferKm)
	return derivedName, buffered, nil
}

func expandBoundsByKm(b [4]float64, km float64) [4]float64 {
	dLat := km / 111.32
	midLatRad := ((b[1] + b[3]) * 0.5) * math.Pi / 180.0
	cosLat := max(0.05, math.Cos(midLatRad))
	dLon := km / (111.32 * cosLat)
	return [4]float64{
		math.Round(max(-180.0, b[0]-dLon)*1e6) / 1e6,
		math.Round(max(-90.0, b[1]-dLat)*1e6) / 1e6,
		math.Round(min(180.0, b[2]+dLon)*1e6) / 1e6,
		math.Round(min(90.0, b[3]+dLat)*1e6) / 1e6,
	}
}

func intersectBounds(a, b [4]float64) ([4]float64, bool) {
	inter := [4]float64{
		max(a[0], b[0]),
		max(a[1], b[1]),
		min(a[2], b[2]),
		min(a[3], b[3]),
	}
	if inter[0] >= inter[2] || inter[1] >= inter[3] {
		return inter, false
	}
	return inter, true
}

// selectSliceBasemap returns the requested archive, or the installed basemap
// that covers the most of bounds. Equal coverage goes to the deeper zoom.
func selectSliceBasemap(root, archiveID string, bounds [4]float64) (string, entry, error) {
	activeRoot, err := resolveActiveLibrary(root)
	if err != nil {
		return "", entry{}, err
	}
	if strings.TrimSpace(archiveID) != "" {
		item, err := readEntry(activeRoot, strings.TrimSpace(archiveID))
		if err != nil {
			return "", entry{}, errValidation{"requested basemap archive was not found in the library"}
		}
		if item.Format != "" {
			return "", entry{}, errValidation{"pack slice archive must be a PMTiles basemap, not GeoJSON"}
		}
		return activeRoot, item, nil
	}

	inv, err := scan(root)
	if err != nil {
		return "", entry{}, err
	}
	var best entry
	bestIsBasemap, bestArea := false, -1.0
	for _, item := range inv.Entries {
		if item.Format != "" {
			continue
		}
		isBasemap := item.Role == "basemap" || item.Role == ""
		area := 0.0
		if overlap, ok := intersectBounds(bounds, item.Bounds); ok {
			area = (overlap[2] - overlap[0]) * (overlap[3] - overlap[1])
		}
		better := area > bestArea || (area == bestArea && item.MaxZoom > best.MaxZoom)
		if isBasemap != bestIsBasemap {
			better = isBasemap // Other tiles are used only when no basemap is installed.
		}
		if better {
			best, bestIsBasemap, bestArea = item, isBasemap, area
		}
	}
	if best.ID == "" {
		return "", entry{}, errValidation{"no PMTiles archive is installed in the library to slice"}
	}
	return activeRoot, best, nil
}

func buildSlicedPack(ctx context.Context, opts slicePackOptions) (packManifest, error) {
	var manifest packManifest
	outDir := filepath.Clean(opts.OutDir)
	if _, err := os.Lstat(outDir); !os.IsNotExist(err) {
		if err != nil {
			return manifest, err
		}
		return manifest, errors.New("destination pack directory already exists")
	}

	derivedName, requestedBounds, err := computeTargetSliceBounds(opts.TargetBBox, opts.GPXXML, opts.BufferKm)
	if err != nil {
		return manifest, err
	}

	activeRoot, sourceItem, err := selectSliceBasemap(opts.LibraryRoot, opts.ArchiveID, requestedBounds)
	if err != nil {
		return manifest, err
	}
	effectiveBounds, ok := intersectBounds(requestedBounds, sourceItem.Bounds)
	if !ok {
		return manifest, errValidation{
			fmt.Sprintf("requested slice bounds %v do not intersect installed archive coverage %v", requestedBounds, sourceItem.Bounds),
		}
	}

	parent := filepath.Dir(outDir)
	if err := os.MkdirAll(parent, 0755); err != nil {
		return manifest, err
	}
	stage, discardStage, err := makeLockedStaging(parent, ".slice-")
	if err != nil {
		return manifest, err
	}
	defer discardStage()

	srcArchivePath := filepath.Join(activeRoot, sourceItem.ID, sourceItem.filename())
	dstMapPath := filepath.Join(stage, packMap)
	mapEntry, mapSynced, err := extractOrClipPMTilesSliceWithSourceCheck(ctx, srcArchivePath, dstMapPath, sourceItem, effectiveBounds, true)
	if err != nil {
		return manifest, err
	}
	if strings.TrimSpace(opts.Name) != "" {
		mapEntry.Title = strings.TrimSpace(opts.Name)
	} else if derivedName != "" {
		// The GPX file sets this name, so it can be any length.
		mapEntry.Title = strings.ToValidUTF8(derivedName[:min(len(derivedName), maxPackNameBytes)], "")
	}

	// Build or subset search.sqlite strictly to mapEntry.Bounds.
	dstSearchPath := filepath.Join(stage, packSearch)
	placeCount, placeSource, placeLic, placeAttr, err := buildSlicedSearchIndex(ctx, opts, activeRoot, sourceItem, mapEntry.Bounds, dstSearchPath)
	if err != nil {
		return manifest, err
	}
	searchFile, err := describePackFile(stage, packSearch)
	if err != nil {
		return manifest, err
	}

	manifest = packManifest{
		Version: 1,
		Map:     mapEntry,
		Files: []packFile{
			{Name: packMap, Bytes: mapEntry.Bytes, SHA256: mapEntry.SHA256},
			searchFile,
		},
	}
	manifest.Places.Count = placeCount
	manifest.Places.Source = placeSource
	manifest.Places.License = placeLic
	manifest.Places.Attribution = placeAttr

	rawManifest, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return manifest, err
	}
	manifestPath := filepath.Join(stage, packManifestName)
	if err := os.WriteFile(manifestPath, append(rawManifest, '\n'), 0644); err != nil {
		return manifest, err
	}
	syncPaths := make([]string, 0, 3)
	if !mapSynced {
		syncPaths = append(syncPaths, dstMapPath)
	}
	syncPaths = append(syncPaths, dstSearchPath, manifestPath)
	for _, p := range syncPaths {
		f, err := os.Open(p)
		if err != nil {
			return manifest, err
		}
		syncErr := f.Sync()
		f.Close()
		if syncErr != nil {
			return manifest, syncErr
		}
	}
	// Read manifest.json back as a client will and confirm the staged asset
	// files match the manifest without re-hashing gigabytes we just computed.
	if err := verifyStagedPackMetadata(stage, manifest); err != nil {
		return manifest, err
	}
	if err := os.Chmod(stage, 0755); err != nil {
		return manifest, err
	}
	if err := syncDirectory(stage); err != nil {
		return manifest, err
	}
	if err := os.Rename(stage, outDir); err != nil {
		return manifest, err
	}
	return manifest, syncDirectory(parent)
}

func verifyStagedPackMetadata(stage string, expected packManifest) error {
	loaded, err := readPackManifest(stage)
	if err != nil {
		return err
	}
	if len(loaded.Files) != len(expected.Files) {
		return errors.New("staged pack manifest file count mismatch")
	}
	for i, file := range loaded.Files {
		if file != expected.Files[i] {
			return fmt.Errorf("staged pack manifest mismatch: %s", file.Name)
		}
		info, err := os.Stat(filepath.Join(stage, file.Name))
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() || info.Size() != file.Bytes {
			return fmt.Errorf("checksum or file size mismatch: %s", file.Name)
		}
	}
	return nil
}

func extractOrClipPMTilesSlice(ctx context.Context, srcPath, dstPath string, base entry, targetBounds [4]float64) (entry, error) {
	sliced, _, err := extractOrClipPMTilesSliceWithSourceCheck(ctx, srcPath, dstPath, base, targetBounds, false)
	return sliced, err
}

func extractOrClipPMTilesSliceWithSourceCheck(ctx context.Context, srcPath, dstPath string, base entry, targetBounds [4]float64, verifySource bool) (entry, bool, error) {
	extracted := false
	if os.Getenv("TALUS_SLICE_NO_PMTILES_CLI") != "1" {
		if pmtilesBin, err := exec.LookPath("pmtiles"); err == nil {
			if verifySource {
				if err := verifyFlatArchiveFile(srcPath, base); err != nil {
					return entry{}, false, fmt.Errorf("source archive failed verification: %w", err)
				}
				verifySource = false
			}
			bboxArg := fmt.Sprintf("%.7f,%.7f,%.7f,%.7f", targetBounds[0], targetBounds[1], targetBounds[2], targetBounds[3])
			cmd := exec.CommandContext(ctx, pmtilesBin, "extract", srcPath, dstPath, "--bbox="+bboxArg)
			if err := cmd.Run(); err == nil {
				if info, statErr := os.Stat(dstPath); statErr == nil && info.Size() >= 127 {
					extracted = true
				}
			}
			if !extracted {
				_ = os.Remove(dstPath)
			}
		}
	}

	if !extracted {
		// Single-pass fallback copy: verify the source archive (when requested),
		// stamp clipped WGS84 bounds into the 127-byte PMTiles v3 header in
		// memory, and hash the output stream while writing it, avoiding
		// separate full-file read passes of srcPath and dstPath.
		if verifySource {
			info, err := os.Lstat(srcPath)
			if err != nil {
				return entry{}, false, fmt.Errorf("source archive failed verification: %w", err)
			}
			if !info.Mode().IsRegular() {
				return entry{}, false, fmt.Errorf("source archive failed verification: %s is not a regular file", srcPath)
			}
			if info.Size() != base.Bytes {
				return entry{}, false, fmt.Errorf("source archive failed verification: %w", errors.New("size or SHA-256 mismatch"))
			}
		}
		in, err := os.Open(srcPath)
		if err != nil {
			return entry{}, false, err
		}
		defer in.Close()

		var origHeader [127]byte
		if _, err := io.ReadFull(in, origHeader[:]); err != nil {
			if verifySource {
				return entry{}, false, fmt.Errorf("source archive failed verification: %w", err)
			}
			return entry{}, false, fmt.Errorf("read PMTiles header: %w", err)
		}
		if verifySource {
			srcBounds, err := archiveBounds(bytes.NewReader(origHeader[:]), base.Bytes)
			if err != nil {
				return entry{}, false, fmt.Errorf("source archive failed verification: %w", err)
			}
			if srcBounds != base.Bounds {
				return entry{}, false, fmt.Errorf("source archive failed verification: %w", errors.New("coverage differs from archive contents"))
			}
		}

		header := origHeader
		for i, deg := range targetBounds {
			e7 := int32(math.Round(deg * 1e7))
			binary.LittleEndian.PutUint32(header[102+i*4:], uint32(e7))
		}

		out, err := os.OpenFile(dstPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
		if err != nil {
			return entry{}, false, err
		}
		committed := false
		defer func() {
			if !committed {
				_ = out.Close()
				_ = os.Remove(dstPath)
			}
		}()

		dstHash := sha256.New()
		dst := io.MultiWriter(out, dstHash)
		if _, err := dst.Write(header[:]); err != nil {
			return entry{}, false, err
		}

		var copied int64
		if verifySource {
			srcHash := sha256.New()
			_, _ = srcHash.Write(origHeader[:])
			copied, err = copyContext(ctx, io.MultiWriter(out, srcHash, dstHash), in)
			if err != nil {
				return entry{}, false, err
			}
			size := int64(len(header)) + copied
			if size != base.Bytes || hex.EncodeToString(srcHash.Sum(nil)) != base.SHA256 {
				return entry{}, false, fmt.Errorf("source archive failed verification: %w", errors.New("size or SHA-256 mismatch"))
			}
		} else {
			copied, err = copyContext(ctx, dst, in)
			if err != nil {
				return entry{}, false, err
			}
		}

		size := int64(len(header)) + copied
		observedBounds, err := archiveBounds(bytes.NewReader(header[:]), size)
		if err != nil {
			return entry{}, false, err
		}
		if err := out.Sync(); err != nil {
			return entry{}, false, err
		}
		if err := out.Close(); err != nil {
			return entry{}, false, err
		}
		committed = true

		sumHex := hex.EncodeToString(dstHash.Sum(nil))
		sliced := base
		sliced.ID = sumHex
		sliced.SHA256 = sumHex
		sliced.Bytes = size
		sliced.Bounds = observedBounds
		return sliced, true, nil
	}

	f, err := os.Open(dstPath)
	if err != nil {
		return entry{}, false, err
	}
	defer f.Close()
	h := sha256.New()
	size, err := copyBuffered(h, f)
	if err != nil {
		return entry{}, false, err
	}
	observedBounds, err := archiveBounds(f, size)
	if err != nil {
		return entry{}, false, err
	}
	sumHex := hex.EncodeToString(h.Sum(nil))

	sliced := base
	sliced.ID = sumHex
	sliced.SHA256 = sumHex
	sliced.Bytes = size
	sliced.Bounds = observedBounds
	return sliced, false, nil
}

func verifyFlatArchiveFile(path string, item entry) error {
	size, sum, err := hashRegularFile(path)
	if err != nil {
		return err
	}
	if sum != item.SHA256 || size != item.Bytes {
		return errors.New("size or SHA-256 mismatch")
	}
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	bounds, err := item.coverage(file)
	if err != nil {
		return err
	}
	if bounds != item.Bounds {
		return errors.New("coverage differs from archive contents")
	}
	return nil
}

func buildSlicedSearchIndex(
	ctx context.Context,
	opts slicePackOptions,
	activeRoot string,
	sourceItem entry,
	bounds [4]float64,
	dstSearchPath string,
) (count int, sourceURL, license, attribution string, err error) {
	sourceURL = opts.PlacesMeta.Source
	license = opts.PlacesMeta.License
	attribution = opts.PlacesMeta.Attribution

	placesInput := strings.TrimSpace(opts.PlacesPath)
	if placesInput == "" {
		// Automatically discover active collection pack/search.sqlite if installed alongside the active collection.
		colPackManifest := filepath.Join(activeRoot, "pack", packManifestName)
		colPackSearch := filepath.Join(activeRoot, "pack", packSearch)
		if info, statErr := os.Stat(colPackSearch); statErr == nil && info.Mode().IsRegular() {
			placesInput = colPackSearch
			if pm, readErr := readPackManifest(filepath.Join(activeRoot, "pack")); readErr == nil {
				if sourceURL == "" {
					sourceURL = pm.Places.Source
				}
				if license == "" {
					license = pm.Places.License
				}
				if attribution == "" {
					attribution = pm.Places.Attribution
				}
			}
		} else {
			_ = colPackManifest
		}
	}

	if sourceURL == "" {
		sourceURL = sourceItem.Source
	}
	if license == "" {
		license = sourceItem.License
	}
	if attribution == "" {
		attribution = sourceItem.Attribution
	}

	if placesInput == "" {
		if err := writeFilteredPlacesSQLite(ctx, nil, dstSearchPath); err != nil {
			return 0, "", "", "", err
		}
		return 0, sourceURL, license, attribution, nil
	}

	ext := strings.ToLower(filepath.Ext(placesInput))
	if ext == ".sqlite" || ext == ".db" || ext == ".sqlite3" {
		n, err := subsetSearchSQLite(ctx, placesInput, dstSearchPath, bounds)
		return n, sourceURL, license, attribution, err
	}

	// GeoJSON points file: build filtered index, allowing 0 points when a canyon slice has no named POIs.
	n, buildErr := places.Build(ctx, placesInput, dstSearchPath, bounds)
	if buildErr != nil && strings.Contains(buildErr.Error(), "no named points within map coverage") {
		_ = os.Remove(dstSearchPath)
		if err := writeFilteredPlacesSQLite(ctx, nil, dstSearchPath); err != nil {
			return 0, "", "", "", err
		}
		return 0, sourceURL, license, attribution, nil
	}
	return n, sourceURL, license, attribution, buildErr
}

// subsetSearchSQLite streams matching rows from an existing search.sqlite via
// its R-Tree place_bounds index directly into a fresh verified search.sqlite
// containing ONLY places strictly inside bounds.
func subsetSearchSQLite(ctx context.Context, srcDBPath, dstDBPath string, bounds [4]float64) (int, error) {
	absSrc, err := filepath.Abs(srcDBPath)
	if err != nil {
		return 0, err
	}
	srcURI := url.URL{
		Scheme:   "file",
		Path:     absSrc,
		RawQuery: "mode=ro&_pragma=query_only(1)&_pragma=temp_store(2)",
	}
	srcDB, err := sql.Open("sqlite", srcURI.String())
	if err != nil {
		return 0, err
	}
	defer srcDB.Close()

	west, south, east, north := bounds[0], bounds[1], bounds[2], bounds[3]
	rows, err := srcDB.QueryContext(ctx, `
		SELECT p.name, p.category, p.longitude, p.latitude
		FROM places p
		WHERE p.id IN (
			SELECT id FROM place_bounds
			WHERE west <= ? AND east >= ? AND south <= ? AND north >= ?
		)
		AND p.longitude >= ? AND p.longitude <= ?
		AND p.latitude >= ? AND p.latitude <= ?
		ORDER BY p.id
	`, east, west, north, south, west, east, south, north)
	if err != nil {
		return 0, err
	}
	defer rows.Close()

	return writePlacesSQLite(ctx, dstDBPath, func(insert *sql.Stmt) (int, error) {
		count := 0
		var name, category string
		var lon, lat float64
		for rows.Next() {
			if err := rows.Scan(&name, &category, &lon, &lat); err != nil {
				return 0, err
			}
			if _, err := insert.ExecContext(ctx, name, category, lon, lat); err != nil {
				return 0, err
			}
			count++
		}
		if err := rows.Err(); err != nil {
			return 0, err
		}
		return count, nil
	})
}

func writeFilteredPlacesSQLite(ctx context.Context, items []places.Place, dstDBPath string) error {
	_, err := writePlacesSQLite(ctx, dstDBPath, func(insert *sql.Stmt) (int, error) {
		for _, p := range items {
			if _, err := insert.ExecContext(ctx, p.Name, p.Category, p.Longitude, p.Latitude); err != nil {
				return 0, err
			}
		}
		return len(items), nil
	})
	return err
}

func writePlacesSQLite(ctx context.Context, dstDBPath string, writeRows func(insert *sql.Stmt) (int, error)) (int, error) {
	absDst, err := filepath.Abs(dstDBPath)
	if err != nil {
		return 0, err
	}
	_, statErr := os.Stat(absDst)
	created := os.IsNotExist(statErr)

	dstURI := url.URL{Scheme: "file", Path: absDst, RawQuery: "mode=rwc"}
	db, err := sql.Open("sqlite", dstURI.String())
	if err != nil {
		return 0, err
	}
	committed := false
	defer func() {
		_ = db.Close()
		if created && !committed {
			_ = os.Remove(absDst)
		}
	}()

	if created {
		// Fresh staged index: keep the rollback journal in memory during bulk
		// writes and skip redundant VACUUM on a brand-new database; buildSlicedPack
		// fsyncs staged files before atomic rename.
		if _, err := db.ExecContext(ctx, `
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

	if _, err := tx.ExecContext(ctx, sliceSearchSchema); err != nil {
		return 0, err
	}
	stmt, err := tx.PrepareContext(ctx, `INSERT INTO places(name, category, longitude, latitude) VALUES (?, ?, ?, ?)`)
	if err != nil {
		return 0, err
	}
	defer stmt.Close()

	count, err := writeRows(stmt)
	if err != nil {
		return 0, err
	}
	if count > 0 {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO place_search(place_search) VALUES ('rebuild');
			INSERT INTO place_bounds SELECT id, longitude, longitude, latitude, latitude FROM places;
		`); err != nil {
			return 0, err
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	if err := db.Close(); err != nil {
		return 0, err
	}
	committed = true
	return count, nil
}

func slugifyPackID(name string) string {
	var b strings.Builder
	prevDash := false
	for _, r := range strings.ToLower(strings.TrimSpace(name)) {
		switch {
		case (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9'):
			b.WriteRune(r)
			prevDash = false
		case unicode.IsSpace(r) || r == '-' || r == '_' || r == '.':
			if b.Len() > 0 && !prevDash {
				b.WriteByte('-')
				prevDash = true
			}
		}
		if b.Len() >= 36 {
			break
		}
	}
	base := strings.Trim(b.String(), "-")
	if base == "" {
		base = "corridor"
	}
	var rnd [4]byte
	_, _ = rand.Read(rnd[:])
	return base + "-" + hex.EncodeToString(rnd[:])
}

func packSummaryFromDir(id, dir, manifestURL string) (PackSummary, error) {
	manifestPath := filepath.Join(dir, packManifestName)
	info, err := os.Stat(manifestPath)
	if err != nil {
		return PackSummary{}, err
	}
	manifest, err := packSummaryManifestCache.get(manifestPath, func() (packManifest, error) {
		return readPackManifest(dir)
	})
	if err != nil {
		return PackSummary{}, err
	}
	var totalBytes int64
	for _, f := range manifest.Files {
		totalBytes += f.Bytes
	}
	_, sigErr := os.Stat(filepath.Join(dir, packSigFilename))
	return PackSummary{
		ID:          id,
		Name:        manifest.Map.Title,
		Bounds:      manifest.Map.Bounds,
		Bytes:       totalBytes,
		PlaceCount:  manifest.Places.Count,
		ManifestURL: manifestURL,
		CreatedAt:   info.ModTime().UTC().Format(time.RFC3339),
		Signed:      sigErr == nil,
	}, nil
}

func listAvailablePacks(stateDir string, defaultShare *packShare) ([]PackSummary, error) {
	packs := []PackSummary{}
	if defaultShare != nil {
		if s, err := packSummaryFromDir("default", defaultShare.dir, "/trip-pack/manifest.json"); err == nil {
			packs = append(packs, s)
		}
	}
	if strings.TrimSpace(stateDir) == "" {
		return packs, nil
	}
	packsRoot := filepath.Join(filepath.Clean(stateDir), packsSubdirName)
	entries, err := os.ReadDir(packsRoot)
	if os.IsNotExist(err) {
		return packs, nil
	}
	if err != nil {
		return nil, err
	}
	var sliced []PackSummary
	for _, e := range entries {
		name := e.Name()
		if !e.IsDir() || strings.HasPrefix(name, ".") || !isValidPackSlug(name) {
			continue
		}
		dir := filepath.Join(packsRoot, name)
		if s, err := packSummaryFromDir(name, dir, "/packs/"+name+"/manifest.json"); err == nil {
			sliced = append(sliced, s)
		}
	}
	sort.Slice(sliced, func(i, j int) bool {
		if sliced[i].CreatedAt != sliced[j].CreatedAt {
			return sliced[i].CreatedAt > sliced[j].CreatedAt
		}
		return sliced[i].ID < sliced[j].ID
	})
	return append(packs, sliced...), nil
}

// Huma v2 API wiring for /api/packs and /api/packs/slice

type listPacksResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         struct {
		Packs []PackSummary `json:"packs"`
	}
}

type slicePackAPIInput struct {
	Authorization string `header:"Authorization" doc:"Required when TALUS_OPERATOR_TOKEN is configured"`
	OperatorToken string `header:"X-Talus-Operator-Token" doc:"Optional fallback header matching TALUS_OPERATOR_TOKEN"`
	Body          struct {
		Name      string      `json:"name" doc:"Display name for the sliced trip pack"`
		ArchiveID string      `json:"archiveId,omitempty" doc:"Source PMTiles archive ID (defaults to primary basemap)"`
		BBox      *[4]float64 `json:"bbox,omitempty" doc:"Target [west, south, east, north] bounds in WGS84"`
		GPX       string      `json:"gpx,omitempty" doc:"GPX XML track/route/waypoints to buffer into a corridor"`
		BufferKm  *float64    `json:"bufferKm,omitempty" doc:"Corridor buffer radius in kilometers (default 5)"`
	}
}

type slicePackAPIResponse struct {
	CacheControl string `header:"Cache-Control"`
	Body         PackSummary
}

func registerPacksAPI(api huma.API, root string, opts serveOptions, cfg serverConfig) {
	var sliceMu sync.Mutex

	huma.Get(api, "/api/packs", func(_ context.Context, _ *struct{}) (*listPacksResponse, error) {
		stateDir := resolveStateDir(root, opts.StateDir)
		items, err := listAvailablePacks(stateDir, cfg.pack)
		if err != nil {
			return nil, huma.Error503ServiceUnavailable("Unable to read sliced packs")
		}
		resp := &listPacksResponse{CacheControl: "no-store"}
		resp.Body.Packs = items
		return resp, nil
	}, func(op *huma.Operation) {
		op.OperationID = "listPacks"
		op.Summary = "List downloadable trip packs including on-demand sliced corridor packs"
		op.Errors = []int{http.StatusServiceUnavailable}
	})

	huma.Register(api, huma.Operation{
		OperationID:     "slicePack",
		Method:          http.MethodPost,
		Path:            "/api/packs/slice",
		Summary:         "Slice a bounded bbox or buffered GPX corridor into a verified downloadable trip pack",
		DefaultStatus:   http.StatusCreated,
		MaxBodyBytes:    maxGPXTrackBytes + (1 << 20),
		BodyReadTimeout: largeUploadReadTimeout,
		Errors: []int{
			http.StatusUnauthorized,
			http.StatusForbidden,
			http.StatusUnprocessableEntity,
			http.StatusServiceUnavailable,
		},
	}, func(ctx context.Context, in *slicePackAPIInput) (*slicePackAPIResponse, error) {
		if strings.TrimSpace(opts.OperatorToken) != "" {
			if err := authorizeOperator(opts.OperatorToken, in.Authorization, in.OperatorToken); err != nil {
				return nil, err
			}
		}

		name := strings.TrimSpace(in.Body.Name)
		if name == "" && strings.TrimSpace(in.Body.GPX) == "" {
			return nil, huma.Error422UnprocessableEntity("pack name is required")
		}
		if len(name) > maxPackNameBytes {
			return nil, huma.Error422UnprocessableEntity("pack name must not exceed 160 characters")
		}

		bufKm := defaultSliceBufKm
		if in.Body.BufferKm != nil {
			bufKm = *in.Body.BufferKm
		}

		stateDir := resolveStateDir(root, opts.StateDir)
		if stateDir == "" {
			return nil, huma.Error503ServiceUnavailable("State directory is not configured for storing sliced packs")
		}

		sliceMu.Lock()
		defer sliceMu.Unlock()

		packID := slugifyPackID(name)
		outDir := filepath.Join(stateDir, packsSubdirName, packID)

		sOpts := slicePackOptions{
			LibraryRoot: root,
			ArchiveID:   strings.TrimSpace(in.Body.ArchiveID),
			Name:        name,
			TargetBBox:  in.Body.BBox,
			GPXXML:      in.Body.GPX,
			BufferKm:    bufKm,
			OutDir:      outDir,
		}
		if cfg.pack != nil {
			searchCandidate := filepath.Join(cfg.pack.dir, packSearch)
			if info, err := os.Stat(searchCandidate); err == nil && info.Mode().IsRegular() {
				sOpts.PlacesPath = searchCandidate
				sOpts.PlacesMeta.Source = cfg.pack.manifest.Places.Source
				sOpts.PlacesMeta.License = cfg.pack.manifest.Places.License
				sOpts.PlacesMeta.Attribution = cfg.pack.manifest.Places.Attribution
			}
		}

		var createdSummary PackSummary
		runErr := runRecordedJob(stateDir, "slice", packID, "packs-api", func() (int64, string, error) {
			manifest, err := buildSlicedPack(ctx, sOpts)
			if err != nil {
				return 0, "", err
			}
			summary, err := packSummaryFromDir(packID, outDir, "/packs/"+packID+"/manifest.json")
			if err != nil {
				return 0, "", err
			}
			createdSummary = summary
			return summary.Bytes, fmt.Sprintf("sliced pack %s (%d bytes, %d places)", manifest.Map.Title, summary.Bytes, summary.PlaceCount), nil
		})
		if runErr != nil {
			var vErr errValidation
			if errors.As(runErr, &vErr) {
				return nil, huma.Error422UnprocessableEntity(vErr.msg)
			}
			return nil, huma.Error503ServiceUnavailable("Unable to build sliced pack: " + runErr.Error())
		}
		return &slicePackAPIResponse{CacheControl: "no-store", Body: createdSummary}, nil
	})
}

func serveSlicedPackAsset(w http.ResponseWriter, r *http.Request, stateDir string) {
	if strings.TrimSpace(stateDir) == "" {
		http.NotFound(w, r)
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	fileName := strings.TrimSpace(r.PathValue("file"))
	if !isValidPackSlug(id) || strings.Contains(id, "..") {
		http.NotFound(w, r)
		return
	}
	packDir := filepath.Join(filepath.Clean(stateDir), packsSubdirName, id)

	switch fileName {
	case packManifestName:
		manifest, raw, err := readRawPackManifest(packDir)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		servePackManifest(w, packDir, manifest, raw)
		return

	case packSigFilename:
		servePackSignature(w, r, packDir)
		return

	case packMap, packSearch:
		manifestPath := filepath.Join(packDir, packManifestName)
		manifest, err := packSummaryManifestCache.get(manifestPath, func() (packManifest, error) {
			return readPackManifest(packDir)
		})
		if err != nil {
			http.NotFound(w, r)
			return
		}
		var expected *packFile
		for i := range manifest.Files {
			if manifest.Files[i].Name == fileName {
				expected = &manifest.Files[i]
				break
			}
		}
		if expected == nil {
			http.NotFound(w, r)
			return
		}
		f, err := os.Open(filepath.Join(packDir, expected.Name))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close()
		info, err := f.Stat()
		if err != nil || !info.Mode().IsRegular() || info.Size() != expected.Bytes {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("ETag", fileETag(*expected))
		http.ServeContent(w, r, expected.Name, time.Time{}, f)
		return

	default:
		http.NotFound(w, r)
	}
}
