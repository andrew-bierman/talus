package server

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"log"
	"net"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	mdnsHostname      = "talus.local"
	mdnsDomainFQDN    = "talus.local."
	mdnsHTTPService   = "_http._tcp.local."
	mdnsTalusService  = "_talus._tcp.local."
	mdnsDNSSDMeta     = "_services._dns-sd._udp.local."
	mdnsInstanceHTTP  = "Talus._http._tcp.local."
	mdnsInstanceTalus = "Talus._talus._tcp.local."
	mdnsMulticastIPv4 = "224.0.0.251:5353"
	mdnsDefaultTTL    = 120

	dnsTypeA   uint16 = 1
	dnsTypePTR uint16 = 12
	dnsTypeTXT uint16 = 16
	dnsTypeAAAA uint16 = 28
	dnsTypeSRV uint16 = 33
	dnsTypeANY uint16 = 255

	dnsClassIN         uint16 = 1
	dnsClassCacheFlush uint16 = 0x8001
	dnsFlagResponseAA  uint16 = 0x8400
)

type ManualConnectionInfo struct {
	PrimaryURL          string `json:"primaryUrl"`
	PackManifestURL     string `json:"packManifestUrl,omitempty"`
	OpenAPIURL          string `json:"openApiUrl"`
	HotspotFallbackHint string `json:"hotspotFallbackHint"`
}

type DiscoveryInfo struct {
	Hostname         string               `json:"hostname"`
	MDNSEnabled      bool                 `json:"mdnsEnabled"`
	MDNSActive       bool                 `json:"mdnsActive"`
	MDNSStatus       string               `json:"mdnsStatus" enum:"disabled,advertising,degraded"`
	MDNSURL          string               `json:"mdnsUrl,omitempty"`
	MDNSNote         string               `json:"mdnsNote,omitempty"`
	ListenAddress    string               `json:"listenAddress"`
	LoopbackOnly     bool                 `json:"loopbackOnly"`
	LANURLs          []string             `json:"lanUrls"`
	ManualConnection ManualConnectionInfo `json:"manualConnection"`
}

type mdnsResponder struct {
	mu       sync.RWMutex
	port     uint16
	ipv4s    []net.IP
	ipv6s    []net.IP
	txt      []string
	conn     net.PacketConn
	mcastDst *net.UDPAddr
	active   bool
	note     string
	cancel   context.CancelFunc
	done     chan struct{}
}

func envMDNSEnabled() bool {
	v := strings.ToLower(strings.TrimSpace(os.Getenv("TALUS_MDNS")))
	return v == "1" || v == "true" || v == "yes" || v == "on"
}

func parseListenHostPort(listenAddr string) (string, uint16, bool) {
	if strings.TrimSpace(listenAddr) == "" {
		listenAddr = "127.0.0.1:8090"
	}
	host, portStr, err := net.SplitHostPort(listenAddr)
	if err != nil {
		return "127.0.0.1", 8090, true
	}
	p, err := strconv.Atoi(portStr)
	if err != nil || p <= 0 || p > 65535 {
		p = 8090
	}
	if host == "" || host == "0.0.0.0" || host == "::" {
		return host, uint16(p), false
	}
	ip := net.ParseIP(host)
	if ip != nil && ip.IsLoopback() {
		return host, uint16(p), true
	}
	if strings.EqualFold(host, "localhost") {
		return host, uint16(p), true
	}
	return host, uint16(p), false
}

func detectLANAddresses(bindHost string) ([]net.IP, []net.IP) {
	if ip := net.ParseIP(bindHost); ip != nil && !ip.IsUnspecified() {
		if ip.IsLoopback() {
			return nil, nil
		}
		if v4 := ip.To4(); v4 != nil {
			return []net.IP{v4}, nil
		}
		return nil, []net.IP{ip}
	}

	ifaces, err := net.Interfaces()
	if err != nil {
		return nil, nil
	}
	var v4s, v6s []net.IP
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, raw := range addrs {
			var ip net.IP
			switch v := raw.(type) {
			case *net.IPNet:
				ip = v.IP
			case *net.IPAddr:
				ip = v.IP
			}
			if ip == nil || ip.IsLoopback() || ip.IsUnspecified() {
				continue
			}
			if v4 := ip.To4(); v4 != nil {
				if v4.IsLinkLocalUnicast() {
					continue
				}
				v4s = append(v4s, v4)
			} else if ip.IsGlobalUnicast() || ip.IsPrivate() {
				v6s = append(v6s, ip)
			}
		}
	}
	return v4s, v6s
}

