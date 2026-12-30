package server

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"golang.org/x/sys/unix"
)

type entry struct {
	Format      string     `json:"format,omitempty"`
	TileType    string     `json:"tileType,omitempty"`
	Role        string     `json:"role,omitempty"`
	Vintage     string     `json:"vintage,omitempty"`
	AccessNote  string     `json:"accessNote,omitempty"`
	MinZoom     int        `json:"minZoom,omitempty"`
	MaxZoom     int        `json:"maxZoom,omitempty"`
	ID          string     `json:"id"`
	Title       string     `json:"title"`
	Source      string     `json:"source"`
	Attribution string     `json:"attribution"`
	License     string     `json:"license"`
	Bytes       int64      `json:"bytes"`
	SHA256      string     `json:"sha256"`
	Bounds      [4]float64 `json:"bounds"`
}

var bundledUI fs.FS

func bundledUIRoot() fs.FS {
	if bundledUI != nil {
		return bundledUI
	}
	for _, candidate := range []string{".", filepath.Join("..", "..")} {
		if _, err := os.Stat(filepath.Join(candidate, "ui", "index.html")); err == nil {
			return os.DirFS(candidate)
		}
	}
	return os.DirFS(".")
}

var (
	digest = regexp.MustCompile("^[0-9a-f]{64}$")
)

func isSHA256Hex(s string) bool {
	if len(s) != 64 {
		return false
	}
	for i := 0; i < 64; i++ {
		c := s[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return false
		}
	}
	return true
}

func isASCIIAlphaNum(c byte) bool {
	return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
}

func isValidGlyphStack(s string) bool {
	if len(s) == 0 || len(s) > 128 || !isASCIIAlphaNum(s[0]) {
		return false
	}
	for i := 1; i < len(s); i++ {
		c := s[i]
		if !isASCIIAlphaNum(c) && c != ' ' && c != ',' && c != '.' && c != '_' && c != '-' {
			return false
		}
	}
	return true
}

func isValidGlyphRange(s string) bool {
	if !strings.HasSuffix(s, ".pbf") {
		return false
	}
	body := s[:len(s)-4]
	dash := strings.IndexByte(body, '-')
	if dash <= 0 || dash >= len(body)-1 {
		return false
	}
	for i := 0; i < dash; i++ {
		if body[i] < '0' || body[i] > '9' {
			return false
		}
	}
	for i := dash + 1; i < len(body); i++ {
		if body[i] < '0' || body[i] > '9' {
			return false
		}
	}
	return true
}

func isValidChunkFile(s string) bool {
	if len(s) <= 3 || !strings.HasSuffix(s, ".js") {
		return false
	}
	for i := 0; i < len(s)-3; i++ {
		c := s[i]
		if !isASCIIAlphaNum(c) && c != '.' && c != '_' && c != '-' {
			return false
		}
	}
	return true
}

func Main(embeddedUI fs.FS, args []string) int {
	if embeddedUI != nil {
		bundledUI = embeddedUI
	}
	err := run(args)
	if err == nil || errors.Is(err, flag.ErrHelp) {
		return 0
	}
	var usageErr cliUsageError
	if errors.As(err, &usageErr) {
		if !usageErr.printed && usageErr.msg != "" {
			fmt.Fprintln(os.Stderr, usageErr.msg)
		}
		return 2
	}
	log.Print(err)
	return 1
}

