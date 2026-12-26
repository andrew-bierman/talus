package server

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"strings"
	"sync"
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

type mdnsRecord struct {
	name  string
	rtype uint16
	class uint16
	ttl   uint32
	rdata []byte
}

func parseMDNSPacket(t *testing.T, pkt []byte) (questions int, records []mdnsRecord) {
	t.Helper()
	questions = int(binary.BigEndian.Uint16(pkt[4:6]))
	total := int(binary.BigEndian.Uint16(pkt[6:8])) + int(binary.BigEndian.Uint16(pkt[10:12]))
	offset := 12
	for i := range questions + total {
		name, next, err := decodeDNSName(pkt, offset)
		if err != nil {
			t.Fatal(err)
		}
		if i < questions {
			offset = next + 4
			continue
		}
		offset = next + 10 + int(binary.BigEndian.Uint16(pkt[next+8:]))
		records = append(records, mdnsRecord{
			name, binary.BigEndian.Uint16(pkt[next:]), binary.BigEndian.Uint16(pkt[next+2:]), binary.BigEndian.Uint32(pkt[next+4:]), pkt[next+10 : offset],
		})
	}
	return questions, records
}

// The announcement and the goodbye must cover every record a client may have
// cached, or a restarted rig keeps being reached through the old ones.
func requireEveryServiceRecord(t *testing.T, pkt []byte, ttl uint32) {
	t.Helper()
	_, records := parseMDNSPacket(t, pkt)
	seen := map[string]bool{}
	for _, rec := range records {
		seen[fmt.Sprint(rec.name, rec.rtype)] = true
		if rec.ttl != ttl {
			t.Errorf("%s type %d TTL = %d, want %d", rec.name, rec.rtype, rec.ttl, ttl)
		}
	}
	for _, want := range []string{
		fmt.Sprint(mdnsDomainFQDN, dnsTypeA), fmt.Sprint(mdnsHTTPService, dnsTypePTR), fmt.Sprint(mdnsTalusService, dnsTypePTR),
		fmt.Sprint(mdnsInstanceHTTP, dnsTypeSRV), fmt.Sprint(mdnsInstanceHTTP, dnsTypeTXT),
		fmt.Sprint(mdnsInstanceTalus, dnsTypeSRV), fmt.Sprint(mdnsInstanceTalus, dnsTypeTXT),
	} {
		if !seen[want] {
			t.Errorf("packet has no %s record", want)
		}
	}
}

// Real multicast, confined to the loopback interface.
func TestMDNSAdvertiserFollowsLinks(t *testing.T) {
	loopback, err := net.InterfaceByIndex(1)
	if err != nil || loopback.Flags&net.FlagLoopback == 0 {
		t.Skipf("interface 1 is not loopback: %v", err)
	}
	peer, err := listenMDNS(loopback)
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()

	var mu sync.Mutex
	var present []lanLink
	setAddress := func(ips ...net.IP) {
		mu.Lock()
		defer mu.Unlock()
		present = nil
		if len(ips) > 0 {
			present = []lanLink{{iface: *loopback, ipv4s: ips}}
		}
	}
	advertiser := &mdnsAdvertiser{
		port: 8090, txt: buildMDNSTXT(false), listen: listenMDNS, interval: 10 * time.Millisecond,
		links: func() []lanLink {
			mu.Lock()
			defer mu.Unlock()
			return present
		},
	}
	status := func() string {
		return buildDiscoveryInfo("0.0.0.0:8090", true, advertiser, false).MDNSStatus
	}
	nextFromRig := func() []byte {
		t.Helper()
		buf := make([]byte, 9000)
		_ = peer.SetReadDeadline(time.Now().Add(5 * time.Second))
		for {
			n, _, err := peer.ReadFrom(buf)
			if err != nil {
				t.Fatal(err)
			}
			if binary.BigEndian.Uint16(buf[2:4]) == dnsFlagResponseAA && bytes.Contains(buf[:n], []byte("\x05talus\x05local")) {
				return bytes.Clone(buf[:n])
			}
		}
	}
	address := func(pkt []byte) string {
		_, records := parseMDNSPacket(t, pkt)
		return net.IP(records[0].rdata).String()
	}

	// The server starts before the network does.
	advertiser.start(t.Context())
	defer advertiser.Close()
	if got := status(); got != "degraded" {
		t.Fatalf("status without a network = %q", got)
	}
	first, renewed := net.IPv4(192, 0, 2, 10).To4(), net.IPv4(192, 0, 2, 77).To4()
	setAddress(first)
	announce := nextFromRig()
	requireEveryServiceRecord(t, announce, mdnsDefaultTTL)
	if got := address(announce); got != first.String() {
		t.Fatalf("announced %s, want %s", got, first)
	}
	eventually(t, "advertising status", func() bool { return status() == "advertising" })

	// A DHCP renewal withdraws the old address and announces the new one.
	setAddress(renewed)
	bye := nextFromRig()
	requireEveryServiceRecord(t, bye, 0)
	if got := address(bye); got != first.String() {
		t.Fatalf("withdrew %s, want %s", got, first)
	}
	if got := address(nextFromRig()); got != renewed.String() {
		t.Fatalf("announced %s after renewal, want %s", got, renewed)
	}
	if _, err := peer.WriteTo(buildDNSQueryPacket(t, 0, mdnsDomainFQDN, dnsTypeA, false), mdnsGroup); err != nil {
		t.Fatal(err)
	}
	if got := address(nextFromRig()); got != renewed.String() {
		t.Fatalf("answered %s after renewal, want %s", got, renewed)
	}

	setAddress()
	requireEveryServiceRecord(t, nextFromRig(), 0)
	eventually(t, "degraded status", func() bool { return status() == "degraded" })
}

