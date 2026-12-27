// infowebcanget.voidall.com: shows visitors what their browser reveals about their device.
//
//	GET  /                -> the page (with server-rendered <noscript> telemetry)
//	GET  /me              -> what only the server can see: address, country, headers, protocol
//	GET  /myinfo          -> the same as readable lines, for curl
//	GET  /ip              -> bare client IP address, for scripts
//	GET  /ping            -> 204 No Content for lightweight latency/jitter measurement
//
// Tools such as Floater can also use one-time addresses, to read a report from another device:
//
//	POST /new             -> {"code", "secret"}      the tool asks for a code
//	GET  /<code>          -> the page                the phone opens it
//	POST /<code>          <- the report              the page sends it
//	GET  /result/<code>   -> {"opened", "report"}    the tool reads it, with the secret in X-Secret
//	                         Optional ?wait=1..60 (and &after=N for taps) blocks until new data arrives.
//
//	POST /new/taps        -> the same, for a page that reports where it is tapped instead.
//	                         Its result has "taps", a growing list, and can be read again and again.
//
//	POST /new/keys        -> the same, for a page with buttons that reports the keys that reach it, what gets the
//	                         focus and what is pressed. Its result has "events", a growing list.
//
//	POST /new/picture     -> the same, for a page that sends one picture pasted into it.
//	                         Its result has "picture", a JPEG or PNG in base64, and is deleted once read.
//
// All of it is kept in memory only: reports and pictures until read, and everything for five minutes at most.
// Visits to the front page are not kept or logged at all. The page is built into the program.
package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"html"
	"io"
	"io/fs"
	"log"
	"maps"
	"math/big"
	"net"
	"net/http"
	"net/netip"
	"os/signal"
	"path"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode"
)

const (
	letters       = "abcdefghjkmnpqrstuvwxyz" // easy to type and read, no i, l or o
	codeLength    = 6
	keepFor       = 5 * time.Minute
	maxSessions   = 1000
	maxPerVisitor = 20
	maxReport     = 16384
	maxTaps       = 100
	maxEvents     = 200
	maxPicture    = 1 << 20 // bytes; the page makes pictures smaller first
	maxPictures   = 20      // held at once, so that they cannot fill the memory
	noscriptMark  = "<!--NOSCRIPT-->"

	csp = "default-src 'none'; script-src 'self'; style-src 'self'; " +
		"style-src-attr 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; " +
		"base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

	acceptCH = "Sec-CH-UA, Sec-CH-UA-Mobile, Sec-CH-UA-Platform, Sec-CH-UA-Platform-Version, " +
		"Sec-CH-UA-Model, Sec-CH-UA-Arch, Sec-CH-UA-Bitness, Sec-CH-UA-Full-Version-List, " +
		"Sec-CH-UA-Form-Factors, Sec-CH-UA-WoW64, Sec-CH-Prefers-Color-Scheme, " +
		"Sec-CH-Prefers-Reduced-Motion, Sec-CH-Prefers-Reduced-Transparency, " +
		"Sec-CH-DPR, Sec-CH-Viewport-Width, Device-Memory, Save-Data, Downlink, ECT, RTT"
)

var types = map[string]string{
	".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml",
}

var clientHints = []row{
	{"Sec-CH-UA", "UA"},
	{"Sec-CH-UA-Full-Version-List", "Full versions"},
	{"Sec-CH-UA-Platform", "Platform"},
	{"Sec-CH-UA-Platform-Version", "Platform version"},
	{"Sec-CH-UA-Mobile", "Mobile"},
	{"Sec-CH-UA-Model", "Model"},
	{"Sec-CH-UA-Arch", "Arch"},
	{"Sec-CH-UA-Bitness", "Bitness"},
	{"Sec-CH-UA-WoW64", "WoW64"},
	{"Sec-CH-UA-Form-Factors", "Form factors"},
	{"Sec-CH-Prefers-Color-Scheme", "Theme"},
	{"Sec-CH-Prefers-Reduced-Motion", "Reduced motion"},
	{"Sec-CH-DPR", "DPR"},
	{"Device-Memory", "Memory"},
	{"Save-Data", "Save-Data"},
	{"ECT", "ECT"},
	{"RTT", "RTT"},
	{"Downlink", "Downlink"},
}

// ── Labelled rows ─────────────────────────────────────────────────────────────

// rows is a JSON object that keeps its order, which Go's maps do not.
type rows []row
type row struct{ label, value string }

type group struct {
	title string
	rows  rows
}
type groups []group

func (r rows) MarshalJSON() ([]byte, error) {
	return writeObject(len(r), func(i int) (string, any) { return r[i].label, r[i].value })
}

func (g groups) MarshalJSON() ([]byte, error) {
	return writeObject(len(g), func(i int) (string, any) { return g[i].title, g[i].rows })
}