func buildDiscoveryInfo(listenAddr string, mdnsEnabled bool, responder *mdnsResponder, hasPack bool) DiscoveryInfo {
	bindHost, port, loopbackOnly := parseListenHostPort(listenAddr)
	v4s, _ := detectLANAddresses(bindHost)
	lanURLs := make([]string, 0, len(v4s))
	for _, ip := range v4s {
		lanURLs = append(lanURLs, fmt.Sprintf("http://%s:%d", ip.String(), port))
	}

	primaryURL := fmt.Sprintf("http://127.0.0.1:%d", port)
	if len(lanURLs) > 0 {
		primaryURL = lanURLs[0]
	} else if !loopbackOnly && bindHost != "" && bindHost != "0.0.0.0" && bindHost != "::" {
		primaryURL = fmt.Sprintf("http://%s:%d", bindHost, port)
	}

	info := DiscoveryInfo{
		Hostname:      mdnsHostname,
		MDNSEnabled:   mdnsEnabled,
		MDNSActive:    false,
		MDNSStatus:    "disabled",
		ListenAddress: listenAddr,
		LoopbackOnly:  loopbackOnly,
		LANURLs:       lanURLs,
	}

	if mdnsEnabled {
		info.MDNSURL = fmt.Sprintf("http://%s:%d", mdnsHostname, port)
		if responder != nil {
			responder.mu.RLock()
			info.MDNSActive = responder.active
			info.MDNSNote = responder.note
			responder.mu.RUnlock()
		}
		if info.MDNSActive {
			info.MDNSStatus = "advertising"
		} else {
			info.MDNSStatus = "degraded"
			if info.MDNSNote == "" && loopbackOnly {
				info.MDNSNote = "Server is bound to loopback; bind a LAN interface (e.g. -listen 0.0.0.0:8090) so LAN devices can reach talus.local."
			}
		}
	} else {
		info.MDNSNote = "mDNS advertisement is opt-in; pass -mdns or set TALUS_MDNS=true to advertise talus.local."
	}

	hint := "If your phone hotspot or travel router filters multicast UDP 5353 or isolates Wi-Fi clients, connect directly using a LAN URL instead of talus.local."
	if loopbackOnly {
		hint = "Server is bound to loopback only; restart with -listen <lan-ip>:8090 or TALUS_BIND=<lan-ip> before connecting external devices."
	}
	packURL := ""
	if hasPack {
		packURL = primaryURL + "/trip-pack/manifest.json"
	}
	info.ManualConnection = ManualConnectionInfo{
		PrimaryURL:          primaryURL,
		PackManifestURL:     packURL,
		OpenAPIURL:          primaryURL + "/openapi.json",
		HotspotFallbackHint: hint,
	}
	return info
}

