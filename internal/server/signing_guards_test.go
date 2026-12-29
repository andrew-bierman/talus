package server

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSigningKeygenAndLoadValidation(t *testing.T) {
	// runKeygen rejects missing -out or extra positional args
	if err := runKeygen([]string{}); err == nil || !strings.Contains(err.Error(), "usage: talus keygen") {
		t.Fatalf("expected usage error on missing -out, got %v", err)
	}
	if err := runKeygen([]string{"-out", filepath.Join(t.TempDir(), "k"), "extra"}); err == nil {
		t.Fatal("expected error on extra positional arg")
	}

	// generateSigningKeypair refuses to overwrite existing key files
	prefix := filepath.Join(t.TempDir(), "release")
	out, err := generateSigningKeypair(prefix)
	if err != nil {
		t.Fatalf("generateSigningKeypair: %v", err)
	}
	if out.KeyID == "" || out.PrivateKeyPath == "" || out.PublicKeyPath == "" {
		t.Fatalf("unexpected keygen output: %+v", out)
	}
	if _, err := generateSigningKeypair(prefix); err == nil {
		t.Fatal("expected O_EXCL error when regenerating at same prefix")
	}

	// loadEd25519PrivateKey / PublicKey reject invalid PEM
	badKey := filepath.Join(t.TempDir(), "bad.pem")
	if err := os.WriteFile(badKey, []byte("not-a-pem"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := loadEd25519PrivateKey(badKey); err == nil {
		t.Fatal("expected error loading non-PEM private key")
	}
	if _, err := loadEd25519PublicKey(badKey); err == nil {
		t.Fatal("expected error loading non-PEM public key")
	}
}

func TestVerifyManifestSignatureGuards(t *testing.T) {
	dir := t.TempDir()
	keyDir := t.TempDir()
	pair1, err := generateSigningKeypair(filepath.Join(keyDir, "k1"))
	if err != nil {
		t.Fatal(err)
	}
	pair2, err := generateSigningKeypair(filepath.Join(keyDir, "k2"))
	if err != nil {
		t.Fatal(err)
	}

	manifestPath := filepath.Join(dir, "manifest.json")
	if err := os.WriteFile(manifestPath, []byte(`{"version":1}`), 0644); err != nil {
		t.Fatal(err)
	}

	// Missing signature file -> error
	if _, err := verifyManifestSignature(dir, "manifest.json", pair1.PublicKeyPath); err == nil {
		t.Fatal("expected error when signature file is missing")
	}

	// Sign with k1
	sig, err := signManifestFile(dir, "manifest.json", pair1.PrivateKeyPath)
	if err != nil {
		t.Fatalf("signManifestFile: %v", err)
	}
	if sig.KeyID != pair1.KeyID {
		t.Fatalf("keyId = %q, want %q", sig.KeyID, pair1.KeyID)
	}

	// Valid verification passes
	if _, err := verifyManifestSignature(dir, "manifest.json", pair1.PublicKeyPath); err != nil {
		t.Fatalf("verifyManifestSignature(k1): %v", err)
	}

	// Wrong public key (k2) -> error
	if _, err := verifyManifestSignature(dir, "manifest.json", pair2.PublicKeyPath); err == nil {
		t.Fatal("expected error verifying with wrong public key")
	}

	// Tampered manifest -> error
	if err := os.WriteFile(manifestPath, []byte(`{"version":2}`), 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := verifyManifestSignature(dir, "manifest.json", pair1.PublicKeyPath); err == nil {
		t.Fatal("expected error verifying tampered manifest")
	}
}
