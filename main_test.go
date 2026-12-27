package main

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/http/httptest"
	"reflect"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/fstest"
	"time"
)

const goodReport = `{"width":393,"height":852,"scale":3,"pageWidth":393,"pageHeight":700,"touchPoints":5,` +
	`"details":{"Screen":{"Z":"1","A":"2"},"Device":{"Likely device":"Test\u001b[31m"}}}`

type headers map[string]string

func startSite(t *testing.T) (string, *site) {
	t.Helper()
	static, err := fs.Sub(embedded, "static")
	if err != nil {
		t.Fatal(err)
	}
	s, err := newSite(static, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(s)
	t.Cleanup(server.Close)
	return server.URL, s
}

// ask sends a request exactly as given: no added compression, no following of redirects.
func ask(t *testing.T, method, url, body string, h headers) (*http.Response, string) {
	t.Helper()
	r, err := http.NewRequest(method, url, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range h {
		r.Header.Set(name, value)
	}
	answer, err := (&http.Transport{DisableCompression: true, DisableKeepAlives: true}).RoundTrip(r)
	if err != nil {
		t.Fatal(err)
	}
	defer answer.Body.Close()
	data, err := io.ReadAll(answer.Body)
	if err != nil {
		t.Fatal(err)
	}
	return answer, string(data)
}

func newCode(t *testing.T, url string) (code, secret string) {
	t.Helper()
	_, body := ask(t, "POST", url+"/new", "", nil)
	var made struct{ Code, Secret string }
	if err := json.Unmarshal([]byte(body), &made); err != nil || len(made.Code) != codeLength || len(made.Secret) != 32 {
		t.Fatalf("unexpected answer %q", body)
	}
	return made.Code, made.Secret
}

func TestSessions(t *testing.T) {
	now := time.Now()
	fresh := func() *sessions { return newSessions(func() time.Time { return now }) }

	t.Run("result needs the secret and is read once", func(t *testing.T) {
		s := fresh()
		code, secret, _ := s.create("a", wantsReport)
		if _, ok := s.result(code, "wrong"); ok {
			t.Error("a wrong secret worked")
		}
		if got, ok := s.result(code, secret); !ok || got.Opened || got.Report != nil {
			t.Error("a new code should be unopened and empty")
		}
		first, second := &report{}, &report{}
		if _, ok := s.open(code); !ok || !s.report(code, first) {
			t.Error("could not open and report")
		}
		if s.report(code, second) {
			t.Error("a second report was taken")
		}
		if got, ok := s.result(code, secret); !ok || !got.Opened || got.Report != first {
			t.Error("the first report should come back")
		}
		if _, ok := s.result(code, secret); ok {
			t.Error("the report could be read twice")
		}
	})

	t.Run("expires", func(t *testing.T) {
		s := fresh()
		code, secret, _ := s.create("a", wantsReport)
		now = now.Add(keepFor + time.Second)
		if _, ok := s.open(code); ok {
			t.Error("an old code could be opened")
		}
		if _, ok := s.result(code, secret); ok {
			t.Error("an old code could be read")
		}
	})

	t.Run("limits", func(t *testing.T) {
		s := fresh()
		for range maxPerVisitor {
			if _, _, ok := s.create("a", wantsReport); !ok {
				t.Fatal("refused too early")
			}
		}
		if _, _, ok := s.create("a", wantsReport); ok {
			t.Error("one visitor got too many codes")
		}
		if _, _, ok := s.create("b", wantsReport); !ok {
			t.Error("another visitor was refused")
		}
		now = now.Add(keepFor + time.Second)
		if _, _, ok := s.create("a", wantsReport); !ok {
			t.Error("old codes still count")
		}
		for i := range maxSessions {
			s.create(fmt.Sprint("many", i), wantsReport)
		}
		if _, _, ok := s.create("c", wantsReport); ok || len(s.live) != maxSessions {
			t.Errorf("%d codes at once", len(s.live))
		}
	})
}

func TestWholeRound(t *testing.T) {
	url, _ := startSite(t)
	code, secret := newCode(t, url)
	if answer, page := ask(t, "GET", url+"/"+code, "", nil); answer.StatusCode != 200 || !strings.Contains(page, "/main.js") {
		t.Error("the one-time address does not show the page")
	}
	if answer, _ := ask(t, "POST", url+"/"+code, goodReport, nil); answer.StatusCode != 200 {
		t.Error("the report was refused")
	}
	if answer, _ := ask(t, "GET", url+"/result/"+code, "", nil); answer.StatusCode != 404 {
		t.Error("the report could be read without the secret")
	}
	// Control characters are gone, and groups and rows keep the order they were sent in.
	want := `{"opened":true,"report":` + strings.Replace(goodReport, `\u001b`, "", 1) + `}`
	if _, body := ask(t, "GET", url+"/result/"+code, "", headers{"X-Secret": secret}); body != want {
		t.Errorf("got  %s\nwant %s", body, want)
	}
}

func TestLookingWithHeadDoesNotOpenACode(t *testing.T) {
	url, _ := startSite(t)
	code, secret := newCode(t, url)
	ask(t, "HEAD", url+"/"+code, "", nil)
	if _, body := ask(t, "GET", url+"/result/"+code, "", headers{"X-Secret": secret}); body != `{"opened":false,"report":null}` {
		t.Error(body)
	}
}

func TestPicture(t *testing.T) {
	url, _ := startSite(t)
	jpeg := "\xff\xd8\xff" + strings.Repeat("x", 100000)
	var made struct{ Code, Secret string }
	ready := func() string {
		_, body := ask(t, "POST", url+"/new/picture", "", nil)
		if err := json.Unmarshal([]byte(body), &made); err != nil {
			t.Fatal(err)
		}
		return url + "/" + made.Code
	}
	send := func(address, body string) int {
		answer, _ := ask(t, "POST", address, body, nil)
		return answer.StatusCode
	}
	address := ready()
	if answer, page := ask(t, "GET", address, "", nil); answer.StatusCode != 200 || !strings.Contains(page, "/picture.js?v=") {
		t.Error("the one-time address does not show the picture page")
	}
	for name, bad := range map[string]string{"text": "hello", "html": "<html>", "too big": "\xff\xd8\xff" + strings.Repeat("x", maxPicture)} {
		if got := send(address, bad); got != 400 {
			t.Errorf("%s: got %d", name, got)
		}
	}
	if got := send(address, jpeg); got != 200 {
		t.Fatalf("a good picture: got %d", got)
	}
	if got := send(address, jpeg); got != 404 {
		t.Errorf("a second picture: got %d", got)
	}
	result := url + "/result/" + made.Code
	if answer, _ := ask(t, "GET", result, "", headers{"X-Secret": "wrong"}); answer.StatusCode != 404 {
		t.Error("a wrong secret worked")
	}
	_, body := ask(t, "GET", result+"?wait=5", "", headers{"X-Secret": made.Secret})
	var got struct{ Picture []byte }
	if err := json.Unmarshal([]byte(body), &got); err != nil || string(got.Picture) != jpeg {
		t.Error("the picture did not come back as it was sent")
	}
	if answer, _ := ask(t, "GET", result, "", headers{"X-Secret": made.Secret}); answer.StatusCode != 404 {
		t.Error("the picture could be read twice")
	}
	// Other addresses keep their small limit.
	report, _ := newCode(t, url)
	if got := send(url+"/"+report, jpeg); got != 400 {
		t.Errorf("a picture sent as a report: got %d", got)
	}
}

func TestPicturesDoNotFillTheMemory(t *testing.T) {
	s := newSessions(time.Now)
	for i := range maxPictures + 1 {
		code, _, _ := s.create(fmt.Sprint(i), wantsPicture)
		if taken := s.picture(code, []byte("x")); taken != (i < maxPictures) {
			t.Errorf("picture %d: taken is %v", i, taken)
		}
	}
}

func TestKeys(t *testing.T) {
	url, _ := startSite(t)
	_, body := ask(t, "POST", url+"/new/keys", "", nil)
	var made struct{ Code, Secret string }
	if err := json.Unmarshal([]byte(body), &made); err != nil {
		t.Fatal(err)
	}
	address := url + "/" + made.Code
	if answer, page := ask(t, "GET", address, "", nil); answer.StatusCode != 200 || !strings.Contains(page, "/keys.js?v=") {
		t.Error("the one-time address does not show the keyboard test")
	}
	for _, bad := range []string{"", "null", "5", "{}"} {
		if answer, _ := ask(t, "POST", address, bad, nil); answer.StatusCode != 400 {
			t.Errorf("%q: got %d", bad, answer.StatusCode)
		}
	}
	for i := range maxEvents + 1 {
		want := 200
		if i == maxEvents {
			want = 404
		}
		if answer, _ := ask(t, "POST", address, `"key\u001b Tab"`, nil); answer.StatusCode != want {
			t.Fatalf("event %d: got %d", i, answer.StatusCode)
		}
		if i == 1 {
			_, body := ask(t, "GET", url+"/result/"+made.Code+"?wait=5&after=1", "", headers{"X-Secret": made.Secret})
			if want := `{"opened":true,"report":null,"events":["key Tab","key Tab"]}`; body != want {
				t.Errorf("got %s", body)
			}
		}
	}
}

func TestTaps(t *testing.T) {
	url, _ := startSite(t)
	_, body := ask(t, "POST", url+"/new/taps", "", nil)
	var made struct{ Code, Secret string }
	if err := json.Unmarshal([]byte(body), &made); err != nil {
		t.Fatal(err)
	}
	result := func() string {
		_, body := ask(t, "GET", url+"/result/"+made.Code, "", headers{"X-Secret": made.Secret})
		return body
	}
	if answer, page := ask(t, "GET", url+"/"+made.Code, "", nil); answer.StatusCode != 200 || !strings.Contains(page, "/taps.js?v=") ||
		answer.Header.Get("Cache-Control") != "no-store" {
		t.Error("the one-time address does not show the pointer test")
	}
	if got := result(); got != `{"opened":true,"report":null}` {
		t.Error(got)
	}
	tap := `{"x":10.5,"y":%d,"pageWidth":375,"pageHeight":549,"width":375,"height":667}`
	for i := range maxTaps + 1 {
		want := 200
		if i == maxTaps {
			want = 404
		}
		if answer, _ := ask(t, "POST", url+"/"+made.Code, fmt.Sprintf(tap, i), nil); answer.StatusCode != want {
			t.Fatalf("tap %d: got %d", i, answer.StatusCode)
		}
		if i == 1 {
			want := `{"opened":true,"report":null,"taps":[` + fmt.Sprintf(tap, 0) + "," + fmt.Sprintf(tap, 1) + `]}`
			if first, second := result(), result(); first != want || second != want {
				t.Errorf("got %s, then %s", first, second)
			}
		}
	}
	for _, bad := range []string{"", "{}", goodReport, `{"x":-1,"y":1,"pageWidth":1,"pageHeight":1,"width":1,"height":1}`} {
		if answer, _ := ask(t, "POST", url+"/"+made.Code, bad, nil); answer.StatusCode != 400 {
			t.Errorf("%.40q: got %d", bad, answer.StatusCode)
		}
	}
	code, _ := newCode(t, url)
	if answer, _ := ask(t, "POST", url+"/"+code, fmt.Sprintf(tap, 1), nil); answer.StatusCode != 400 {
		t.Error("a report page took a tap")
	}
}

func TestStaticFilesAndHeaders(t *testing.T) {
	url, _ := startSite(t)
	for address, kind := range map[string]string{
		"/": "text/html", "/main.js": "text/javascript", "/probes.js": "text/javascript", "/style.css": "text/css",
	} {
		answer, _ := ask(t, "GET", url+address, "", nil)
		h := answer.Header
		if !strings.HasPrefix(h.Get("Content-Type"), kind) || h.Get("X-Frame-Options") != "DENY" ||
			!strings.Contains(h.Get("Content-Security-Policy"), "script-src 'self'") {
			t.Errorf("%s: wrong headers %v", address, h)
		}
		if address == "/" {
			if h.Get("Cache-Control") != "no-store" || !strings.Contains(h.Get("Accept-CH"), "Sec-CH-UA") {
				t.Errorf("page: wrong headers %v", h)
			}
		} else if h.Get("ETag") == "" || !strings.Contains(h.Get("Cache-Control"), "max-age=") {
			t.Errorf("%s: wrong headers %v", address, h)
		}
	}
}

func TestEveryFileReferenceHasTheVersion(t *testing.T) {
	url, s := startSite(t)
	found := 0
	addresses := []string{"/"}
	for address := range s.static {
		addresses = append(addresses, address)
	}
	for _, address := range addresses {
		_, text := ask(t, "GET", url+address, "", nil)
		for name := range s.static {
			if strings.Contains(text, `"`+name+`"`) {
				t.Errorf("%s refers to %s without a version", address, name)
			}
			found += strings.Count(text, `"`+name+`?v=`)
		}
	}
	if found < 5 {
		t.Errorf("only %d references found", found)
	}
	_, page := ask(t, "GET", url+"/", "", nil)
	main := regexp.MustCompile(`src="(/main\.js\?v=\w+)"`).FindStringSubmatch(page)
	if main == nil {
		t.Fatal("the page does not load main.js")
	}
	if answer, _ := ask(t, "GET", url+main[1], "", nil); answer.StatusCode != 200 {
		t.Error("the versioned address does not work")
	}
}

func TestVersionChangesWithAnyFile(t *testing.T) {
	page := func(script string) asset {
		assets, err := loadStatic(fstest.MapFS{
			"index.html": {Data: []byte(`<script src="/a.js"></script>`)}, "a.js": {Data: []byte(script)}})
		if err != nil {
			t.Fatal(err)
		}
		return assets["/index.html"]
	}
	if !reflect.DeepEqual(page("1"), page("1")) {
		t.Error("the version changes by itself")
	}
	if page("1").etag == page("2").etag {
		t.Error("the version stays the same when a file changes")
	}
}

func TestCompressionAndCaching(t *testing.T) {
	url, _ := startSite(t)
	for address, text := range map[string]string{"/main.js": "collectSlow", "/": "<noscript>"} {
		answer, body := ask(t, "GET", url+address, "", headers{"Accept-Encoding": "gzip"})
		unzipped, err := gzip.NewReader(strings.NewReader(body))
		if err != nil || answer.Header.Get("Content-Encoding") != "gzip" {
			t.Fatalf("%s is not compressed: %v", address, err)
		}
		if data, _ := io.ReadAll(unzipped); !strings.Contains(string(data), text) {
			t.Errorf("%s does not contain %s", address, text)
		}
	}
	answer, _ := ask(t, "GET", url+"/main.js", "", nil)
	etag := answer.Header.Get("ETag")
	for _, known := range []string{etag, "W/" + etag} { // Cloudflare adds the W/
		if answer, body := ask(t, "GET", url+"/main.js", "", headers{"If-None-Match": known}); answer.StatusCode != 304 || body != "" {
			t.Errorf("%s: got %d", known, answer.StatusCode)
		}
	}
	if answer, body := ask(t, "HEAD", url+"/style.css", "", nil); answer.StatusCode != 200 || body != "" || answer.ContentLength <= 0 {
		t.Error("HEAD should give the size and no content")
	}
}

func TestMe(t *testing.T) {
	url, _ := startSite(t)
	answer, body := ask(t, "GET", url+"/me", "", headers{
		"CF-Connecting-IP": "10.1.2.3", "CF-IPCountry": "IN", "CF-IPCity": "Mumbai", "CF-Region": "Maharashtra",
		"CF-Region-Code": "MH", "CF-Timezone": "Asia/Kolkata", "CF-Ray": "abc-BOM", "CF-Visitor": `{"scheme":"https"}`,
		"CF-IPASN": "13335", "CF-TLS-Version": "TLSv1.3", "Accept-Encoding": "br, zstd", "Sec-GPC": "1",
		"Sec-CH-UA-Platform": `"Linux"`, "Sec-Fetch-Site": "none", "User-Agent": "TestBrowser/1.0",
	})
	want := `{"Your address":"10.1.2.3","IP version":"IPv4 (private)","ASN / Network":"AS13335","Country":"IN",` +
		`"Region":"Maharashtra (MH)","City":"Mumbai","Server time zone":"Asia/Kolkata","Reached through":"BOM",` +
		`"Protocol":"HTTPS (HTTP/1.1)","TLS":"TLSv1.3","Compression":"br, zstd","Privacy signal (HTTP)":"Sec-GPC: 1",` +
		`"Client hints (HTTP)":"Platform=\"Linux\"","Fetch metadata":"site=none"}`
	if body != want {
		t.Errorf("got  %s\nwant %s", body, want)
	}
	if !regexp.MustCompile(`^\d+$`).MatchString(answer.Header.Get("X-Server-Time")) || len(answer.Header.Get("X-UA-Hash")) != 16 {
		t.Errorf("wrong headers %v", answer.Header)
	}
	if _, body := ask(t, "GET", url+"/me", "", nil); strings.Contains(body, "Country") {
		t.Error("empty rows should be left out")
	}
}

func TestDescribeIP(t *testing.T) {
	for address, want := range map[string]string{
		"8.8.8.8": "IPv4 (public)", "2606:4700::1": "IPv6 (public)", "192.168.1.2": "IPv4 (private)", "fe80::1%eth0": "IPv6 (private)",
		"fd00::1": "IPv6 (private)", "127.0.0.1": "IPv4 (loopback)", "::1": "IPv6 (loopback)", "nonsense": "", "": "",
	} {
		if got := describeIP(address); got != want {
			t.Errorf("%q: got %q, want %q", address, got, want)
		}
	}
}

func TestMyinfo(t *testing.T) {
	url, _ := startSite(t)
	// U+009B starts a terminal command, like Escape does. Go refuses headers with Escape itself.
	_, text := ask(t, "GET", url+"/myinfo", "", headers{
		"CF-Connecting-IP": "203.0.113.7", "CF-IPCountry": "IN", "User-Agent": "curl/8.0\u009b31m"})
	for _, line := range []string{`Your address: +203\.0\.113\.7`, `Country: +IN`, `Browser or tool: +curl/8\.031m`} {
		if !regexp.MustCompile("(?m)^" + line + "$").MatchString(text) {
			t.Errorf("no line like %q in:\n%s", line, text)
		}
	}
	if !strings.HasSuffix(text, "\n") {
		t.Error("the last line does not end")
	}
}

func TestNoscriptAndPing(t *testing.T) {
	url, _ := startSite(t)
	_, page := ask(t, "GET", url+"/", "", headers{"CF-Connecting-IP": "198.51.100.9", "User-Agent": "<script>alert(1)</script>"})
	for _, text := range []string{"<noscript>", "198.51.100.9", "&lt;script&gt;alert(1)&lt;/script&gt;"} {
		if !strings.Contains(page, text) {
			t.Errorf("the page does not contain %s", text)
		}
	}
	if strings.Contains(page, "<script>alert(1)") || strings.Contains(page, noscriptMark) {
		t.Error("the page contains something it must not")
	}
	if answer, body := ask(t, "GET", url+"/ping", "", nil); answer.StatusCode != 204 || body != "" || answer.Header.Get("X-Server-Time") == "" {
		t.Error("wrong answer to /ping")
	}
}

func TestUnknownAddresses(t *testing.T) {
	url, _ := startSite(t)
	for _, address := range []string{"/abcdef", "/result/abcdef", "/result/", "/favicon.ico", "/../etc/passwd",
		"/main.go", "/static/main.js", "/index.html", "/taps.html", "//", "/me/"} {
		if answer, _ := ask(t, "GET", url+address, "", nil); answer.StatusCode != 404 {
			t.Errorf("%s: got %d", address, answer.StatusCode)
		}
	}
	if answer, _ := ask(t, "POST", url+"/abcdef", goodReport, nil); answer.StatusCode != 404 {
		t.Errorf("report to an unknown code: got %d", answer.StatusCode)
	}
	if answer, _ := ask(t, "DELETE", url+"/", "", nil); answer.StatusCode != 405 {
		t.Errorf("DELETE: got %d", answer.StatusCode)
	}
}

func TestBadReports(t *testing.T) {
	url, _ := startSite(t)
	code, _ := newCode(t, url)
	many := func(n int, value string) string {
		var entries []string
		for i := range n {
			entries = append(entries, fmt.Sprintf(`"%d":%s`, i, value))
		}
		return "{" + strings.Join(entries, ",") + "}"
	}
	with := func(old, new string) string {
		changed := strings.Replace(goodReport, old, new, 1)
		if changed == goodReport {
			t.Fatalf("%s is not in the report", old)
		}
		return changed
	}
	details := func(value string) string {
		return goodReport[:strings.Index(goodReport, `"details":`)] + `"details":` + value + "}"
	}
	for _, bad := range []string{
		"", "nope", "[]", "{}", "null", strings.Repeat("x", 20000), strings.Repeat("[", 15000), goodReport + "x",
		with(`"width":393,`, ""), with("393", `"wide"`), with("393", "null"), with("393", "NaN"), with("393", "1e999"),
		with("393", "100000"), with(`"scale":3`, `"scale":-1`),
		details("null"), details(`"text"`), details(`[]`), details(`{"a":1}`), details(`{"a":{"b":1}}`), details(`{"a":{"b":null}}`),
		details(many(21, "{}")), details(`{"a":` + many(41, `""`) + "}"),
	} {
		if answer, _ := ask(t, "POST", url+"/"+code, bad, nil); answer.StatusCode != 400 {
			t.Errorf("%.60q: got %d", bad, answer.StatusCode)
		}
	}
	if answer, _ := ask(t, "POST", url+"/"+code, details(many(20, many(40, `""`))), nil); answer.StatusCode != 200 {
		t.Errorf("the largest allowed report: got %d", answer.StatusCode)
	}
}

func TestLongTextIsCut(t *testing.T) {
	if got := cleanText("ééé\x00é", 4); got != "ééé" {
		t.Errorf("got %q", got)
	}
}

func TestVisitorFallback(t *testing.T) {
	cases := []struct {
		remote, cf, want string
	}{
		{"127.0.0.1:4321", "203.0.113.5", "203.0.113.5"},
		{"127.0.0.1:4321", "", "127.0.0.1"},
		{"[::1]:4321", "", "::1"},
		{"198.51.100.7", "", "198.51.100.7"},
		{"[2001:db8::1]", "", "2001:db8::1"},
	}
	for _, tc := range cases {
		r := httptest.NewRequest("GET", "/me", nil)
		r.RemoteAddr = tc.remote
		if tc.cf != "" {
			r.Header.Set("CF-Connecting-IP", tc.cf)
		}
		if got := visitor(r); got != tc.want {
			t.Errorf("remote=%q cf=%q: got %q, want %q", tc.remote, tc.cf, got, tc.want)
		}
	}
}

func TestZipPooledConcurrent(t *testing.T) {
	var wg sync.WaitGroup
	for i := range 16 {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			payload := strings.Repeat(fmt.Sprintf("hello-%d-", id), 200)
			out := zipPooled([]byte(payload))
			r, err := gzip.NewReader(strings.NewReader(string(out)))
			if err != nil {
				t.Errorf("reader: %v", err)
				return
			}
			got, err := io.ReadAll(r)
			r.Close()
			if err != nil || string(got) != payload {
				t.Errorf("mismatch for goroutine %d: err=%v len=%d", id, err, len(got))
			}
		}(i)
	}
	wg.Wait()
}

func TestGracefulShutdown(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		done <- runServerOnListener(ctx, ln, http.NotFoundHandler())
	}()
	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("shutdown returned error: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("server did not shut down cleanly")
	}
}