// UnmarshalJSON accepts {group: {label: value}}, and keeps only short printable text.
func (g *groups) UnmarshalJSON(data []byte) error {
	*g = groups{}
	return readObject(data, 20, func(title string, raw json.RawMessage) error {
		found := group{title: cleanText(title, 60), rows: rows{}}
		err := readObject(raw, 40, func(label string, raw json.RawMessage) error {
			var value *string
			if err := json.Unmarshal(raw, &value); err != nil || value == nil {
				return errors.New("not text")
			}
			found.rows = append(found.rows, row{cleanText(label, 60), cleanText(*value, 400)})
			return nil
		})
		*g = append(*g, found)
		return err
	})
}

func writeObject(n int, entry func(int) (string, any)) ([]byte, error) {
	var out bytes.Buffer
	out.WriteByte('{')
	for i := range n {
		key, value := entry(i)
		k, err := json.Marshal(key)
		if err != nil {
			return nil, err
		}
		v, err := json.Marshal(value)
		if err != nil {
			return nil, err
		}
		if i > 0 {
			out.WriteByte(',')
		}
		out.Write(k)
		out.WriteByte(':')
		out.Write(v)
	}
	out.WriteByte('}')
	return out.Bytes(), nil
}

// readObject calls each for every entry in order, and fails when there are more than most.
func readObject(data []byte, most int, each func(string, json.RawMessage) error) error {
	in := json.NewDecoder(bytes.NewReader(data))
	if start, err := in.Token(); err != nil || start != json.Delim('{') {
		return errors.New("not an object")
	}
	for n := 0; in.More(); n++ {
		if n == most {
			return errors.New("too many entries")
		}
		key, err := in.Token()
		if err != nil {
			return err
		}
		var value json.RawMessage
		if err := in.Decode(&value); err != nil {
			return err
		}
		if err := each(key.(string), value); err != nil {
			return err
		}
	}
	return nil
}

// cleanText cuts text to the longest length allowed and drops control characters.
func cleanText(text string, longest int) string {
	return strings.Map(func(r rune) rune {
		if longest--; longest < 0 || !unicode.IsPrint(r) {
			return -1
		}
		return r
	}, text)
}

// ── Reports ───────────────────────────────────────────────────────────────────

type report struct {
	Width       *float64 `json:"width"`
	Height      *float64 `json:"height"`
	Scale       *float64 `json:"scale"`
	PageWidth   *float64 `json:"pageWidth"`
	PageHeight  *float64 `json:"pageHeight"`
	TouchPoints *float64 `json:"touchPoints"`
	Details     *groups  `json:"details"`
}

// readReport keeps only the expected fields, and fails when one is missing or wrong.
func readReport(body []byte) (*report, error) {
	var r report
	if err := json.Unmarshal(body, &r); err != nil {
		return nil, err
	}
	if !allGood(r.Width, r.Height, r.Scale, r.PageWidth, r.PageHeight, r.TouchPoints) {
		return nil, errors.New("a number is missing or out of range")
	}
	if r.Details == nil {
		return nil, errors.New("no details")
	}
	return &r, nil
}

// tap is where the pointer test was tapped, in page units, with the sizes needed to make sense of it.
type tap struct {
	X             *float64 `json:"x"`
	Y             *float64 `json:"y"`
	PageWidth     *float64 `json:"pageWidth"`
	PageHeight    *float64 `json:"pageHeight"`
	Width         *float64 `json:"width"`
	Height        *float64 `json:"height"`
	Scale         *float64 `json:"scale,omitempty"`
	PointerType   string   `json:"pointerType,omitempty"`
	Pressure      *float64 `json:"pressure,omitempty"`
	ContactWidth  *float64 `json:"contactWidth,omitempty"`
	ContactHeight *float64 `json:"contactHeight,omitempty"`
	TimeMs        *float64 `json:"t,omitempty"`
}

func readTap(body []byte) (*tap, error) {
	var t tap
	if err := json.Unmarshal(body, &t); err != nil {
		return nil, err
	}
	if !allGood(t.X, t.Y, t.PageWidth, t.PageHeight, t.Width, t.Height) {
		return nil, errors.New("a number is missing or out of range")
	}
	for _, opt := range []struct {
		v   *float64
		max float64
	}{
		{t.Scale, 100}, {t.Pressure, 10}, {t.ContactWidth, 10000}, {t.ContactHeight, 10000}, {t.TimeMs, 1e9},
	} {
		if opt.v != nil && (*opt.v < 0 || *opt.v >= opt.max) {
			return nil, errors.New("optional field out of range")
		}
	}
	t.PointerType = cleanText(t.PointerType, 20)
	return &t, nil
}

func allGood(numbers ...*float64) bool {
	for _, n := range numbers {
		if n == nil || *n < 0 || *n >= 100000 {
			return false
		}
	}
	return true
}

// ── One-time codes ────────────────────────────────────────────────────────────

type session struct {
	visitor, secret string
	made            time.Time
	kind            kind
	opened          bool
	report          *report
	taps            []*tap
	events          []string
	picture         []byte
	changed         chan struct{}
}

// kind is which page a code opens.
type kind int

const (
	wantsReport kind = iota
	wantsTaps
	wantsPicture
	wantsKeys
)

type result struct {
	Opened bool     `json:"opened"`
	Report *report  `json:"report"`
	Taps   []*tap   `json:"taps,omitempty"`
	Events []string `json:"events,omitempty"`
	// Picture becomes base64 in JSON.
	Picture []byte `json:"picture,omitempty"`
}

