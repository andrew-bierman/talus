package server

import (
	"bytes"
	"encoding/binary"
	"slices"
	"strings"
	"testing"
)

func TestBuildMDNSTXTAndRecords(t *testing.T) {
	noPack := buildMDNSTXT(false)
	if slices.Contains(noPack, "pack=/trip-pack/manifest.json") {
		t.Fatalf("did not expect pack entry when hasPack=false: %v", noPack)
	}
	withPack := buildMDNSTXT(true)
	if !slices.Contains(withPack, "pack=/trip-pack/manifest.json") {
		t.Fatalf("expected pack entry when hasPack=true: %v", withPack)
	}

	ptr, err := ptrRecord(mdnsHTTPService, mdnsInstanceHTTP, mdnsDefaultTTL)
	if err != nil || ptr.rtype != dnsTypePTR || ptr.class != dnsClassIN || ptr.ttl != mdnsDefaultTTL {
		t.Fatalf("unexpected ptrRecord: (%+v, %v)", ptr, err)
	}

	srv, err := srvRecord(mdnsInstanceHTTP, mdnsDomainFQDN, 8090, mdnsDefaultTTL)
	if err != nil || srv.rtype != dnsTypeSRV || srv.class != dnsClassCacheFlush {
		t.Fatalf("unexpected srvRecord: (%+v, %v)", srv, err)
	}
	if gotPort := binary.BigEndian.Uint16(srv.rdata[4:6]); gotPort != 8090 {
		t.Fatalf("srv port = %d, want 8090", gotPort)
	}

	// Empty or >255-byte TXT strings are skipped; all-skipped encodes single [0] byte
	emptyTXT := txtRecord(mdnsInstanceHTTP, []string{"", strings.Repeat("x", 256)}, mdnsDefaultTTL)
	if !bytes.Equal(emptyTXT.rdata, []byte{0}) {
		t.Fatalf("expected [0] rdata for skipped TXT entries, got %v", emptyTXT.rdata)
	}

	txt := txtRecord(mdnsInstanceHTTP, withPack, mdnsDefaultTTL)
	if txt.rtype != dnsTypeTXT || len(txt.rdata) == 0 {
		t.Fatalf("unexpected txtRecord: %+v", txt)
	}

	pkt, err := encodeDNSResponse(0x1234, 0, nil, []dnsResourceRecord{ptr}, []dnsResourceRecord{srv, txt})
	if err != nil {
		t.Fatalf("encodeDNSResponse: %v", err)
	}
	if binary.BigEndian.Uint16(pkt[0:2]) != 0x1234 ||
		binary.BigEndian.Uint16(pkt[2:4]) != dnsFlagResponseAA ||
		binary.BigEndian.Uint16(pkt[6:8]) != 1 ||
		binary.BigEndian.Uint16(pkt[10:12]) != 2 {
		t.Fatalf("unexpected DNS response header: %x", pkt[:12])
	}
}