func startMDNSAdvertiser(ctx context.Context, listenAddr string, hasPack bool) *mdnsResponder {
	bindHost, port, loopbackOnly := parseListenHostPort(listenAddr)
	r := &mdnsResponder{
		port: port,
		txt:  buildMDNSTXT(hasPack),
		done: make(chan struct{}),
	}
	if loopbackOnly {
		r.note = "mDNS skipped because server is bound to loopback only; use a LAN bind address for talus.local discovery."
		close(r.done)
		log.Printf("mDNS warning: %s", r.note)
		return r
	}
	v4s, v6s := detectLANAddresses(bindHost)
	if len(v4s) == 0 && len(v6s) == 0 {
		r.note = "no active non-loopback LAN interface detected for mDNS advertisement; use manual URL fallback."
		close(r.done)
		log.Printf("mDNS warning: %s", r.note)
		return r
	}
	r.ipv4s = v4s
	r.ipv6s = v6s

	mcastAddr, err := net.ResolveUDPAddr("udp4", mdnsMulticastIPv4)
	if err != nil {
		r.note = fmt.Sprintf("resolve mDNS multicast group: %v", err)
		close(r.done)
		return r
	}
	conn, err := net.ListenMulticastUDP("udp4", nil, mcastAddr)
	if err != nil {
		r.note = fmt.Sprintf("bind UDP 5353 unavailable (%v); clients can connect via manual LAN URL", err)
		close(r.done)
		log.Printf("mDNS fallback: %s", r.note)
		return r
	}
	_ = conn.SetReadBuffer(64 << 10)
	r.startOnPacketConn(ctx, conn, mcastAddr)
	log.Printf("Advertising http://%s:%d via mDNS", mdnsHostname, port)
	return r
}

func (r *mdnsResponder) startOnPacketConn(ctx context.Context, conn net.PacketConn, announceDst net.Addr) {
	runCtx, cancel := context.WithCancel(ctx)
	r.mu.Lock()
	r.conn = conn
	if udpDst, ok := announceDst.(*net.UDPAddr); ok {
		r.mcastDst = udpDst
	}
	r.active = true
	r.note = fmt.Sprintf("advertising %s on port %d", mdnsHostname, r.port)
	r.cancel = cancel
	r.mu.Unlock()

	if announceDst != nil {
		if pkt, err := r.buildAnnouncement(mdnsDefaultTTL); err == nil {
			_, _ = conn.WriteTo(pkt, announceDst)
		}
	}

	go func() {
		defer close(r.done)
		buf := make([]byte, 9000)
		for {
			_ = conn.SetReadDeadline(time.Now().Add(250 * time.Millisecond))
			n, src, err := conn.ReadFrom(buf)
			if runCtx.Err() != nil {
				return
			}
			if err != nil {
				var netErr net.Error
				if errors.As(err, &netErr) && netErr.Timeout() {
					continue
				}
				return
			}
			reply, unicast := r.handlePacket(buf[:n], src)
			if len(reply) == 0 {
				continue
			}
			dst := src
			if !unicast && announceDst != nil {
				dst = announceDst
			}
			_, _ = conn.WriteTo(reply, dst)
		}
	}()
}

func (r *mdnsResponder) Close() error {
	r.mu.Lock()
	cancel := r.cancel
	conn := r.conn
	dst := r.mcastDst
	wasActive := r.active
	r.active = false
	r.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if wasActive && conn != nil && dst != nil {
		if bye, err := r.buildAnnouncement(0); err == nil {
			_, _ = conn.WriteTo(bye, dst)
		}
	}
	var closeErr error
	if conn != nil {
		closeErr = conn.Close()
	}
	if r.done != nil {
		<-r.done
	}
	return closeErr
}

func buildMDNSTXT(hasPack bool) []string {
	txt := []string{"path=/", "openapi=/openapi.json", "app=talus"}
	if hasPack {
		txt = append(txt, "pack=/trip-pack/manifest.json")
	}
	return txt
}

type dnsQuestion struct {
	name    string
	qtype   uint16
	qclass  uint16
	unicast bool
}

type dnsResourceRecord struct {
	name  string
	rtype uint16
	class uint16
	ttl   uint32
	rdata []byte
}