// sessions holds the codes handed out in the last minutes.
type sessions struct {
	clock func() time.Time
	lock  sync.Mutex
	live  map[string]*session
}

func newSessions(clock func() time.Time) *sessions {
	return &sessions{clock: clock, live: map[string]*session{}}
}

// household is who shares the limit on codes. One home gets a whole /64 of IPv6 addresses, so they count as one.
func household(address string) string {
	if prefix := ipv6Prefix64(address); prefix != "" {
		return prefix
	}
	return address
}

// create returns a new code and secret, or false when there are too many.
func (s *sessions) create(visitor string, what kind) (code, secret string, ok bool) {
	s.lock.Lock()
	defer s.lock.Unlock()
	s.forgetOld()
	mine := 0
	for _, one := range s.live {
		if one.visitor == visitor {
			mine++
		}
	}
	if len(s.live) >= maxSessions || mine >= maxPerVisitor {
		return "", "", false
	}
	for code = randomCode(); s.live[code] != nil; {
		code = randomCode()
	}
	secret = randomSecret()
	s.live[code] = &session{visitor: visitor, secret: secret, made: s.clock(), kind: what, changed: make(chan struct{})}
	return code, secret, true
}

func (s *sessions) notify(one *session) {
	close(one.changed)
	one.changed = make(chan struct{})
}

// sweep forgets what is too old, so that nothing stays in memory just because nobody visits.
func (s *sessions) sweep() {
	s.lock.Lock()
	defer s.lock.Unlock()
	s.forgetOld()
}

func (s *sessions) open(code string) (what kind, ok bool) {
	s.lock.Lock()
	defer s.lock.Unlock()
	one := s.find(code)
	if one == nil {
		return 0, false
	}
	one.opened = true
	return one.kind, true
}

func (s *sessions) kindOf(code string) (what kind, ok bool) {
	s.lock.Lock()
	defer s.lock.Unlock()
	one := s.find(code)
	if one == nil {
		return 0, false
	}
	return one.kind, true
}

func (s *sessions) tap(code string, t *tap) bool {
	s.lock.Lock()
	defer s.lock.Unlock()
	one := s.find(code)
	if one == nil || one.kind != wantsTaps || len(one.taps) >= maxTaps {
		return false
	}
	one.taps = append(one.taps, t)
	s.notify(one)
	return true
}

// report keeps the first report only.
func (s *sessions) report(code string, r *report) bool {
	s.lock.Lock()
	defer s.lock.Unlock()
	one := s.find(code)
	if one == nil || one.kind != wantsReport || one.report != nil {
		return false
	}
	one.report = r
	s.notify(one)
	return true
}

func (s *sessions) event(code, text string) bool {
	s.lock.Lock()
	defer s.lock.Unlock()
	one := s.find(code)
	if one == nil || one.kind != wantsKeys || len(one.events) >= maxEvents {
		return false
	}
	one.events = append(one.events, text)
	s.notify(one)
	return true
}

// picture keeps the first picture only.
func (s *sessions) picture(code string, data []byte) bool {
	s.lock.Lock()
	defer s.lock.Unlock()
	one := s.find(code)
	if one == nil || one.kind != wantsPicture || one.picture != nil {
		return false
	}
	held := 0
	for _, other := range s.live {
		if other.picture != nil {
			held++
		}
	}
	if held >= maxPictures {
		return false
	}
	one.picture = data
	s.notify(one)
	return true
}

// result needs the secret, and deletes the session once it hands out the report.
func (s *sessions) result(code, secret string) (result, bool) {
	return s.waitResult(context.Background(), code, secret, 0, 0)
}

// waitResult returns immediately when new data is ready or wait <= 0; otherwise blocks up to wait.
func (s *sessions) waitResult(ctx context.Context, code, secret string, wait time.Duration, after int) (result, bool) {
	var timer *time.Timer
	var deadline <-chan time.Time
	if wait > 0 {
		timer = time.NewTimer(wait)
		defer timer.Stop()
		deadline = timer.C
	}
	for {
		s.lock.Lock()
		one := s.find(code)
		if one == nil || subtle.ConstantTimeCompare([]byte(one.secret), []byte(secret)) != 1 {
			s.lock.Unlock()
			return result{}, false
		}
		ready := (one.kind == wantsReport && one.report != nil) ||
			(one.kind == wantsTaps && len(one.taps) > after) ||
			(one.kind == wantsKeys && len(one.events) > after) ||
			(one.kind == wantsPicture && one.picture != nil)
		if ready || wait <= 0 {
			out := result{one.opened, one.report, slices.Clone(one.taps), slices.Clone(one.events), one.picture}
			if one.report != nil || one.picture != nil {
				delete(s.live, code)
			}
			s.lock.Unlock()
			return out, true
		}
		ch := one.changed
		s.lock.Unlock()

		select {
		case <-ch:
		case <-deadline:
			wait = 0
		case <-ctx.Done():
			wait = 0
		}
	}
}

