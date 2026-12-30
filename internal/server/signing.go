package server

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

const (
	pemPrivateKeyType = "TALUS ED25519 PRIVATE KEY"
	pemPublicKeyType  = "TALUS ED25519 PUBLIC KEY"
	maxKeyFileBytes   = 8 << 10
	maxSigFileBytes   = 16 << 10
	packSigFilename   = "manifest.json.sig"
	collectionSigName = "collection.json.sig"
)

type KeygenOutput struct {
	KeyID          string `json:"keyId"`
	PublicKey      string `json:"publicKey"`
	PrivateKeyPath string `json:"privateKeyPath"`
	PublicKeyPath  string `json:"publicKeyPath"`
}

type ManifestSignature struct {
	Version        int    `json:"version"`
	Algorithm      string `json:"algorithm"`
	Manifest       string `json:"manifest"`
	ManifestBytes  int64  `json:"manifestBytes"`
	ManifestSHA256 string `json:"manifestSha256"`
	KeyID          string `json:"keyId"`
	PublicKey      string `json:"publicKey"`
	SignedAt       string `json:"signedAt"`
	Signature      string `json:"signature"`
}

func keyIDForPublicKey(pub ed25519.PublicKey) string {
	sum := sha256.Sum256(pub)
	var buf [16]byte
	hex.Encode(buf[:], sum[:8])
	return string(buf[:])
}

func canonicalManifestSignBytes(manifestName string, manifestBytes int64, manifestSHA256 string) []byte {
	buf := make([]byte, 0, 64+len(manifestName)+len(manifestSHA256))
	buf = append(buf, "talus-manifest-sig-v1\nmanifest="...)
	buf = append(buf, manifestName...)
	buf = append(buf, "\nbytes="...)
	buf = strconv.AppendInt(buf, manifestBytes, 10)
	buf = append(buf, "\nsha256="...)
	buf = append(buf, manifestSHA256...)
	buf = append(buf, '\n')
	return buf
}

func readBoundedFile(path string, maxBytes int64, limitErr string) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var capHint int64 = 512
	if info, err := f.Stat(); err == nil && info.Mode().IsRegular() {
		if info.Size() > maxBytes {
			return nil, errors.New(limitErr)
		}
		if info.Size() > 0 {
			capHint = info.Size() + 1
		}
	}
	buf := make([]byte, 0, capHint)
	var chunk [2048]byte
	for {
		n, rerr := f.Read(chunk[:])
		if n > 0 {
			if int64(len(buf))+int64(n) > maxBytes {
				return nil, errors.New(limitErr)
			}
			buf = append(buf, chunk[:n]...)
		}
		if rerr == io.EOF {
			return buf, nil
		}
		if rerr != nil {
			return nil, rerr
		}
	}
}

func runKeygen(args []string) error {
	flags := flag.NewFlagSet("keygen", flag.ContinueOnError)
	outPrefix := flags.String("out", "", "output path prefix (<prefix>.key and <prefix>.pub)")
	if err := parseCommandFlags(flags, args); err != nil {
		return err
	}
	if flags.NArg() != 0 || strings.TrimSpace(*outPrefix) == "" {
		return usageError("usage: talus keygen -out <prefix>\nRun 'talus keygen -h' for usage.")
	}
	res, err := generateSigningKeypair(*outPrefix)
	if err != nil {
		return err
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	return enc.Encode(res)
}

func generateSigningKeypair(prefix string) (KeygenOutput, error) {
	prefix = strings.TrimSpace(prefix)
	if prefix == "" {
		return KeygenOutput{}, errors.New("key output prefix is required")
	}
	privPath := filepath.Clean(prefix + ".key")
	pubPath := filepath.Clean(prefix + ".pub")
	for _, p := range []string{privPath, pubPath} {
		if _, err := os.Lstat(p); !os.IsNotExist(err) {
			if err != nil {
				return KeygenOutput{}, err
			}
			return KeygenOutput{}, fmt.Errorf("key file already exists: %s", p)
		}
	}
	if err := os.MkdirAll(filepath.Dir(privPath), 0700); err != nil {
		return KeygenOutput{}, err
	}

	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return KeygenOutput{}, err
	}
	keyID := keyIDForPublicKey(pub)

	privPEM := pem.EncodeToMemory(&pem.Block{
		Type:    pemPrivateKeyType,
		Headers: map[string]string{"Key-ID": keyID},
		Bytes:   priv.Seed(),
	})
	pubPEM := pem.EncodeToMemory(&pem.Block{
		Type:    pemPublicKeyType,
		Headers: map[string]string{"Key-ID": keyID},
		Bytes:   pub,
	})

	if err := writeExclusiveKeyFile(privPath, privPEM, 0600); err != nil {
		return KeygenOutput{}, err
	}
	if err := writeExclusiveKeyFile(pubPath, pubPEM, 0644); err != nil {
		_ = os.Remove(privPath)
		return KeygenOutput{}, err
	}
	if err := syncDirectory(filepath.Dir(privPath)); err != nil {
		return KeygenOutput{}, err
	}

	return KeygenOutput{
		KeyID:          keyID,
		PublicKey:      hex.EncodeToString(pub),
		PrivateKeyPath: privPath,
		PublicKeyPath:  pubPath,
	}, nil
}

