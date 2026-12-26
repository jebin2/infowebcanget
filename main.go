// infowebcanget.voidall.com: shows visitors what their browser reveals about their device.
//
//	GET  /                -> the page (with server-rendered <noscript> telemetry)
//	GET  /me              -> what only the server can see: address, country, headers, protocol
//	GET  /myinfo          -> the same as readable lines, for curl
//	GET  /ping            -> 204 No Content for lightweight latency/jitter measurement
//
// Tools such as Floater can also use one-time addresses, to read a report from another device:
//
//	POST /new             -> {"code", "secret"}      the tool asks for a code
//	GET  /<code>          -> the page                the phone opens it
//	POST /<code>          <- the report              the page sends it
//	GET  /result/<code>   -> {"opened", "report"}    the tool reads it, with the secret in X-Secret
//
//	POST /new/taps        -> the same, for a page that reports where it is tapped instead.
//	                         Its result has "taps", a growing list, and can be read again and again.
//
// Both are kept in memory only: reports until read, and everything for five minutes at most.
// Visits to the front page are not kept or logged at all. The page is built into the program.
package main

import (
	"bytes"
	"compress/gzip"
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
	"math/big"
	"net"
	"net/http"
	"net/netip"
	"path"
	"slices"
	"strconv"
	"strings"
	"sync"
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
	X          *float64 `json:"x"`
	Y          *float64 `json:"y"`
	PageWidth  *float64 `json:"pageWidth"`
	PageHeight *float64 `json:"pageHeight"`
	Width      *float64 `json:"width"`
	Height     *float64 `json:"height"`
}

func readTap(body []byte) (*tap, error) {
	var t tap
	if err := json.Unmarshal(body, &t); err != nil {
		return nil, err
	}
	if !allGood(t.X, t.Y, t.PageWidth, t.PageHeight, t.Width, t.Height) {
		return nil, errors.New("a number is missing or out of range")
	}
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
}

// kind is which page a code opens.
type kind int

const (
	wantsReport kind = iota
	wantsTaps
)

type result struct {
	Opened bool    `json:"opened"`
	Report *report `json:"report"`
	Taps   []*tap  `json:"taps,omitempty"`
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
	s.live[code] = &session{visitor: visitor, secret: secret, made: s.clock(), kind: what}
	return code, secret, true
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
	return true
}