func (s *sessions) find(code string) *session {
	s.forgetOld()
	return s.live[code]
}

func (s *sessions) forgetOld() {
	oldest := s.clock().Add(-keepFor)
	for code, one := range s.live {
		if one.made.Before(oldest) {
			delete(s.live, code)
		}
	}
}

var (
	lettersCount = big.NewInt(int64(len(letters)))
	gzipPool     = sync.Pool{
		New: func() any {
			w, err := gzip.NewWriterLevel(io.Discard, gzip.DefaultCompression)
			if err != nil {
				panic(err)
			}
			return w
		},
	}
)

func randomCode() string {
	code := make([]byte, codeLength)
	for i := range code {
		n, err := rand.Int(rand.Reader, lettersCount)
		if err != nil {
			panic(err)
		}
		code[i] = letters[n.Int64()]
	}
	return string(code)
}

func randomSecret() string {
	secret := make([]byte, 24)
	if _, err := rand.Read(secret); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(secret)
}

// ── Static files ──────────────────────────────────────────────────────────────

//go:embed static
var embedded embed.FS

type asset struct {
	kind, etag  string
	raw, zipped []byte
}

// loadStatic returns {address: asset}, compressed once at startup.
//
// Files refer to each other as "/name.js". Each such address gets ?v=<version>, which changes when
// any file does. Caches may then keep files for long without mixing old and new ones after a deploy.
func loadStatic(folder fs.FS) (map[string]asset, error) {
	entries, err := fs.ReadDir(folder, ".")
	if err != nil {
		return nil, err
	}
	files := map[string][]byte{}
	all := sha256.New()
	for _, entry := range entries { // sorted by name
		if types[path.Ext(entry.Name())] == "" {
			continue
		}
		data, err := fs.ReadFile(folder, entry.Name())
		if err != nil {
			return nil, err
		}
		files["/"+entry.Name()] = data
		all.Write(data)
	}
	version := hex.EncodeToString(all.Sum(nil))[:10]
	assets := map[string]asset{}
	for address, data := range files {
		for other := range files {
			data = bytes.ReplaceAll(data, []byte(`"`+other+`"`), []byte(`"`+other+`?v=`+version+`"`))
		}
		sum := sha256.Sum256(data)
		assets[address] = asset{
			kind: types[path.Ext(address)], etag: `"` + hex.EncodeToString(sum[:])[:16] + `"`,
			raw: data, zipped: zip(data, gzip.BestCompression),
		}
	}
	return assets, nil
}

func zip(data []byte, level int) []byte {
	var out bytes.Buffer
	w, err := gzip.NewWriterLevel(&out, level)
	if err != nil {
		panic(err) // only for a level that does not exist
	}
	w.Write(data) // a bytes.Buffer never fails
	w.Close()
	return out.Bytes()
}

// zipPooled reuses default-level gzip writers to avoid ~800 KB flate allocations per request.
func zipPooled(data []byte) []byte {
	var out bytes.Buffer
	out.Grow(len(data) / 2)
	w := gzipPool.Get().(*gzip.Writer)
	w.Reset(&out)
	w.Write(data) // a bytes.Buffer never fails
	w.Close()
	w.Reset(io.Discard)
	gzipPool.Put(w)
	return out.Bytes()
}

// ── Reverse DNS ───────────────────────────────────────────────────────────────

// RFC 5737 & RFC 3849 documentation ranges (never perform reverse DNS on these).
var docPrefixes = []netip.Prefix{
	netip.MustParsePrefix("192.0.2.0/24"),
	netip.MustParsePrefix("198.51.100.0/24"),
	netip.MustParsePrefix("203.0.113.0/24"),
	netip.MustParsePrefix("2001:db8::/32"),
}

func isPublicIP(address string) bool {
	ip, err := netip.ParseAddr(address)
	if err != nil {
		return false
	}
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified() {
		return false
	}
	for _, p := range docPrefixes {
		if p.Contains(ip) {
			return false
		}
	}
	return true
}

type ptrEntry struct {
	host    string
	expires time.Time
}

type ptrCache struct {
	clock  func() time.Time
	lookup func(context.Context, string) ([]string, error)
	mu     sync.Mutex
	items  map[string]ptrEntry
}

func newPTRCache(clock func() time.Time) *ptrCache {
	return &ptrCache{
		clock:  clock,
		lookup: net.DefaultResolver.LookupAddr,
		items:  map[string]ptrEntry{},
	}
}

// sweep forgets addresses that are too old.
func (p *ptrCache) sweep() {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.forgetOld()
}

func (p *ptrCache) forgetOld() {
	now := p.clock()
	maps.DeleteFunc(p.items, func(_ string, e ptrEntry) bool { return !now.Before(e.expires) })
}

// known returns the name if it was looked up before, without waiting.
func (p *ptrCache) known(ip string) (host string, ok bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	entry, ok := p.items[ip]
	if !ok || !p.clock().Before(entry.expires) {
		return "", false
	}
	return entry.host, true
}

