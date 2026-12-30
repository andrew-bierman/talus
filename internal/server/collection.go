package server

import (
	"bytes"
	"cmp"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/sys/unix"
)

const (
	collectionManifestName = "collection.json"
	maxCollectionManifest  = 256 << 10
	stagingDirName         = "staging"
	versionsDirName        = "versions"
	activeLinkName         = "active"
	previousLinkName       = "previous"
	defaultStateDirName    = "state"
	maxJobRecords          = 500
)

var (
	collectionIDPattern  = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}$`)
	collectionVerPattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$`)
	validArtifactRoles   = map[string]bool{
		"basemap":         true,
		"terrain":         true,
		"elevation-dem":   true,
		"contours":        true,
		"imagery":         true,
		"land-management": true,
		"mvum":            true,
		"overlay":         true,
		"manifest":        true,
		"pack":            true,
		"search":          true,
		"routing":         true,
		"reference":       true,
	}
	validServiceNames = map[string]bool{
		"KIWIX":   true,
		"MARTIN":  true,
		"ROUTING": true,
		"SEARCH":  true,
		"ATLAS":   true,
	}
)

type CollectionArtifact struct {
	ID       string `json:"id"`
	Role     string `json:"role"`
	Path     string `json:"path"`
	Bytes    int64  `json:"bytes"`
	SHA256   string `json:"sha256"`
	Optional bool   `json:"optional,omitempty"`
}

type CollectionDependency struct {
	Name         string `json:"name"`
	Kind         string `json:"kind" enum:"artifact,service"`
	Role         string `json:"role,omitempty"`
	ArtifactPath string `json:"artifactPath,omitempty"`
	SHA256       string `json:"sha256,omitempty"`
	Service      string `json:"service,omitempty"`
	Description  string `json:"description,omitempty"`
}

type CollectionManifest struct {
	SchemaVersion int                    `json:"schemaVersion"`
	ID            string                 `json:"id"`
	Version       string                 `json:"version"`
	Title         string                 `json:"title"`
	Description   string                 `json:"description,omitempty"`
	Bounds        [4]float64             `json:"bounds"`
	Vintage       string                 `json:"vintage"`
	Vintages      map[string]string      `json:"vintages,omitempty"`
	Source        string                 `json:"source"`
	License       string                 `json:"license"`
	Attribution   string                 `json:"attribution"`
	TotalBytes    int64                  `json:"totalBytes"`
	Artifacts     []CollectionArtifact   `json:"artifacts"`
	Dependencies  []CollectionDependency `json:"dependencies,omitempty"`
}

type MissingDependency struct {
	Name   string `json:"name"`
	Kind   string `json:"kind"`
	Role   string `json:"role,omitempty"`
	Reason string `json:"reason"`
	Impact string `json:"impact"`
}

type CollectionSummary struct {
	Key                 string              `json:"key"`
	ID                  string              `json:"id"`
	Version             string              `json:"version"`
	Title               string              `json:"title"`
	State               string              `json:"state"`
	Vintage             string              `json:"vintage"`
	Bounds              [4]float64          `json:"bounds"`
	TotalBytes          int64               `json:"totalBytes"`
	InstalledBytes      int64               `json:"installedBytes"`
	ArtifactCount       int                 `json:"artifactCount"`
	UsableLayers        []string            `json:"usableLayers"`
	MissingDependencies []MissingDependency `json:"missingDependencies"`
}

type CollectionInspection struct {
	Key                 string              `json:"key"`
	State               string              `json:"state"`
	Verified            bool                `json:"verified"`
	SignatureVerified   bool                `json:"signatureVerified,omitempty"`
	SignerKeyID         string              `json:"signerKeyId,omitempty"`
	InstalledBytes      int64               `json:"installedBytes"`
	UsableLayers        []string            `json:"usableLayers"`
	MissingDependencies []MissingDependency `json:"missingDependencies"`
	Manifest            CollectionManifest  `json:"manifest"`
}

type JobRecord struct {
	ID               string      `json:"id"`
	Kind             string      `json:"kind,omitempty"`
	Action           string      `json:"action"`
	RegionID         string      `json:"regionId,omitempty"`
	Title            string      `json:"title,omitempty"`
	BBox             *[4]float64 `json:"bbox,omitempty"`
	Custom           bool        `json:"custom,omitempty"`
	SkipAerial       bool        `json:"skipAerial,omitempty"`
	BuildRouting     bool        `json:"buildRouting,omitempty"`
	Target           string      `json:"target"`
	Trigger          string      `json:"trigger"`
	Status           string      `json:"status"`
	Stage            string      `json:"stage"`
	Progress         int         `json:"progress"`
	Cancelable       bool        `json:"cancelable"`
	StartedAt        string      `json:"startedAt"`
	FinishedAt       string      `json:"finishedAt,omitempty"`
	DurationMs       int64       `json:"durationMs"`
	BytesProcessed   int64       `json:"bytesProcessed,omitempty"`
	Detail           string      `json:"detail,omitempty"`
	Error            string      `json:"error,omitempty"`
	ImportedArchives []string    `json:"importedArchives,omitempty"`
	PackID           string      `json:"packId,omitempty"`
}

func collectionKey(id, version string) string {
	return id + "@" + version
}

func defaultLibraryRoot() string {
	if v := strings.TrimSpace(os.Getenv("TALUS_DATA")); v != "" {
		return v
	}
	return "./library"
}

func resolveStateDir(root, explicit string) string {
	if v := strings.TrimSpace(explicit); v != "" {
		return filepath.Clean(v)
	}
	if v := strings.TrimSpace(os.Getenv("TALUS_STATE_DIR")); v != "" {
		return filepath.Clean(v)
	}
	if v := strings.TrimSpace(os.Getenv("TALUS_STATE")); v != "" {
		return filepath.Clean(v)
	}
	if strings.TrimSpace(root) == "" {
		return ""
	}
	return filepath.Join(filepath.Clean(root), defaultStateDirName)
}

// resolveActiveLibrary returns the active collection directory if `active` is
// present on root, or root itself when operating as a flat archive directory.
func resolveActiveLibrary(root string) (string, error) {
	cleanRoot := filepath.Clean(root)
	linkPath := filepath.Join(cleanRoot, activeLinkName)
	info, err := os.Lstat(linkPath)
	if os.IsNotExist(err) {
		return cleanRoot, nil
	}
	if err != nil {
		return "", err
	}
	if info.Mode()&os.ModeSymlink != 0 {
		target, err := os.Readlink(linkPath)
		if err != nil {
			return "", err
		}
		if filepath.IsAbs(target) {
			return "", errors.New("active collection symlink must be relative to library root")
		}
		resolved := filepath.Clean(filepath.Join(cleanRoot, target))
		rel, err := filepath.Rel(cleanRoot, resolved)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
			return "", errors.New("active collection symlink escapes library root")
		}
		stat, err := os.Stat(resolved)
		if err != nil || !stat.IsDir() {
			return "", errors.New("active collection target is unavailable")
		}
		return resolved, nil
	}
	if info.IsDir() {
		return linkPath, nil
	}
	return "", errors.New("active collection pointer must be a symlink or directory")
}

// lockLibrary serializes changes to which collection is live, across the server
// and CLI commands. The kernel drops the lock when its holder dies.
func lockLibrary(root string) (unlock func(), err error) {
	dir, err := os.OpenFile(root, os.O_RDONLY|unix.O_DIRECTORY, 0)
	if err != nil {
		return nil, err
	}
	// NFS refuses to lock a directory, and some mounts have no locks at all. The
	// library must stay usable there, so go on without one.
	if err := unix.Flock(int(dir.Fd()), unix.LOCK_EX); err != nil &&
		!errors.Is(err, unix.EBADF) && !errors.Is(err, unix.ENOTSUP) && !errors.Is(err, unix.ENOLCK) {
		dir.Close()
		return nil, fmt.Errorf("lock library: %w", err)
	}
	return func() { dir.Close() }, nil
}

func configuredServicesFromEnv() map[string]string {
	services := map[string]string{}
	for name := range validServiceNames {
		if value := strings.TrimSpace(os.Getenv("TALUS_" + name + "_URL")); value != "" && webURL(value) {
			services[name] = value
		}
	}
	return services
}

func isValidCollectionSubcommand(sub string) bool {
	switch sub {
	case "list", "inspect", "sign", "build", "stage", "sync", "activate", "rollback":
		return true
	default:
		return false
	}
}