func TestMDNSAnswersOrdinaryDNSResolvers(t *testing.T) {
	conn, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	responder := &mdnsResponder{port: 8090, ipv4s: []net.IP{net.IPv4(192, 168, 88, 10)}, txt: buildMDNSTXT(false), done: make(chan struct{})}
	responder.startOnPacketConn(t.Context(), conn, nil)
	defer responder.Close()

	resolver := &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "udp4", conn.LocalAddr().String())
	}}
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	ips, err := resolver.LookupIP(ctx, "ip4", mdnsDomainFQDN)
	if err != nil || len(ips) != 1 || !ips[0].Equal(responder.ipv4s[0]) {
		t.Errorf("resolve %s = %v, %v", mdnsDomainFQDN, ips, err)
	}
	_, services, err := resolver.LookupSRV(ctx, "", "", mdnsInstanceTalus)
	if err != nil || len(services) != 1 || services[0].Port != 8090 {
		t.Errorf("resolve %s = %v, %v", mdnsInstanceTalus, services, err)
	}

	reply, unicast := responder.handlePacket(buildDNSQueryPacket(t, 7, mdnsTalusService, dnsTypePTR, false), &net.UDPAddr{Port: 40000})
	if !unicast {
		t.Fatal("a one-shot query must be answered directly")
	}
	_, records := parseMDNSPacket(t, reply)
	for _, rec := range records {
		if rec.class != dnsClassIN || rec.ttl > mdnsLegacyTTL {
			t.Errorf("%s type %d has class %#x and TTL %d", rec.name, rec.rtype, rec.class, rec.ttl)
		}
	}
}

func TestServeTakesThePortBeforeAdvertising(t *testing.T) {
	bin := buildTestBinary(t, "")
	busy, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer busy.Close()
	// On a loopback address the advertiser only logs why it stays quiet.
	out, err := exec.Command(bin, "serve", "-mdns", "-library", t.TempDir(), "-state", t.TempDir(), "-listen", busy.Addr().String()).CombinedOutput()
	if err == nil || !strings.Contains(string(out), "address already in use") || strings.Contains(string(out), "mDNS") {
		t.Fatalf("serve on a busy port = %v:\n%s", err, out)
	}
}

func TestManualConnectionURLMatchesIPv6Bind(t *testing.T) {
	for listen, want := range map[string]string{
		"[::1]:8090": "http://[::1]:8090", "[fd00:9::1]:8090": "http://[fd00:9::1]:8090", "127.0.0.1:8090": "http://127.0.0.1:8090",
	} {
		if got := buildDiscoveryInfo(listen, false, nil, false).ManualConnection.PrimaryURL; got != want {
			t.Errorf("primary URL for %s = %s, want %s", listen, got, want)
		}
	}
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
	requireEveryServiceRecord(t, announce, mdnsDefaultTTL)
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
	questions, records := parseMDNSPacket(t, aReply)
	if questions != 1 || len(records) != 1 || records[0].name != mdnsDomainFQDN || !bytes.Equal(records[0].rdata, []byte{192, 168, 88, 10}) {
		t.Fatalf("A reply = %d questions, %+v, want 192.168.88.10", questions, records)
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
	requireEveryServiceRecord(t, readPacket(), 0)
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

func FuzzMDNSHandlePacket(f *testing.F) {
	responder := &mdnsResponder{port: 8090, ipv4s: []net.IP{net.IPv4(192, 168, 88, 10)}, txt: buildMDNSTXT(true)}
	f.Add([]byte("\x00\x01\x00\x00\x00\x02\x00\x00\x00\x00\x00\x00\x05talus\x05local\x00\x00\x01\x00\x01\xc0\x0c\x00\xff\x80\x01"))
	f.Fuzz(func(t *testing.T, pkt []byte) {
		for _, port := range []int{mdnsPort, 40000} {
			reply, _ := responder.handlePacket(pkt, &net.UDPAddr{Port: port})
			if len(reply) > 0 {
				parseMDNSPacket(t, reply)
			}
		}
	})
}