func writeExclusiveKeyFile(path string, data []byte, perm os.FileMode) error {
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY|unix.O_NOFOLLOW, perm)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		_ = os.Remove(path)
		return err
	}
	if err := f.Chmod(perm); err != nil {
		f.Close()
		_ = os.Remove(path)
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		_ = os.Remove(path)
		return err
	}
	return f.Close()
}

func loadEd25519PrivateKey(path string) (ed25519.PrivateKey, error) {
	raw, err := readBoundedFile(path, maxKeyFileBytes, "private key file exceeds 8 KiB")
	if err != nil {
		return nil, err
	}
	block, _ := pem.Decode(raw)
	if block == nil || block.Type != pemPrivateKeyType {
		return nil, fmt.Errorf("expected %s PEM block", pemPrivateKeyType)
	}
	switch len(block.Bytes) {
	case ed25519.SeedSize:
		return ed25519.NewKeyFromSeed(block.Bytes), nil
	case ed25519.PrivateKeySize:
		seed := block.Bytes[:ed25519.SeedSize]
		derived := ed25519.NewKeyFromSeed(seed)
		if !bytes.Equal(derived, block.Bytes) {
			return nil, errors.New("corrupt Ed25519 private key")
		}
		return derived, nil
	default:
		return nil, errors.New("invalid Ed25519 private key length")
	}
}

func loadEd25519PublicKey(path string) (ed25519.PublicKey, error) {
	raw, err := readBoundedFile(path, maxKeyFileBytes, "public key file exceeds 8 KiB")
	if err != nil {
		return nil, err
	}
	if block, _ := pem.Decode(raw); block != nil {
		if block.Type != pemPublicKeyType || len(block.Bytes) != ed25519.PublicKeySize {
			return nil, fmt.Errorf("invalid %s PEM block", pemPublicKeyType)
		}
		pub := make(ed25519.PublicKey, ed25519.PublicKeySize)
		copy(pub, block.Bytes)
		return pub, nil
	}
	// Also support plain 64-hex public key files for operator convenience.
	trimmed := strings.TrimSpace(string(raw))
	if decoded, err := hex.DecodeString(trimmed); err == nil && len(decoded) == ed25519.PublicKeySize {
		return ed25519.PublicKey(decoded), nil
	}
	return nil, fmt.Errorf("expected %s PEM or 64-char hex public key", pemPublicKeyType)
}

func signManifestFile(dir, manifestName, privKeyPath string) (ManifestSignature, error) {
	priv, err := loadEd25519PrivateKey(privKeyPath)
	if err != nil {
		return ManifestSignature{}, err
	}
	pub := priv.Public().(ed25519.PublicKey)

	manifestPath := filepath.Join(dir, manifestName)
	size, sum, err := hashRegularFile(manifestPath)
	if err != nil {
		return ManifestSignature{}, fmt.Errorf("read %s: %w", manifestName, err)
	}
	msg := canonicalManifestSignBytes(manifestName, size, sum)
	sigBytes := ed25519.Sign(priv, msg)

	sig := ManifestSignature{
		Version:        1,
		Algorithm:      "ed25519",
		Manifest:       manifestName,
		ManifestBytes:  size,
		ManifestSHA256: sum,
		KeyID:          keyIDForPublicKey(pub),
		PublicKey:      hex.EncodeToString(pub),
		SignedAt:       time.Now().UTC().Format(time.RFC3339),
		Signature:      hex.EncodeToString(sigBytes),
	}
	encoded, err := json.MarshalIndent(sig, "", "  ")
	if err != nil {
		return ManifestSignature{}, err
	}
	encoded = append(encoded, '\n')

	sigPath := manifestPath + ".sig"
	pending := filepath.Join(dir, "."+manifestName+".sig.pending")
	f, err := os.OpenFile(pending, os.O_CREATE|os.O_TRUNC|os.O_WRONLY|unix.O_NOFOLLOW, 0644)
	if err != nil {
		return ManifestSignature{}, err
	}
	defer os.Remove(pending)
	if _, err := f.Write(encoded); err != nil {
		f.Close()
		return ManifestSignature{}, err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return ManifestSignature{}, err
	}
	if err := f.Close(); err != nil {
		return ManifestSignature{}, err
	}
	if err := os.Rename(pending, sigPath); err != nil {
		return ManifestSignature{}, err
	}
	if err := syncDirectory(dir); err != nil {
		return ManifestSignature{}, err
	}
	return sig, nil
}

