package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"

	"talus/internal/places"
)

const (
	packMap          = "map.pmtiles"
	packSearch       = "search.sqlite"
	packManifestName = "manifest.json"
)

type packFile struct {
	Name   string `json:"name"`
	Bytes  int64  `json:"bytes"`
	SHA256 string `json:"sha256"`
}

type packManifest struct {
	Version int        `json:"version"`
	Map     entry      `json:"map"`
	Files   []packFile `json:"files"`
	Places  struct {
		Count       int    `json:"count"`
		Source      string `json:"source"`
		License     string `json:"license"`
		Attribution string `json:"attribution"`
	} `json:"places"`
}

func isValidPackSubcommand(sub string) bool {
	switch sub {
	case "build", "slice", "fetch", "sign", "verify", "find":
		return true
	default:
		return false
	}
}

func runPack(ctx context.Context, args []string) error {
	if handled, err := handleGroupHelp("pack", packUsageText(), args, isValidPackSubcommand, func(sub string) error {
		return runPack(ctx, []string{sub, "-h"})
	}); handled {
		return err
	}
	flags := flag.NewFlagSet("pack "+args[0], flag.ContinueOnError)
	switch args[0] {
	case "build":
		root := flags.String("library", defaultLibraryRoot(), "source library")
		id := flags.String("archive", "", "regional PMTiles archive ID")
		pois := flags.String("places", "", "GeoJSON points")
		out := flags.String("out", "", "new pack directory")
		source := flags.String("source", "", "place data source URL")
		license := flags.String("license", "", "place data license")
		credit := flags.String("attribution", "", "place data attribution")
		if err := parseCommandFlags(flags, args[1:]); err != nil {
			return err
		}
		if flags.NArg() != 0 || *pois == "" || *out == "" || !webURL(*source) || strings.TrimSpace(*license) == "" || strings.TrimSpace(*credit) == "" {
			return usageError("supply -archive, -places, -out, -source, -license and -attribution\nRun 'talus pack build -h' for usage.")
		}
		manifest := packManifest{Version: 1}
		manifest.Places.Source, manifest.Places.License, manifest.Places.Attribution = *source, *license, *credit
		if err := buildPack(ctx, *root, *id, *pois, *out, &manifest); err != nil {
			return err
		}
		return json.NewEncoder(os.Stdout).Encode(manifest)
	case "slice":
		return runPackSlice(ctx, args[1:])
	case "fetch":
		out := flags.String("out", "", "destination pack directory")
		if err := parseCommandFlags(flags, args[1:]); err != nil {
			return err
		}
		if flags.NArg() != 1 || *out == "" {
			return usageError("supply -out and the pack manifest URL\nRun 'talus pack fetch -h' for usage.")
		}
		return fetchPack(ctx, flags.Arg(0), *out)
	case "sign":
		key := flags.String("key", "", "Ed25519 private key file (.key)")
		if err := parseCommandFlags(flags, args[1:]); err != nil {
			return err
		}
		if flags.NArg() != 1 || strings.TrimSpace(*key) == "" {
			return usageError("supply -key and one trip pack directory\nRun 'talus pack sign -h' for usage.")
		}
		sig, err := signPackDirectory(flags.Arg(0), *key)
		if err != nil {
			return err
		}
		return json.NewEncoder(os.Stdout).Encode(sig)
	case "verify":
		pubkey := checkFlag(flags, "pubkey", "optional trusted Ed25519 public key `file` (.pub)")
		if err := parseCommandFlags(flags, args[1:]); err != nil {
			return err
		}
		if flags.NArg() != 1 {
			return usageError("supply one trip pack directory\nRun 'talus pack verify -h' for usage.")
		}
		return verifySignedPackDirectory(flags.Arg(0), *pubkey)
	case "find":
		bbox := flags.String("bbox", "", "optional west,south,east,north search bounds")
		if err := parseCommandFlags(flags, args[1:]); err != nil {
			return err
		}
		if flags.NArg() != 2 {
			return usageError("supply one trip pack directory and a quoted search query\nRun 'talus pack find -h' for usage.")
		}
		bounds, err := parseSearchBounds(*bbox)
		if err != nil {
			return err
		}
		results, err := places.Find(ctx, filepath.Join(flags.Arg(0), packSearch), flags.Arg(1), bounds)
		if err != nil {
			return err
		}
		return json.NewEncoder(os.Stdout).Encode(results)
	default:
		return cliUsageError{msg: fmt.Sprintf("unknown pack command %q\nRun 'talus pack --help' for usage.", args[0])}
	}
}