func run(args []string) error {
	if len(args) == 0 {
		return cliUsageError{msg: strings.TrimRight(rootUsageText(), "\n")}
	}
	if isHelpArg(args[0]) {
		_, err := fmt.Fprint(os.Stdout, rootUsageText())
		return err
	}
	if isVersionArg(args[0]) {
		if len(args) > 1 {
			return cliUsageError{msg: "version takes no arguments"}
		}
		_, err := fmt.Fprintln(os.Stdout, formatVersion())
		return err
	}
	switch args[0] {
	case "help":
		return runHelp(args[1:])
	case "version":
		return runVersion(args[1:])
	case "import":
		flags := flag.NewFlagSet("import", flag.ContinueOnError)
		root := flags.String("library", defaultLibraryRoot(), "library directory")
		title := flags.String("title", "", "display title")
		source := flags.String("source", "", "origin URL")
		attribution := flags.String("attribution", "", "data credit")
		license := flags.String("license", "", "data license")
		vintage := flags.String("vintage", "", "optional source date or vintage")
		role := flags.String("role", "", "optional layer role (basemap, terrain, elevation-dem, contours, imagery, land-management, mvum, overlay)")
		expected := checkFlag(flags, "sha256", "optional expected SHA-256 `digest`")
		if err := parseCommandFlags(flags, args[1:]); err != nil {
			return err
		}
		if flags.NArg() != 1 {
			return usageError("supply one local PMTiles archive or .geojson overlay\nRun 'talus import -h' for usage.")
		}
		var item entry
		err := runInterruptible(func(ctx context.Context) (err error) {
			item, err = importArchiveContext(ctx, *root, flags.Arg(0), entry{
				Title:       *title,
				Source:      *source,
				Attribution: *attribution,
				License:     *license,
				Vintage:     strings.TrimSpace(*vintage),
				Role:        strings.TrimSpace(*role),
			}, *expected)
			return err
		})
		if err == nil {
			fmt.Printf("%s  %s (%d bytes)\n", item.ID, item.Title, item.Bytes)
		}
		return err
	case "verify":
		flags := flag.NewFlagSet("verify", flag.ContinueOnError)
		root := flags.String("library", defaultLibraryRoot(), "library directory")
		if err := parseCommandFlags(flags, args[1:]); err != nil {
			return err
		}
		if flags.NArg() != 0 {
			return usageError("verify takes no positional arguments\nRun 'talus verify -h' for usage.")
		}
		return verify(*root)
	case "pack":
		return runInterruptible(func(ctx context.Context) error { return runPack(ctx, args[1:]) })
	case "collection":
		return runCollection(context.Background(), "./library", args[1:])
	case "backup":
		return runInterruptible(func(ctx context.Context) error { return runBackup(ctx, args[1:]) })
	case "keygen":
		return runKeygen(args[1:])
	case "openapi":
		flags := flag.NewFlagSet("openapi", flag.ContinueOnError)
		flags.Usage = func() {
			fmt.Fprintln(flags.Output(), "Usage of openapi:")
			fmt.Fprintln(flags.Output(), "  Print the OpenAPI 3.1 specification as JSON.")
		}
		if err := parseCommandFlags(flags, args[1:]); err != nil {
			return err
		}
		if flags.NArg() != 0 {
			return cliUsageError{msg: "openapi takes no arguments"}
		}
		return printOpenAPI()
	case "serve":
		flags := flag.NewFlagSet("serve", flag.ContinueOnError)
		root := flags.String("library", defaultLibraryRoot(), "library directory")
		addr := flags.String("listen", "127.0.0.1:8090", "listen address")
		web := flags.String("web", "", "override the bundled UI with a local directory")
		pack := flags.String("pack", os.Getenv("TALUS_PACK"), "verified trip pack directory to share")
		state := flags.String("state", os.Getenv("TALUS_STATE_DIR"), "state directory for operator job ledger")
		volumeMarker := flags.String("volume-marker", os.Getenv("TALUS_VOLUME_MARKER"), "optional required volume marker file (absolute or relative to library root)")
		mdns := flags.Bool("mdns", envMDNSEnabled(), "advertise talus.local over local mDNS")
		if err := parseCommandFlags(flags, args[1:]); err != nil {
			return err
		}
		if flags.NArg() != 0 {
			return usageError("serve takes no positional arguments\nRun 'talus serve -h' for usage.")
		}
		services := map[string]string{}
		for _, name := range []string{"KIWIX", "MARTIN", "ROUTING", "SEARCH", "ATLAS"} {
			if value := os.Getenv("TALUS_" + name + "_URL"); value != "" {
				if !webURL(value) {
					return fmt.Errorf("invalid %s service URL", name)
				}
				services[name] = value
			}
		}
		localAssistant, err := newAssistant(os.Getenv("TALUS_OLLAMA_URL"), os.Getenv("TALUS_OLLAMA_MODEL"))
		if err != nil {
			return err
		}
		var share *packShare
		if *pack != "" {
			var err error
			share, err = openPackShare(*pack)
			if err != nil {
				return fmt.Errorf("share trip pack: %w", err)
			}
			services["PACK"] = "/trip-pack/manifest.json"
			if _, exists := services["SEARCH"]; !exists {
				services["SEARCH"] = "/api/search"
			}
		}
		opts := defaultServeOptions(*root)
		opts.ListenAddr = *addr
		opts.StateDir = resolveStateDir(*root, *state)
		opts.VolumeMarker = *volumeMarker
		opts.MDNSEnabled = *mdns
		opts.Acquirer = newRegionAcquirer(*root, opts.StateDir, opts.AcquireScript)
		if err := opts.Acquirer.recoverInterruptedJobs(); err != nil {
			log.Printf("warning: recover interrupted jobs: %v", err)
		}
		// Take the port before advertising it. A second copy that cannot have it
		// would otherwise announce, then withdraw, the running server's records.
		listener, err := net.Listen("tcp", cmp.Or(*addr, ":http"))
		if err != nil {
			return err
		}
		defer listener.Close()
		if *mdns {
			opts.MDNSAdvertiser = startMDNSAdvertiser(context.Background(), *addr, share != nil)
			defer opts.MDNSAdvertiser.Close()
		}
		webHandler := handlerWithOptions(*root, *web, services, opts, withPackShare(share), withAssistant(localAssistant))
		if share != nil {
			webHandler = share.wrap(webHandler)
		}
		server := &http.Server{Addr: *addr, Handler: webHandler, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 60 * time.Second}
		return serveUntilSignal(server, listener, opts.Acquirer)
	default:
		return cliUsageError{msg: fmt.Sprintf("unknown command %q\nRun 'talus --help' for usage.", args[0])}
	}
}

