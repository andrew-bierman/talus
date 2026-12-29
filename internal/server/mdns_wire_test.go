package server

import (
	"bytes"
	"strings"
	"testing"
)

func TestEncodeAndDecodeDNSName(t *testing.T) {
	// Root / empty encodes to single zero byte
	root, err := encodeDNSName(" ")
	if err != nil || !bytes.Equal(root, []byte{0}) {
		t.Fatalf("encodeDNSName(empty) = (%v, %v), want [0]", root, err)
	}

	// Valid FQDN round-trips cleanly
	wire, err := encodeDNSName("talus.local.")
	if err != nil {
		t.Fatalf("encodeDNSName(talus.local.): %v", err)
	}
	decoded, next, err := decodeDNSName(wire, 0)
	if err != nil || decoded != "talus.local." || next != len(wire) {
		t.Fatalf("decodeDNSName = (%q, %d, %v), want (%q, %d, nil)", decoded, next, err, "talus.local.", len(wire))
	}

	// Compression pointer round-trip: prefix "local." at 0, then "talus" + pointer to 0
	pkt := []byte{5, 'l', 'o', 'c', 'a', 'l', 0, 5, 't', 'a', 'l', 'u', 's', 0xc0, 0x00}
	compressed, nextOff, err := decodeDNSName(pkt, 7)
	if err != nil || compressed != "talus.local." || nextOff != 15 {
		t.Fatalf("compressed decode = (%q, %d, %v)", compressed, nextOff, err)
	}

	// Invalid label shapes rejected by encodeDNSName
	for _, bad := range []string{"a..b", strings.Repeat("a", 64) + ".local", strings.Repeat("a.", 130) + "local"} {
		if _, err := encodeDNSName(bad); err == nil {
			t.Fatalf("expected error encoding invalid DNS name %q", bad)
		}
	}

	// Adversarial packets rejected by decodeDNSName
	badPackets := []struct {
		name  string
		pkt   []byte
		start int
	}{
		{"offset out of range", []byte{0}, 1},
		{"truncated label", []byte{3, 'a', 'b'}, 0},
		{"truncated pointer", []byte{0xc0}, 0},
		{"self-pointing pointer", []byte{0xc0, 0x00}, 0},
		{"two-node pointer loop", []byte{0xc0, 0x02, 0xc0, 0x00}, 0},
		{"unsupported label bits", []byte{0x40, 0}, 0},
	}
	for _, tc := range badPackets {
		t.Run(tc.name, func(t *testing.T) {
			if _, _, err := decodeDNSName(tc.pkt, tc.start); err == nil {
				t.Fatalf("expected decodeDNSName error for %s", tc.name)
			}
		})
	}
}

func TestParseListenHostPort(t *testing.T) {
	cases := []struct {
		in           string
		wantHost     string
		wantPort     uint16
		wantLoopback bool
	}{
		{"", "127.0.0.1", 8090, true},
		{"localhost:9000", "localhost", 9000, true},
		{"[::1]:8123", "::1", 8123, true},
		{"0.0.0.0:8080", "0.0.0.0", 8080, false},
		{"192.168.4.1:70000", "192.168.4.1", 8090, false},
		{"not-host-port", "127.0.0.1", 8090, true},
	}
	for _, tc := range cases {
		host, port, loopback := parseListenHostPort(tc.in)
		if host != tc.wantHost || port != tc.wantPort || loopback != tc.wantLoopback {
			t.Fatalf("parseListenHostPort(%q) = (%q, %d, %v), want (%q, %d, %v)",
				tc.in, host, port, loopback, tc.wantHost, tc.wantPort, tc.wantLoopback)
		}
	}
}
