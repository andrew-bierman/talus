package server

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestEd25519KeygenPackAndCollectionManifestSigning(t *testing.T) {
	ctx := context.Background()
	keyDir := t.TempDir()
	trustedPrefix := filepath.Join(keyDir, "publisher")
	roguePrefix := filepath.Join(keyDir, "rogue")

	if err := run([]string{"keygen", "-out", trustedPrefix}); err != nil {
		t.Fatalf("keygen trusted: %v", err)
	}
	if err := run([]string{"keygen", "-out", roguePrefix}); err != nil {
		t.Fatalf("keygen rogue: %v", err)
	}
	// Refuses to clobber existing keys.
	if err := run([]string{"keygen", "-out", trustedPrefix}); err == nil {
		t.Fatal("keygen overwrote existing keypair")
	}

	privInfo, err := os.Stat(trustedPrefix + ".key")
	if err != nil || privInfo.Mode().Perm() != 0600 {
		t.Fatalf("expected private key mode 0600, got %v %v", privInfo, err)
	}
	pubInfo, err := os.Stat(trustedPrefix + ".pub")
	if err != nil || pubInfo.Mode().Perm() != 0644 {
		t.Fatalf("expected public key mode 0644, got %v %v", pubInfo, err)
	}

	// 1. Build a Trip Pack, verify unsigned fails -pubkey, sign, verify, and test tamper/rogue rejection.
	_, source, info := fixture(t)
	libRoot := t.TempDir()
	item, err := importArchive(libRoot, source, info, "")
	if err != nil {
		t.Fatal(err)
	}
	points := filepath.Join(t.TempDir(), "points.geojson")
	if err := os.WriteFile(points, []byte(`{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[0.25,0.25]},"properties":{"name":"Camp East"}}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	packDir := filepath.Join(t.TempDir(), "signed-pack")
	packMan := packManifest{Version: 1}
	packMan.Places.Source = info.Source
	if err := buildPack(ctx, libRoot, item.ID, points, packDir, &packMan); err != nil {
		t.Fatal(err)
	}

	// Unsigned pack must fail when -pubkey is required.
	if err := run([]string{"pack", "verify", "-pubkey", trustedPrefix + ".pub", packDir}); err == nil {
		t.Fatal("unsigned trip pack passed -pubkey verification")
	}

	// Sign with trusted key -> verify passes.
	if err := run([]string{"pack", "sign", "-key", trustedPrefix + ".key", packDir}); err != nil {
		t.Fatalf("pack sign: %v", err)
	}
	if err := run([]string{"pack", "verify", "-pubkey", trustedPrefix + ".pub", packDir}); err != nil {
		t.Fatalf("signed pack verify: %v", err)
	}
	// Wrong trusted public key must reject even a structurally valid signature.
	if err := run([]string{"pack", "verify", "-pubkey", roguePrefix + ".pub", packDir}); err == nil {
		t.Fatal("pack signed by different key passed rogue pubkey check")
	}

	// Tamper 1 byte inside manifest.json (trailing newline -> space, valid JSON, identical byte length!).
	manifestPath := filepath.Join(packDir, packManifestName)
	origManifest, err := os.ReadFile(manifestPath)
	if err != nil {
		t.Fatal(err)
	}
	tamperedManifest := bytes.Clone(origManifest)
	tamperedManifest[len(tamperedManifest)-1] = ' '
	if err := os.WriteFile(manifestPath, tamperedManifest, 0644); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"pack", "verify", "-pubkey", trustedPrefix + ".pub", packDir}); err == nil {
		t.Fatal("tampered manifest.json passed Ed25519 signature verification")
	}
	// Restore manifest, then tamper 1 hex digit in manifest.json.sig signature field -> must fail!
	if err := os.WriteFile(manifestPath, origManifest, 0644); err != nil {
		t.Fatal(err)
	}
	sigPath := filepath.Join(packDir, packSigFilename)
	origSig, err := os.ReadFile(sigPath)
	if err != nil {
		t.Fatal(err)
	}
	idx := bytes.LastIndex(origSig, []byte(`"signature": "`))
	if idx < 0 {
		t.Fatalf("unexpected sig format: %s", origSig)
	}
	tamperedSig := bytes.Clone(origSig)
	pos := idx + len(`"signature": "`)
	if tamperedSig[pos] == '0' {
		tamperedSig[pos] = '1'
	} else {
		tamperedSig[pos] = '0'
	}
	if err := os.WriteFile(sigPath, tamperedSig, 0644); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"pack", "verify", "-pubkey", trustedPrefix + ".pub", packDir}); err == nil {
		t.Fatal("tampered manifest.json.sig passed Ed25519 signature verification")
	}
	if err := os.WriteFile(sigPath, origSig, 0644); err != nil {
		t.Fatal(err)
	}

	// 2. Collection signing + enforced -pubkey on collection stage, sync, and inspect.
	srcLibV1, basemapV1, _ := createTestFlatLibrary(t, "Signed v1", -1061_000_000)
	srcLibV2, _, _ := createTestFlatLibrary(t, "Tampered v2", -1060_000_000)
	colV1 := filepath.Join(t.TempDir(), "col-v1")
	colV2 := filepath.Join(t.TempDir(), "col-v2")
	for _, c := range []struct{ src, ver, out string }{{srcLibV1, "1.0.0", colV1}, {srcLibV2, "2.0.0", colV2}} {
		if _, err := buildCollectionFromLibrary(buildCollectionInput{
			FromLibrary: c.src,
			OutDir:      c.out,
			ID:          "leadville",
			Version:     c.ver,
			Title:       "Signed " + c.ver,
			Vintage:     "2026-11-30",
			Source:      "https://example.org/signed",
			License:     "ODbL-1.0",
			Attribution: "OSM",
		}); err != nil {
			t.Fatal(err)
		}
	}

	if err := run([]string{"collection", "sign", "-key", trustedPrefix + ".key", colV1}); err != nil {
		t.Fatalf("collection sign v1: %v", err)
	}
	fieldRoot := t.TempDir()
	stateDir := filepath.Join(t.TempDir(), "state")
	if err := run([]string{"collection", "stage", "-library", fieldRoot, "-state", stateDir, "-pubkey", trustedPrefix + ".pub", "-activate", colV1}); err != nil {
		t.Fatalf("stage signed v1: %v", err)
	}

	ins, err := inspectCollectionWithKey(fieldRoot, "active", trustedPrefix+".pub", nil)
	if err != nil || !ins.SignatureVerified || ins.SignerKeyID == "" {
		t.Fatalf("inspect signed active collection = %+v, %v", ins, err)
	}

	// Sign v2 with rogue key -> stage with trusted -pubkey must reject and leave v1 active!
	if err := run([]string{"collection", "sign", "-key", roguePrefix + ".key", colV2}); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"collection", "stage", "-library", fieldRoot, "-state", stateDir, "-pubkey", trustedPrefix + ".pub", colV2}); err == nil {
		t.Fatal("collection signed by untrusted key passed -pubkey stage")
	}
	inv, err := scan(fieldRoot)
	if err != nil || !strings.Contains(inv.Entries[0].ID+inv.Entries[1].ID, basemapV1.ID) {
		t.Fatalf("active collection changed after rejected untrusted signature: %+v %v", inv, err)
	}
}
