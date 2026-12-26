# Info Web Can Get

See what any website can learn about your device, without asking you.

**Try it: [infowebcanget.voidall.com](https://infowebcanget.voidall.com)**

It shows your likely device, screen, graphics, browser, fonts, time zone, network and more.
Nothing is saved, and nothing is sent to other companies.

## Use it

**In a browser:** open the site. Use the buttons to copy the result or compare two browsers.
"Unlock all info" shows what a site gets when you also allow location, camera and so on. It asks first.

**In a terminal:**

    curl https://infowebcanget.voidall.com/myinfo

This shows what a server sees, such as your address and country. Use `/me` for JSON.

## Run your own

You need [Go](https://go.dev/dl/) 1.22 or newer.

    git clone https://github.com/jebin2/infowebcanget
    cd infowebcanget
    go build
    ./infowebcanget -port 7864

Then open http://localhost:7864. The program is a single file with everything inside, so you can copy it anywhere.
Country and similar details only appear behind Cloudflare, which adds them.

To put it online on a Linux server with a Cloudflare Tunnel:

    DOMAIN=info.example.com bash deploy.sh

To update it later, run `git pull` and the same command again.

## Get a phone's details from a script

A script can ask for a one-time address, open it on any device, and read back what the page found:

    curl -d '' https://infowebcanget.voidall.com/new
    # {"code":"abcdef","secret":"..."}

    # open https://infowebcanget.voidall.com/abcdef on the device, then:

    curl -H "X-Secret: ..." https://infowebcanget.voidall.com/result/abcdef

The report is kept in memory only, and deleted once read or after five minutes.
Do not open a one-time address that a stranger sends you.

## Change it

- `static/collect.js`: the rows on the page. Add a line to a group to show something new.
- `static/probes.js`: how each detail is read.
- `static/device.js`: the lists of known devices.
- `main.go`: the server.

Run `./check` to test everything. It also needs [Node](https://nodejs.org) 22 or newer.

## License

[MIT](LICENSE)
