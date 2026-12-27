# Info Web Can Get

See what any website can learn about your device, browser, and connection — without asking you.

**Live site:** [infowebcanget.voidall.com](https://infowebcanget.voidall.com)

## What it shows

- **Device & hardware:** likely device model, OS, CPU cores/tier, memory, battery, keyboard layout, touch support
- **Screen & graphics:** resolution, scale, refresh rate, HDR/color gamut, WebGL/WebGPU renderer
- **Browser & fingerprints:** engine, codecs, detected fonts, Canvas/WebGL/Audio hashes, cross-Incognito Hardware ID, consistency checks
- **Live behavior:** pointer, scroll, typing cadence, tab switches, and paste events (stays in your browser)
- **Network & server view:** IP address, IPv6 `/64` prefix, EUI-64 MAC leak check, reverse DNS, country/city, protocol, TLS, and HTTP headers (also works with JavaScript disabled)
- **Permission-gated APIs (opt-in):** click **Unlock all info** or test individual buttons to see what a site gets if you grant GPS, camera/mic labels, local fonts, monitors, clipboard, MIDI, or USB/Bluetooth/HID pickers

## Quick start

### In a browser

Open [infowebcanget.voidall.com](https://infowebcanget.voidall.com):

- Press `/` to filter signals
- Use **Copy text**, **Copy JSON**, or **Download JSON** to export everything
- Use **Track changes** to highlight live changes, or **Compare JSON** to diff against another browser, Incognito tab, or VPN session (100% local)
- Click **Unlock all info** to test permission-gated APIs (nothing runs until you click)

### In a terminal

```bash
# Readable summary of what the server sees
curl https://infowebcanget.voidall.com/myinfo

# Same data as JSON
curl https://infowebcanget.voidall.com/me

# Bare IP address (useful in scripts)
curl https://infowebcanget.voidall.com/ip
```

### Inspect another device from a script

Generate a one-time link, open it on a phone or other device, and read back the report:

```bash
# 1. Request a one-time code and secret
curl -s -X POST https://infowebcanget.voidall.com/new
# {"code":"abcdef","secret":"..."}

# 2. Open https://infowebcanget.voidall.com/abcdef on the target device

# 3. Wait up to 60s for the report (deleted as soon as it is read)
curl -s -H "X-Secret: <secret>" "https://infowebcanget.voidall.com/result/abcdef?wait=30"
```

> **Note:** One-time sessions stay in memory for at most 5 minutes and are deleted immediately once read (limited to 20 active codes per IP / IPv6 `/64`). Never open a one-time link sent by someone you don't trust — whoever created it receives the report.

## API & routes

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/` | Main web page (includes server-rendered `<noscript>` info) |
| `GET` | `/myinfo` | Plain-text summary of server-side request details |
| `GET` | `/me` | JSON version of `/myinfo` |
| `GET` | `/ip` | Bare client IP address (CORS-enabled) |
| `GET` | `/ping` | `204 No Content` with `X-Server-Time` for latency checks |
| `POST` | `/new` | Create a one-time `{ "code", "secret" }` session |
| `GET` | `/<code>` | Open the page for a one-time session |
| `POST` | `/<code>` | Submit the report for a one-time session |
| `GET` | `/result/<code>` | Fetch the report (`X-Secret` header required, optional `?wait=1..60`) |

## Run it locally

Requires **Go 1.22+** (zero external Go dependencies; all static files are embedded into a single binary).

```bash
git clone https://github.com/jebin2/infowebcanget.git
cd infowebcanget
go run .
```

Then open [http://127.0.0.1:7864](http://127.0.0.1:7864).

### Build a standalone binary

```bash
go build -o infowebcanget .
./infowebcanget -port 7864
```

### Flags

| Flag | Default | Description |
| --- | --- | --- |
| `-port` | `7864` | Localhost port to listen on (`127.0.0.1:<port>`) |
| `-v4-origin` | `""` | Optional IPv4-only origin (e.g. `https://v4.example.com`) for dual-stack detection |
| `-v6-origin` | `""` | Optional IPv6-only origin (e.g. `https://v6.example.com`) for dual-stack detection |

### Deploy on a Linux VPS

`deploy.sh` builds the binary, runs Go tests, installs a hardened `systemd` service, and configures a Cloudflare Tunnel route:

```bash
bash deploy.sh
```

Override defaults with `DOMAIN=example.com PORT=7864 bash deploy.sh`.

## Privacy

- Nothing is saved to disk or logged.
- Normal page visits are not stored at all.
- Visitor IPs are looked up via public reverse DNS (PTR) and cached in memory for about 10 minutes before being forgotten.
- One-time reports stay in memory for at most 5 minutes and are deleted as soon as they are fetched.
- The hosted instance is served through Cloudflare, which proxies every request.

## Project layout & tests

- `main.go` — HTTP server, embedded static assets, reverse DNS cache, and one-time sessions
- `static/index.html`, `static/style.css` — page markup and styles
- `static/main.js` — UI rendering, filtering, diffing, opt-in sandbox, and report upload
- `static/collect.js` — signal groups shown on the page (add a row here to display something new)
- `static/probes.js` — browser, hardware, fingerprint, and opt-in probes
- `static/device.js` — device and browser identification tables

Run all tests (requires Go 1.22+ and Node 22+):

```bash
./check
```

## License

[MIT](LICENSE)
