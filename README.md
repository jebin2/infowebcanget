# Info Web Can Get

[infowebcanget.voidall.com](https://infowebcanget.voidall.com) shows what your browser tells every website about your device,
without asking you: likely model, screen, system, browser, graphics, time zone, preferences and features.

Nothing is saved. There are no cookies, analytics or third-party requests, and visits are not logged by the app.
The page makes one small request to its own server, for the things only a server can see: your address, country
and the data centre you were reached through.

## Limits

Browsers do not reveal everything. An iPhone never names its model, so the page works it out from the screen
and lists the models that share it. Values a browser hides are left out.

## Run it

Needs only Python 3.10 or newer:

    python3 server.py --port 7864

Tests need Node 22 or newer too: `./check`

## How it is organised

    static/device.js    works out the device from the browser's description, no page access
    static/collect.js   everything the browser reveals, in groups
    static/main.js      shows it, copies it, and sends it to Floater when asked
    server.py           serves the page, /me, and the one-time addresses
    deploy.sh           installs it as a service behind a Cloudflare Tunnel

To show something new, add a row to a group in `collect.js`. A row without a value is left out.
New iPhones go in the table at the top of `device.js`.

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