func TestIPShortcut(t *testing.T) {
	url, _ := startSite(t)
	res, body := ask(t, "GET", url+"/ip", "", headers{"CF-Connecting-IP": "198.51.100.42"})
	if res.StatusCode != 200 || body != "198.51.100.42\n" || res.Header.Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("got %d %q cors=%q", res.StatusCode, body, res.Header.Get("Access-Control-Allow-Origin"))
	}
}

func TestEUI64MACExtractionAndDualStack(t *testing.T) {
	for addr, want := range map[string]string{
		"2001:db8::21a:2bff:fe3c:4d5e": "00:1a:2b:3c:4d:5e",
		"fe80::a8bb:ccff:fedd:eeff":    "aa:bb:cc:dd:ee:ff",
		"2606:4700::1":                 "",
		"8.8.8.8":                      "",
		"::200:ff:fe00:0":              "",
	} {
		if got := extractEUI64MAC(addr); got != want {
			t.Errorf("extractEUI64MAC(%q) = %q, want %q", addr, got, want)
		}
	}

	for addr, want := range map[string]string{
		"2606:4700:1234:5678:aaaa:bbbb:cccc:dddd": "2606:4700:1234:5678::/64",
		"fe80::1":   "",
		"::1":       "",
		"8.8.8.8":   "",
		"not-an-ip": "",
	} {
		if got := ipv6Prefix64(addr); got != want {
			t.Errorf("ipv6Prefix64(%q) = %q, want %q", addr, got, want)
		}
	}
	for host, want := range map[string]string{
		"ec2-1-2-3-4.compute-1.amazonaws.com":   "Likely hosting / VPN (via PTR)",
		"static.1.2.3.4.clients.your-server.de": "Likely hosting / VPN (via PTR)",
		"dns.google":                            "",
		"":                                      "",
	} {
		if got := classifyPTR(host); got != want {
			t.Errorf("classifyPTR(%q) = %q, want %q", host, got, want)
		}
	}

	url, s := startSite(t)
	s.setDualStackOrigins("https://v4.example.com/", "https://v6.example.com; bad")
	res, body := ask(t, "GET", url+"/me", "", headers{"CF-Connecting-IP": "fe80::21a:2bff:fe3c:4d5e"})
	if !strings.Contains(body, `"MAC via IPv6 (EUI-64)":"00:1a:2b:3c:4d:5e"`) {
		t.Fatalf("expected EUI-64 MAC in /me: %s", body)
	}
	if res.Header.Get("X-V4-Origin") != "https://v4.example.com" || res.Header.Get("X-V6-Origin") != "" {
		t.Errorf("unexpected dual-stack headers: v4=%q v6=%q", res.Header.Get("X-V4-Origin"), res.Header.Get("X-V6-Origin"))
	}
	if !strings.Contains(res.Header.Get("Content-Security-Policy"), "connect-src 'self' https://v4.example.com;") {
		t.Errorf("CSP missing v4 origin: %s", res.Header.Get("Content-Security-Policy"))
	}
}

