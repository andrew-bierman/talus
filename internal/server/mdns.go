package server

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"log"
	"net"
	"os"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/unix"
)

const (
	mdnsHostname           = "talus.local"
	mdnsDomainFQDN         = "talus.local."
	mdnsHTTPService        = "_http._tcp.local."
	mdnsTalusService       = "_talus._tcp.local."
	mdnsDNSSDMeta          = "_services._dns-sd._udp.local."
	mdnsInstanceHTTP       = "Talus._http._tcp.local."
	mdnsInstanceTalus      = "Talus._talus._tcp.local."
	mdnsInstanceHTTPLower  = "talus._http._tcp.local."
	mdnsInstanceTalusLower = "talus._talus._tcp.local."
	mdnsDefaultTTL         = 120
	mdnsLegacyTTL          = 10
	mdnsPort               = 5353

	mdnsRefreshInterval = 5 * time.Second

	dnsTypeA    uint16 = 1
	dnsTypePTR  uint16 = 12
	dnsTypeTXT  uint16 = 16
	dnsTypeAAAA uint16 = 28
	dnsTypeSRV  uint16 = 33
	dnsTypeANY  uint16 = 255

	dnsClassIN         uint16 = 1
	dnsClassCacheFlush uint16 = 0x8001
	dnsFlagResponseAA  uint16 = 0x8400
)

var (
	mdnsGroup = &net.UDPAddr{IP: net.IPv4(224, 0, 0, 251), Port: mdnsPort}

	wireDomainFQDN    = mustEncodeDNSName(mdnsDomainFQDN)
	wireHTTPService   = mustEncodeDNSName(mdnsHTTPService)
	wireTalusService  = mustEncodeDNSName(mdnsTalusService)
	wireDNSSDMeta     = mustEncodeDNSName(mdnsDNSSDMeta)
	wireInstanceHTTP  = mustEncodeDNSName(mdnsInstanceHTTP)
	wireInstanceTalus = mustEncodeDNSName(mdnsInstanceTalus)
)

func mustEncodeDNSName(fqdn string) []byte {
	b, err := encodeDNSName(fqdn)
	if err != nil {
		panic(err)
	}
	return b
}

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

// mdnsAdvertiser runs one responder on every LAN link and follows the links as
// they come, go and change address: a rig often starts before its network does.
type mdnsAdvertiser struct {
	port     uint16
	txt      []string
	links    func() []lanLink
	listen   func(*net.Interface) (net.PacketConn, error)
	interval time.Duration

	mu     sync.RWMutex
	active bool
	note   string

	responders map[string]*mdnsResponder // Used only by the refresh loop until done.
	cancel     context.CancelFunc
	done       chan struct{}
}

// mdnsResponder answers queries on one link with that link's own addresses.
type mdnsResponder struct {
	port     uint16
	ipv4s    []net.IP
	ipv6s    []net.IP
	txt      []string
	conn     net.PacketConn
	mcastDst *net.UDPAddr
	cancel   context.CancelFunc
	done     chan struct{}
}

type lanLink struct {
	iface        net.Interface
	ipv4s, ipv6s []net.IP
}

func (l lanLink) key() string {
	return fmt.Sprint(l.iface.Index, l.iface.Name, l.ipv4s, l.ipv6s)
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
	var v4s, v6s []net.IP
	for _, link := range detectLANLinks(nil) {
		v4s = append(v4s, link.ipv4s...)
		v6s = append(v6s, link.ipv6s...)
	}
	return v4s, v6s
}