// result needs the secret, and deletes the session once it hands out the report.
func (s *sessions) result(code, secret string) (result, bool) {
	s.lock.Lock()
	defer s.lock.Unlock()
	one := s.find(code)
	if one == nil || subtle.ConstantTimeCompare([]byte(one.secret), []byte(secret)) != 1 {
		return result{}, false
	}
	if one.report != nil {
		delete(s.live, code)
	}
	return result{one.opened, one.report, slices.Clone(one.taps)}, true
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

func randomCode() string {
	code := make([]byte, codeLength)
	for i := range code {
		n, err := rand.Int(rand.Reader, big.NewInt(int64(len(letters))))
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

// ── What the server sees of a visitor ─────────────────────────────────────────

func visitor(r *http.Request) string {
	// Behind Cloudflare every visitor comes from the tunnel; this header tells them apart.
	if address := r.Header.Get("CF-Connecting-IP"); address != "" {
		return address
	}
	host, _, _ := net.SplitHostPort(r.RemoteAddr)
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
func visitorDetails(r *http.Request) rows {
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

func visitorLines(r *http.Request) string {
	all := visitorDetails(r)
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
func noscriptBlock(r *http.Request) string {
	all := visitorDetails(r)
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
	static     map[string]asset
	pageTop    string
	pageBottom string
	taps       asset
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
	taps, found := static["/taps.html"]
	if !found {
		return nil, errors.New("taps.html is missing")
	}
	// Pages are shown at their own addresses only.
	delete(static, "/index.html")
	delete(static, "/taps.html")
	return &site{newSessions(clock), static, top, bottom, taps}, nil
}

func (s *site) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("X-Frame-Options", "DENY")
	h.Set("Content-Security-Policy", csp)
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
	case "/me":
		w.Header().Set("X-Server-Time", now)
		w.Header().Set("Accept-CH", acceptCH)
		if agent := r.UserAgent(); agent != "" {
			sum := sha256.Sum256([]byte(agent))
			w.Header().Set("X-UA-Hash", hex.EncodeToString(sum[:])[:16])
		}
		answerJSON(w, r, visitorDetails(r))
		return
	case "/myinfo":
		answerText(w, r, http.StatusOK, visitorLines(r))
		return
	}
	if code, ok := strings.CutPrefix(address, "/result/"); ok {
		if found, ok := s.sessions.result(code, r.Header.Get("X-Secret")); ok {
			answerJSON(w, r, found)
		} else {
			answerText(w, r, http.StatusNotFound, "not found")
		}
		return
	}
	if r.Method == http.MethodGet {
		if what, ok := s.sessions.open(strings.TrimPrefix(address, "/")); ok {
			if what == wantsTaps {
				answer(w, r, http.StatusOK, s.taps.kind, s.taps.raw, s.taps.zipped)
			} else {
				s.answerPage(w, r)
			}
			return
		}
	}
	answerText(w, r, http.StatusNotFound, "This address is unknown or has expired.")
}

func (s *site) post(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxReport))
	if err != nil {
		answerText(w, r, http.StatusBadRequest, "bad request")
		return
	}
	switch r.URL.Path {
	case "/new", "/new/taps":
		what := wantsReport
		if r.URL.Path == "/new/taps" {
			what = wantsTaps
		}
		code, secret, ok := s.sessions.create(visitor(r), what)
		if !ok {
			answerText(w, r, http.StatusTooManyRequests, "too many")
			return
		}
		answerJSON(w, r, rows{{"code", code}, {"secret", secret}})
		return
	}
	code := strings.TrimPrefix(r.URL.Path, "/")
	taken := false
	if what, _ := s.sessions.kindOf(code); what == wantsTaps {
		sent, err := readTap(body)
		if err != nil {
			answerText(w, r, http.StatusBadRequest, "bad tap")
			return
		}
		taken = s.sessions.tap(code, sent)
	} else {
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
	page := []byte(s.pageTop + noscriptBlock(r) + s.pageBottom)
	answer(w, r, http.StatusOK, "text/html", page, nil)
}

func answerFile(w http.ResponseWriter, r *http.Request, file asset) {
	w.Header().Set("Cache-Control", "public, max-age=86400")
	w.Header().Set("ETag", file.etag)
	if known := r.Header.Get("If-None-Match"); strings.TrimSpace(known) == "*" || strings.Contains(known, file.etag) {
		w.Header().Set("Vary", "Accept-Encoding")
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
				zipped = zip(data, gzip.DefaultCompression)
			}
			data = zipped
			h.Set("Content-Encoding", "gzip")
		}
	}
	h.Set("Content-Type", kind+"; charset=utf-8")
	h.Set("Content-Length", strconv.Itoa(len(data)))
	w.WriteHeader(status)
	if r.Method != http.MethodHead {
		w.Write(data) // fails only when the visitor has left
	}
}

func main() {
	port := flag.Int("port", 7864, "port to listen on, on this machine only")
	flag.Parse()
	static, err := fs.Sub(embedded, "static")
	if err != nil {
		log.Fatal(err)
	}
	handler, err := newSite(static, time.Now)
	if err != nil {
		log.Fatal(err)
	}
	server := &http.Server{
		Addr:           fmt.Sprintf("127.0.0.1:%d", *port),
		Handler:        handler,
		ReadTimeout:    10 * time.Second,
		WriteTimeout:   10 * time.Second,
		IdleTimeout:    2 * time.Minute, // longer than the tunnel keeps its connections, so it never meets a closed one
		MaxHeaderBytes: 64 << 10,
	}
	log.Fatal(server.ListenAndServe())
}