func TestLongPollResult(t *testing.T) {
	url, _ := startSite(t)
	code, secret := newCode(t, url)

	// Report arrives 40ms later; ?wait=5 should wake immediately instead of waiting 5s.
	go func() {
		time.Sleep(40 * time.Millisecond)
		ask(t, "POST", url+"/"+code, goodReport, nil)
	}()
	start := time.Now()
	res, body := ask(t, "GET", url+"/result/"+code+"?wait=5", "", headers{"X-Secret": secret})
	elapsed := time.Since(start)
	if res.StatusCode != 200 || !strings.Contains(body, `"width":393`) {
		t.Fatalf("unexpected long-poll report: %d %s", res.StatusCode, body)
	}
	if elapsed > 2*time.Second {
		t.Errorf("long-poll took too long: %v", elapsed)
	}

	// Bad secret fails immediately without blocking.
	start = time.Now()
	res, _ = ask(t, "GET", url+"/result/"+code+"?wait=5", "", headers{"X-Secret": "wrong"})
	if res.StatusCode != 404 || time.Since(start) > 500*time.Millisecond {
		t.Errorf("bad secret should return 404 immediately, got %d in %v", res.StatusCode, time.Since(start))
	}

	// Tap long-poll with ?wait=5&after=1 wakes when the 2nd tap lands.
	_, madeRaw := ask(t, "POST", url+"/new/taps", "", nil)
	var made struct{ Code, Secret string }
	json.Unmarshal([]byte(madeRaw), &made)
	tap1 := `{"x":10,"y":20,"pageWidth":400,"pageHeight":800,"width":400,"height":800,"scale":3,"pointerType":"touch","pressure":0.5,"contactWidth":12,"contactHeight":12,"t":15}`
	tap2 := `{"x":30,"y":40,"pageWidth":400,"pageHeight":800,"width":400,"height":800,"pointerType":"mouse","t":120}`
	ask(t, "POST", url+"/"+made.Code, tap1, nil)
	go func() {
		time.Sleep(40 * time.Millisecond)
		ask(t, "POST", url+"/"+made.Code, tap2, nil)
	}()
	start = time.Now()
	res, body = ask(t, "GET", url+"/result/"+made.Code+"?wait=5&after=1", "", headers{"X-Secret": made.Secret})
	if res.StatusCode != 200 || !strings.Contains(body, `"pointerType":"mouse"`) || !strings.Contains(body, `"scale":3`) {
		t.Fatalf("unexpected tap long-poll: %d %s", res.StatusCode, body)
	}
	if time.Since(start) > 2*time.Second {
		t.Errorf("tap long-poll took too long: %v", time.Since(start))
	}
	// Out-of-range optional tap field is rejected.
	if bad, _ := ask(t, "POST", url+"/"+made.Code, `{"x":1,"y":1,"pageWidth":1,"pageHeight":1,"width":1,"height":1,"scale":-2}`, nil); bad.StatusCode != 400 {
		t.Errorf("bad optional scale: got %d", bad.StatusCode)
	}
}