// detectLANLinks lists the interfaces with a LAN address, limited to the one
// that has the address only when it is set.
func detectLANLinks(only net.IP) []lanLink {
	ifaces, err := net.Interfaces()
	if err != nil {
		return nil
	}
	var links []lanLink
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		link := lanLink{iface: iface}
		for _, raw := range addrs {
			var ip net.IP
			switch v := raw.(type) {
			case *net.IPNet:
				ip = v.IP
			case *net.IPAddr:
				ip = v.IP
			}
			if ip == nil || ip.IsLoopback() || ip.IsUnspecified() || (only != nil && !only.Equal(ip)) {
				continue
			}
			if v4 := ip.To4(); v4 != nil {
				if v4.IsLinkLocalUnicast() && only == nil {
					continue
				}
				link.ipv4s = append(link.ipv4s, v4)
			} else if ip.IsGlobalUnicast() || ip.IsPrivate() {
				link.ipv6s = append(link.ipv6s, ip)
			}
		}
		if len(link.ipv4s)+len(link.ipv6s) > 0 {
			links = append(links, link)
		}
	}
	return links
}

func buildDiscoveryInfo(listenAddr string, mdnsEnabled bool, advertiser *mdnsAdvertiser, hasPack bool) DiscoveryInfo {
	bindHost, port, loopbackOnly := parseListenHostPort(listenAddr)
	v4s, _ := detectLANAddresses(bindHost)
	lanURLs := make([]string, 0, len(v4s))
	for _, ip := range v4s {
		lanURLs = append(lanURLs, fmt.Sprintf("http://%s:%d", ip.String(), port))
	}

	primaryURL := fmt.Sprintf("http://127.0.0.1:%d", port)
	if len(lanURLs) > 0 {
		primaryURL = lanURLs[0]
	} else if bindHost != "" && bindHost != "0.0.0.0" && bindHost != "::" {
		primaryURL = "http://" + net.JoinHostPort(bindHost, strconv.Itoa(int(port)))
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
		if advertiser != nil {
			advertiser.mu.RLock()
			info.MDNSActive = advertiser.active
			info.MDNSNote = advertiser.note
			advertiser.mu.RUnlock()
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

func startMDNSAdvertiser(ctx context.Context, listenAddr string, hasPack bool) *mdnsAdvertiser {
	bindHost, port, loopbackOnly := parseListenHostPort(listenAddr)
	a := &mdnsAdvertiser{
		port:     port,
		txt:      buildMDNSTXT(hasPack),
		listen:   listenMDNS,
		interval: mdnsRefreshInterval,
	}
	if loopbackOnly {
		a.setStatus(false, "mDNS skipped because server is bound to loopback only; use a LAN bind address for talus.local discovery.")
		return a
	}
	only := net.ParseIP(bindHost)
	if only != nil && only.IsUnspecified() {
		only = nil
	}
	a.links = func() []lanLink { return detectLANLinks(only) }
	a.start(ctx)
	return a
}

// listenMDNS joins the mDNS group on one interface. Joining without naming one
// needs a default route, which an offline rig does not have.
func listenMDNS(iface *net.Interface) (net.PacketConn, error) {
	conn, err := net.ListenMulticastUDP("udp4", iface, mdnsGroup)
	if err != nil {
		return nil, err
	}
	_ = conn.SetReadBuffer(64 << 10)
	if runtime.GOOS == "linux" {
		// By default Linux also delivers what other sockets joined on other interfaces.
		const ipMulticastAll = 0x31
		raw, err := conn.SyscallConn()
		if err == nil {
			ctlErr := raw.Control(func(fd uintptr) {
				err = unix.SetsockoptInt(int(fd), unix.IPPROTO_IP, ipMulticastAll, 0)
			})
			err = errors.Join(err, ctlErr)
		}
		if err != nil {
			conn.Close()
			return nil, err
		}
	}
	return conn, nil
}

func (a *mdnsAdvertiser) start(ctx context.Context) {
	runCtx, cancel := context.WithCancel(ctx)
	a.cancel = cancel
	a.done = make(chan struct{})
	a.responders = map[string]*mdnsResponder{}
	a.refresh(runCtx)
	go func() {
		defer close(a.done)
		ticker := time.NewTicker(a.interval)
		defer ticker.Stop()
		for {
			select {
			case <-runCtx.Done():
				return
			case <-ticker.C:
				a.refresh(runCtx)
			}
		}
	}()
}

// refresh matches the responders to the links that exist now.
func (a *mdnsAdvertiser) refresh(ctx context.Context) {
	links := map[string]lanLink{}
	for _, link := range a.links() {
		links[link.key()] = link
	}
	for key, responder := range a.responders {
		if _, present := links[key]; !present || responder.stopped() {
			_ = responder.Close()
			delete(a.responders, key)
		}
	}
	var failed error
	for key, link := range links {
		if a.responders[key] != nil {
			continue
		}
		conn, err := a.listen(&link.iface)
		if err != nil {
			failed = fmt.Errorf("%s: %w", link.iface.Name, err)
			continue
		}
		responder := &mdnsResponder{port: a.port, ipv4s: link.ipv4s, ipv6s: link.ipv6s, txt: a.txt, done: make(chan struct{})}
		responder.startOnPacketConn(ctx, conn, mdnsGroup)
		a.responders[key] = responder
	}
	switch {
	case len(a.responders) > 0:
		a.setStatus(true, fmt.Sprintf("advertising %s on port %d", mdnsHostname, a.port))
	case failed != nil:
		a.setStatus(false, fmt.Sprintf("bind UDP 5353 unavailable (%v); clients can connect via manual LAN URL", failed))
	default:
		a.setStatus(false, "no active non-loopback LAN interface detected for mDNS advertisement; use manual URL fallback.")
	}
}

func (a *mdnsAdvertiser) setStatus(active bool, note string) {
	a.mu.Lock()
	changed := a.note != note
	a.active, a.note = active, note
	a.mu.Unlock()
	if changed {
		log.Printf("mDNS: %s", note)
	}
}

func (a *mdnsAdvertiser) Close() {
	if a.cancel == nil {
		return
	}
	a.cancel()
	<-a.done
	for _, responder := range a.responders {
		_ = responder.Close()
	}
	a.mu.Lock()
	a.active = false
	a.mu.Unlock()
}

func (r *mdnsResponder) stopped() bool {
	select {
	case <-r.done:
		return true
	default:
		return false
	}
}

func (r *mdnsResponder) startOnPacketConn(ctx context.Context, conn net.PacketConn, announceDst net.Addr) {
	runCtx, cancel := context.WithCancel(ctx)
	r.conn = conn
	r.cancel = cancel
	if udpDst, ok := announceDst.(*net.UDPAddr); ok {
		r.mcastDst = udpDst
	}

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
	r.cancel()
	if r.mcastDst != nil {
		if bye, err := r.buildAnnouncement(0); err == nil {
			_, _ = r.conn.WriteTo(bye, r.mcastDst)
		}
	}
	err := r.conn.Close()
	<-r.done
	return err
}

func buildMDNSTXT(hasPack bool) []string {
	txt := []string{"path=/", "openapi=/openapi.json", "app=talus"}
	if hasPack {
		txt = append(txt, "pack=/trip-pack/manifest.json")
	}
	return txt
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
	udpSrc, ok := src.(*net.UDPAddr)
	legacy := ok && udpSrc.Port != mdnsPort
	preferUnicast := legacy
	var nameBuf [256]byte
	var answers []dnsResourceRecord
	var additionals []dnsResourceRecord

	for i := 0; i < qdCount; i++ {
		nameLen, next, err := decodeDNSNameInto(pkt, offset, true, &nameBuf)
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
		if (rawClass & 0x8000) != 0 {
			preferUnicast = true
		}
		switch string(nameBuf[:nameLen]) {
		case mdnsDomainFQDN:
			if qtype == dnsTypeA || qtype == dnsTypeANY {
				answers = append(answers, r.aRecords(mdnsDefaultTTL)...)
			}
			if qtype == dnsTypeAAAA || qtype == dnsTypeANY {
				answers = append(answers, r.aaaaRecords(mdnsDefaultTTL)...)
			}
		case mdnsHTTPService:
			if qtype == dnsTypePTR || qtype == dnsTypeANY {
				if rr, err := ptrRecord(mdnsHTTPService, mdnsInstanceHTTP, mdnsDefaultTTL); err == nil {
					answers = append(answers, rr)
					additionals = append(additionals, r.serviceInstanceRecords(mdnsInstanceHTTP, mdnsDefaultTTL)...)
					additionals = append(additionals, r.aRecords(mdnsDefaultTTL)...)
				}
			}
		case mdnsTalusService:
			if qtype == dnsTypePTR || qtype == dnsTypeANY {
				if rr, err := ptrRecord(mdnsTalusService, mdnsInstanceTalus, mdnsDefaultTTL); err == nil {
					answers = append(answers, rr)
					additionals = append(additionals, r.serviceInstanceRecords(mdnsInstanceTalus, mdnsDefaultTTL)...)
					additionals = append(additionals, r.aRecords(mdnsDefaultTTL)...)
				}
			}
		case mdnsDNSSDMeta:
			if qtype == dnsTypePTR || qtype == dnsTypeANY {
				if rr, err := ptrRecord(mdnsDNSSDMeta, mdnsHTTPService, mdnsDefaultTTL); err == nil {
					answers = append(answers, rr)
				}
				if rr, err := ptrRecord(mdnsDNSSDMeta, mdnsTalusService, mdnsDefaultTTL); err == nil {
					answers = append(answers, rr)
				}
			}
		case mdnsInstanceHTTPLower, mdnsInstanceTalusLower:
			canonical := mdnsInstanceHTTP
			if string(nameBuf[:nameLen]) == mdnsInstanceTalusLower {
				canonical = mdnsInstanceTalus
			}
			if qtype == dnsTypeSRV || qtype == dnsTypeANY {
				if rr, err := srvRecord(canonical, mdnsDomainFQDN, r.port, mdnsDefaultTTL); err == nil {
					answers = append(answers, rr)
					additionals = append(additionals, r.aRecords(mdnsDefaultTTL)...)
				}
			}
			if qtype == dnsTypeTXT || qtype == dnsTypeANY {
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
	if legacy {
		// An ordinary DNS resolver rejects a reply that does not repeat its
		// question, and does not know the cache-flush bit (RFC 6762 section 6.7).
		for _, records := range [][]dnsResourceRecord{answers, additionals} {
			for i := range records {
				records[i].class &^= 0x8000
				records[i].ttl = min(records[i].ttl, mdnsLegacyTTL)
			}
		}
		// The copy starts at the same offset, so its compression pointers stay valid.
		reply, err := encodeDNSResponse(respID, qdCount, pkt[12:offset], answers, additionals)
		return reply, err == nil
	}
	encoded, err := encodeDNSResponse(respID, 0, nil, answers, additionals)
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
	answers = append(answers, r.serviceInstanceRecords(mdnsInstanceTalus, ttl)...)
	return encodeDNSResponse(0, 0, nil, answers, nil)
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
	rdata, err := lookupOrEncodeDNSName(instance)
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
	encodedTarget, err := lookupOrEncodeDNSName(target)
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
	totalLen := 0
	for _, entry := range kv {
		if len(entry) == 0 || len(entry) > 255 {
			continue
		}
		totalLen += 1 + len(entry)
	}
	var rdata []byte
	if totalLen == 0 {
		rdata = []byte{0}
	} else {
		rdata = make([]byte, 0, totalLen)
		for _, entry := range kv {
			if len(entry) == 0 || len(entry) > 255 {
				continue
			}
			rdata = append(rdata, byte(len(entry)))
			rdata = append(rdata, entry...)
		}
	}
	return dnsResourceRecord{
		name:  instance,
		rtype: dnsTypeTXT,
		class: dnsClassCacheFlush,
		ttl:   ttl,
		rdata: rdata,
	}
}

func lookupOrEncodeDNSName(fqdn string) ([]byte, error) {
	switch fqdn {
	case mdnsDomainFQDN:
		return wireDomainFQDN, nil
	case mdnsHTTPService:
		return wireHTTPService, nil
	case mdnsTalusService:
		return wireTalusService, nil
	case mdnsDNSSDMeta:
		return wireDNSSDMeta, nil
	case mdnsInstanceHTTP:
		return wireInstanceHTTP, nil
	case mdnsInstanceTalus:
		return wireInstanceTalus, nil
	default:
		return encodeDNSName(fqdn)
	}
}

func encodeDNSResponse(id uint16, questionCount int, questions []byte, answers, additionals []dnsResourceRecord) ([]byte, error) {
	estSize := 12 + len(questions) + (len(answers)+len(additionals))*40
	out := make([]byte, 12, estSize)
	binary.BigEndian.PutUint16(out[0:2], id)
	binary.BigEndian.PutUint16(out[2:4], dnsFlagResponseAA)
	binary.BigEndian.PutUint16(out[4:6], uint16(questionCount))
	binary.BigEndian.PutUint16(out[6:8], uint16(len(answers)))
	binary.BigEndian.PutUint16(out[8:10], 0)
	binary.BigEndian.PutUint16(out[10:12], uint16(len(additionals)))
	out = append(out, questions...)

	appendRR := func(rr dnsResourceRecord) error {
		nameBytes, err := lookupOrEncodeDNSName(rr.name)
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
	if len(trimmed)+2 > 255 {
		return nil, errors.New("DNS name exceeds 255 bytes")
	}
	out := make([]byte, 0, len(trimmed)+2)
	start := 0
	for i := 0; i <= len(trimmed); i++ {
		if i < len(trimmed) && trimmed[i] != '.' {
			continue
		}
		labelLen := i - start
		if labelLen == 0 || labelLen > 63 {
			return nil, fmt.Errorf("invalid DNS label %q", trimmed[start:i])
		}
		out = append(out, byte(labelLen))
		out = append(out, trimmed[start:i]...)
		start = i + 1
	}
	out = append(out, 0)
	if len(out) > 255 {
		return nil, errors.New("DNS name exceeds 255 bytes")
	}
	return out, nil
}

func decodeDNSName(pkt []byte, start int) (string, int, error) {
	var buf [256]byte
	n, next, err := decodeDNSNameInto(pkt, start, false, &buf)
	if err != nil {
		return "", 0, err
	}
	if n == 0 {
		return ".", next, nil
	}
	return string(buf[:n]), next, nil
}

func decodeDNSNameInto(pkt []byte, start int, lower bool, dst *[256]byte) (int, int, error) {
	if start < 0 || start >= len(pkt) {
		return 0, 0, errors.New("DNS name offset out of range")
	}
	curr := start
	nextOffset := -1
	jumps := 0
	outLen := 0

	for {
		if curr >= len(pkt) {
			return 0, 0, errors.New("truncated DNS label")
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
				return 0, 0, errors.New("truncated DNS compression pointer")
			}
			jumps++
			if jumps > 16 {
				return 0, 0, errors.New("DNS compression pointer loop")
			}
			ptr := ((length & 0x3f) << 8) | int(pkt[curr+1])
			if ptr >= len(pkt) || ptr == curr {
				return 0, 0, errors.New("invalid DNS compression pointer")
			}
			if nextOffset < 0 {
				nextOffset = curr + 2
			}
			curr = ptr
			continue
		}
		if length&0xc0 != 0 {
			return 0, 0, errors.New("unsupported DNS label bits")
		}
		curr++
		if curr+length > len(pkt) {
			return 0, 0, errors.New("DNS label extends past packet")
		}
		if outLen+length+1 > 255 {
			return 0, 0, errors.New("decoded DNS name exceeds 255 bytes")
		}
		if lower {
			for i := 0; i < length; i++ {
				b := pkt[curr+i]
				if b >= 'A' && b <= 'Z' {
					b += 'a' - 'A'
				}
				dst[outLen+i] = b
			}
		} else {
			copy(dst[outLen:outLen+length], pkt[curr:curr+length])
		}
		outLen += length
		dst[outLen] = '.'
		outLen++
		curr += length
	}
	return outLen, nextOffset, nil
}
