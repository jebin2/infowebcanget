# Info Web Can Get

[infowebcanget.voidall.com](https://infowebcanget.voidall.com) shows what your browser tells every website about your device,
without asking permission: likely model (including 120 Hz & Dynamic Island hints), hardware, screen,
GPU & WebGPU (including 3D render hash), audio & speech, installed fonts, browser & engine, fingerprints & spoofing/lie checks,
OS accent colour, live passive behavior, time & locale, accessibility preferences, media codecs & DRM, platform APIs,
and server-visible HTTP telemetry (even with JavaScript disabled).

Nothing is saved. There are no cookies, analytics or third-party requests, and visits are not logged by the app.
The page makes tiny requests to its own server (`/me` and `/ping`), for the things only a server can see: your IP address,
country, data centre, HTTP protocol, privacy headers and Client Hints, plus measured latency,
jitter and clock skew. An optional collapsed sandbox at the bottom lets you explicitly click to test what permission-gated
APIs expose when you click "Allow".

## From a terminal

    curl https://infowebcanget.voidall.com/myinfo

shows what the server sees of your request. `/me` gives the same as JSON. Screen, model, graphics and the like need
a browser, because the page reads them on the device.

## Limits

Browsers do not reveal everything. iPhones and iPads never name their model, so the page narrows them down from screen
geometry and scale. Values a browser hides or does not support are left out, and no permission prompts are ever triggered.

## Run it

Needs only Python 3.10 or newer:

    python3 server.py --port 7864

Tests need Node 22 or newer too: `./check`

## How it is organised

    static/device.js    works out the device, OS, browser and engine from browser signals, no page access
    static/probes.js    deep zero-permission probes (WebGL, WebGPU, Canvas, Audio, Fonts, WebRTC, DRM, Permissions)
    static/collect.js   organises everything the browser reveals into groups and builds Floater reports
    static/main.js      progressive rendering, live filtering, text/JSON copy, and Floater reporting
    server.py           HTTP/1.1 server with pre-compressed gzip assets, ETags, /me telemetry, and one-time codes
    deploy.sh           installs it as a service behind a Cloudflare Tunnel

To show something new, add a row to a group in `collect.js`. A row without a value is left out.
New iPhones and iPads go in the tables at the top of `device.js`.

## Floater

Floater is a Bluetooth keyboard and mouse that runs scripts on a phone. It uses this site to learn the phone's
screen size: it asks for a one-time address, types it into the phone's browser, and reads the report back.

Only pages opened through a one-time address send a report. It holds what the page shows, except your address
and country. It is kept in memory, can be read only by whoever asked for the address, and is deleted once read or
after five minutes. Do not open a one-time address that a stranger sends you.

## Deploy

On the server, from a clone of this repo:

    git pull && bash deploy.sh

It runs the tests, picks a port, installs the service, and adds the tunnel rule and DNS name if missing.
Set `DOMAIN` to use another address.