func TestReverseDNSPTR(t *testing.T) {
	now := time.Now()
	cache := newPTRCache(func() time.Time { return now })
	var calls atomic.Int32
	cache.lookup = func(_ context.Context, ip string) ([]string, error) {
		calls.Add(1)
		return []string{"dns.google."}, nil
	}
	// Private and documentation IPs must never trigger DNS lookups.
	for _, skip := range []string{"127.0.0.1", "10.0.0.1", "192.168.1.1", "203.0.113.7", "2001:db8::1"} {
		if got := cache.get(skip); got != "" {
			t.Errorf("%s: got %q", skip, got)
		}
	}
	if calls.Load() != 0 {
		t.Fatalf("expected 0 lookups for private/doc IPs, got %d", calls.Load())
	}
	// Public IP is looked up once, stripped of trailing dot, and cached.
	if got := cache.get("8.8.8.8"); got != "dns.google" {
		t.Fatalf("got %q", got)
	}
	if got := cache.get("8.8.8.8"); got != "dns.google" || calls.Load() != 1 {
		t.Fatalf("cache miss: got %q calls=%d", got, calls.Load())
	}
	// Addresses are forgotten after ten minutes, and not before.
	now = now.Add(9 * time.Minute)
	if cache.sweep(); len(cache.items) != 1 {
		t.Error("forgotten too early")
	}
	now = now.Add(time.Minute)
	if cache.sweep(); len(cache.items) != 0 {
		t.Error("an old address stayed in memory")
	}
}

