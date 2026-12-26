# Info Web Can Get

See what any website can learn about your device, without asking you.

**Try it: [infowebcanget.voidall.com](https://infowebcanget.voidall.com)**

It shows your likely device, screen, graphics, browser, fonts, time zone, network and more.
Nothing is saved to disk. The visitor's address is looked up in public DNS to find its name, and forgotten about ten minutes later.
Nothing else is sent to anyone.

## Use it

**In a browser:** open the site. Use the buttons to copy, download JSON, or compare two browsers.
"Unlock all info" shows what a site gets when you also allow location, camera and so on. It asks first.

**In a terminal:**

    curl https://infowebcanget.voidall.com/myinfo

This shows what a server sees, such as your address, reverse DNS and country. Use `/me` for JSON or `/ip` for just your address.

## Get a phone's details from a script

A script can ask for a one-time address, open it on any device, and read back what the page found:

    curl -d '' https://infowebcanget.voidall.com/new
    # {"code":"abcdef","secret":"..."}

    # open https://infowebcanget.voidall.com/abcdef on the device, then:

    curl -H "X-Secret: ..." "https://infowebcanget.voidall.com/result/abcdef?wait=30"

The report is kept in memory only, and deleted once read or after five minutes.
Do not open a one-time address that a stranger sends you.

Use `/new/picture` instead of `/new` for a page that takes one pasted picture, such as a screenshot.
Use `/new/keys` for a page that reports the keys that reach it, to test a keyboard.
For a picture, the answer has `"picture"`, in base64. It is kept in memory only too, and deleted in the same way.

## Change it

- `static/collect.js`: the rows on the page. Add a line to a group to show something new.
- `static/probes.js`: how each detail is read.
- `static/device.js`: the lists of known devices.
- `main.go`: the server.

Run `./check` to test everything. It needs [Go](https://go.dev/dl/) 1.22 and [Node](https://nodejs.org) 22, or newer.

## License

[MIT](LICENSE)
