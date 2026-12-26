# pipaper controller

A Python service on the Pi. It talks Bluetooth to the phone/browser app, and decides what the [driver](../driver/) puts on the display by writing the driver's `config.json`.

```
program.json   what to show: screens, durations, sources (private, holds keys)
   └─ scheduler   picks the screen, fetches its sources, fills them in
        └─ config.json   one plain config; this is all the driver ever sees
```

The driver never makes a network request and never sees a key. The controller only rewrites `config.json` when what it would show has changed.

## Requests

Requests arrive over Bluetooth as JSON, one of:

| request | what it does |
|---------|--------------|
| `{"set_config": {"type": "TEXT"\|"LAYOUT", "config": {...}}}` | Show one config (see the driver README for the formats). Same as a program of one screen. |
| `{"set_screens": {...}}` | Show a list of screens in turn. Below. |
| `{"get_config": {}}` | Answers `{"ok": true, "config": {...}}` with the current program, in the same shape `set_screens` takes (so it can be edited and sent back). Source keys are included. A Pi with no saved program reports the config the display is using as a program of one screen; with nothing at all there is no `config` field. |
| `{"set_network": {"ssid": "...", "passkey": "..."}}` | Join a WiFi network. |
| `{"hello": {}}`, `{"ping": {}}` | Session handshake and heartbeat. |

A request that doesn't validate gets `{"ok": false, "error": "..."}` naming the offending field, e.g. `set_screens.screens.2.config.elements.0.text.algin: Extra inputs are not permitted`. A request can be at most 64 KB (`_MAX_RX_SIZE` here and `MAX_REQUEST_LENGTH` in `app/js/constants.js`; keep them equal). Anything bigger is refused with `request too large`.

## Screens

```json
{"set_screens": {
  "duration": 60,
  "screens": [
    {"name": "clock",   "type": "LAYOUT", "config": {"elements": [ ... ]}},
    {"name": "weather", "type": "LAYOUT", "config": {"elements": [ ... ]}, "duration": 120},
    {"name": "holiday", "type": "TEXT",   "config": {"text": "Back Monday"}, "disabled": true}
  ]
}}
```

Each screen is a `set_config` body (`type` and `config`) plus:

| field      | meaning |
|------------|---------|
| `name`     | Optional label, up to 40 characters. Not used for anything but you. |
| `duration` | Seconds on screen, 10 or more. Default: the request's `duration`, else 60. |
| `disabled` | `true` switches the screen off but keeps it in the saved program; it is skipped when cycling. Send the list again without it to switch it back on. If every screen is disabled the display goes blank. |

Up to 16 screens. The list replaces whatever was running, is saved to `program.json`, and resumes after a reboot. With one enabled screen nothing cycles, though its sources still refresh. Every switch is a full panel refresh (about 2 seconds), so don't set durations lower than you need.

## Sources

A `text` or `image` element in a `LAYOUT` can get its content from an HTTP(S) GET instead of the config:

```json
{"type": "text", "x": 0, "y": 30, "w": 120, "h": 40, "text": "--",
 "source": {"url": "https://home.lan:8080/temp", "key": "s3cret", "refresh": 300}}
{"type": "image", "x": 130, "y": 0, "source": {"url": "http://10.0.0.5/chart.pbm"}}
```

| field     | meaning |
|-----------|---------|
| `url`     | `http://` or `https://`. No credentials in the URL. |
| `key`     | Optional. Sent as `Authorization: Bearer <key>`; with no key, no auth header is sent. |
| `refresh` | Seconds between fetches, 10 or more (default 60). |
| `insecure` | `true` accepts a certificate that doesn't verify (self-signed, expired, wrong name) for this source only. Default: certificates are checked. |

**Self-signed certificates.** `insecure` turns off certificate checking for that one source, so anyone able to intercept traffic between the Pi and the server can read the `key` and feed the screen whatever they like. It's meant for a server on your own network. Elements with the same URL but a different `insecure` setting are separate requests.

**What the API returns.** For text, a `200` with the text as the body (UTF-8; trailing whitespace is trimmed; at most 4 KB). For an image, a `200` with a raw P1 or P4 PBM file as the body (at most 128 KB, and at most the driver's limits). Anything else is a failure: other status codes (redirects are *not* followed, so a key can't be sent somewhere else), timeouts (10 seconds), oversized or invalid bodies.

**When it fetches.** A screen's sources are fetched when it comes up (if older than their `refresh`) and then every `refresh` seconds while it stays up. Screens that aren't showing cost no requests. Elements that share a URL (and kind and key) share one request. If a fetch isn't back within 4 seconds the screen is drawn with what it has, and redrawn when the answer lands.

**When it fails.** The last good value stays on screen, and the fetch is retried within 30 seconds. Before the first success, the element's own `text` / `pbm` / `asset` is shown, which is what those fields are for with a `source` (text without either is blank, an image without either is left out until it loads). A bad response can never break the screen: the controller checks everything the driver would reject, and escapes `{` and `}` in fetched text so the driver doesn't take them for `{time}`-style placeholders.

Keys live in `program.json` (mode 0600) and nowhere else. They are never logged, and errors name only the host.

## Files

| env var | default | |
|---------|---------|---|
| `PIPAPER_CONFIG` | `/opt/pipaper/config.json` | what the driver reads. Written atomically. |
| `PIPAPER_PROGRAM` | `program.json` next to the config | the saved screens, with their keys |

While a pairing code is on the display the scheduler is paused, then picks up again once the session ends.

## Running it

```bash
task controller:install   # install to /opt/pipaper/controller and (re)start the service
```

Run this on the Pi (see `copy.sh` to get the project there). It copies the code to `/opt/pipaper/controller`, builds a virtualenv beside it (the first run needs network access and `git`, for `bless`), and sets up the `pipaper-controller` systemd service. Safe to re-run to update. Logs: `journalctl -u pipaper-controller -f`.

The service runs as root, like the driver, and writes `/opt/pipaper/config.json` for it. It is meant to never stay down: it is restarted whenever it exits, waiting longer between attempts the more it fails in a row (3 seconds, growing to 30; needs systemd 254, older ones retry every 3), and systemd's "too many restarts" cutoff is switched off, because nothing on the Pi can be fixed without SSH. It also restarts whenever `bluetoothd` does, since its BlueZ registration is lost then.

## Development

```bash
task controller:setup   # virtualenv + requirements
task controller:test    # unit tests: models, scheduler, fetcher (against a local HTTP server), receiver
```

The browser app's end-to-end tests (`task app:test`) also run the real `Receiver` with the Bluetooth layer faked.