func TestReverseDNSFailuresAreForgottenSoon(t *testing.T) {
	now := time.Now()
	cache := newPTRCache(func() time.Time { return now })
	for _, c := range []struct {
		err   error
		after time.Duration
		want  string
	}{
		{context.DeadlineExceeded, 11 * time.Second, "dns.google"}, // a slow name server is asked again
		{&net.DNSError{IsNotFound: true}, 11 * time.Second, ""},    // an address without a name is not
		{&net.DNSError{IsNotFound: true}, 11 * time.Minute, "dns.google"},
	} {
		clear(cache.items)
		cache.lookup = func(context.Context, string) ([]string, error) { return nil, c.err }
		cache.get("8.8.8.8")
		cache.lookup = func(context.Context, string) ([]string, error) { return []string{"dns.google."}, nil }
		now = now.Add(c.after)
		if got := cache.get("8.8.8.8"); got != c.want {
			t.Errorf("%v later, after %v: got %q, want %q", c.after, c.err, got, c.want)
		}
	}
}

func TestPageDoesNotWaitForReverseDNS(t *testing.T) {
	url, s := startSite(t)
	release, asked := make(chan struct{}), make(chan struct{}, 9)
	s.ptr.lookup = func(context.Context, string) ([]string, error) {
		asked <- struct{}{}
		<-release
		return []string{"dns.google."}, nil
	}
	from := headers{"CF-Connecting-IP": "8.8.8.8"}
	if _, page := ask(t, "GET", url+"/", "", from); strings.Contains(page, "dns.google") {
		t.Error("the name cannot be known yet")
	} // it would hang here if the page waited
	<-asked
	close(release)
	if _, me := ask(t, "GET", url+"/me", "", from); !strings.Contains(me, "dns.google") {
		t.Error("/me has no name")
	}
	if _, page := ask(t, "GET", url+"/", "", from); !strings.Contains(page, "dns.google") {
		t.Error("the page does not show a name that is known")
	}
}