func (r *mdnsResponder) handlePacket(pkt []byte, src net.Addr) ([]byte, bool) {
	if len(pkt) < 12 {
		return nil, false
	}
	id := binary.BigEndian.Uint16(pkt[0:2])
	flags := binary.BigEndian.Uint16(pkt[2:4])
	// Ignore responses (QR=1) or non-standard opcodes.
	if flags&0x8000 != 0 || (flags&0x7800) != 0 {
		return nil, false
	}
	qdCount := int(binary.BigEndian.Uint16(pkt[4:6]))
	if qdCount <= 0 || qdCount > 64 {
		return nil, false
	}

	offset := 12
	var questions []dnsQuestion
	for i := 0; i < qdCount; i++ {
		name, next, err := decodeDNSName(pkt, offset)
		if err != nil || next+4 > len(pkt) {
			return nil, false
		}
		qtype := binary.BigEndian.Uint16(pkt[next : next+2])
		rawClass := binary.BigEndian.Uint16(pkt[next+2 : next+4])
		offset = next + 4
		qclass := rawClass & 0x7fff
		if qclass != dnsClassIN && qclass != dnsTypeANY {
			continue
		}
		questions = append(questions, dnsQuestion{
			name:    strings.ToLower(name),
			qtype:   qtype,
			qclass:  qclass,
			unicast: (rawClass & 0x8000) != 0,
		})
	}
	if len(questions) == 0 {
		return nil, false
	}

	var answers []dnsResourceRecord
	var additionals []dnsResourceRecord
	preferUnicast := false
	if udpSrc, ok := src.(*net.UDPAddr); ok && udpSrc.Port != 5353 {
		preferUnicast = true
	}

	for _, q := range questions {
		if q.unicast {
			preferUnicast = true
		}
		switch q.name {
		case mdnsDomainFQDN:
			if q.qtype == dnsTypeA || q.qtype == dnsTypeANY {
				answers = append(answers, r.aRecords(mdnsDefaultTTL)...)
			}
			if q.qtype == dnsTypeAAAA || q.qtype == dnsTypeANY {
				answers = append(answers, r.aaaaRecords(mdnsDefaultTTL)...)
			}
		case mdnsHTTPService:
			if q.qtype == dnsTypePTR || q.qtype == dnsTypeANY {
				if rr, err := ptrRecord(mdnsHTTPService, mdnsInstanceHTTP, mdnsDefaultTTL); err == nil {
					answers = append(answers, rr)
					additionals = append(additionals, r.serviceInstanceRecords(mdnsInstanceHTTP, mdnsDefaultTTL)...)
					additionals = append(additionals, r.aRecords(mdnsDefaultTTL)...)
				}
			}
		case mdnsTalusService:
			if q.qtype == dnsTypePTR || q.qtype == dnsTypeANY {
				if rr, err := ptrRecord(mdnsTalusService, mdnsInstanceTalus, mdnsDefaultTTL); err == nil {
					answers = append(answers, rr)
					additionals = append(additionals, r.serviceInstanceRecords(mdnsInstanceTalus, mdnsDefaultTTL)...)
					additionals = append(additionals, r.aRecords(mdnsDefaultTTL)...)
				}
			}
		case mdnsDNSSDMeta:
			if q.qtype == dnsTypePTR || q.qtype == dnsTypeANY {
				if rr, err := ptrRecord(mdnsDNSSDMeta, mdnsHTTPService, mdnsDefaultTTL); err == nil {
					answers = append(answers, rr)
				}
				if rr, err := ptrRecord(mdnsDNSSDMeta, mdnsTalusService, mdnsDefaultTTL); err == nil {
					answers = append(answers, rr)
				}
			}
		case strings.ToLower(mdnsInstanceHTTP), strings.ToLower(mdnsInstanceTalus):
			canonical := mdnsInstanceHTTP
			if q.name == strings.ToLower(mdnsInstanceTalus) {
				canonical = mdnsInstanceTalus
			}
			if q.qtype == dnsTypeSRV || q.qtype == dnsTypeANY {
				if rr, err := srvRecord(canonical, mdnsDomainFQDN, r.port, mdnsDefaultTTL); err == nil {
					answers = append(answers, rr)
					additionals = append(additionals, r.aRecords(mdnsDefaultTTL)...)
				}
			}
			if q.qtype == dnsTypeTXT || q.qtype == dnsTypeANY {
				answers = append(answers, txtRecord(canonical, r.txt, mdnsDefaultTTL))
			}
		}
	}

	if len(answers) == 0 {
		return nil, false
	}
	respID := uint16(0)
	if preferUnicast {
		respID = id
	}
	encoded, err := encodeDNSResponse(respID, answers, additionals)
	if err != nil {
		return nil, false
	}
	return encoded, preferUnicast
}