// get looks the name up when it is not known yet. It takes at most 200 ms.
func (p *ptrCache) get(ip string) string {
	if p == nil || !isPublicIP(ip) {
		return ""
	}
	if host, ok := p.known(ip); ok {
		return host
	}
	now := p.clock()
	// Not tied to the visitor's request: one who leaves early must not leave an empty name behind.
	lookupCtx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	names, err := p.lookup(lookupCtx, ip)
	host := ""
	if err == nil && len(names) > 0 {
		host = cleanText(strings.TrimSuffix(names[0], "."), 120)
	}
	keep := 10 * time.Minute
	var failed *net.DNSError
	if err != nil && !(errors.As(err, &failed) && failed.IsNotFound) {
		keep = 10 * time.Second // the name server was slow or away, which says nothing about the address
	}

	p.mu.Lock()
	if len(p.items) >= 512 {
		p.forgetOld()
	}
	for k := range p.items { // still full: drop any
		if len(p.items) < 512 {
			break
		}
		delete(p.items, k)
	}
	p.items[ip] = ptrEntry{host: host, expires: now.Add(keep)}
	p.mu.Unlock()
	return host
}

// ── What the server sees of a visitor ─────────────────────────────────────────

func visitor(r *http.Request) string {
	// Behind Cloudflare every visitor comes from the tunnel; this header tells them apart.
	if address := strings.TrimSpace(r.Header.Get("CF-Connecting-IP")); address != "" {
		return address
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return strings.Trim(r.RemoteAddr, "[]")
	}
	return host
}

func describeIP(address string) string {
	ip, err := netip.ParseAddr(address)
	if err != nil {
		return ""
	}
	version := "IPv6"
	if ip.Is4() {
		version = "IPv4"
	}
	switch {
	case ip.IsLoopback():
		return version + " (loopback)"
	case ip.IsPrivate(), ip.IsLinkLocalUnicast(), ip.IsUnspecified():
		return version + " (private)"
	}
	return version + " (public)"
}

// extractEUI64MAC returns the 48-bit MAC embedded in an RFC 4291 EUI-64 IPv6 address, if present.
func extractEUI64MAC(address string) string {
	ip, err := netip.ParseAddr(address)
	if err != nil || !ip.Is6() || ip.Is4In6() {
		return ""
	}
	b := ip.As16()
	if b[11] != 0xff || b[12] != 0xfe {
		return ""
	}
	mac := [6]byte{b[8] ^ 0x02, b[9], b[10], b[13], b[14], b[15]}
	if mac == ([6]byte{}) {
		return ""
	}
	return fmt.Sprintf("%02x:%02x:%02x:%02x:%02x:%02x", mac[0], mac[1], mac[2], mac[3], mac[4], mac[5])
}

// ipv6Prefix64 returns the /64 network prefix for a public/ULA IPv6 address (which identifies
// a home router or ISP line even when the lower 64 bits are randomized for privacy).
func ipv6Prefix64(address string) string {
	ip, err := netip.ParseAddr(address)
	if err != nil || !ip.Is6() || ip.Is4In6() || ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsUnspecified() {
		return ""
	}
	p, err := ip.Prefix(64)
	if err != nil {
		return ""
	}
	return p.Masked().String()
}

var hostingPTRPatterns = []string{
	"amazonaws.com", "googleusercontent.com", "bc.googleusercontent.com", "azure.com",
	"cloudapp.", "digitalocean", "hetzner", "your-server.de", "ovh.net", "ovh.ca",
	"linode", "vultr", "contaboserver", "oraclecloud", "cloudflare",
	"mullvad", "nordvpn", "protonvpn", "surfshark", "expressvpn", "tor-exit", "exit.tor",
}

func classifyPTR(host string) string {
	lower := strings.ToLower(host)
	if lower == "" {
		return ""
	}
	for _, pat := range hostingPTRPatterns {
		if strings.Contains(lower, pat) {
			return "Likely hosting / VPN (via PTR)"
		}
	}
	return ""
}

func describeProtocol(r *http.Request) string {
	var cf struct {
		Scheme string `json:"scheme"`
	}
	json.Unmarshal([]byte(r.Header.Get("CF-Visitor")), &cf) // stays empty when missing or wrong
	scheme := cf.Scheme
	if scheme == "" {
		scheme, _, _ = strings.Cut(r.Header.Get("X-Forwarded-Proto"), ",")
	}
	scheme = strings.ToUpper(strings.TrimSpace(scheme))
	version := cleanText(r.Header.Get("CF-HTTP-Version"), 20)
	if version == "" {
		version = r.Proto
	}
	if scheme == "" {
		return version
	}
	return scheme + " (" + version + ")"
}