// serveUntilSignal runs the server until it fails or the process is asked to
// stop. Acquisition subprocesses have their own process group, so without this
// they would keep downloading after Ctrl-C.
func serveUntilSignal(server *http.Server, listener net.Listener, acquirer *regionAcquirer) error {
	ctx, restoreSignals := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer restoreSignals()
	served := make(chan error, 1)
	go func() {
		log.Printf("Listening on %s", listener.Addr())
		served <- server.Serve(listener)
	}()
	select {
	case err := <-served:
		return err
	case <-ctx.Done():
	}
	restoreSignals() // A second signal stops the process at once.
	log.Print("Shutting down")
	acquirer.stop()
	grace, cancel := context.WithTimeout(context.Background(), shutdownGrace)
	defer cancel()
	cleaned := make(chan error, 1)
	go func() { cleaned <- acquirer.Wait(grace) }() // A hung client can use up the whole grace period.
	if err := server.Shutdown(grace); err != nil {
		_ = server.Close() // Pack downloads can outlast the grace period and are resumable.
	}
	if err := <-cleaned; err != nil {
		log.Printf("warning: acquisition cleanup did not finish: %v", err)
	}
	return nil
}

func webURL(value string) bool {
	u, err := url.Parse(value)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Hostname() != "" && u.User == nil
}