func runCollection(ctx context.Context, inheritedRoot string, args []string) error {
	defaultRoot := inheritedRoot
	if defaultRoot == "" || defaultRoot == "./library" {
		defaultRoot = defaultLibraryRoot()
	}
	// Support optional -library/-state before the subcommand as well as after.
	preRoot := defaultRoot
	preState := ""
	for len(args) > 0 && strings.HasPrefix(args[0], "-") {
		name, value, inline := strings.Cut(strings.TrimPrefix(args[0][1:], "-"), "=")
		target := map[string]*string{"library": &preRoot, "state": &preState}[name]
		if target == nil || (!inline && len(args) < 2) {
			break
		}
		rest := args[1:]
		if !inline {
			value, rest = args[1], args[2:]
		}
		*target, args = value, rest
	}
	if handled, err := handleGroupHelp("collection", collectionUsageText(), args, isValidCollectionSubcommand, func(sub string) error {
		return runCollection(ctx, preRoot, []string{sub, "-h"})
	}); handled {
		return err
	}

	sub := args[0]
	flags := flag.NewFlagSet("collection "+sub, flag.ContinueOnError)
	root := flags.String("library", preRoot, "library directory")
	state := flags.String("state", preState, "operator state directory")

	switch sub {
	case "list":
		if err := parseCommandFlags(flags, args[1:]); err != nil {
			return err
		}
		if flags.NArg() != 0 {
			return usageError("collection list takes no positional arguments\nRun 'talus collection list -h' for usage.")
		}
		items, err := listCollections(*root, configuredServicesFromEnv())
		if err != nil {
			return err
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(items)

	case "inspect":
		pubkey := checkFlag(flags, "pubkey", "optional trusted Ed25519 public key `file` (.pub)")
		if err := parseCommandFlags(flags, args[1:]); err != nil {
			return err
		}
		if flags.NArg() > 1 {
			return usageError("supply at most one collection ID, key, or directory\nRun 'talus collection inspect -h' for usage.")
		}
		target := "active"
		if flags.NArg() == 1 {
			target = flags.Arg(0)
		}
		report, err := inspectCollectionWithKey(*root, target, *pubkey, configuredServicesFromEnv())
		if err != nil {
			return err
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(report)

	case "sign":
		key := flags.String("key", "", "Ed25519 private key (.key)")
		if err := parseCommandFlags(flags, args[1:]); err != nil {
			return err
		}
		if flags.NArg() != 1 || strings.TrimSpace(*key) == "" {
			return usageError("supply -key and one collection directory\nRun 'talus collection sign -h' for usage.")
		}
		sig, err := signCollectionDirectory(flags.Arg(0), *key)
		if err != nil {
			return err
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(sig)

	case "build":
		fromLib := flags.String("from-library", "", "source flat library directory")
		packDir := flags.String("pack", "", "optional verified trip pack directory")
		id := flags.String("id", "", "collection identifier")
		version := flags.String("version", "", "collection version")
		title := flags.String("title", "", "display title")
		description := flags.String("description", "", "optional summary")
		vintage := flags.String("vintage", "", "vintage identifier (e.g. 2026-11-29)")
		source := flags.String("source", "", "HTTP(S) provenance URL")
		license := flags.String("license", "", "license summary")
		attribution := flags.String("attribution", "", "attribution summary")
		requireServices := flags.String("services", "", "comma-separated service dependencies (e.g. ROUTING,KIWIX)")
		out := flags.String("out", "", "output collection directory")
		if err := parseCommandFlags(flags, args[1:]); err != nil {
			return err
		}
		if flags.NArg() != 0 || *fromLib == "" || *out == "" {
			return usageError("supply -from-library, -id, -version, -title, -vintage, -source, -license, -attribution, and -out\nRun 'talus collection build -h' for usage.")
		}
		var deps []CollectionDependency
		for _, raw := range strings.Split(*requireServices, ",") {
			svc := strings.ToUpper(strings.TrimSpace(raw))
			if svc == "" {
				continue
			}
			deps = append(deps, CollectionDependency{
				Name:        strings.ToLower(svc),
				Kind:        "service",
				Role:        strings.ToLower(svc),
				Service:     svc,
				Description: svc + " service endpoint",
			})
		}
		manifest, err := buildCollectionFromLibrary(buildCollectionInput{
			FromLibrary:  *fromLib,
			PackDir:      *packDir,
			OutDir:       *out,
			ID:           *id,
			Version:      *version,
			Title:        *title,
			Description:  *description,
			Vintage:      *vintage,
			Source:       *source,
			License:      *license,
			Attribution:  *attribution,
			Dependencies: deps,
		})
		if err != nil {
			return err
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(manifest)

	case "stage":
		src := flags.String("src", "", "source collection directory")
		pubkey := checkFlag(flags, "pubkey", "optional trusted Ed25519 public key `file` (.pub)")
		volumeMarker := flags.String("volume-marker", os.Getenv("TALUS_VOLUME_MARKER"), "optional required volume marker file (absolute or relative to library root)")
		activate := flags.Bool("activate", false, "immediately activate after staging passes verification")
		if err := parseCommandFlags(flags, args[1:]); err != nil {
			return err
		}
		sourceDir := *src
		if sourceDir == "" && flags.NArg() == 1 {
			sourceDir = flags.Arg(0)
		} else if flags.NArg() > 0 {
			return usageError("supply one source collection directory\nRun 'talus collection stage -h' for usage.")
		}
		if sourceDir == "" {
			return usageError("supply one source collection directory\nRun 'talus collection stage -h' for usage.")
		}
		stateDir := resolveStateDir(*root, *state)
		summary, err := stageCollectionWithOptions(*root, stateDir, sourceDir, collectionTransferOptions{
			PubKeyPath:   *pubkey,
			VolumeMarker: *volumeMarker,
			Trigger:      "cli",
		})
		if err != nil {
			return err
		}
		if *activate {
			summary, err = activateCollection(*root, stateDir, summary.Key, "cli")
			if err != nil {
				return err
			}
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(summary)

	case "sync":
		method := flags.String("method", "auto", "transfer method: auto, rsync, or copy")
		pubkey := checkFlag(flags, "pubkey", "optional trusted Ed25519 public key `file` (.pub)")
		volumeMarker := flags.String("volume-marker", os.Getenv("TALUS_VOLUME_MARKER"), "optional required volume marker file (absolute or relative to library root)")
		activate := flags.Bool("activate", false, "immediately activate after sync passes verification")
		if err := parseCommandFlags(flags, args[1:]); err != nil {
			return err
		}
		if flags.NArg() != 1 {
			return usageError("supply one source collection directory\nRun 'talus collection sync -h' for usage.")
		}
		stateDir := resolveStateDir(*root, *state)
		summary, err := syncCollectionWithOptions(ctx, *root, stateDir, flags.Arg(0), collectionTransferOptions{
			Method:       *method,
			PubKeyPath:   *pubkey,
			VolumeMarker: *volumeMarker,
			Trigger:      "cli",
		})
		if err != nil {
			return err
		}
		if *activate {
			summary, err = activateCollection(*root, stateDir, summary.Key, "cli")
			if err != nil {
				return err
			}
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(summary)

	case "activate":
		if err := parseCommandFlags(flags, args[1:]); err != nil {
			return err
		}
		if flags.NArg() != 1 {
			return usageError("supply collection ID or ID@version to activate\nRun 'talus collection activate -h' for usage.")
		}
		stateDir := resolveStateDir(*root, *state)
		summary, err := activateCollection(*root, stateDir, flags.Arg(0), "cli")
		if err != nil {
			return err
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(summary)

	case "rollback":
		if err := parseCommandFlags(flags, args[1:]); err != nil {
			return err
		}
		if flags.NArg() != 0 {
			return usageError("rollback takes no positional arguments\nRun 'talus collection rollback -h' for usage.")
		}
		stateDir := resolveStateDir(*root, *state)
		summary, err := rollbackCollection(*root, stateDir, "cli")
		if err != nil {
			return err
		}
		enc := json.NewEncoder(os.Stdout)
		enc.SetIndent("", "  ")
		return enc.Encode(summary)

	default:
		return cliUsageError{msg: fmt.Sprintf("unknown collection command %q\nRun 'talus collection --help' for usage.", sub)}
	}
}

func cleanRelPath(raw string) (string, error) {
	if raw == "" || strings.Contains(raw, "\\") || strings.HasPrefix(raw, "/") {
		return "", fmt.Errorf("invalid artifact path %q", raw)
	}
	cleaned := filepath.Clean(raw)
	if cleaned == "." || cleaned == ".." || strings.HasPrefix(cleaned, ".."+string(filepath.Separator)) || cleaned != raw {
		return "", fmt.Errorf("invalid artifact path %q", raw)
	}
	if cleaned == collectionManifestName {
		return "", errors.New("collection.json must not be listed as an artifact")
	}
	return cleaned, nil
}

func decodeCollectionManifest(r io.Reader) (CollectionManifest, error) {
	var m CollectionManifest
	data, err := io.ReadAll(io.LimitReader(r, maxCollectionManifest+1))
	if err != nil {
		return m, err
	}
	if len(data) > maxCollectionManifest {
		return m, errors.New("collection manifest exceeds 256 KiB")
	}
	if err := json.Unmarshal(data, &m); err != nil {
		return m, fmt.Errorf("parse collection manifest: %w", err)
	}
	if err := validateCollectionManifest(m); err != nil {
		return m, err
	}
	return m, nil
}

func validateCollectionManifest(m CollectionManifest) error {
	if m.SchemaVersion != 1 {
		return errors.New("collection schemaVersion must be 1")
	}
	if !collectionIDPattern.MatchString(m.ID) {
		return fmt.Errorf("invalid collection id %q", m.ID)
	}
	if !collectionVerPattern.MatchString(m.Version) {
		return fmt.Errorf("invalid collection version %q", m.Version)
	}
	if strings.TrimSpace(m.Title) == "" || strings.TrimSpace(m.Vintage) == "" ||
		!webURL(m.Source) || strings.TrimSpace(m.License) == "" || strings.TrimSpace(m.Attribution) == "" {
		return errors.New("collection title, vintage, HTTP(S) source, license, and attribution are required")
	}
	if m.Bounds[0] < -180 || m.Bounds[2] > 180 || m.Bounds[1] < -90 || m.Bounds[3] > 90 ||
		m.Bounds[0] >= m.Bounds[2] || m.Bounds[1] >= m.Bounds[3] {
		return errors.New("invalid collection WGS84 bounds")
	}
	if len(m.Artifacts) == 0 {
		return errors.New("collection must declare at least one artifact")
	}
	seenPaths := make(map[string]bool, len(m.Artifacts))
	var sumBytes int64
	requiredCount := 0
	for _, a := range m.Artifacts {
		if strings.TrimSpace(a.ID) == "" {
			return errors.New("artifact id is required")
		}
		if !validArtifactRoles[a.Role] {
			return fmt.Errorf("unsupported artifact role %q", a.Role)
		}
		clean, err := cleanRelPath(a.Path)
		if err != nil {
			return err
		}
		if seenPaths[clean] {
			return fmt.Errorf("duplicate artifact path %q", clean)
		}
		seenPaths[clean] = true
		if a.Bytes <= 0 || !isSHA256Hex(a.SHA256) {
			return fmt.Errorf("invalid size or SHA-256 on artifact %q", a.Path)
		}
		sumBytes += a.Bytes
		if !a.Optional {
			requiredCount++
		}
	}
	if requiredCount == 0 {
		return errors.New("collection must include at least one required artifact")
	}
	if m.TotalBytes != sumBytes {
		return fmt.Errorf("collection totalBytes (%d) does not match artifact sum (%d)", m.TotalBytes, sumBytes)
	}
	for _, dep := range m.Dependencies {
		if strings.TrimSpace(dep.Name) == "" {
			return errors.New("dependency name is required")
		}
		switch dep.Kind {
		case "artifact":
			if _, err := cleanRelPath(dep.ArtifactPath); err != nil {
				return fmt.Errorf("dependency %q: %w", dep.Name, err)
			}
			if dep.SHA256 != "" && !isSHA256Hex(dep.SHA256) {
				return fmt.Errorf("dependency %q has invalid SHA-256", dep.Name)
			}
		case "service":
			if !validServiceNames[dep.Service] {
				return fmt.Errorf("dependency %q references unknown service %q", dep.Name, dep.Service)
			}
		default:
			return fmt.Errorf("dependency %q has unsupported kind %q", dep.Name, dep.Kind)
		}
	}
	return nil
}

func readCollectionManifest(dir string) (CollectionManifest, error) {
	file, err := os.Open(filepath.Join(dir, collectionManifestName))
	if err != nil {
		return CollectionManifest{}, err
	}
	defer file.Close()
	return decodeCollectionManifest(file)
}

const largeCopyBufSize = 256 << 10

var largeCopyBufPool = sync.Pool{
	New: func() any {
		buf := make([]byte, largeCopyBufSize)
		return &buf
	},
}

func copyBuffered(dst io.Writer, src io.Reader) (int64, error) {
	bufPtr := largeCopyBufPool.Get().(*[]byte)
	defer largeCopyBufPool.Put(bufPtr)
	return io.CopyBuffer(dst, src, *bufPtr)
}

func hashRegularFile(path string) (int64, string, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return 0, "", err
	}
	if !info.Mode().IsRegular() {
		return 0, "", fmt.Errorf("%s is not a regular file", path)
	}
	file, err := os.Open(path)
	if err != nil {
		return 0, "", err
	}
	defer file.Close()
	h := sha256.New()
	n, err := copyBuffered(h, file)
	if err != nil {
		return 0, "", err
	}
	return n, hex.EncodeToString(h.Sum(nil)), nil
}

type fileHasher func(path string) (int64, string, error)

type fileDigest struct {
	size int64
	sum  string
}

var knownDigests fileCache[fileDigest]

// rememberedHash hashes a file once and reuses the result until the file
// changes. Status pages use it; anything that installs or explicitly verifies
// data must read the bytes again with hashRegularFile.
func rememberedHash(path string) (int64, string, error) {
	known, err := knownDigests.get(path, func() (fileDigest, error) {
		size, sum, err := hashRegularFile(path)
		return fileDigest{size, sum}, err
	})
	return known.size, known.sum, err
}

// verifyCollectionDir validates collection.json, verifies every required (and
// any present optional) artifact's exact size and SHA-256, and verifies all
// archive directories exposed inside the collection.
func verifyCollectionDir(dir string) (CollectionManifest, int64, error) {
	return verifyCollectionDirWith(dir, hashRegularFile)
}

// parallelIndex runs fn(0..count-1) across a bounded worker pool and returns
// the first error in slice order so diagnostics stay deterministic.
func parallelIndex(count int, fn func(int) error) error {
	if count <= 1 {
		for i := 0; i < count; i++ {
			if err := fn(i); err != nil {
				return err
			}
		}
		return nil
	}
	workers := min(count, max(1, min(4, runtime.GOMAXPROCS(0))))
	errs := make([]error, count)
	var next atomic.Int64
	var wg sync.WaitGroup
	wg.Add(workers)
	for range workers {
		go func() {
			defer wg.Done()
			for {
				idx := int(next.Add(1) - 1)
				if idx >= count {
					return
				}
				errs[idx] = fn(idx)
			}
		}()
	}
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			return err
		}
	}
	return nil
}

func verifyCollectionDirWith(dir string, hashFile fileHasher) (CollectionManifest, int64, error) {
	return verifyCollectionDirWithPreverified(dir, hashFile, nil)
}

func verifyCollectionDirWithPreverified(dir string, hashFile fileHasher, preverified map[string]fileDigest) (CollectionManifest, int64, error) {
	manifest, err := readCollectionManifest(dir)
	if err != nil {
		return CollectionManifest{}, 0, err
	}
	artifactSizes := make([]int64, len(manifest.Artifacts))
	verifiedDigests := make([]fileDigest, len(manifest.Artifacts))
	verifiedPresent := make([]bool, len(manifest.Artifacts))
	if err := parallelIndex(len(manifest.Artifacts), func(i int) error {
		art := manifest.Artifacts[i]
		full := filepath.Join(dir, art.Path)
		info, statErr := os.Lstat(full)
		if os.IsNotExist(statErr) {
			if art.Optional {
				return nil
			}
			return fmt.Errorf("required artifact missing: %s", art.Path)
		}
		if statErr != nil {
			return statErr
		}
		if !info.Mode().IsRegular() {
			return fmt.Errorf("artifact %s must be a regular file", art.Path)
		}
		var size int64
		var sum string
		if known, ok := preverified[art.Path]; ok && known.size == info.Size() {
			size, sum = known.size, known.sum
		} else {
			var hashErr error
			size, sum, hashErr = hashFile(full)
			if hashErr != nil {
				return hashErr
			}
		}
		if size != art.Bytes || sum != art.SHA256 {
			return fmt.Errorf("checksum or size mismatch for %s", art.Path)
		}
		artifactSizes[i] = size
		verifiedDigests[i] = fileDigest{size: size, sum: sum}
		verifiedPresent[i] = true
		return nil
	}); err != nil {
		return manifest, 0, err
	}
	var installedBytes int64
	verifiedByPath := make(map[string]fileDigest, len(manifest.Artifacts))
	for i, size := range artifactSizes {
		installedBytes += size
		if verifiedPresent[i] {
			verifiedByPath[manifest.Artifacts[i].Path] = verifiedDigests[i]
		}
	}

	// Verify all standard <sha256>/ archive entries inside the collection so
	// scan() and /archives/{id} never encounter an invalid archive manifest.
	entries, err := os.ReadDir(dir)
	if err != nil {
		return manifest, 0, err
	}
	var archiveIDs []string
	for _, entryDir := range entries {
		if entryDir.IsDir() && isSHA256Hex(entryDir.Name()) {
			archiveIDs = append(archiveIDs, entryDir.Name())
		}
	}
	if err := parallelIndex(len(archiveIDs), func(i int) error {
		id := archiveIDs[i]
		item, err := readFlatEntry(dir, id)
		if err != nil {
			return fmt.Errorf("archive %s: %w", id, err)
		}
		relPath := item.ID + "/" + item.filename()
		if known, ok := verifiedByPath[relPath]; ok {
			if err := verifyFlatArchivePrehashed(dir, item, known); err != nil {
				return fmt.Errorf("archive %s: %w", id, err)
			}
			return nil
		}
		if err := verifyFlatArchiveWith(dir, item, hashFile); err != nil {
			return fmt.Errorf("archive %s: %w", id, err)
		}
		return nil
	}); err != nil {
		return manifest, 0, err
	}
	return manifest, installedBytes, nil
}

func readFlatEntry(dir, id string) (entry, error) {
	var item entry
	if !isSHA256Hex(id) {
		return item, errors.New("invalid archive ID")
	}
	data, err := os.ReadFile(filepath.Join(dir, id, "manifest.json"))
	if err != nil {
		return item, err
	}
	if err := json.Unmarshal(data, &item); err != nil {
		return item, err
	}
	if item.ID != id || item.SHA256 != id || (item.Format != "" && item.Format != "geojson") || item.Bytes <= 0 || !webURL(item.Source) ||
		strings.TrimSpace(item.Title) == "" || strings.TrimSpace(item.Attribution) == "" || strings.TrimSpace(item.License) == "" {
		return item, errors.New("invalid archive manifest")
	}
	return item, nil
}

func verifyFlatArchive(dir string, item entry) error {
	return verifyFlatArchiveWith(dir, item, hashRegularFile)
}

func verifyFlatArchiveWith(dir string, item entry, hashFile fileHasher) error {
	path := filepath.Join(dir, item.ID, item.filename())
	size, sum, err := hashFile(path)
	if err != nil {
		return err
	}
	return verifyFlatArchivePrehashed(dir, item, fileDigest{size: size, sum: sum})
}

func verifyFlatArchivePrehashed(dir string, item entry, digest fileDigest) error {
	if digest.sum != item.SHA256 || digest.size != item.Bytes {
		return errors.New("size or SHA-256 mismatch")
	}
	path := filepath.Join(dir, item.ID, item.filename())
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

func evaluateCollectionStatus(dir, state string, manifest CollectionManifest, installedBytes int64, verified bool, services map[string]string) CollectionInspection {
	missing := []MissingDependency{}
	seenMissing := map[string]bool{}
	addMissing := func(dep MissingDependency) {
		key := dep.Kind + ":" + dep.Name + ":" + dep.Reason
		if seenMissing[key] {
			return
		}
		seenMissing[key] = true
		missing = append(missing, dep)
	}

	for _, art := range manifest.Artifacts {
		full := filepath.Join(dir, art.Path)
		if _, err := os.Stat(full); os.IsNotExist(err) {
			role := art.Role
			addMissing(MissingDependency{
				Name:   art.ID,
				Kind:   "artifact",
				Role:   role,
				Reason: fmt.Sprintf("artifact %s is absent", art.Path),
				Impact: fmt.Sprintf("%s capability is unavailable; installed map layers remain usable", role),
			})
		}
	}

	for _, dep := range manifest.Dependencies {
		switch dep.Kind {
		case "artifact":
			full := filepath.Join(dir, dep.ArtifactPath)
			info, err := os.Lstat(full)
			if os.IsNotExist(err) {
				role := dep.Role
				if role == "" {
					role = dep.Name
				}
				addMissing(MissingDependency{
					Name:   dep.Name,
					Kind:   "artifact",
					Role:   dep.Role,
					Reason: fmt.Sprintf("declared artifact %s is absent", dep.ArtifactPath),
					Impact: fmt.Sprintf("%s capability is unavailable; installed map layers remain usable", role),
				})
				continue
			}
			if err != nil || !info.Mode().IsRegular() {
				addMissing(MissingDependency{
					Name:   dep.Name,
					Kind:   "artifact",
					Role:   dep.Role,
					Reason: fmt.Sprintf("declared artifact %s is unreadable", dep.ArtifactPath),
					Impact: "capability degraded; installed map layers remain usable",
				})
				continue
			}
			if dep.SHA256 != "" {
				_, sum, hashErr := rememberedHash(full)
				if hashErr != nil || sum != dep.SHA256 {
					addMissing(MissingDependency{
						Name:   dep.Name,
						Kind:   "artifact",
						Role:   dep.Role,
						Reason: fmt.Sprintf("declared artifact %s failed SHA-256 verification", dep.ArtifactPath),
						Impact: "corrupt optional artifact ignored; installed map layers remain usable",
					})
				}
			}
		case "service":
			if services == nil || strings.TrimSpace(services[dep.Service]) == "" {
				role := dep.Role
				if role == "" {
					role = strings.ToLower(dep.Service)
				}
				addMissing(MissingDependency{
					Name:   dep.Name,
					Kind:   "service",
					Role:   role,
					Reason: fmt.Sprintf("service %s is not configured", dep.Service),
					Impact: fmt.Sprintf("%s engine is unavailable; installed map layers remain usable", role),
				})
			}
		}
	}

	usable := []string{}
	if dirs, err := os.ReadDir(dir); err == nil {
		for _, d := range dirs {
			if !d.IsDir() || !isSHA256Hex(d.Name()) {
				continue
			}
			if item, err := readFlatEntry(dir, d.Name()); err == nil {
				if info, statErr := os.Stat(filepath.Join(dir, item.ID, item.filename())); statErr == nil && info.Mode().IsRegular() && info.Size() == item.Bytes {
					usable = append(usable, item.Title)
				}
			}
		}
	}
	sort.Strings(usable)

	return CollectionInspection{
		Key:                 collectionKey(manifest.ID, manifest.Version),
		State:               state,
		Verified:            verified,
		InstalledBytes:      installedBytes,
		UsableLayers:        usable,
		MissingDependencies: missing,
		Manifest:            manifest,
	}
}

func (ins CollectionInspection) summary() CollectionSummary {
	return CollectionSummary{
		Key:                 ins.Key,
		ID:                  ins.Manifest.ID,
		Version:             ins.Manifest.Version,
		Title:               ins.Manifest.Title,
		State:               ins.State,
		Vintage:             ins.Manifest.Vintage,
		Bounds:              ins.Manifest.Bounds,
		TotalBytes:          ins.Manifest.TotalBytes,
		InstalledBytes:      ins.InstalledBytes,
		ArtifactCount:       len(ins.Manifest.Artifacts),
		UsableLayers:        ins.UsableLayers,
		MissingDependencies: ins.MissingDependencies,
	}
}

type buildCollectionInput struct {
	FromLibrary  string
	PackDir      string
	OutDir       string
	ID           string
	Version      string
	Title        string
	Description  string
	Vintage      string
	Source       string
	License      string
	Attribution  string
	Vintages     map[string]string
	Dependencies []CollectionDependency
}

func buildCollectionFromLibrary(in buildCollectionInput) (CollectionManifest, error) {
	outDir := filepath.Clean(in.OutDir)
	if _, err := os.Lstat(outDir); !os.IsNotExist(err) {
		if err != nil {
			return CollectionManifest{}, err
		}
		return CollectionManifest{}, errors.New("collection output directory already exists")
	}
	inv, err := scan(in.FromLibrary)
	if err != nil {
		return CollectionManifest{}, err
	}
	if len(inv.Unavailable) > 0 {
		return CollectionManifest{}, fmt.Errorf("source library has unavailable archives: %v", inv.Unavailable)
	}
	if len(inv.Entries) == 0 {
		return CollectionManifest{}, errors.New("source library has no verified archives")
	}
	srcRoot, err := resolveActiveLibrary(in.FromLibrary)
	if err != nil {
		return CollectionManifest{}, err
	}

	parent := filepath.Dir(outDir)
	if err := os.MkdirAll(parent, 0755); err != nil {
		return CollectionManifest{}, err
	}
	_ = removeUnlockedStaging(parent, ".collection-build-")
	stage, discardStage, err := makeLockedStaging(parent, ".collection-build-")
	if err != nil {
		return CollectionManifest{}, err
	}
	defer discardStage()

	bounds := [4]float64{180, 90, -180, -90}
	vintages := map[string]string{}
	for k, v := range in.Vintages {
		vintages[k] = v
	}

	// Copy and verify every archive in a single streaming SHA-256 pass across
	// bounded workers instead of hashing each multi-GB archive twice sequentially.
	entryArtifacts := make([][2]CollectionArtifact, len(inv.Entries))
	if err := parallelIndex(len(inv.Entries), func(i int) error {
		item := inv.Entries[i]
		destEntryDir := filepath.Join(stage, item.ID)
		if err := os.MkdirAll(destEntryDir, 0755); err != nil {
			return err
		}
		role := "basemap"
		if item.Format == "geojson" {
			role = "overlay"
		}
		if validArtifactRoles[item.Role] {
			role = item.Role
		}

		archiveRel := filepath.ToSlash(filepath.Join(item.ID, item.filename()))
		archiveSrc := filepath.Join(srcRoot, item.ID, item.filename())
		archiveDst := filepath.Join(stage, archiveRel)
		size, sum, err := copyAndSyncFile(archiveSrc, archiveDst)
		if err != nil {
			return fmt.Errorf("verify %s: %w", item.ID, err)
		}
		if err := verifyFlatArchivePrehashed(stage, item, fileDigest{size: size, sum: sum}); err != nil {
			return fmt.Errorf("verify %s: %w", item.ID, err)
		}

		manifestRel := filepath.ToSlash(filepath.Join(item.ID, "manifest.json"))
		manifestSize, manifestSum, err := copyAndSyncFile(
			filepath.Join(srcRoot, item.ID, "manifest.json"),
			filepath.Join(stage, manifestRel),
		)
		if err != nil {
			return err
		}
		if err := syncDirectory(destEntryDir); err != nil {
			return err
		}

		entryArtifacts[i] = [2]CollectionArtifact{
			{
				ID:     item.ID,
				Role:   role,
				Path:   archiveRel,
				Bytes:  size,
				SHA256: sum,
			},
			{
				ID:     item.ID + "-manifest",
				Role:   "manifest",
				Path:   manifestRel,
				Bytes:  manifestSize,
				SHA256: manifestSum,
			},
		}
		return nil
	}); err != nil {
		return CollectionManifest{}, err
	}

	artifacts := make([]CollectionArtifact, 0, len(inv.Entries)*2+3)
	var totalBytes int64
	for i, item := range inv.Entries {
		bounds[0] = min(bounds[0], item.Bounds[0])
		bounds[1] = min(bounds[1], item.Bounds[1])
		bounds[2] = max(bounds[2], item.Bounds[2])
		bounds[3] = max(bounds[3], item.Bounds[3])
		vintages[item.ID] = in.Vintage
		for _, art := range entryArtifacts[i] {
			artifacts = append(artifacts, art)
			totalBytes += art.Bytes
		}
	}

	if strings.TrimSpace(in.PackDir) != "" {
		pm, rawPackManifest, err := readRawPackManifest(in.PackDir)
		if err != nil {
			return CollectionManifest{}, fmt.Errorf("verify trip pack: %w", err)
		}
		packDest := filepath.Join(stage, "pack")
		if err := os.MkdirAll(packDest, 0755); err != nil {
			return CollectionManifest{}, err
		}
		manifestDst := filepath.Join(packDest, packManifestName)
		mf, err := os.OpenFile(manifestDst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
		if err != nil {
			return CollectionManifest{}, err
		}
		if _, err := mf.Write(rawPackManifest); err != nil {
			_ = mf.Close()
			return CollectionManifest{}, err
		}
		if err := mf.Sync(); err != nil {
			_ = mf.Close()
			return CollectionManifest{}, err
		}
		if err := mf.Close(); err != nil {
			return CollectionManifest{}, err
		}
		manifestDigest := sha256.Sum256(rawPackManifest)

		packSpecs := [2]struct {
			expected packFile
			role     string
		}{
			{pm.Files[0], "pack"},
			{pm.Files[1], "search"},
		}
		packArts := make([]CollectionArtifact, len(packSpecs))
		if err := parallelIndex(len(packSpecs), func(i int) error {
			spec := packSpecs[i]
			relPath := filepath.ToSlash(filepath.Join("pack", spec.expected.Name))
			size, sum, err := copyAndSyncFile(filepath.Join(in.PackDir, spec.expected.Name), filepath.Join(stage, relPath))
			if err != nil {
				return fmt.Errorf("verify trip pack: %w", err)
			}
			if size != spec.expected.Bytes || sum != spec.expected.SHA256 {
				return fmt.Errorf("verify trip pack: checksum or file size mismatch: %s", spec.expected.Name)
			}
			packArts[i] = CollectionArtifact{
				ID:     "pack-" + spec.expected.Name,
				Role:   spec.role,
				Path:   relPath,
				Bytes:  size,
				SHA256: sum,
			}
			return nil
		}); err != nil {
			return CollectionManifest{}, err
		}
		if err := syncDirectory(packDest); err != nil {
			return CollectionManifest{}, err
		}

		manifestArt := CollectionArtifact{
			ID:     "pack-" + packManifestName,
			Role:   "manifest",
			Path:   filepath.ToSlash(filepath.Join("pack", packManifestName)),
			Bytes:  int64(len(rawPackManifest)),
			SHA256: hex.EncodeToString(manifestDigest[:]),
		}
		artifacts = append(artifacts, manifestArt)
		totalBytes += manifestArt.Bytes
		for _, art := range packArts {
			artifacts = append(artifacts, art)
			totalBytes += art.Bytes
		}
	}

	manifest := CollectionManifest{
		SchemaVersion: 1,
		ID:            in.ID,
		Version:       in.Version,
		Title:         in.Title,
		Description:   in.Description,
		Bounds:        bounds,
		Vintage:       in.Vintage,
		Vintages:      vintages,
		Source:        in.Source,
		License:       in.License,
		Attribution:   in.Attribution,
		TotalBytes:    totalBytes,
		Artifacts:     artifacts,
		Dependencies:  in.Dependencies,
	}
	if err := validateCollectionManifest(manifest); err != nil {
		return CollectionManifest{}, err
	}
	if err := writeCollectionManifestFile(stage, manifest); err != nil {
		return CollectionManifest{}, err
	}
	if err := os.Chmod(stage, 0755); err != nil {
		return CollectionManifest{}, err
	}
	if err := syncDirectory(stage); err != nil {
		return CollectionManifest{}, err
	}
	if err := os.Rename(stage, outDir); err != nil {
		return CollectionManifest{}, err
	}
	return manifest, syncDirectory(parent)
}

func copyAndSyncFile(src, dst string) (int64, string, error) {
	in, err := os.Open(src)
	if err != nil {
		return 0, "", err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
		return 0, "", err
	}
	if !info.Mode().IsRegular() {
		return 0, "", fmt.Errorf("%s must be a regular file", src)
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0755); err != nil {
		return 0, "", err
	}
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
	if err != nil {
		return 0, "", err
	}
	defer out.Close()
	h := sha256.New()
	n, err := copyBuffered(io.MultiWriter(out, h), in)
	if err != nil {
		return 0, "", err
	}
	if err := out.Sync(); err != nil {
		return 0, "", err
	}
	if err := out.Close(); err != nil {
		return 0, "", err
	}
	return n, hex.EncodeToString(h.Sum(nil)), nil
}

func writeCollectionManifestFile(dir string, manifest CollectionManifest) error {
	data, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	pending := filepath.Join(dir, ".collection.json.pending")
	f, err := os.OpenFile(pending, os.O_CREATE|os.O_TRUNC|os.O_WRONLY|unix.O_NOFOLLOW, 0644)
	if err != nil {
		return err
	}
	defer os.Remove(pending)
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Rename(pending, filepath.Join(dir, collectionManifestName)); err != nil {
		return err
	}
	return syncDirectory(dir)
}

type collectionTransferOptions struct {
	Method       string
	PubKeyPath   string
	VolumeMarker string
	Trigger      string
}

// availableDiskBytes reports the free bytes on the filesystem holding dir. Tests
// replace it, and staging requests read it while they run, so every access goes
// through diskBytesMu.
var (
	diskBytesMu        sync.Mutex
	availableDiskBytes = defaultAvailableDiskBytes
)

// setAvailableDiskBytes replaces the disk-space probe and returns the one it
// replaced, so a caller can put the original back.
func setAvailableDiskBytes(probe func(string) (uint64, error)) func(string) (uint64, error) {
	diskBytesMu.Lock()
	defer diskBytesMu.Unlock()
	previous := availableDiskBytes
	availableDiskBytes = probe
	return previous
}

func currentAvailableDiskBytes() func(string) (uint64, error) {
	diskBytesMu.Lock()
	defer diskBytesMu.Unlock()
	return availableDiskBytes
}

func defaultAvailableDiskBytes(dir string) (uint64, error) {
	var st unix.Statfs_t
	if err := unix.Statfs(dir, &st); err != nil {
		return 0, err
	}
	if st.Bsize <= 0 {
		return 0, errors.New("invalid filesystem block size")
	}
	return uint64(st.Bavail) * uint64(st.Bsize), nil
}

func resolveVolumeMarkerPath(root, marker string) string {
	marker = strings.TrimSpace(marker)
	if marker == "" {
		return ""
	}
	if filepath.IsAbs(marker) {
		return filepath.Clean(marker)
	}
	return filepath.Join(filepath.Clean(root), marker)
}

func verifyVolumeMarker(root, marker string) error {
	path := resolveVolumeMarkerPath(root, marker)
	if path == "" {
		return nil
	}
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() {
		return fmt.Errorf("storage volume marker missing (%s): refusing to use unmounted library path", path)
	}
	return nil
}

func scanLibraryWithMarker(root, marker string) (inventory, error) {
	if err := verifyVolumeMarker(root, marker); err != nil {
		return inventory{}, err
	}
	return scan(root)
}

func remainingTransferBytes(sourceDir string, manifest CollectionManifest, existingPartialDir string) int64 {
	var needed int64
	seen := make(map[string]struct{}, len(manifest.Artifacts)+len(manifest.Dependencies)+2)
	addRemaining := func(rel string, total int64) {
		if total <= 0 {
			return
		}
		rem := total
		if existingPartialDir != "" {
			if info, err := os.Lstat(filepath.Join(existingPartialDir, rel)); err == nil && info.Mode().IsRegular() && info.Size() > 0 {
				if info.Size() >= rem {
					rem = 0
				} else {
					rem -= info.Size()
				}
			}
		}
		needed += rem
	}
	for _, art := range manifest.Artifacts {
		seen[art.Path] = struct{}{}
		if art.Optional {
			if _, err := os.Lstat(filepath.Join(sourceDir, art.Path)); os.IsNotExist(err) {
				continue
			}
		}
		addRemaining(art.Path, art.Bytes)
	}
	for _, dep := range manifest.Dependencies {
		if dep.Kind != "artifact" || dep.ArtifactPath == "" {
			continue
		}
		if _, ok := seen[dep.ArtifactPath]; ok {
			continue
		}
		seen[dep.ArtifactPath] = struct{}{}
		if info, err := os.Lstat(filepath.Join(sourceDir, dep.ArtifactPath)); err == nil && info.Mode().IsRegular() {
			addRemaining(dep.ArtifactPath, info.Size())
		}
	}
	for _, name := range []string{collectionManifestName, collectionSigName} {
		if info, err := os.Lstat(filepath.Join(sourceDir, name)); err == nil && info.Mode().IsRegular() {
			addRemaining(name, info.Size())
		}
	}
	return needed
}

func checkStagingDiskSpace(stagingRoot, sourceDir string, manifest CollectionManifest, existingPartialDir string) error {
	required := remainingTransferBytes(sourceDir, manifest, existingPartialDir)
	if required <= 0 {
		return nil
	}
	avail, err := currentAvailableDiskBytes()(stagingRoot)
	if err != nil {
		return nil
	}
	if avail < uint64(required) {
		return fmt.Errorf("insufficient disk space in %s: need %d bytes, available %d bytes", stagingRoot, required, avail)
	}
	return nil
}

func stageCollection(root, stateDir, sourceDir, trigger string) (CollectionSummary, error) {
	return stageCollectionWithKey(root, stateDir, sourceDir, "", trigger)
}

func stageCollectionWithKey(root, stateDir, sourceDir, pubKeyPath, trigger string) (CollectionSummary, error) {
	return stageCollectionWithOptions(root, stateDir, sourceDir, collectionTransferOptions{
		PubKeyPath: pubKeyPath,
		Trigger:    trigger,
	})
}

func stageCollectionWithOptions(root, stateDir, sourceDir string, opts collectionTransferOptions) (CollectionSummary, error) {
	var summary CollectionSummary
	manifestHint, _ := readCollectionManifest(sourceDir)
	target := sourceDir
	if manifestHint.ID != "" && manifestHint.Version != "" {
		target = collectionKey(manifestHint.ID, manifestHint.Version)
	}

	err := runRecordedJobWithID(stateDir, "stage", target, opts.Trigger, func(jobID string) (int64, string, error) {
		if err := verifyVolumeMarker(root, opts.VolumeMarker); err != nil {
			return 0, "", err
		}
		if strings.TrimSpace(opts.PubKeyPath) != "" {
			if _, err := verifyManifestSignature(sourceDir, collectionManifestName, opts.PubKeyPath); err != nil {
				return 0, "", err
			}
		}
		manifest, err := readCollectionManifest(sourceDir)
		if err != nil {
			return 0, "", err
		}
		key := collectionKey(manifest.ID, manifest.Version)
		stagingRoot := filepath.Join(filepath.Clean(root), stagingDirName)
		if err := os.MkdirAll(stagingRoot, 0755); err != nil {
			return 0, "", err
		}
		includeSync := !isPartialDirLocked(filepath.Join(stagingRoot, key+".partial"))
		if err := reconcileStaleCLIJobs(stateDir, key, jobID, includeSync, time.Now().UTC()); err != nil {
			return 0, "", fmt.Errorf("reconcile stale jobs: %w", err)
		}
		if err := checkStagingDiskSpace(stagingRoot, sourceDir, manifest, ""); err != nil {
			return 0, "", err
		}
		workDir, discardWorkDir, err := makeLockedStaging(stagingRoot, ".stage-"+key+"-")
		if err != nil {
			return 0, "", err
		}
		defer discardWorkDir()

		copiedSizes := make([]int64, len(manifest.Artifacts))
		copiedDigests := make([]fileDigest, len(manifest.Artifacts))
		copiedPresent := make([]bool, len(manifest.Artifacts))
		if err := parallelIndex(len(manifest.Artifacts), func(i int) error {
			art := manifest.Artifacts[i]
			srcPath := filepath.Join(sourceDir, art.Path)
			_, statErr := os.Lstat(srcPath)
			if os.IsNotExist(statErr) && art.Optional {
				return nil
			}
			if statErr != nil {
				return fmt.Errorf("artifact %s: %w", art.Path, statErr)
			}
			dstPath := filepath.Join(workDir, art.Path)
			n, sum, err := copyAndSyncFile(srcPath, dstPath)
			if err != nil {
				return fmt.Errorf("copy %s: %w", art.Path, err)
			}
			if n != art.Bytes || sum != art.SHA256 {
				return fmt.Errorf("checksum or size mismatch while staging %s", art.Path)
			}
			copiedSizes[i] = n
			copiedDigests[i] = fileDigest{size: n, sum: sum}
			copiedPresent[i] = true
			return nil
		}); err != nil {
			return 0, "", err
		}
		var copiedBytes int64
		stagedDigests := make(map[string]fileDigest, len(manifest.Artifacts))
		for i, n := range copiedSizes {
			copiedBytes += n
			if copiedPresent[i] {
				stagedDigests[manifest.Artifacts[i].Path] = copiedDigests[i]
			}
		}
		// Copy any declared optional dependency artifacts that exist in sourceDir.
		for _, dep := range manifest.Dependencies {
			if dep.Kind != "artifact" || dep.ArtifactPath == "" {
				continue
			}
			dstPath := filepath.Join(workDir, dep.ArtifactPath)
			if _, err := os.Lstat(dstPath); err == nil {
				continue
			}
			srcPath := filepath.Join(sourceDir, dep.ArtifactPath)
			if _, err := os.Lstat(srcPath); os.IsNotExist(err) {
				continue
			}
			n, sum, err := copyAndSyncFile(srcPath, dstPath)
			if err != nil {
				return 0, "", fmt.Errorf("copy dependency %s: %w", dep.ArtifactPath, err)
			}
			if dep.SHA256 != "" && sum != dep.SHA256 {
				return 0, "", fmt.Errorf("dependency %s failed checksum", dep.ArtifactPath)
			}
			copiedBytes += n
		}

		// Preserve exact collection.json bytes (and detached signature if present) so Ed25519 signatures remain valid.
		if _, _, err := copyAndSyncFile(filepath.Join(sourceDir, collectionManifestName), filepath.Join(workDir, collectionManifestName)); err != nil {
			return 0, "", err
		}
		srcSig := filepath.Join(sourceDir, collectionSigName)
		if info, statErr := os.Lstat(srcSig); statErr == nil && info.Mode().IsRegular() {
			if _, _, err := copyAndSyncFile(srcSig, filepath.Join(workDir, collectionSigName)); err != nil {
				return 0, "", err
			}
		}
		if err := syncDirectory(workDir); err != nil {
			return 0, "", err
		}
		if strings.TrimSpace(opts.PubKeyPath) != "" {
			if _, err := verifyManifestSignature(workDir, collectionManifestName, opts.PubKeyPath); err != nil {
				return 0, "", err
			}
		}
		if _, installedBytes, err := verifyCollectionDirWithPreverified(workDir, hashRegularFile, stagedDigests); err != nil {
			return 0, "", err
		} else {
			if err := os.Chmod(workDir, 0755); err != nil {
				return 0, "", err
			}
			dest := filepath.Join(stagingRoot, key)
			_ = os.RemoveAll(dest)
			if err := os.Rename(workDir, dest); err != nil {
				return 0, "", err
			}
			if err := syncDirectory(stagingRoot); err != nil {
				return 0, "", err
			}
			ins := evaluateCollectionStatus(dest, "staged", manifest, installedBytes, true, configuredServicesFromEnv())
			summary = ins.summary()
			return copiedBytes, fmt.Sprintf("staged %s (%d bytes verified)", key, installedBytes), nil
		}
	})
	return summary, err
}

func syncCollection(ctx context.Context, root, stateDir, sourceDir, method, trigger string) (CollectionSummary, error) {
	return syncCollectionWithKey(ctx, root, stateDir, sourceDir, method, "", trigger)
}

func syncCollectionWithKey(ctx context.Context, root, stateDir, sourceDir, method, pubKeyPath, trigger string) (CollectionSummary, error) {
	return syncCollectionWithOptions(ctx, root, stateDir, sourceDir, collectionTransferOptions{
		Method:     method,
		PubKeyPath: pubKeyPath,
		Trigger:    trigger,
	})
}

func syncCollectionWithOptions(ctx context.Context, root, stateDir, sourceDir string, opts collectionTransferOptions) (CollectionSummary, error) {
	var summary CollectionSummary
	manifestHint, _ := readCollectionManifest(sourceDir)
	target := sourceDir
	if manifestHint.ID != "" && manifestHint.Version != "" {
		target = collectionKey(manifestHint.ID, manifestHint.Version)
	}

	err := runRecordedJobWithID(stateDir, "sync", target, opts.Trigger, func(jobID string) (int64, string, error) {
		if err := verifyVolumeMarker(root, opts.VolumeMarker); err != nil {
			return 0, "", err
		}
		method := strings.ToLower(strings.TrimSpace(opts.Method))
		if method == "" {
			method = "auto"
		}
		if method != "auto" && method != "rsync" && method != "copy" {
			return 0, "", fmt.Errorf("unsupported sync method %q (want auto, rsync, or copy)", method)
		}
		if strings.TrimSpace(opts.PubKeyPath) != "" {
			if _, err := verifyManifestSignature(sourceDir, collectionManifestName, opts.PubKeyPath); err != nil {
				return 0, "", err
			}
		}
		manifest, err := readCollectionManifest(sourceDir)
		if err != nil {
			return 0, "", err
		}
		key := collectionKey(manifest.ID, manifest.Version)
		stagingRoot := filepath.Join(filepath.Clean(root), stagingDirName)
		if err := os.MkdirAll(stagingRoot, 0755); err != nil {
			return 0, "", err
		}
		partialDir := filepath.Join(stagingRoot, key+".partial")
		if err := os.MkdirAll(partialDir, 0700); err != nil {
			return 0, "", err
		}
		lockFile, err := os.OpenFile(partialDir, os.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW, 0)
		if err != nil {
			return 0, "", err
		}
		defer lockFile.Close()
		if err := unix.Flock(int(lockFile.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
			return 0, "", fmt.Errorf("lock partial collection %s: %w", key, err)
		}
		if err := reconcileStaleCLIJobs(stateDir, key, jobID, true, time.Now().UTC()); err != nil {
			return 0, "", fmt.Errorf("reconcile stale jobs: %w", err)
		}
		if err := checkStagingDiskSpace(stagingRoot, sourceDir, manifest, partialDir); err != nil {
			return 0, "", err
		}

		// Ensure partial workspace isn't mixing two incompatible manifests.
		manifestBytes, err := json.Marshal(manifest)
		if err != nil {
			return 0, "", err
		}
		lockManifestPath := filepath.Join(partialDir, ".manifest.lock")
		existing, err := os.ReadFile(lockManifestPath)
		if err != nil && !os.IsNotExist(err) {
			return 0, "", err
		}
		if !bytes.Equal(existing, manifestBytes) {
			// A crash can truncate this file. The digests below still catch mixed data.
			if json.Valid(existing) {
				return 0, "", errors.New("partial sync workspace has a different collection manifest")
			}
			if err := writePackMetadata(partialDir, lockManifestPath, manifestBytes); err != nil {
				return 0, "", err
			}
		}

		usedMethod := method
		if usedMethod == "auto" {
			if _, lookErr := exec.LookPath("rsync"); lookErr == nil {
				usedMethod = "rsync"
			} else {
				usedMethod = "copy"
			}
		}

		var bytesCopied int64
		if usedMethod == "rsync" {
			if err := rsyncCollection(ctx, sourceDir, partialDir, manifest); err != nil {
				return 0, "", err
			}
			bytesCopied = manifest.TotalBytes
		} else {
			bytesCopied, err = resumableCopyCollection(ctx, sourceDir, partialDir, manifest)
			if err != nil {
				return 0, "", err
			}
			if _, err := resumableCopyFile(filepath.Join(sourceDir, collectionManifestName), filepath.Join(partialDir, collectionManifestName), 0, ""); err != nil {
				return 0, "", err
			}
			srcSig := filepath.Join(sourceDir, collectionSigName)
			if info, statErr := os.Lstat(srcSig); statErr == nil && info.Mode().IsRegular() {
				if _, err := resumableCopyFile(srcSig, filepath.Join(partialDir, collectionSigName), info.Size(), ""); err != nil {
					return 0, "", err
				}
			}
		}

		if strings.TrimSpace(opts.PubKeyPath) != "" {
			if _, err := verifyManifestSignature(partialDir, collectionManifestName, opts.PubKeyPath); err != nil {
				return 0, "", err
			}
		}
		_, installedBytes, err := verifyCollectionDir(partialDir)
		if err != nil && usedMethod == "rsync" && ctx.Err() == nil {
			// rsync skips files whose size and time match, even if a power cut
			// lost their contents. Compare contents once before giving up.
			if err := rsyncCollection(ctx, sourceDir, partialDir, manifest, "--checksum"); err != nil {
				return 0, "", err
			}
			_, installedBytes, err = verifyCollectionDir(partialDir)
		}
		if err != nil {
			return 0, "", err
		}
		_ = os.Remove(lockManifestPath)
		if usedMethod == "rsync" {
			if err := syncTree(partialDir); err != nil {
				return 0, "", err
			}
		}
		if err := os.Chmod(partialDir, 0755); err != nil {
			return 0, "", err
		}
		if err := syncDirectory(partialDir); err != nil {
			return 0, "", err
		}
		dest := filepath.Join(stagingRoot, key)
		_ = os.RemoveAll(dest)
		if err := os.Rename(partialDir, dest); err != nil {
			return 0, "", err
		}
		if err := syncDirectory(stagingRoot); err != nil {
			return 0, "", err
		}
		ins := evaluateCollectionStatus(dest, "staged", manifest, installedBytes, true, configuredServicesFromEnv())
		summary = ins.summary()
		return bytesCopied, fmt.Sprintf("synced %s via %s (%d bytes verified)", key, usedMethod, installedBytes), nil
	})
	return summary, err
}

// rsyncCollection transfers only the files the manifest declares, like the copy
// method. Anything else in the source is outside the checksums and signature.
func rsyncCollection(ctx context.Context, sourceDir, partialDir string, manifest CollectionManifest, extra ...string) error {
	rsyncPath, err := exec.LookPath("rsync")
	if err != nil {
		return errors.New("rsync is not installed on PATH")
	}
	declared := []string{collectionManifestName, collectionSigName}
	for _, art := range manifest.Artifacts {
		declared = append(declared, art.Path)
	}
	for _, dep := range manifest.Dependencies {
		if dep.Kind == "artifact" {
			declared = append(declared, dep.ArtifactPath)
		}
	}
	var files strings.Builder
	for _, name := range declared {
		// rsync fails on a listed file that is missing. Verification reports required ones.
		if _, err := os.Lstat(filepath.Join(sourceDir, name)); err == nil {
			files.WriteString(name + "\x00")
		}
	}
	// A read-only source must not leave directories that a later sync cannot replace.
	args := append([]string{"-a", "--partial", "--inplace", "--no-links", "--from0", "--files-from=-", "--chmod=Du=rwx,Dgo=rx,Fu=rw,Fgo=r"}, extra...)
	args = append(args, filepath.Clean(sourceDir)+string(filepath.Separator), filepath.Clean(partialDir)+string(filepath.Separator))
	cmd := exec.CommandContext(ctx, rsyncPath, args...)
	cmd.Stdin = strings.NewReader(files.String())
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("rsync failed: %w (%s)", err, strings.TrimSpace(string(out)))
	}
	return nil
}

type resumableCopyItem struct {
	relPath        string
	srcPath        string
	dstPath        string
	expectedBytes  int64
	expectedSHA256 string
}

func resumableCopyCollection(ctx context.Context, sourceDir, partialDir string, manifest CollectionManifest) (int64, error) {
	if err := ctx.Err(); err != nil {
		return 0, err
	}

	items := make([]resumableCopyItem, 0, len(manifest.Artifacts)+len(manifest.Dependencies))
	seen := make(map[string]struct{}, len(manifest.Artifacts)+len(manifest.Dependencies))
	for _, art := range manifest.Artifacts {
		seen[art.Path] = struct{}{}
		srcPath := filepath.Join(sourceDir, art.Path)
		if _, err := os.Lstat(srcPath); os.IsNotExist(err) && art.Optional {
			continue
		}
		items = append(items, resumableCopyItem{
			relPath:        art.Path,
			srcPath:        srcPath,
			dstPath:        filepath.Join(partialDir, art.Path),
			expectedBytes:  art.Bytes,
			expectedSHA256: art.SHA256,
		})
	}
	for _, dep := range manifest.Dependencies {
		if dep.Kind != "artifact" || dep.ArtifactPath == "" {
			continue
		}
		if _, dup := seen[dep.ArtifactPath]; dup {
			continue
		}
		seen[dep.ArtifactPath] = struct{}{}
		srcPath := filepath.Join(sourceDir, dep.ArtifactPath)
		info, err := os.Lstat(srcPath)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return 0, err
		}
		items = append(items, resumableCopyItem{
			relPath:        dep.ArtifactPath,
			srcPath:        srcPath,
			dstPath:        filepath.Join(partialDir, dep.ArtifactPath),
			expectedBytes:  info.Size(),
			expectedSHA256: dep.SHA256,
		})
	}

	var transferred atomic.Int64
	if err := parallelIndex(len(items), func(i int) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		item := items[i]
		n, err := resumableCopyFileWithSync(item.srcPath, item.dstPath, item.expectedBytes, item.expectedSHA256, false)
		transferred.Add(n)
		if err != nil {
			return fmt.Errorf("%s: %w", item.relPath, err)
		}
		return nil
	}); err != nil {
		return transferred.Load(), err
	}

	dirSet := make(map[string]struct{}, len(items))
	dirs := make([]string, 0, len(items))
	for _, item := range items {
		dir := filepath.Dir(item.dstPath)
		if _, ok := dirSet[dir]; !ok {
			dirSet[dir] = struct{}{}
			dirs = append(dirs, dir)
		}
	}
	slices.Sort(dirs)
	for _, dir := range dirs {
		if err := syncDirectory(dir); err != nil {
			return transferred.Load(), err
		}
	}
	return transferred.Load(), nil
}

func resumableCopyFile(srcPath, dstPath string, expectedBytes int64, expectedSHA256 string) (int64, error) {
	return resumableCopyFileWithSync(srcPath, dstPath, expectedBytes, expectedSHA256, true)
}

func resumableCopyFileWithSync(srcPath, dstPath string, expectedBytes int64, expectedSHA256 string, syncParent bool) (int64, error) {
	src, err := os.Open(srcPath)
	if err != nil {
		return 0, err
	}
	defer src.Close()
	srcInfo, err := src.Stat()
	if err != nil {
		return 0, err
	}
	if !srcInfo.Mode().IsRegular() {
		return 0, errors.New("source must be a regular file")
	}
	if expectedBytes > 0 && srcInfo.Size() != expectedBytes {
		return 0, fmt.Errorf("source size %d does not match expected %d", srcInfo.Size(), expectedBytes)
	}

	if err := os.MkdirAll(filepath.Dir(dstPath), 0755); err != nil {
		return 0, err
	}
	dst, err := os.OpenFile(dstPath, os.O_RDWR|os.O_CREATE|unix.O_NOFOLLOW, 0644)
	if err != nil {
		return 0, err
	}
	defer dst.Close()
	dstInfo, err := dst.Stat()
	if err != nil {
		return 0, err
	}
	if !dstInfo.Mode().IsRegular() {
		return 0, errors.New("partial destination must be a regular file")
	}

	offset := dstInfo.Size()
	if offset == srcInfo.Size() && expectedSHA256 != "" {
		if _, sum, err := hashRegularFile(dstPath); err == nil && sum == expectedSHA256 {
			return 0, dst.Sync()
		}
		offset = 0
	} else if offset > 0 && offset <= srcInfo.Size() {
		// Verify existing prefix matches source prefix before resuming from offset.
		// A full-length file without a known digest, such as a detached signature,
		// must be compared too: re-signing keeps the size but changes the content.
		srcHash := sha256.New()
		dstHash := sha256.New()
		var err1, err2 error
		if offset >= 64<<10 {
			var wg sync.WaitGroup
			wg.Add(1)
			go func() {
				defer wg.Done()
				_, err2 = copyBuffered(dstHash, io.LimitReader(dst, offset))
			}()
			_, err1 = copyBuffered(srcHash, io.LimitReader(src, offset))
			wg.Wait()
		} else {
			_, err1 = copyBuffered(srcHash, io.LimitReader(src, offset))
			_, err2 = copyBuffered(dstHash, io.LimitReader(dst, offset))
		}
		if err1 != nil || err2 != nil || !bytes.Equal(srcHash.Sum(nil), dstHash.Sum(nil)) {
			offset = 0
		}
	} else if offset > srcInfo.Size() {
		offset = 0
	}

	if offset == 0 {
		if err := dst.Truncate(0); err != nil {
			return 0, err
		}
	}
	if _, err := src.Seek(offset, io.SeekStart); err != nil {
		return 0, err
	}
	if _, err := dst.Seek(offset, io.SeekStart); err != nil {
		return 0, err
	}
	written, err := copyBuffered(dst, src)
	if err != nil {
		return written, err
	}
	if err := dst.Sync(); err != nil {
		return written, err
	}
	if syncParent {
		if err := syncDirectory(filepath.Dir(dstPath)); err != nil {
			return written, err
		}
	}
	return written, nil
}

func activateCollection(root, stateDir, selector, trigger string) (CollectionSummary, error) {
	var summary CollectionSummary
	selector = strings.TrimSpace(selector)
	if selector == "" {
		return summary, errors.New("collection identifier is required")
	}

	err := runRecordedJob(stateDir, "activate", selector, trigger, func() (int64, string, error) {
		cleanRoot := filepath.Clean(root)
		unlock, err := lockLibrary(cleanRoot)
		if err != nil {
			return 0, "", err
		}
		defer unlock()
		key, candidateDir, inStaging, err := resolveActivationCandidate(cleanRoot, selector)
		if err != nil {
			return 0, "", err
		}

		// Verify target collection completely before touching active or previous pointers.
		manifest, installedBytes, err := verifyCollectionDir(candidateDir)
		if err != nil {
			return 0, "", fmt.Errorf("verify candidate %s: %w", key, err)
		}

		versionsRoot := filepath.Join(cleanRoot, versionsDirName)
		if err := os.MkdirAll(versionsRoot, 0755); err != nil {
			return 0, "", err
		}
		versionDir := filepath.Join(versionsRoot, key)
		if inStaging {
			// The installed copy may be the live library, so set it aside until
			// the replacement is in place instead of deleting it first.
			replacedDir := ""
			if _, err := os.Lstat(versionDir); err == nil {
				var suffix [4]byte
				_, _ = rand.Read(suffix[:])
				replacedDir = filepath.Join(versionsRoot, fmt.Sprintf(".replaced-%s-%x", key, suffix))
				if err := os.Rename(versionDir, replacedDir); err != nil {
					return 0, "", err
				}
			}
			if err := os.Rename(candidateDir, versionDir); err != nil {
				if replacedDir != "" {
					err = errors.Join(err, os.Rename(replacedDir, versionDir))
				}
				return 0, "", err
			}
			if err := syncDirectory(versionsRoot); err != nil {
				return 0, "", err
			}
			if replacedDir != "" {
				_ = os.RemoveAll(replacedDir)
			}
			_ = syncDirectory(filepath.Join(cleanRoot, stagingDirName))
		}

		prevTarget, _ := readRelativeLinkTarget(cleanRoot, activeLinkName)
		newRelTarget := filepath.Join(versionsDirName, key)
		if prevTarget != "" && prevTarget != newRelTarget {
			if err := atomicSymlink(cleanRoot, previousLinkName, prevTarget); err != nil {
				return 0, "", fmt.Errorf("update previous pointer: %w", err)
			}
		}
		if err := atomicSymlink(cleanRoot, activeLinkName, newRelTarget); err != nil {
			return 0, "", fmt.Errorf("update active pointer: %w", err)
		}

		ins := evaluateCollectionStatus(versionDir, "active", manifest, installedBytes, true, configuredServicesFromEnv())
		summary = ins.summary()
		detail := fmt.Sprintf("activated %s", key)
		if prevTarget != "" && prevTarget != newRelTarget {
			detail += fmt.Sprintf(" (previous=%s)", filepath.Base(prevTarget))
		}
		return installedBytes, detail, nil
	})
	return summary, err
}

func rollbackCollection(root, stateDir, trigger string) (CollectionSummary, error) {
	var summary CollectionSummary
	err := runRecordedJob(stateDir, "rollback", "previous", trigger, func() (int64, string, error) {
		cleanRoot := filepath.Clean(root)
		unlock, err := lockLibrary(cleanRoot)
		if err != nil {
			return 0, "", err
		}
		defer unlock()
		prevTarget, err := readRelativeLinkTarget(cleanRoot, previousLinkName)
		if err != nil || prevTarget == "" {
			return 0, "", errors.New("no previous verified collection available for rollback")
		}
		oldActiveTarget, _ := readRelativeLinkTarget(cleanRoot, activeLinkName)
		if oldActiveTarget == prevTarget {
			// A rollback from a damaged collection leaves both links on the good one.
			return 0, "", errors.New("no previous verified collection available for rollback")
		}
		prevAbs := filepath.Join(cleanRoot, prevTarget)
		manifest, installedBytes, err := verifyCollectionDir(prevAbs)
		if err != nil {
			return 0, "", fmt.Errorf("previous collection failed verification: %w", err)
		}

		if err := atomicSymlink(cleanRoot, activeLinkName, prevTarget); err != nil {
			return 0, "", fmt.Errorf("restore active pointer: %w", err)
		}
		if oldActiveTarget != "" {
			oldAbs := filepath.Join(cleanRoot, oldActiveTarget)
			if _, _, verifyErr := verifyCollectionDir(oldAbs); verifyErr == nil {
				_ = atomicSymlink(cleanRoot, previousLinkName, oldActiveTarget)
			}
		}

		key := collectionKey(manifest.ID, manifest.Version)
		ins := evaluateCollectionStatus(prevAbs, "active", manifest, installedBytes, true, configuredServicesFromEnv())
		summary = ins.summary()
		return installedBytes, fmt.Sprintf("rolled back active collection to %s", key), nil
	})
	return summary, err
}

func resolveActivationCandidate(cleanRoot, selector string) (string, string, bool, error) {
	if strings.Contains(selector, "/") || strings.Contains(selector, "\\") || selector == "." || selector == ".." {
		return "", "", false, fmt.Errorf("invalid collection selector %q", selector)
	}
	stagingRoot := filepath.Join(cleanRoot, stagingDirName)
	versionsRoot := filepath.Join(cleanRoot, versionsDirName)

	// Exact key match (id@version) in staging first, then versions.
	if strings.Contains(selector, "@") {
		staged := filepath.Join(stagingRoot, selector)
		if info, err := os.Stat(staged); err == nil && info.IsDir() {
			return selector, staged, true, nil
		}
		installed := filepath.Join(versionsRoot, selector)
		if info, err := os.Stat(installed); err == nil && info.IsDir() {
			return selector, installed, false, nil
		}
		return "", "", false, fmt.Errorf("collection %q not found in staging or versions", selector)
	}

	// Prefix match by collection ID: prefer newest staged candidate, then installed version.
	prefix := selector + "@"
	if matches := matchCollectionDirs(stagingRoot, prefix); len(matches) > 0 {
		chosen := matches[len(matches)-1]
		return chosen, filepath.Join(stagingRoot, chosen), true, nil
	}
	if matches := matchCollectionDirs(versionsRoot, prefix); len(matches) > 0 {
		chosen := matches[len(matches)-1]
		return chosen, filepath.Join(versionsRoot, chosen), false, nil
	}
	return "", "", false, fmt.Errorf("collection %q not found in staging or versions", selector)
}

func matchCollectionDirs(parent, prefix string) []string {
	entries, err := os.ReadDir(parent)
	if err != nil {
		return nil
	}
	var out []string
	for _, e := range entries {
		name := e.Name()
		if !e.IsDir() || strings.HasPrefix(name, ".") || strings.HasSuffix(name, ".partial") {
			continue
		}
		if strings.HasPrefix(name, prefix) {
			out = append(out, name)
		}
	}
	slices.SortFunc(out, compareVersions)
	return out
}

// compareVersions orders digit runs by value, so 1.10 is newer than 1.9.
func compareVersions(a, b string) int {
	digits := func(s string) int {
		n := 0
		for n < len(s) && s[n] >= '0' && s[n] <= '9' {
			n++
		}
		return n
	}
	x, y := a, b
	for x != "" && y != "" {
		if i, j := digits(x), digits(y); i > 0 && j > 0 {
			m, n := strings.TrimLeft(x[:i], "0"), strings.TrimLeft(y[:j], "0")
			if c := cmp.Or(cmp.Compare(len(m), len(n)), strings.Compare(m, n)); c != 0 {
				return c
			}
			x, y = x[i:], y[j:]
			continue
		}
		if x[0] != y[0] {
			return cmp.Compare(x[0], y[0])
		}
		x, y = x[1:], y[1:]
	}
	return cmp.Or(cmp.Compare(len(x), len(y)), strings.Compare(a, b))
}

func readRelativeLinkTarget(cleanRoot, linkName string) (string, error) {
	linkPath := filepath.Join(cleanRoot, linkName)
	info, err := os.Lstat(linkPath)
	if err != nil {
		return "", err
	}
	if info.Mode()&os.ModeSymlink == 0 {
		return "", fmt.Errorf("%s is not a symlink", linkName)
	}
	target, err := os.Readlink(linkPath)
	if err != nil {
		return "", err
	}
	if filepath.IsAbs(target) {
		return "", fmt.Errorf("%s symlink must be relative", linkName)
	}
	cleaned := filepath.Clean(target)
	if cleaned == ".." || strings.HasPrefix(cleaned, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("%s symlink escapes library root", linkName)
	}
	return cleaned, nil
}

func atomicSymlink(dir, name, target string) error {
	if err := os.MkdirAll(dir, 0755); err != nil {
		return err
	}
	var suffix [6]byte
	_, _ = rand.Read(suffix[:])
	tmp := filepath.Join(dir, fmt.Sprintf(".%s.tmp.%x", name, suffix))
	if err := os.Symlink(target, tmp); err != nil {
		return err
	}
	if err := os.Rename(tmp, filepath.Join(dir, name)); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return syncDirectory(dir)
}

func listCollections(root string, services map[string]string) ([]CollectionSummary, error) {
	cleanRoot := filepath.Clean(root)
	if _, err := os.Stat(cleanRoot); err != nil {
		return nil, fmt.Errorf("read library: %w", err)
	}
	activeKey := ""
	if target, err := readRelativeLinkTarget(cleanRoot, activeLinkName); err == nil {
		activeKey = filepath.Base(target)
	}
	prevKey := ""
	if target, err := readRelativeLinkTarget(cleanRoot, previousLinkName); err == nil {
		prevKey = filepath.Base(target)
	}

	seen := map[string]CollectionSummary{}
	collectFrom := func(parent, defaultState string) {
		entries, err := os.ReadDir(parent)
		if err != nil {
			return
		}
		for _, e := range entries {
			name := e.Name()
			if !e.IsDir() || strings.HasPrefix(name, ".") || strings.HasSuffix(name, ".partial") {
				continue
			}
			dir := filepath.Join(parent, name)
			manifest, err := readCollectionManifest(dir)
			if err != nil {
				continue
			}
			_, installedBytes, verifyErr := verifyCollectionDirWith(dir, rememberedHash)
			state := defaultState
			if defaultState == "installed" {
				if name == activeKey {
					state = "active"
				} else if name == prevKey {
					state = "previous"
				}
			}
			ins := evaluateCollectionStatus(dir, state, manifest, installedBytes, verifyErr == nil, services)
			seen[ins.Key+":"+defaultState] = ins.summary()
		}
	}

	collectFrom(filepath.Join(cleanRoot, versionsDirName), "installed")
	collectFrom(filepath.Join(cleanRoot, stagingDirName), "staged")

	result := make([]CollectionSummary, 0, len(seen))
	for _, s := range seen {
		result = append(result, s)
	}
	sort.Slice(result, func(i, j int) bool {
		if result[i].Key != result[j].Key {
			return result[i].Key < result[j].Key
		}
		return result[i].State < result[j].State
	})
	return result, nil
}

func inspectCollection(root, selector string, services map[string]string) (CollectionInspection, error) {
	return inspectCollectionWithKey(root, selector, "", services)
}

func inspectCollectionWithKey(root, selector, pubKeyPath string, services map[string]string) (CollectionInspection, error) {
	cleanRoot := filepath.Clean(root)
	selector = strings.TrimSpace(selector)
	checkSig := func(dir string, ins *CollectionInspection) error {
		if strings.TrimSpace(pubKeyPath) == "" {
			return nil
		}
		sig, err := verifyManifestSignature(dir, collectionManifestName, pubKeyPath)
		if err != nil {
			return err
		}
		ins.SignatureVerified = true
		ins.SignerKeyID = sig.KeyID
		return nil
	}

	if selector == "" || selector == "active" {
		activeDir, err := resolveActiveLibrary(cleanRoot)
		if err != nil {
			return CollectionInspection{}, err
		}
		manifest, installedBytes, verifyErr := verifyCollectionDirWith(activeDir, rememberedHash)
		if verifyErr != nil {
			if m, readErr := readCollectionManifest(activeDir); readErr == nil {
				ins := evaluateCollectionStatus(activeDir, "active", m, 0, false, services)
				return ins, checkSig(activeDir, &ins)
			}
			return CollectionInspection{}, errors.New("no active collection is configured")
		}
		ins := evaluateCollectionStatus(activeDir, "active", manifest, installedBytes, true, services)
		return ins, checkSig(activeDir, &ins)
	}

	// Allow inspecting an explicit directory path on disk.
	if info, err := os.Stat(selector); err == nil && info.IsDir() {
		if _, statErr := os.Stat(filepath.Join(selector, collectionManifestName)); statErr == nil {
			manifest, installedBytes, verifyErr := verifyCollectionDir(selector)
			if verifyErr != nil {
				m, readErr := readCollectionManifest(selector)
				if readErr != nil {
					return CollectionInspection{}, readErr
				}
				ins := evaluateCollectionStatus(selector, "external", m, 0, false, services)
				return ins, checkSig(selector, &ins)
			}
			ins := evaluateCollectionStatus(selector, "external", manifest, installedBytes, true, services)
			return ins, checkSig(selector, &ins)
		}
	}

	activeTarget, _ := readRelativeLinkTarget(cleanRoot, activeLinkName)
	prevTarget, _ := readRelativeLinkTarget(cleanRoot, previousLinkName)
	key, dir, inStaging, err := resolveActivationCandidate(cleanRoot, selector)
	if err != nil {
		return CollectionInspection{}, err
	}
	state := "installed"
	if inStaging {
		state = "staged"
	} else if filepath.Base(activeTarget) == key {
		state = "active"
	} else if filepath.Base(prevTarget) == key {
		state = "previous"
	}
	manifest, installedBytes, verifyErr := verifyCollectionDir(dir)
	if verifyErr != nil {
		m, readErr := readCollectionManifest(dir)
		if readErr != nil {
			return CollectionInspection{}, readErr
		}
		ins := evaluateCollectionStatus(dir, state, m, 0, false, services)
		return ins, checkSig(dir, &ins)
	}
	ins := evaluateCollectionStatus(dir, state, manifest, installedBytes, true, services)
	return ins, checkSig(dir, &ins)
}

func verifyActiveCollectionIfPresent(root string) error {
	cleanRoot := filepath.Clean(root)
	if _, err := os.Lstat(filepath.Join(cleanRoot, activeLinkName)); os.IsNotExist(err) {
		return nil
	} else if err != nil {
		return err
	}
	activeDir, err := resolveActiveLibrary(cleanRoot)
	if err != nil {
		return err
	}
	if _, err := os.Stat(filepath.Join(activeDir, collectionManifestName)); os.IsNotExist(err) {
		return nil
	}
	_, _, err = verifyCollectionDir(activeDir)
	return err
}

func newJobID(now time.Time) string {
	var rnd [4]byte
	_, _ = rand.Read(rnd[:])
	return fmt.Sprintf("job-%s-%s", now.UTC().Format("20060102T150405.000Z"), hex.EncodeToString(rnd[:]))
}

func isTerminalJobStatus(status string) bool {
	switch status {
	case "completed", "succeeded", "failed", "canceled":
		return true
	default:
		return false
	}
}

func normalizeJobRecord(rec *JobRecord) {
	if rec.Kind == "" {
		rec.Kind = rec.Action
	}
	if rec.Action == "" {
		rec.Action = rec.Kind
	}
	if (rec.Kind == "acquire" || rec.Action == "acquire") && rec.RegionID == "" {
		rec.RegionID = rec.Target
	}
	if rec.Target == "" && rec.RegionID != "" {
		rec.Target = rec.RegionID
	}
	if rec.Stage == "" {
		switch rec.Status {
		case "succeeded", "completed":
			rec.Stage = "completed"
		default:
			rec.Stage = rec.Status
		}
	}
	if (rec.Status == "succeeded" || rec.Status == "completed") && rec.Progress == 0 {
		rec.Progress = 100
	}
	if isTerminalJobStatus(rec.Status) {
		rec.Cancelable = false
	}
}

const staleInterruptedJobError = "interrupted before completion (prior process terminated)"

func isPartialDirLocked(partialDir string) bool {
	f, err := os.OpenFile(partialDir, os.O_RDONLY|unix.O_DIRECTORY|unix.O_NOFOLLOW, 0)
	if err != nil {
		return false
	}
	defer f.Close()
	if err := unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB); err != nil {
		return true
	}
	_ = unix.Flock(int(f.Fd()), unix.LOCK_UN)
	return false
}

func reconcileStaleCLIJobs(stateDir, target, excludeJobID string, includeSync bool, now time.Time) error {
	if strings.TrimSpace(target) == "" {
		return nil
	}
	return failStaleJobs(stateDir, now, func(rec *JobRecord) bool {
		return rec.ID != excludeJobID && rec.Status == "running" && rec.Trigger == "cli" && rec.Target == target &&
			(rec.Action == "stage" || (includeSync && rec.Action == "sync"))
	})
}

// failServerJobs marks every unfinished job that a server process started. The
// caller must know that no such process is still running.
func failServerJobs(stateDir string, now time.Time) error {
	return failStaleJobs(stateDir, now, func(rec *JobRecord) bool {
		return rec.Trigger != "cli" && !isTerminalJobStatus(rec.Status)
	})
}

func failStaleJobs(stateDir string, now time.Time, isStale func(*JobRecord) bool) error {
	if strings.TrimSpace(stateDir) == "" {
		return nil
	}
	if err := os.MkdirAll(stateDir, 0700); err != nil {
		return err
	}
	lockPath := filepath.Join(stateDir, "jobs.lock")
	lock, err := os.OpenFile(lockPath, os.O_CREATE|os.O_RDWR|unix.O_NOFOLLOW, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := unix.Flock(int(lock.Fd()), unix.LOCK_EX); err != nil {
		return err
	}
	defer unix.Flock(int(lock.Fd()), unix.LOCK_UN)

	jobsPath := filepath.Join(stateDir, "jobs.json")
	records, err := loadLockedJobRecords(jobsPath)
	if err != nil {
		return err
	}

	changed := false
	for i := range records {
		rec := &records[i]
		if !isStale(rec) {
			continue
		}
		started, parseErr := time.Parse(time.RFC3339Nano, rec.StartedAt)
		if parseErr != nil {
			started = now
		}
		rec.Status = "failed"
		rec.Stage = "failed"
		rec.Cancelable = false
		rec.FinishedAt = now.Format(time.RFC3339Nano)
		rec.DurationMs = max(int64(0), now.Sub(started).Milliseconds())
		rec.Error = staleInterruptedJobError
		normalizeJobRecord(rec)
		changed = true
	}
	if !changed {
		return nil
	}
	return writeLockedJobRecords(stateDir, jobsPath, records)
}

// runsWithoutLedger lists the actions that free space or restore a working
// library. A full disk must not block them just because it blocks the ledger.
var runsWithoutLedger = map[string]bool{
	"activate":       true,
	"rollback":       true,
	"delete-archive": true,
	"delete-pack":    true,
}

func runRecordedJob(stateDir, action, target, trigger string, fn func() (int64, string, error)) error {
	return runRecordedJobWithID(stateDir, action, target, trigger, func(string) (int64, string, error) {
		return fn()
	})
}

func runRecordedJobWithID(stateDir, action, target, trigger string, fn func(jobID string) (int64, string, error)) error {
	start := time.Now().UTC()
	job := JobRecord{
		ID:         newJobID(start),
		Kind:       action,
		Action:     action,
		Target:     target,
		Trigger:    trigger,
		Status:     "running",
		Stage:      "running",
		Progress:   0,
		Cancelable: false,
		StartedAt:  start.Format(time.RFC3339Nano),
	}
	if stateDir != "" {
		if err := upsertJobRecord(stateDir, job); err != nil {
			if !runsWithoutLedger[action] {
				return fmt.Errorf("record job start: %w", err)
			}
			log.Printf("warning: %s %s continues without a job record: %v", action, target, err)
		}
	}
	bytesProcessed, detail, runErr := fn(job.ID)
	finish := time.Now().UTC()
	job.FinishedAt = finish.Format(time.RFC3339Nano)
	job.DurationMs = max(int64(0), finish.Sub(start).Milliseconds())
	job.BytesProcessed = bytesProcessed
	job.Detail = detail
	if runErr != nil {
		job.Status = "failed"
		job.Stage = "failed"
		job.Error = runErr.Error()
	} else {
		job.Status = "succeeded"
		job.Stage = "completed"
		job.Progress = 100
	}
	if stateDir != "" {
		// The work is already done or undone, so its own result is the one to report.
		if ledgerErr := upsertJobRecord(stateDir, job); ledgerErr != nil {
			log.Printf("warning: record %s %s completion: %v", action, target, ledgerErr)
		}
	}
	return runErr
}

// loadLockedJobRecords reads the ledger under jobs.lock. History is a log, so a
// damaged file is set aside rather than blocking every later operation.
func loadLockedJobRecords(jobsPath string) ([]JobRecord, error) {
	data, err := os.ReadFile(jobsPath)
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if len(bytes.TrimSpace(data)) == 0 {
		return nil, nil
	}
	var records []JobRecord
	if parseErr := json.Unmarshal(data, &records); parseErr != nil {
		aside := jobsPath + ".corrupt-" + time.Now().UTC().Format("20060102T150405.000000000Z")
		if err := os.Rename(jobsPath, aside); err != nil {
			return nil, fmt.Errorf("corrupt job ledger: %w", errors.Join(parseErr, err))
		}
		log.Printf("warning: job history was unreadable (%v); kept it as %s and started a new one", parseErr, aside)
		return nil, nil
	}
	return records, nil
}

func writeLockedJobRecords(stateDir, jobsPath string, records []JobRecord) error {
	// Forget the oldest finished jobs and their logs. An unfinished job must stay,
	// or nobody could see, cancel or finish it.
	forgotten := map[string]bool{}
	for _, rec := range records {
		if len(records)-len(forgotten) <= maxJobRecords {
			break
		}
		if isTerminalJobStatus(rec.Status) {
			forgotten[rec.ID] = true
		}
	}
	if len(forgotten) > 0 {
		records = slices.DeleteFunc(slices.Clone(records), func(rec JobRecord) bool { return forgotten[rec.ID] })
	}
	payload, err := json.MarshalIndent(records, "", "  ")
	if err != nil {
		return err
	}
	payload = append(payload, '\n')
	var suffix [4]byte
	_, _ = rand.Read(suffix[:])
	pending := filepath.Join(stateDir, fmt.Sprintf(".jobs.json.%x.tmp", suffix))
	f, err := os.OpenFile(pending, os.O_CREATE|os.O_TRUNC|os.O_WRONLY|unix.O_NOFOLLOW, 0600)
	if err != nil {
		return err
	}
	defer os.Remove(pending)
	if _, err := f.Write(payload); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Rename(pending, jobsPath); err != nil {
		return err
	}
	for id := range forgotten {
		if path, err := jobLogFilePath(stateDir, id); err == nil {
			_ = os.Remove(path)
		}
	}
	return syncDirectory(stateDir)
}

func upsertJobRecord(stateDir string, record JobRecord) error {
	normalizeJobRecord(&record)
	if err := os.MkdirAll(stateDir, 0700); err != nil {
		return err
	}
	lockPath := filepath.Join(stateDir, "jobs.lock")
	lock, err := os.OpenFile(lockPath, os.O_CREATE|os.O_RDWR|unix.O_NOFOLLOW, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := unix.Flock(int(lock.Fd()), unix.LOCK_EX); err != nil {
		return err
	}
	defer unix.Flock(int(lock.Fd()), unix.LOCK_UN)

	jobsPath := filepath.Join(stateDir, "jobs.json")
	records, err := loadLockedJobRecords(jobsPath)
	if err != nil {
		return err
	}

	replaced := false
	for i := range records {
		if records[i].ID == record.ID {
			records[i] = record
			replaced = true
			break
		}
	}
	if !replaced {
		records = append(records, record)
	}
	return writeLockedJobRecords(stateDir, jobsPath, records)
}

func mutateJobRecord(stateDir, jobID string, mutate func(*JobRecord) error) (JobRecord, error) {
	var updated JobRecord
	if strings.TrimSpace(stateDir) == "" {
		return updated, os.ErrNotExist
	}
	if err := os.MkdirAll(stateDir, 0700); err != nil {
		return updated, err
	}
	lockPath := filepath.Join(stateDir, "jobs.lock")
	lock, err := os.OpenFile(lockPath, os.O_CREATE|os.O_RDWR|unix.O_NOFOLLOW, 0600)
	if err != nil {
		return updated, err
	}
	defer lock.Close()
	if err := unix.Flock(int(lock.Fd()), unix.LOCK_EX); err != nil {
		return updated, err
	}
	defer unix.Flock(int(lock.Fd()), unix.LOCK_UN)

	jobsPath := filepath.Join(stateDir, "jobs.json")
	records, err := loadLockedJobRecords(jobsPath)
	if err != nil {
		return updated, err
	}

	idx := -1
	for i := range records {
		if records[i].ID == jobID {
			idx = i
			break
		}
	}
	if idx < 0 {
		return updated, os.ErrNotExist
	}
	rec := records[idx]
	normalizeJobRecord(&rec)
	if err := mutate(&rec); err != nil {
		return rec, err
	}
	normalizeJobRecord(&rec)
	records[idx] = rec
	if err := writeLockedJobRecords(stateDir, jobsPath, records); err != nil {
		return updated, err
	}
	return rec, nil
}

func readJobRecords(stateDir string) ([]JobRecord, error) {
	if strings.TrimSpace(stateDir) == "" {
		return []JobRecord{}, nil
	}
	jobsPath := filepath.Join(filepath.Clean(stateDir), "jobs.json")
	data, err := os.ReadFile(jobsPath)
	if os.IsNotExist(err) {
		return []JobRecord{}, nil
	}
	if err != nil {
		return nil, err
	}
	if len(bytes.TrimSpace(data)) == 0 {
		return []JobRecord{}, nil
	}
	var records []JobRecord
	if err := json.Unmarshal(data, &records); err != nil {
		log.Printf("warning: job history is unreadable and will be set aside by the next job: %v", err)
		return []JobRecord{}, nil
	}
	for i := range records {
		normalizeJobRecord(&records[i])
	}
	// Return newest first so operators see recent failures/activations immediately.
	for i, j := 0, len(records)-1; i < j; i, j = i+1, j-1 {
		records[i], records[j] = records[j], records[i]
	}
	return records, nil
}
