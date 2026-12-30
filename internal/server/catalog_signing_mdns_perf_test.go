package server

import (
	"encoding/binary"
	"net"
	"testing"
)

func TestPerfCatalogCloneIsolation(t *testing.T) {
	first := curatedWesternUSCatalog()
	first[0].Installed = true
	first[0].InstalledLayers = append(first[0].InstalledLayers, "basemap")
	first[0].Datasets[0].Installed = true

	second := curatedWesternUSCatalog()
	if second[0].Installed || len(second[0].InstalledLayers) != 0 || second[0].Datasets[0].Installed {
		t.Fatalf("curatedWesternUSCatalog leaked mutation across calls: %+v", second[0])
	}
}

func TestPerfMDNSIgnoreUnrelatedQueryZeroAllocs(t *testing.T) {
	r := &mdnsResponder{
		port:  8090,
		ipv4s: []net.IP{net.IPv4(192, 168, 4, 1)},
		txt:   buildMDNSTXT(true),
	}
	qname, err := encodeDNSName("printer._ipp._tcp.local.")
	if err != nil {
		t.Fatalf("encodeDNSName: %v", err)
	}
	pkt := make([]byte, 12+len(qname)+4)
	binary.BigEndian.PutUint16(pkt[4:6], 1) // QDCOUNT=1
	copy(pkt[12:], qname)
	binary.BigEndian.PutUint16(pkt[12+len(qname):], dnsTypePTR)
	binary.BigEndian.PutUint16(pkt[12+len(qname)+2:], dnsClassIN)
	src := &net.UDPAddr{IP: net.IPv4(192, 168, 4, 22), Port: mdnsPort}

	allocs := testing.AllocsPerRun(100, func() {
		reply, unicast := r.handlePacket(pkt, src)
		if len(reply) != 0 || unicast {
			t.Fatalf("unexpected reply for unrelated mDNS query: len=%d unicast=%v", len(reply), unicast)
		}
	})
	if allocs != 0 {
		t.Fatalf("expected 0 allocs/op ignoring unrelated mDNS query, got %.1f", allocs)
	}
}

func TestPerfCanonicalManifestSignBytesExact(t *testing.T) {
	got := string(canonicalManifestSignBytes("manifest.json", 4096, "deadbeef"))
	want := "talus-manifest-sig-v1\nmanifest=manifest.json\nbytes=4096\nsha256=deadbeef\n"
	if got != want {
		t.Fatalf("canonicalManifestSignBytes = %q, want %q", got, want)
	}
}