var errInvalidSearchBounds = errors.New("bbox must be west,south,east,north in WGS84")

func parseSearchBounds(value string) (*[4]float64, error) {
	if value == "" {
		return nil, nil
	}
	var bounds [4]float64
	rest := value
	for i := range 3 {
		part, after, ok := strings.Cut(rest, ",")
		if !ok {
			return nil, errInvalidSearchBounds
		}
		number, err := strconv.ParseFloat(part, 64)
		if err != nil {
			return nil, errInvalidSearchBounds
		}
		bounds[i] = number
		rest = after
	}
	if strings.IndexByte(rest, ',') >= 0 {
		return nil, errInvalidSearchBounds
	}
	number, err := strconv.ParseFloat(rest, 64)
	if err != nil {
		return nil, errInvalidSearchBounds
	}
	bounds[3] = number
	if !(bounds[0] >= -180 && bounds[2] <= 180 && bounds[1] >= -90 && bounds[3] <= 90 && bounds[0] <= bounds[2] && bounds[1] <= bounds[3]) {
		return nil, errInvalidSearchBounds
	}
	return &bounds, nil
}

func buildPack(ctx context.Context, root, id, source, out string, manifest *packManifest) error {
	out = filepath.Clean(out)
	item, err := readEntry(root, id)
	if err != nil {
		return err
	}
	if item.Format != "" {
		return errors.New("trip pack basemap must be PMTiles")
	}
	if _, err := os.Lstat(out); !os.IsNotExist(err) {
		if err != nil {
			return err
		}
		return errors.New("trip pack destination already exists")
	}
	parent := filepath.Dir(out)
	_ = removeUnlockedStaging(parent, ".pack-")
	stage, discardStage, err := makeLockedStaging(parent, ".pack-")
	if err != nil {
		return err
	}
	defer discardStage()

	activeRoot, err := resolveActiveLibrary(root)
	if err != nil {
		return err
	}
	mapSrcPath := filepath.Join(activeRoot, id, item.filename())
	mapPath := filepath.Join(stage, packMap)
	searchPath := filepath.Join(stage, packSearch)

	// Copy + verify the basemap archive concurrently with building and hashing
	// the offline SQLite place index; cancel the sibling immediately on error.
	buildCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	var (
		size      int64
		mapErr    error
		count     int
		search    packFile
		searchErr error
		wg        sync.WaitGroup
	)
	wg.Add(2)
	go func() {
		defer wg.Done()
		input, err := os.Open(mapSrcPath)
		if err != nil {
			mapErr = err
			cancel()
			return
		}
		defer input.Close()
		if info, statErr := input.Stat(); statErr == nil && info.Mode().IsRegular() && info.Size() != item.Bytes {
			mapErr = errors.New("source archive failed its checksum")
			cancel()
			return
		}
		mapFile, err := os.OpenFile(mapPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
		if err != nil {
			mapErr = err
			cancel()
			return
		}
		defer mapFile.Close()
		hash := sha256.New()
		n, err := copyContext(buildCtx, io.MultiWriter(mapFile, hash), input)
		if err != nil {
			mapErr = err
			cancel()
			return
		}
		var sum [sha256.Size]byte
		var hexSum [sha256.Size * 2]byte
		hex.Encode(hexSum[:], hash.Sum(sum[:0]))
		if n != item.Bytes || string(hexSum[:]) != item.SHA256 {
			mapErr = errors.New("source archive failed its checksum")
			cancel()
			return
		}
		if err := mapFile.Sync(); err != nil {
			mapErr = err
			cancel()
			return
		}
		if err := mapFile.Close(); err != nil {
			mapErr = err
			cancel()
			return
		}
		size = n
	}()
	go func() {
		defer wg.Done()
		n, err := places.Build(buildCtx, source, searchPath, item.Bounds)
		if err != nil {
			searchErr = err
			cancel()
			return
		}
		sf, err := describePackFileWithSync(stage, packSearch, true)
		if err != nil {
			searchErr = err
			cancel()
			return
		}
		count = n
		search = sf
	}()
	wg.Wait()
	if mapErr != nil {
		return mapErr
	}
	if searchErr != nil {
		return searchErr
	}

	manifest.Map = item
	manifest.Places.Count = count
	manifest.Files = []packFile{{Name: packMap, Bytes: size, SHA256: item.SHA256}, search}
	data, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return err
	}
	manifestPath := filepath.Join(stage, packManifestName)
	file, err := os.OpenFile(manifestPath, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0644)
	if err != nil {
		return err
	}
	if _, err := file.Write(append(data, '\n')); err != nil {
		file.Close()
		return err
	}
	if err := file.Sync(); err != nil {
		file.Close()
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	if err := syncDirectory(stage); err != nil {
		return err
	}
	if err := os.Rename(stage, out); err != nil {
		return err
	}
	return syncDirectory(parent)
}

func describePackFile(root, name string) (packFile, error) {
	return describePackFileWithSync(root, name, false)
}

func describePackFileWithSync(root, name string, syncFile bool) (packFile, error) {
	result := packFile{Name: name}
	file, err := os.Open(filepath.Join(root, name))
	if err != nil {
		return result, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return result, err
	}
	if !info.Mode().IsRegular() {
		return result, fmt.Errorf("%s must be a regular file", name)
	}
	hash := sha256.New()
	result.Bytes, err = copyBuffered(hash, file)
	if err != nil {
		return result, err
	}
	if syncFile {
		if err := file.Sync(); err != nil {
			return result, err
		}
	}
	var sum [sha256.Size]byte
	result.SHA256 = hex.EncodeToString(hash.Sum(sum[:0]))
	return result, nil
}

func isLowerHexSHA256(s string) bool {
	if len(s) != sha256.Size*2 {
		return false
	}
	for i := 0; i < len(s); i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

func verifyPackFile(ctx context.Context, root string, expected packFile) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	file, err := os.Open(filepath.Join(root, expected.Name))
	if err != nil {
		return err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("%s must be a regular file", expected.Name)
	}
	if info.Size() != expected.Bytes || !isLowerHexSHA256(expected.SHA256) {
		return fmt.Errorf("checksum or file size mismatch: %s", expected.Name)
	}
	hash := sha256.New()
	n, err := copyContext(ctx, hash, file)
	if err != nil {
		return err
	}
	var sum [sha256.Size]byte
	var hexSum [sha256.Size * 2]byte
	hex.Encode(hexSum[:], hash.Sum(sum[:0]))
	if n != expected.Bytes || string(hexSum[:]) != expected.SHA256 {
		return fmt.Errorf("checksum or file size mismatch: %s", expected.Name)
	}
	return nil
}

func readPackManifest(root string) (packManifest, error) {
	manifest, _, err := readRawPackManifest(root)
	return manifest, err
}

func readRawPackManifest(root string) (packManifest, []byte, error) {
	file, err := os.Open(filepath.Join(root, packManifestName))
	if err != nil {
		return packManifest{}, nil, err
	}
	defer file.Close()
	contentLength := int64(-1)
	if info, statErr := file.Stat(); statErr == nil && info.Mode().IsRegular() {
		contentLength = info.Size()
	}
	return decodePackManifestSized(file, contentLength)
}

func verifyPack(root string) error {
	manifest, err := readPackManifest(root)
	if err != nil {
		return err
	}
	return verifyPackFiles(root, manifest)
}

func verifyPackFiles(root string, manifest packManifest) error {
	if len(manifest.Files) <= 1 {
		ctx := context.Background()
		for _, expected := range manifest.Files {
			if err := verifyPackFile(ctx, root, expected); err != nil {
				return err
			}
		}
		return nil
	}

	workers := runtime.GOMAXPROCS(0)
	if workers < 1 {
		workers = 1
	}
	if workers > len(manifest.Files) {
		workers = len(manifest.Files)
	}

	verifyCtx, cancel := context.WithCancel(context.Background())
	defer cancel()

	errs := make([]error, len(manifest.Files))
	jobs := make(chan int, len(manifest.Files))
	for i := range manifest.Files {
		jobs <- i
	}
	close(jobs)

	var wg sync.WaitGroup
	wg.Add(workers)
	for range workers {
		go func() {
			defer wg.Done()
			for idx := range jobs {
				if err := verifyPackFile(verifyCtx, root, manifest.Files[idx]); err != nil {
					errs[idx] = err
					cancel()
				}
			}
		}()
	}
	wg.Wait()

	var canceledErr error
	for _, err := range errs {
		if err == nil {
			continue
		}
		if errors.Is(err, context.Canceled) {
			if canceledErr == nil {
				canceledErr = err
			}
			continue
		}
		return err
	}
	return canceledErr
}