func importArchiveContext(ctx context.Context, root, source string, item entry, expected string) (entry, error) {
	if strings.TrimSpace(item.Title) == "" || !webURL(item.Source) || strings.TrimSpace(item.Attribution) == "" || strings.TrimSpace(item.License) == "" {
		return item, errors.New("title, HTTP(S) source, attribution and license are required")
	}
	if !validRoles[item.Role] {
		return item, errors.New("unsupported archive role")
	}
	if expected != "" && !isSHA256Hex(expected) {
		return item, errors.New("expected SHA-256 must be 64 lowercase hexadecimal digits")
	}
	input, err := os.Open(source)
	if err != nil {
		return item, err
	}
	defer input.Close()
	info, err := input.Stat()
	if err != nil {
		return item, err
	}
	if !info.Mode().IsRegular() {
		return item, errors.New("archive must be a regular file")
	}
	if strings.EqualFold(filepath.Ext(source), ".geojson") {
		item.Format = "geojson"
		if info.Size() > overlayLimit {
			return item, errors.New("GeoJSON overlays are limited to 32 MiB")
		}
	}
	if err = os.MkdirAll(root, 0755); err != nil {
		return item, err
	}
	staging, discardStaging, err := makeLockedStaging(root, ".import-")
	if err != nil {
		return item, err
	}
	defer discardStaging()
	output, err := os.OpenFile(filepath.Join(staging, item.filename()), os.O_CREATE|os.O_EXCL|os.O_RDWR, 0644)
	if err != nil {
		return item, err
	}
	defer output.Close()
	hash := sha256.New()
	var payload io.Reader = input
	if item.Format == "geojson" {
		payload = io.LimitReader(input, overlayLimit+1)
	}
	item.Bytes, err = copyContext(ctx, io.MultiWriter(output, hash), payload)
	if err != nil {
		return item, err
	}
	item.SHA256 = fmt.Sprintf("%x", hash.Sum(nil))
	item.ID = item.SHA256
	if expected != "" && expected != item.SHA256 {
		return item, errors.New("SHA-256 does not match expected digest")
	}
	item.Bounds, err = item.coverage(output)
	if err != nil {
		return item, err
	}
	enrichEntryFromReader(output, item.Bytes, &item)
	if err = output.Sync(); err != nil {
		return item, err
	}
	if err = output.Close(); err != nil {
		return item, err
	}

	manifest, err := os.OpenFile(filepath.Join(staging, "manifest.json"), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
	if err != nil {
		return item, err
	}
	defer manifest.Close()
	encoder := json.NewEncoder(manifest)
	encoder.SetIndent("", "  ")
	if err = encoder.Encode(item); err != nil {
		return item, err
	}
	if err = manifest.Sync(); err != nil {
		return item, err
	}
	if err = manifest.Close(); err != nil {
		return item, err
	}
	if err = os.Chmod(staging, 0755); err != nil {
		return item, err
	}
	if err = syncDirectory(staging); err != nil {
		return item, err
	}
	// Publish where region installs do: the flat root is not served while a
	// collection is active, and an activation must not switch it in between.
	unlock, err := lockLibrary(root)
	if err != nil {
		return item, err
	}
	defer unlock()
	root, err = resolveActiveLibrary(root)
	if err != nil {
		return item, err
	}
	target := filepath.Join(root, item.ID)
	if err = os.Rename(staging, target); err != nil {
		existing, readErr := readEntryFromActiveRoot(root, item.ID)
		if readErr == nil && existing.Bytes == item.Bytes && existing.Bounds == item.Bounds {
			if verifyArchiveFromActiveRoot(root, existing) == nil {
				return existing, syncDirectory(root)
			}
			// Only the archive is damaged. Keep its manifest: an active collection
			// records that file's digest too.
			if os.Rename(output.Name(), filepath.Join(target, existing.filename())) == nil {
				return existing, syncDirectory(target)
			}
		}
		if err = os.RemoveAll(target); err != nil {
			return item, err
		}
		if err = os.Rename(staging, target); err != nil {
			return item, err
		}
	}
	return item, syncDirectory(root)
}

func syncDirectory(path string) error {
	dir, err := os.Open(path)
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

func archiveBounds(file io.ReaderAt, size int64) ([4]float64, error) {
	var bounds [4]float64
	var header [127]byte
	if _, err := file.ReadAt(header[:], 0); err != nil {
		return bounds, fmt.Errorf("read PMTiles header: %w", err)
	}
	if string(header[:7]) != "PMTiles" || header[7] != 3 {
		return bounds, errors.New("expected a PMTiles v3 archive")
	}
	for index := 8; index < 72; index += 16 {
		offset := binary.LittleEndian.Uint64(header[index:])
		length := binary.LittleEndian.Uint64(header[index+8:])
		if offset > uint64(size) || length > uint64(size)-offset || (length > 0 && offset < 127) {
			return bounds, errors.New("PMTiles section extends outside the archive")
		}
	}
	for index := range bounds {
		bounds[index] = float64(int32(binary.LittleEndian.Uint32(header[102+index*4:]))) / 1e7
	}
	if bounds[0] < -180 || bounds[2] > 180 || bounds[1] < -90 || bounds[3] > 90 || bounds[0] >= bounds[2] || bounds[1] >= bounds[3] {
		return bounds, errors.New("invalid PMTiles coverage bounds")
	}
	return bounds, nil
}

var (
	knownEntryManifests fileCache[entry]
	verifyCopyBufPool   = sync.Pool{
		New: func() any {
			buf := make([]byte, 256<<10)
			return &buf
		},
	}
)

const maxVerifyWorkers = 4

func readEntryFromActiveRoot(activeRoot, id string) (entry, error) {
	if !isSHA256Hex(id) {
		return entry{}, errors.New("invalid archive ID")
	}
	manifestPath := filepath.Join(activeRoot, id, "manifest.json")
	return knownEntryManifests.get(manifestPath, func() (entry, error) {
		var item entry
		data, err := os.ReadFile(manifestPath)
		if err != nil {
			return item, err
		}
		if err = json.Unmarshal(data, &item); err != nil {
			return item, err
		}
		if item.ID != id || item.SHA256 != id || (item.Format != "" && item.Format != "geojson") ||
			!validTileTypes[item.TileType] || !validRoles[item.Role] || item.Bytes <= 0 || !webURL(item.Source) ||
			strings.TrimSpace(item.Title) == "" || strings.TrimSpace(item.Attribution) == "" || strings.TrimSpace(item.License) == "" {
			return item, errors.New("invalid archive manifest")
		}
		return item, nil
	})
}

func readEntry(root, id string) (entry, error) {
	if !isSHA256Hex(id) {
		return entry{}, errors.New("invalid archive ID")
	}
	activeRoot, err := resolveActiveLibrary(root)
	if err != nil {
		return entry{}, err
	}
	return readEntryFromActiveRoot(activeRoot, id)
}

type inventory struct {
	Entries     []entry           `json:"entries"`
	Unavailable []string          `json:"unavailable"`
	Services    map[string]string `json:"services"`
}

func scan(root string) (inventory, error) {
	result := inventory{Entries: []entry{}, Unavailable: []string{}}
	activeRoot, err := resolveActiveLibrary(root)
	if err != nil {
		return result, fmt.Errorf("read library: %w", err)
	}
	dirs, err := os.ReadDir(activeRoot)
	if err != nil {
		return result, fmt.Errorf("read library: %w", err)
	}
	for _, dir := range dirs {
		if !dir.IsDir() || !isSHA256Hex(dir.Name()) {
			continue
		}
		item, err := readEntryFromActiveRoot(activeRoot, dir.Name())
		if err == nil {
			archivePath := filepath.Join(activeRoot, item.ID, item.filename())
			info, statErr := os.Stat(archivePath)
			if statErr == nil && info.Mode().IsRegular() && info.Size() == item.Bytes && unix.Access(archivePath, unix.R_OK) == nil {
				enrichEntryFileWithSize(archivePath, info.Size(), &item)
				result.Entries = append(result.Entries, item)
				continue
			}
		}
		result.Unavailable = append(result.Unavailable, dir.Name())
	}
	return result, nil
}

func verifyArchiveFromActiveRoot(activeRoot string, item entry) error {
	file, err := os.Open(filepath.Join(activeRoot, item.ID, item.filename()))
	if err != nil {
		return err
	}
	defer file.Close()
	hash := sha256.New()
	bufPtr := verifyCopyBufPool.Get().(*[]byte)
	defer verifyCopyBufPool.Put(bufPtr)
	size, err := io.CopyBuffer(hash, file, *bufPtr)
	if err != nil {
		return err
	}
	if fmt.Sprintf("%x", hash.Sum(nil)) != item.SHA256 || size != item.Bytes {
		return errors.New("size or SHA-256 mismatch")
	}
	bounds, err := item.coverage(file)
	if err != nil {
		return err
	}
	if bounds != item.Bounds {
		return errors.New("coverage differs from archive contents")
	}
	return nil
}

func verifyArchive(root string, item entry) error {
	activeRoot, err := resolveActiveLibrary(root)
	if err != nil {
		return err
	}
	return verifyArchiveFromActiveRoot(activeRoot, item)
}

func verify(root string) error {
	data, err := scan(root)
	if err != nil {
		return err
	}
	var failed error
	if err := verifyActiveCollectionIfPresent(root); err != nil {
		failed = errors.Join(failed, fmt.Errorf("active collection: %w", err))
	}
	for _, id := range data.Unavailable {
		failed = errors.Join(failed, fmt.Errorf("%s unavailable", id))
	}
	if len(data.Entries) > 0 {
		activeRoot, err := resolveActiveLibrary(root)
		if err != nil {
			return errors.Join(failed, err)
		}
		errs := make([]error, len(data.Entries))
		workers := min(len(data.Entries), maxVerifyWorkers)
		if workers <= 1 {
			errs[0] = verifyArchiveFromActiveRoot(activeRoot, data.Entries[0])
		} else {
			jobs := make(chan int, len(data.Entries))
			for i := range data.Entries {
				jobs <- i
			}
			close(jobs)
			var wg sync.WaitGroup
			wg.Add(workers)
			for range workers {
				go func() {
					defer wg.Done()
					for i := range jobs {
						errs[i] = verifyArchiveFromActiveRoot(activeRoot, data.Entries[i])
					}
				}()
			}
			wg.Wait()
		}
		for i, item := range data.Entries {
			if errs[i] != nil {
				failed = errors.Join(failed, fmt.Errorf("%s: %w", item.ID, errs[i]))
				continue
			}
			fmt.Printf("Verified %s (%d bytes)\n", item.Title, item.Bytes)
		}
	}
	if failed == nil && len(data.Entries) == 0 {
		fmt.Println("Library is empty")
	}
	return failed
}

func handler(root, web string, services map[string]string, srvOpts ...serverOption) http.Handler {
	return handlerWithOptions(root, web, services, defaultServeOptions(root), srvOpts...)
}

func handlerWithOptions(root, web string, services map[string]string, opts serveOptions, srvOpts ...serverOption) http.Handler {
	mux := http.NewServeMux()
	var assets fs.FS = os.DirFS(web)
	if web == "" {
		assets, _ = fs.Sub(bundledUIRoot(), "ui")
	}
	shell := &shellAssets{files: assets, cached: web == ""}
	mux.HandleFunc("GET /archives/{id}", func(w http.ResponseWriter, r *http.Request) {
		id := r.PathValue("id")
		if !isSHA256Hex(id) {
			http.NotFound(w, r)
			return
		}
		if err := verifyVolumeMarker(root, opts.VolumeMarker); err != nil {
			http.Error(w, "Library unavailable", http.StatusServiceUnavailable)
			return
		}
		activeRoot, err := resolveActiveLibrary(root)
		if err == nil {
			_, err = os.Stat(activeRoot)
		}
		if err != nil {
			http.Error(w, "Library unavailable", http.StatusServiceUnavailable)
			return
		}
		item, err := readEntryFromActiveRoot(activeRoot, id)
		if err != nil {
			archiveOpenError(w, r, err)
			return
		}
		file, err := os.Open(filepath.Join(activeRoot, item.ID, item.filename()))
		if err != nil {
			archiveOpenError(w, r, err)
			return
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil || !info.Mode().IsRegular() || info.Size() != item.Bytes {
			http.NotFound(w, r)
			return
		}
		contentType := "application/vnd.pmtiles"
		if item.Format == "geojson" {
			contentType = "application/geo+json"
		}
		w.Header().Set("Content-Type", contentType)
		w.Header().Set("ETag", `"`+item.SHA256+`"`)
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		http.ServeContent(w, r, item.filename(), info.ModTime(), file)
	})
	const (
		scriptType = "text/javascript; charset=utf-8"
		styleType  = "text/css; charset=utf-8"
		pageType   = "text/html; charset=utf-8"
	)
	// These names stay the same across releases, so browsers must revalidate them.
	for path, contentType := range map[string]string{
		"app.js":                        scriptType,
		"style.css":                     styleType,
		"talus.svg":                     "image/svg+xml",
		"vendor/maplibre-gl.mjs":        scriptType,
		"vendor/maplibre-gl-worker.mjs": scriptType,
		"vendor/maplibre-gl.css":        styleType,
		"vendor/pmtiles.js":             scriptType,
	} {
		mux.HandleFunc("GET /"+path, func(w http.ResponseWriter, r *http.Request) {
			serveShellAsset(w, r, shell, path, contentType, "no-cache")
		})
	}
	mux.HandleFunc("GET /index.html", func(w http.ResponseWriter, r *http.Request) {
		http.ServeFileFS(w, r, assets, "index.html") // Redirects to "/".
	})
	mux.HandleFunc("GET /manifest.webmanifest", func(w http.ResponseWriter, r *http.Request) {
		serveShellAsset(w, r, shell, "manifest.webmanifest", "application/manifest+json; charset=utf-8", "public, max-age=3600")
	})
	mux.HandleFunc("GET /sw.js", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Service-Worker-Allowed", "/")
		serveShellAsset(w, r, shell, "sw.js", scriptType, "no-cache")
	})
	mux.HandleFunc("GET /chunks/{file}", func(w http.ResponseWriter, r *http.Request) {
		file := r.PathValue("file")
		if !isValidChunkFile(file) || strings.Contains(file, "..") {
			http.NotFound(w, r)
			return
		}
		serveShellAsset(w, r, shell, "chunks/"+file, scriptType, "public, max-age=31536000, immutable")
	})
	mux.HandleFunc("GET /vendor/glyphs/{fontstack}/{range}", func(w http.ResponseWriter, r *http.Request) {
		serveVendorGlyph(w, r, shell)
	})
	mux.HandleFunc("GET /packs/{id}/{file}", func(w http.ResponseWriter, r *http.Request) {
		serveSlicedPackAsset(w, r, resolveStateDir(root, opts.StateDir))
	})
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		serveShellAsset(w, r, shell, "index.html", pageType, "no-cache")
	})
	mux.HandleFunc("GET /docs", func(w http.ResponseWriter, r *http.Request) {
		serveShellAsset(w, r, shell, "api-docs.html", pageType, "no-cache")
	})
	router := chi.NewRouter()
	router.Use(middleware.GetHead)
	registerAPIWithOptions(router, root, services, opts, srvOpts...)
	router.NotFound(mux.ServeHTTP)
	return gzipResponses(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Security-Policy", "default-src 'self'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'")
		router.ServeHTTP(w, r)
	}))
}