// visitorDetails holds only what the visitor's own request says. Cloudflare adds location and data centre.
func (s *site) visitorDetails(r *http.Request, ptrHost string) rows {
	header := func(name string, longest int) string { return cleanText(r.Header.Get(name), longest) }

	ip := cleanText(visitor(r), 120)
	region, regionCode := header("CF-Region", 80), header("CF-Region-Code", 20)
	if region != "" && regionCode != "" && regionCode != region {
		region += " (" + regionCode + ")"
	}
	coordinates := ""
	if lat, lon := header("CF-IPLatitude", 30), header("CF-IPLongitude", 30); lat != "" && lon != "" {
		coordinates = lat + ", " + lon
	}
	asn := header("CF-IPASN", 40)
	if _, err := strconv.ParseUint(asn, 10, 64); err == nil {
		asn = "AS" + asn
	}
	_, dataCentre, _ := strings.Cut(r.Header.Get("CF-Ray"), "-")

	var tls, privacy, hints, fetch []string
	for _, value := range []string{header("CF-TLS-Version", 30), header("CF-TLS-Cipher", 80)} {
		if value != "" {
			tls = append(tls, value)
		}
	}
	for _, name := range []string{"Sec-GPC", "DNT"} {
		if r.Header.Get(name) == "1" {
			privacy = append(privacy, name+": 1")
		}
	}
	for _, hint := range clientHints {
		if value := strings.TrimSpace(r.Header.Get(hint.label)); value != "" {
			hints = append(hints, hint.value+"="+cleanText(value, 60))
		}
	}
	for _, name := range []string{"Site", "Mode", "Dest"} {
		if value := header("Sec-Fetch-"+name, 30); value != "" {
			fetch = append(fetch, strings.ToLower(name)+"="+value)
		}
	}

	found := rows{}
	for _, one := range (rows{
		{"Your address", ip},
		{"IP version", describeIP(ip)},
		{"IPv6 prefix (/64)", ipv6Prefix64(ip)},
		{"MAC via IPv6 (EUI-64)", extractEUI64MAC(ip)},
		{"Reverse DNS", ptrHost},
		{"Network hint", classifyPTR(ptrHost)},
		{"ASN / Network", asn},
		{"Country", header("CF-IPCountry", 20)},
		{"Continent", header("CF-IPContinent", 20)},
		{"Region", region},
		{"City", header("CF-IPCity", 80)},
		{"Postal code", header("CF-Postal-Code", 30)},
		{"Approximate coordinates", coordinates},
		{"Server time zone", header("CF-Timezone", 60)},
		{"Reached through", cleanText(dataCentre, 30)},
		{"Protocol", cleanText(describeProtocol(r), 40)},
		{"TLS", strings.Join(tls, " · ")},
		{"Compression", header("Accept-Encoding", 100)},
		{"Preferred languages", header("Accept-Language", 200)},
		{"Privacy signal (HTTP)", strings.Join(privacy, ", ")},
		{"Client hints (HTTP)", cleanText(strings.Join(hints, "; "), 380)},
		{"Fetch metadata", strings.Join(fetch, ", ")},
	}) {
		if one.value != "" && one.value != "XX" {
			found = append(found, one)
		}
	}
	return found
}

func (s *site) visitorLines(r *http.Request) string {
	all := s.visitorDetails(r, s.ptr.get(visitor(r)))
	if agent := cleanText(r.UserAgent(), 300); agent != "" {
		all = append(all, row{"Browser or tool", agent})
	}
	width := 0
	for _, one := range all {
		width = max(width, len(one.label)+2)
	}
	var out strings.Builder
	for _, one := range all {
		fmt.Fprintf(&out, "%-*s%s\n", width, one.label+":", one.value)
	}
	out.WriteString("\nOpen this site in a browser to see what your device reveals too.\n")
	return out.String()
}

// noscriptBlock shows what is visible even with JavaScript off.
func (s *site) noscriptBlock(r *http.Request) string {
	// The page must not wait for a name server. The name is ready when the page asks for /me, or on the next visit.
	ptrHost, ok := s.ptr.known(visitor(r))
	if !ok {
		go s.ptr.get(visitor(r))
	}
	all := s.visitorDetails(r, ptrHost)
	if agent := cleanText(r.UserAgent(), 300); agent != "" {
		all = append(all, row{"User-Agent (HTTP)", agent})
	}
	var out strings.Builder
	out.WriteString(`<noscript><section class="noscript-card">` +
		`<h2>Visible even with JavaScript disabled<span>server-side</span></h2><dl>`)
	for _, one := range all {
		fmt.Fprintf(&out, "<div><dt>%s</dt><dd>%s</dd></div>", html.EscapeString(one.label), html.EscapeString(one.value))
	}
	out.WriteString("</dl></section></noscript>")
	return out.String()
}

// ── The site ──────────────────────────────────────────────────────────────────

type site struct {
	sessions   *sessions
	ptr        *ptrCache
	static     map[string]asset
	pageTop    string
	pageBottom string
	pages      map[kind]asset // the other one-time pages
	v4Origin   string
	v6Origin   string
	cspHeader  string
}

func sanitizeOrigin(raw string) string {
	raw = strings.TrimRight(strings.TrimSpace(raw), "/")
	if !strings.HasPrefix(raw, "https://") && !strings.HasPrefix(raw, "http://") {
		return ""
	}
	if strings.ContainsAny(raw, " \t\r\n;'\"") {
		return ""
	}
	return raw
}