func (r *mdnsResponder) buildAnnouncement(ttl uint32) ([]byte, error) {
	var answers []dnsResourceRecord
	answers = append(answers, r.aRecords(ttl)...)
	answers = append(answers, r.aaaaRecords(ttl)...)
	if rr, err := ptrRecord(mdnsHTTPService, mdnsInstanceHTTP, ttl); err == nil {
		answers = append(answers, rr)
	}
	if rr, err := ptrRecord(mdnsTalusService, mdnsInstanceTalus, ttl); err == nil {
		answers = append(answers, rr)
	}
	answers = append(answers, r.serviceInstanceRecords(mdnsInstanceHTTP, ttl)...)
	if len(answers) == 0 {
		return nil, errors.New("no mDNS records to announce")
	}
	return encodeDNSResponse(0, answers, nil)
}

func (r *mdnsResponder) aRecords(ttl uint32) []dnsResourceRecord {
	out := make([]dnsResourceRecord, 0, len(r.ipv4s))
	for _, ip := range r.ipv4s {
		v4 := ip.To4()
		if v4 == nil {
			continue
		}
		rdata := make([]byte, 4)
		copy(rdata, v4)
		out = append(out, dnsResourceRecord{
			name:  mdnsDomainFQDN,
			rtype: dnsTypeA,
			class: dnsClassCacheFlush,
			ttl:   ttl,
			rdata: rdata,
		})
	}
	return out
}

func (r *mdnsResponder) aaaaRecords(ttl uint32) []dnsResourceRecord {
	out := make([]dnsResourceRecord, 0, len(r.ipv6s))
	for _, ip := range r.ipv6s {
		v6 := ip.To16()
		if v6 == nil || ip.To4() != nil {
			continue
		}
		rdata := make([]byte, 16)
		copy(rdata, v6)
		out = append(out, dnsResourceRecord{
			name:  mdnsDomainFQDN,
			rtype: dnsTypeAAAA,
			class: dnsClassCacheFlush,
			ttl:   ttl,
			rdata: rdata,
		})
	}
	return out
}

func (r *mdnsResponder) serviceInstanceRecords(instance string, ttl uint32) []dnsResourceRecord {
	var out []dnsResourceRecord
	if srv, err := srvRecord(instance, mdnsDomainFQDN, r.port, ttl); err == nil {
		out = append(out, srv)
	}
	out = append(out, txtRecord(instance, r.txt, ttl))
	return out
}

func ptrRecord(service, instance string, ttl uint32) (dnsResourceRecord, error) {
	rdata, err := encodeDNSName(instance)
	if err != nil {
		return dnsResourceRecord{}, err
	}
	return dnsResourceRecord{
		name:  service,
		rtype: dnsTypePTR,
		class: dnsClassIN,
		ttl:   ttl,
		rdata: rdata,
	}, nil
}

func srvRecord(instance, target string, port uint16, ttl uint32) (dnsResourceRecord, error) {
	encodedTarget, err := encodeDNSName(target)
	if err != nil {
		return dnsResourceRecord{}, err
	}
	rdata := make([]byte, 6+len(encodedTarget))
	binary.BigEndian.PutUint16(rdata[0:2], 0) // priority
	binary.BigEndian.PutUint16(rdata[2:4], 0) // weight
	binary.BigEndian.PutUint16(rdata[4:6], port)
	copy(rdata[6:], encodedTarget)
	return dnsResourceRecord{
		name:  instance,
		rtype: dnsTypeSRV,
		class: dnsClassCacheFlush,
		ttl:   ttl,
		rdata: rdata,
	}, nil
}

func txtRecord(instance string, kv []string, ttl uint32) dnsResourceRecord {
	var rdata []byte
	for _, entry := range kv {
		if len(entry) == 0 || len(entry) > 255 {
			continue
		}
		rdata = append(rdata, byte(len(entry)))
		rdata = append(rdata, []byte(entry)...)
	}
	if len(rdata) == 0 {
		rdata = []byte{0}
	}
	return dnsResourceRecord{
		name:  instance,
		rtype: dnsTypeTXT,
		class: dnsClassCacheFlush,
		ttl:   ttl,
		rdata: rdata,
	}
}

