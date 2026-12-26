# Info Web Can Get

See what any website can learn about your device, without asking you.

**Try it: [infowebcanget.voidall.com](https://infowebcanget.voidall.com)**

It shows your likely device, screen, graphics, browser, fonts, time zone, network and more.
Nothing is saved to disk. The visitor's address is looked up in public DNS to find its name, and forgotten about ten minutes later.
Nothing else is sent to anyone. The site is reached through Cloudflare, which passes on every visit.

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

Ask for another kind of page to get something else back:

| Ask for | The page | The answer has |
|---|---|---|
| `/new` | shows what the device reveals | `report` |
| `/new/taps` | reports where it is tapped | `taps`, a growing list |
| `/new/keys` | reports the keys that reach it and the buttons pressed on it | `events`, a growing list |
| `/new/picture` | takes one pasted picture, such as a screenshot, and then empties the clipboard | `picture`, a JPEG or PNG in base64 |

Everything is kept in memory only, for five minutes at most. A report or picture is deleted as soon as it is read.
Do not open a one-time address that a stranger sends you: whoever made it sees what the page finds, and what you type or paste there.

## Change it

- `static/collect.js`: the rows on the page. Add a line to a group to show something new.
- `static/probes.js`: how each detail is read.
- `static/device.js`: the lists of known devices.
- `main.go`: the server.

Run `./check` to test everything. It needs [Go](https://go.dev/dl/) 1.22 and [Node](https://nodejs.org) 22, or newer.

## License

[MIT](LICENSE)