func (s *site) setDualStackOrigins(v4, v6 string) {
	s.v4Origin = sanitizeOrigin(v4)
	s.v6Origin = sanitizeOrigin(v6)
	connect := "'self'"
	if s.v4Origin != "" {
		connect += " " + s.v4Origin
	}
	if s.v6Origin != "" {
		connect += " " + s.v6Origin
	}
	s.cspHeader = strings.Replace(csp, "connect-src 'self'", "connect-src "+connect, 1)
}

func newSite(folder fs.FS, clock func() time.Time) (*site, error) {
	static, err := loadStatic(folder)
	if err != nil {
		return nil, err
	}
	top, bottom, found := strings.Cut(string(static["/index.html"].raw), noscriptMark)
	if !found {
		return nil, errors.New("index.html is missing or has no " + noscriptMark)
	}
	pages := map[kind]asset{}
	for what, name := range map[kind]string{wantsTaps: "/taps.html", wantsPicture: "/picture.html", wantsKeys: "/keys.html"} {
		if pages[what], found = static[name]; !found {
			return nil, errors.New(name + " is missing")
		}
		delete(static, name)
	}
	// Pages are shown at their own addresses only.
	delete(static, "/index.html")
	return &site{
		sessions: newSessions(clock), ptr: newPTRCache(clock),
		static: static, pageTop: top, pageBottom: bottom, pages: pages,
		cspHeader: csp,
	}, nil
}

func (s *site) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("X-Frame-Options", "DENY")
	h.Set("Content-Security-Policy", s.cspHeader)
	h.Set("Referrer-Policy", "no-referrer")
	switch r.Method {
	case http.MethodGet, http.MethodHead:
		s.get(w, r)
	case http.MethodPost:
		s.post(w, r)
	default:
		h.Set("Allow", "GET, HEAD, POST")
		answerText(w, r, http.StatusMethodNotAllowed, "not allowed")
	}
}

func (s *site) get(w http.ResponseWriter, r *http.Request) {
	address := r.URL.Path
	if file, ok := s.static[address]; ok {
		answerFile(w, r, file)
		return
	}
	now := strconv.FormatInt(time.Now().UnixMilli(), 10)
	switch address {
	case "/":
		s.answerPage(w, r)
		return
	case "/ping":
		w.Header().Set("X-Server-Time", now)
		w.WriteHeader(http.StatusNoContent)
		return
	case "/ip":
		w.Header().Set("Access-Control-Allow-Origin", "*")
		answerText(w, r, http.StatusOK, cleanText(visitor(r), 120)+"\n")
		return
	case "/me":
		w.Header().Set("X-Server-Time", now)
		w.Header().Set("Accept-CH", acceptCH)
		if s.v4Origin != "" {
			w.Header().Set("X-V4-Origin", s.v4Origin)
		}
		if s.v6Origin != "" {
			w.Header().Set("X-V6-Origin", s.v6Origin)
		}
		if agent := r.UserAgent(); agent != "" {
			sum := sha256.Sum256([]byte(agent))
			w.Header().Set("X-UA-Hash", hex.EncodeToString(sum[:])[:16])
		}
		answerJSON(w, r, s.visitorDetails(r, s.ptr.get(visitor(r))))
		return
	case "/myinfo":
		answerText(w, r, http.StatusOK, s.visitorLines(r))
		return
	}
	if code, ok := strings.CutPrefix(address, "/result/"); ok {
		var wait time.Duration
		if raw := r.URL.Query().Get("wait"); raw != "" {
			if sec, err := strconv.Atoi(raw); err == nil && sec > 0 {
				wait = time.Duration(min(sec, 60)) * time.Second
				_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(wait + 5*time.Second))
			}
		}
		after := 0
		if raw := r.URL.Query().Get("after"); raw != "" {
			if n, err := strconv.Atoi(raw); err == nil && n > 0 {
				after = n
			}
		}
		if found, ok := s.sessions.waitResult(r.Context(), code, r.Header.Get("X-Secret"), wait, after); ok {
			answerJSON(w, r, found)
		} else {
			answerText(w, r, http.StatusNotFound, "not found")
		}
		return
	}
	if r.Method == http.MethodGet {
		if what, ok := s.sessions.open(strings.TrimPrefix(address, "/")); ok {
			if page, ok := s.pages[what]; ok {
				answer(w, r, http.StatusOK, page.kind, page.raw, page.zipped)
			} else {
				s.answerPage(w, r)
			}
			return
		}
	}
	answerText(w, r, http.StatusNotFound, "This address is unknown or has expired.")
}