func encodeDNSResponse(id uint16, answers, additionals []dnsResourceRecord) ([]byte, error) {
	out := make([]byte, 12)
	binary.BigEndian.PutUint16(out[0:2], id)
	binary.BigEndian.PutUint16(out[2:4], dnsFlagResponseAA)
	binary.BigEndian.PutUint16(out[4:6], 0)
	binary.BigEndian.PutUint16(out[6:8], uint16(len(answers)))
	binary.BigEndian.PutUint16(out[8:10], 0)
	binary.BigEndian.PutUint16(out[10:12], uint16(len(additionals)))

	appendRR := func(rr dnsResourceRecord) error {
		nameBytes, err := encodeDNSName(rr.name)
		if err != nil {
			return err
		}
		out = append(out, nameBytes...)
		var meta [10]byte
		binary.BigEndian.PutUint16(meta[0:2], rr.rtype)
		binary.BigEndian.PutUint16(meta[2:4], rr.class)
		binary.BigEndian.PutUint32(meta[4:8], rr.ttl)
		binary.BigEndian.PutUint16(meta[8:10], uint16(len(rr.rdata)))
		out = append(out, meta[:]...)
		out = append(out, rr.rdata...)
		return nil
	}
	for _, rr := range answers {
		if err := appendRR(rr); err != nil {
			return nil, err
		}
	}
	for _, rr := range additionals {
		if err := appendRR(rr); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func encodeDNSName(fqdn string) ([]byte, error) {
	trimmed := strings.TrimSuffix(strings.TrimSpace(fqdn), ".")
	if trimmed == "" {
		return []byte{0}, nil
	}
	labels := strings.Split(trimmed, ".")
	var out []byte
	for _, label := range labels {
		if len(label) == 0 || len(label) > 63 {
			return nil, fmt.Errorf("invalid DNS label %q", label)
		}
		out = append(out, byte(len(label)))
		out = append(out, []byte(label)...)
	}
	out = append(out, 0)
	if len(out) > 255 {
		return nil, errors.New("DNS name exceeds 255 bytes")
	}
	return out, nil
}

func decodeDNSName(pkt []byte, start int) (string, int, error) {
	if start < 0 || start >= len(pkt) {
		return "", 0, errors.New("DNS name offset out of range")
	}
	var labels []string
	curr := start
	nextOffset := -1
	jumps := 0
	totalLen := 0

	for {
		if curr >= len(pkt) {
			return "", 0, errors.New("truncated DNS label")
		}
		length := int(pkt[curr])
		if length == 0 {
			if nextOffset < 0 {
				nextOffset = curr + 1
			}
			break
		}
		// Compression pointer (RFC 1035 section 4.1.4).
		if length&0xc0 == 0xc0 {
			if curr+1 >= len(pkt) {
				return "", 0, errors.New("truncated DNS compression pointer")
			}
			jumps++
			if jumps > 16 {
				return "", 0, errors.New("DNS compression pointer loop")
			}
			ptr := ((length & 0x3f) << 8) | int(pkt[curr+1])
			if ptr >= len(pkt) || ptr == curr {
				return "", 0, errors.New("invalid DNS compression pointer")
			}
			if nextOffset < 0 {
				nextOffset = curr + 2
			}
			curr = ptr
			continue
		}
		if length&0xc0 != 0 {
			return "", 0, errors.New("unsupported DNS label bits")
		}
		curr++
		if curr+length > len(pkt) {
			return "", 0, errors.New("DNS label extends past packet")
		}
		totalLen += length + 1
		if totalLen > 255 {
			return "", 0, errors.New("decoded DNS name exceeds 255 bytes")
		}
		labels = append(labels, string(pkt[curr:curr+length]))
		curr += length
	}
	if len(labels) == 0 {
		return ".", nextOffset, nil
	}
	return strings.Join(labels, ".") + ".", nextOffset, nil
}