// archiveOpenError answers 404 only for an archive that is not there. A client
// may drop what it is told is gone, so a failing disk must not look like that.
func archiveOpenError(w http.ResponseWriter, r *http.Request, err error) {
	if errors.Is(err, fs.ErrNotExist) {
		http.NotFound(w, r)
		return
	}
	http.Error(w, "Archive unavailable", http.StatusServiceUnavailable)
}

func serveVendorGlyph(w http.ResponseWriter, r *http.Request, shell *shellAssets) {
	rawStack := strings.TrimSpace(r.PathValue("fontstack"))
	if unescaped, err := url.PathUnescape(rawStack); err == nil {
		rawStack = strings.TrimSpace(unescaped)
	}
	rawRange := strings.TrimSpace(r.PathValue("range"))
	if len(rawRange) >= 4 && strings.EqualFold(rawRange[len(rawRange)-4:], ".pbf") {
		rawRange = rawRange[:len(rawRange)-4] + ".pbf"
	} else {
		rawRange += ".pbf"
	}
	if !isValidGlyphStack(rawStack) || strings.Contains(rawStack, "..") || !isValidGlyphRange(rawRange) {
		http.NotFound(w, r)
		return
	}

	candidates := []string{rawStack}
	if strings.Contains(rawStack, ",") {
		for _, part := range strings.Split(rawStack, ",") {
			trimmed := strings.TrimSpace(part)
			if trimmed != "" && isValidGlyphStack(trimmed) && !strings.Contains(trimmed, "..") {
				candidates = append(candidates, trimmed)
			}
		}
	}

	for _, stack := range candidates {
		assetPath := "vendor/glyphs/" + stack + "/" + rawRange
		data, ok := shell.loadGlyph(assetPath)
		if !ok {
			continue
		}
		w.Header().Set("Content-Type", "application/x-protobuf")
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		http.ServeContent(w, r, rawRange, time.Time{}, bytes.NewReader(data))
		return
	}

	rangeLabel := strings.TrimSuffix(rawRange, ".pbf")
	for _, stack := range candidates {
		if !shell.hasGlyphFontStack(stack) {
			continue
		}
		emptyPBF := encodeEmptyGlyphsPBF(stack, rangeLabel)
		w.Header().Set("Content-Type", "application/x-protobuf")
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		http.ServeContent(w, r, rawRange, time.Time{}, bytes.NewReader(emptyPBF))
		return
	}
	http.NotFound(w, r)
}

func appendProtoBytesField(dst []byte, fieldNum uint64, payload []byte) []byte {
	dst = binary.AppendUvarint(dst, (fieldNum<<3)|2)
	dst = binary.AppendUvarint(dst, uint64(len(payload)))
	return append(dst, payload...)
}

func encodeEmptyGlyphsPBF(stackName, rangeLabel string) []byte {
	var fontstack []byte
	fontstack = appendProtoBytesField(fontstack, 1, []byte(stackName))
	fontstack = appendProtoBytesField(fontstack, 2, []byte(rangeLabel))
	var root []byte
	return appendProtoBytesField(root, 1, fontstack)
}