func verifyManifestSignature(dir, manifestName, pubKeyPath string) (ManifestSignature, error) {
	expectedPub, err := loadEd25519PublicKey(pubKeyPath)
	if err != nil {
		return ManifestSignature{}, err
	}
	manifestPath := filepath.Join(dir, manifestName)
	actualSize, actualSum, err := hashRegularFile(manifestPath)
	if err != nil {
		return ManifestSignature{}, fmt.Errorf("read %s: %w", manifestName, err)
	}

	sigPath := manifestPath + ".sig"
	info, err := os.Lstat(sigPath)
	if err != nil {
		if os.IsNotExist(err) {
			return ManifestSignature{}, fmt.Errorf("missing detached signature %s.sig", manifestName)
		}
		return ManifestSignature{}, err
	}
	if !info.Mode().IsRegular() {
		return ManifestSignature{}, fmt.Errorf("%s.sig must be a regular file", manifestName)
	}
	rawSig, err := readBoundedFile(sigPath, maxSigFileBytes, "signature file exceeds 16 KiB")
	if err != nil {
		return ManifestSignature{}, err
	}

	var sig ManifestSignature
	if err := json.Unmarshal(rawSig, &sig); err != nil {
		return ManifestSignature{}, fmt.Errorf("parse %s.sig: %w", manifestName, err)
	}
	if sig.Version != 1 || sig.Algorithm != "ed25519" || sig.Manifest != manifestName {
		return ManifestSignature{}, errors.New("invalid detached signature metadata")
	}

	sigPub, err := hex.DecodeString(sig.PublicKey)
	if err != nil || len(sigPub) != ed25519.PublicKeySize {
		return ManifestSignature{}, errors.New("invalid signer public key in signature")
	}
	if !bytes.Equal(sigPub, expectedPub) || sig.KeyID != keyIDForPublicKey(expectedPub) {
		return ManifestSignature{}, errors.New("signature signer does not match trusted public key")
	}
	if sig.ManifestBytes != actualSize || sig.ManifestSHA256 != actualSum {
		return ManifestSignature{}, fmt.Errorf("%s digest or byte length does not match signature", manifestName)
	}

	sigBytes, err := hex.DecodeString(sig.Signature)
	if err != nil || len(sigBytes) != ed25519.SignatureSize {
		return ManifestSignature{}, errors.New("invalid Ed25519 signature bytes")
	}
	msg := canonicalManifestSignBytes(manifestName, actualSize, actualSum)
	if !ed25519.Verify(expectedPub, msg, sigBytes) {
		return ManifestSignature{}, errors.New("Ed25519 signature verification failed")
	}
	return sig, nil
}

func signPackDirectory(packDir, privKeyPath string) (ManifestSignature, error) {
	if err := verifyPack(packDir); err != nil {
		return ManifestSignature{}, fmt.Errorf("verify trip pack before signing: %w", err)
	}
	return signManifestFile(packDir, packManifestName, privKeyPath)
}

func verifySignedPackDirectory(packDir, pubKeyPath string) error {
	if strings.TrimSpace(pubKeyPath) != "" {
		if _, err := verifyManifestSignature(packDir, packManifestName, pubKeyPath); err != nil {
			return err
		}
	}
	return verifyPack(packDir)
}

func signCollectionDirectory(collectionDir, privKeyPath string) (ManifestSignature, error) {
	if _, _, err := verifyCollectionDir(collectionDir); err != nil {
		return ManifestSignature{}, fmt.Errorf("verify collection before signing: %w", err)
	}
	return signManifestFile(collectionDir, collectionManifestName, privKeyPath)
}