func TestOneHomeCannotTakeAllCodes(t *testing.T) {
	url, _ := startSite(t)
	made := func(address string) bool {
		answer, _ := ask(t, "POST", url+"/new", "", headers{"CF-Connecting-IP": address})
		return answer.StatusCode == http.StatusOK
	}
	for i := range maxPerVisitor + 1 {
		if got, want := made(fmt.Sprintf("2a00:1:2:3::%x", i+1)), i < maxPerVisitor; got != want {
			t.Fatalf("code %d from one home: %v, want %v", i+1, got, want)
		}
	}
	for _, other := range []string{"2a00:1:2:4::1", "8.8.8.8", "8.8.4.4"} {
		if !made(other) {
			t.Errorf("%s got no code", other)
		}
	}
}

func TestSessionSweeper(t *testing.T) {
	var mu sync.Mutex
	now := time.Now()
	s := newSessions(func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		return now
	})
	s.create("a", wantsReport)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		every(ctx, 10*time.Millisecond, s.sweep)
		close(done)
	}()
	mu.Lock()
	now = now.Add(keepFor + time.Second)
	mu.Unlock()
	time.Sleep(40 * time.Millisecond)
	s.lock.Lock()
	left := len(s.live)
	s.lock.Unlock()
	cancel()
	<-done
	if left != 0 {
		t.Errorf("sweeper left %d expired sessions", left)
	}
}

func BenchmarkAnswerPageGzip(b *testing.B) {
	static, err := fs.Sub(embedded, "static")
	if err != nil {
		b.Fatal(err)
	}
	s, err := newSite(static, time.Now)
	if err != nil {
		b.Fatal(err)
	}
	req := httptest.NewRequest("GET", "/", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	req.Header.Set("CF-Connecting-IP", "203.0.113.7")
	req.Header.Set("CF-IPCountry", "IN")
	b.ReportAllocs()
	b.ResetTimer()
	for range b.N {
		w := httptest.NewRecorder()
		s.ServeHTTP(w, req)
	}
}