func (s *site) post(w http.ResponseWriter, r *http.Request) {
	code := strings.TrimPrefix(r.URL.Path, "/")
	kind, _ := s.sessions.kindOf(code)
	most := int64(maxReport)
	if kind == wantsPicture {
		most = maxPicture
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, most))
	if err != nil {
		answerText(w, r, http.StatusBadRequest, "bad request")
		return
	}
	switch r.URL.Path {
	case "/new", "/new/taps", "/new/picture", "/new/keys":
		what := wantsReport
		switch r.URL.Path {
		case "/new/taps":
			what = wantsTaps
		case "/new/picture":
			what = wantsPicture
		case "/new/keys":
			what = wantsKeys
		}
		code, secret, ok := s.sessions.create(household(visitor(r)), what)
		if !ok {
			answerText(w, r, http.StatusTooManyRequests, "too many")
			return
		}
		answerJSON(w, r, rows{{"code", code}, {"secret", secret}})
		return
	}
	taken := false
	switch kind {
	case wantsPicture:
		if found := http.DetectContentType(body); found != "image/jpeg" && found != "image/png" {
			answerText(w, r, http.StatusBadRequest, "bad picture")
			return
		}
		taken = s.sessions.picture(code, body)
	case wantsKeys:
		var sent *string
		if err := json.Unmarshal(body, &sent); err != nil || sent == nil {
			answerText(w, r, http.StatusBadRequest, "bad event")
			return
		}
		taken = s.sessions.event(code, cleanText(*sent, 60))
	case wantsTaps:
		sent, err := readTap(body)
		if err != nil {
			answerText(w, r, http.StatusBadRequest, "bad tap")
			return
		}
		taken = s.sessions.tap(code, sent)
	default:
		sent, err := readReport(body)
		if err != nil {
			answerText(w, r, http.StatusBadRequest, "bad report")
			return
		}
		taken = s.sessions.report(code, sent)
	}
	if !taken {
		answerText(w, r, http.StatusNotFound, "not found")
		return
	}
	answerText(w, r, http.StatusOK, "ok")
}

func (s *site) answerPage(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Accept-CH", acceptCH)
	page := []byte(s.pageTop + s.noscriptBlock(r) + s.pageBottom)
	answer(w, r, http.StatusOK, "text/html", page, nil)
}

func answerFile(w http.ResponseWriter, r *http.Request, file asset) {
	w.Header().Set("Cache-Control", "public, max-age=86400")
	w.Header().Set("ETag", file.etag)
	if len(file.raw) > 512 {
		w.Header().Set("Vary", "Accept-Encoding")
	}
	if known := r.Header.Get("If-None-Match"); strings.TrimSpace(known) == "*" || strings.Contains(known, file.etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	answer(w, r, http.StatusOK, file.kind, file.raw, file.zipped)
}

func answerText(w http.ResponseWriter, r *http.Request, status int, text string) {
	answer(w, r, status, "text/plain", []byte(text), nil)
}

func answerJSON(w http.ResponseWriter, r *http.Request, value any) {
	data, err := json.Marshal(value)
	if err != nil {
		answerText(w, r, http.StatusInternalServerError, "something went wrong")
		return
	}
	answer(w, r, http.StatusOK, "application/json", data, nil)
}

// answer sends data, compressed when that helps and the visitor accepts it. zipped may hold it ready made.
func answer(w http.ResponseWriter, r *http.Request, status int, kind string, data, zipped []byte) {
	h := w.Header()
	if len(data) > 512 {
		h.Set("Vary", "Accept-Encoding")
		if strings.Contains(strings.ToLower(r.Header.Get("Accept-Encoding")), "gzip") {
			if zipped == nil {
				zipped = zipPooled(data)
			}
			if len(zipped) < len(data) {
				data = zipped
				h.Set("Content-Encoding", "gzip")
			}
		}
	}
	h.Set("Content-Type", kind+"; charset=utf-8")
	h.Set("Content-Length", strconv.Itoa(len(data)))
	w.WriteHeader(status)
	if r.Method != http.MethodHead {
		w.Write(data) // fails only when the visitor has left
	}
}

// every runs the jobs again and again until ctx ends.
func every(ctx context.Context, interval time.Duration, jobs ...func()) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			for _, job := range jobs {
				job()
			}
		}
	}
}

func runServer(ctx context.Context, addr string, handler http.Handler) error {
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	return runServerOnListener(ctx, ln, handler)
}

func runServerOnListener(ctx context.Context, ln net.Listener, handler http.Handler) error {
	server := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      10 * time.Second,
		IdleTimeout:       2 * time.Minute, // longer than the tunnel keeps its connections, so it never meets a closed one
		MaxHeaderBytes:    64 << 10,
	}
	errCh := make(chan error, 1)
	go func() {
		if err := server.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
		close(errCh)
	}()
	select {
	case err := <-errCh:
		return err
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return server.Shutdown(shutdownCtx)
	}
}

func main() {
	port := flag.Int("port", 7864, "port to listen on, on this machine only")
	v4Origin := flag.String("v4-origin", "", "optional IPv4-only origin (e.g. https://v4.example.com) for dual-stack detection")
	v6Origin := flag.String("v6-origin", "", "optional IPv6-only origin (e.g. https://v6.example.com) for dual-stack detection")
	flag.Parse()
	static, err := fs.Sub(embedded, "static")
	if err != nil {
		log.Fatal(err)
	}
	handler, err := newSite(static, time.Now)
	if err != nil {
		log.Fatal(err)
	}
	handler.setDualStackOrigins(*v4Origin, *v6Origin)
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	go every(ctx, time.Minute, handler.sessions.sweep, handler.ptr.sweep)
	if err := runServer(ctx, fmt.Sprintf("127.0.0.1:%d", *port), handler); err != nil {
		log.Fatal(err)
	}
}
