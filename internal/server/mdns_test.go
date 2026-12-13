package server

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func buildDNSQueryPacket(t *testing.T, id uint16, qname string, qtype uint16, unicast bool) []byte {
	t.Helper()
	pkt := make([]byte, 12)
	binary.BigEndian.PutUint16(pkt[0:2], id)
	binary.BigEndian.PutUint16(pkt[4:6], 1) // QDCOUNT = 1
	nameBytes, err := encodeDNSName(qname)
	if err != nil {
		t.Fatal(err)
	}
	pkt = append(pkt, nameBytes...)
	var tail [4]byte
	binary.BigEndian.PutUint16(tail[0:2], qtype)
	qclass := dnsClassIN
	if unicast {
		qclass |= 0x8000
	}
	binary.BigEndian.PutUint16(tail[2:4], qclass)
	pkt = append(pkt, tail[:]...)
	return pkt
}

func TestMDNSResponderWireProtocolAndAdversarialPackets(t *testing.T) {
	serverConn, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	clientConn, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		serverConn.Close()
		t.Fatal(err)
	}
	defer clientConn.Close()

	responder := &mdnsResponder{
		port:  8090,
		ipv4s: []net.IP{net.IPv4(192, 168, 88, 10)},
		txt:   buildMDNSTXT(true),
		done:  make(chan struct{}),
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	responder.startOnPacketConn(ctx, serverConn, clientConn.LocalAddr().(*net.UDPAddr))

	readPacket := func() []byte {
		t.Helper()
		buf := make([]byte, 4096)
		if err := clientConn.SetReadDeadline(time.Now().Add(2 * time.Second)); err != nil {
			t.Fatal(err)
		}
		n, _, err := clientConn.ReadFrom(buf)
		if err != nil {
			t.Fatal(err)
		}
		return bytes.Clone(buf[:n])
	}

	// 1. Verify startup announcement arrives with A, PTR, SRV, and TXT records.
	announce := readPacket()
	if !bytes.Contains(announce, []byte{192, 168, 88, 10}) || !bytes.Contains(announce, []byte("pack=/trip-pack/manifest.json")) {
		t.Fatalf("startup announcement missing LAN IP or pack TXT metadata (%d bytes)", len(announce))
	}

	// 2. Send adversarial packets (truncated + DNS compression pointer self-loop) -> must not crash or block.
	_, _ = clientConn.WriteTo([]byte{0x00, 0x01, 0x00}, serverConn.LocalAddr())
	loopPacket := []byte{
		0x12, 0x34, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
		0xc0, 0x0c, // compression pointer jumping back to offset 12 forever
		0x00, 0x01, 0x00, 0x01,
	}
	_, _ = clientConn.WriteTo(loopPacket, serverConn.LocalAddr())

	// 3. Query A record for talus.local. and verify exact response ID, AA flag, and 192.168.88.10 RDATA.
	aQuery := buildDNSQueryPacket(t, 0x4242, "TALUS.LOCAL.", dnsTypeA, true)
	if _, err := clientConn.WriteTo(aQuery, serverConn.LocalAddr()); err != nil {
		t.Fatal(err)
	}
	aReply := readPacket()
	if binary.BigEndian.Uint16(aReply[0:2]) != 0x4242 || binary.BigEndian.Uint16(aReply[2:4]) != dnsFlagResponseAA {
		t.Fatalf("unexpected A reply header: %x", aReply[:12])
	}
	name, next, err := decodeDNSName(aReply, 12)
	if err != nil || name != "talus.local." {
		t.Fatalf("decoded answer name = %q, err = %v", name, err)
	}
	rdlen := binary.BigEndian.Uint16(aReply[next+8 : next+10])
	rdata := aReply[next+10 : next+10+int(rdlen)]
	if !bytes.Equal(rdata, []byte{192, 168, 88, 10}) {
		t.Fatalf("A record RDATA = %v, want 192.168.88.10", rdata)
	}

	// 4. Query PTR for _http._tcp.local. and verify service discovery records.
	ptrQuery := buildDNSQueryPacket(t, 0x5151, "_http._tcp.local.", dnsTypePTR, true)
	if _, err := clientConn.WriteTo(ptrQuery, serverConn.LocalAddr()); err != nil {
		t.Fatal(err)
	}
	ptrReply := readPacket()
	anCount := binary.BigEndian.Uint16(ptrReply[6:8])
	arCount := binary.BigEndian.Uint16(ptrReply[10:12])
	if anCount != 1 || arCount < 2 {
		t.Fatalf("PTR reply counts: answers=%d additionals=%d", anCount, arCount)
	}

	// 5. Closing responder emits a goodbye packet (TTL=0).
	if err := responder.Close(); err != nil {
		t.Fatal(err)
	}
	bye := readPacket()
	_, byeNext, err := decodeDNSName(bye, 12)
	if err != nil {
		t.Fatal(err)
	}
	byeTTL := binary.BigEndian.Uint32(bye[byeNext+4 : byeNext+8])
	if byeTTL != 0 {
		t.Fatalf("goodbye announcement TTL = %d, want 0", byeTTL)
	}
}

func TestDiscoveryOptInDefaultAndHotspotFallbackMetadata(t *testing.T) {
	root := t.TempDir()

	// Default: mDNS disabled, loopback warning surfaced cleanly.
	defaultSrv := handlerWithOptions(root, "", map[string]string{"PACK": "/trip-pack/manifest.json"}, serveOptions{
		ListenAddr:  "127.0.0.1:8090",
		MDNSEnabled: false,
	})
	rec := httptest.NewRecorder()
	defaultSrv.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/discovery", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/discovery = %d", rec.Code)
	}
	var disabled DiscoveryInfo
	if err := json.Unmarshal(rec.Body.Bytes(), &disabled); err != nil {
		t.Fatal(err)
	}
	if disabled.MDNSEnabled || disabled.MDNSActive || disabled.MDNSStatus != "disabled" || !disabled.LoopbackOnly {
		t.Fatalf("unexpected default discovery state: %+v", disabled)
	}

	// LAN bind with mDNS enabled: surfaces talus.local URL + explicit LAN IP fallback for multicast-filtering hotspots.
	lanSrv := handlerWithOptions(root, "", map[string]string{"PACK": "/trip-pack/manifest.json"}, serveOptions{
		ListenAddr:  "192.168.4.1:8090",
		MDNSEnabled: true,
	})
	lanRec := httptest.NewRecorder()
	lanSrv.ServeHTTP(lanRec, httptest.NewRequest(http.MethodGet, "/api/discovery", nil))
	var lanInfo DiscoveryInfo
	if err := json.Unmarshal(lanRec.Body.Bytes(), &lanInfo); err != nil {
		t.Fatal(err)
	}
	if !lanInfo.MDNSEnabled || lanInfo.MDNSURL != "http://talus.local:8090" || lanInfo.LoopbackOnly {
		t.Fatalf("unexpected LAN discovery state: %+v", lanInfo)
	}
	if len(lanInfo.LANURLs) != 1 || lanInfo.LANURLs[0] != "http://192.168.4.1:8090" {
		t.Fatalf("expected explicit LAN URL fallback, got %+v", lanInfo.LANURLs)
	}
	if lanInfo.ManualConnection.PackManifestURL != "http://192.168.4.1:8090/trip-pack/manifest.json" ||
		!strings.Contains(lanInfo.ManualConnection.HotspotFallbackHint, "multicast") {
		t.Fatalf("unexpected manual connection metadata: %+v", lanInfo.ManualConnection)
	}
}
