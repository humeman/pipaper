# pipaper web client

A static page that talks to the Pi over Web Bluetooth. No build step, no dependencies: plain ES modules
and the browser's built-in Web Crypto. (Node is only needed to run the tests.)

`index.html` is the UI: connect, enter the pairing code, then edit the display's pages and send them. It lives in
`js/ui/` and `css/app.css`, and talks to the Pi only through the client in `js/`. `debug.html` is the old
deliberately ugly debug page (a text box and a ping button), kept for poking at the protocol.

## Run it

| | |
|---|---|
| `task app:serve` | the real thing at http://localhost:8000 (Chrome or Edge; Web Bluetooth needs https or localhost). The debug page is at `/debug.html`. |
| `task app:fake` | a **simulated Pi** (the real controller code, no Bluetooth). The UI is at http://localhost:8765/test/fake_ui.html and the debug page at `/test/fake.html`. Read the pairing code off the "Simulated Pi" panel like you would off the e-paper. Use this for UI work. |
| `task app:test` | all JS tests |
| `task app:vectors` | regenerate `test/vectors.json` after changing `controller/crypto.py` |

Deploying means copying `index.html`, `css/`, `fonts/` and `js/` to any static host over https.

**Look.** The UI is paper and ink, like the display, set in the display's own font. `fonts/font.ttf` is a copy of
`driver/assets/font.ttf` (a test fails if they drift apart). It is the pixel font RCT2 by Qimplef, under
CC BY-SA (see `fonts/NOTICE.txt`). It is drawn on a 16px grid; body text is 24px (crisp on 2x screens, a little
softer on 1x) and the large text uses multiples of 16. There is never any bold, and the UI's own text sticks to ASCII (the font has no arrows, ellipsis, braces and so on). Colour is kept for meaning:
element boxes, errors, warnings and success.

**Fonts for text elements.** The `font` field is a dropdown that shows each font's name in that font (`js/ui/fonts.js` is the
list). The browser copies (`fonts/NAME.woff2`) are the same fonts the display uses (`driver/assets/NAME.ttf`), cut down to
Latin by `driver/font-candidates/prepare.py` and served from the app itself, so the picker works offline and makes no
requests to Google. To add one: run `prepare.py` on the downloaded font, put the `.ttf` in `driver/assets`, the `.woff2` in
`app/fonts`, an `@font-face` in `css/app.css` and a line in `fonts.js` (a test checks they agree), then copy the `.ttf` to the Pi. The receiver's code screen
points users at `_UI_URL` in `controller/receiver.py`.

## The UI

1. **Connect** (the site name and one button). It becomes a code box once the Pi answers; a wrong code says how many tries
   are left, and a dropped link or a session the Pi closed says why.
2. The Pi's current settings load (`getConfig`), then the **page list** shows: each page's name, its disabled flag and its
   time on screen. A page opens in the editor. Pages can be added, reordered and deleted, and there is a default time per page.
3. The **editor** has the page's name, time and disabled flag, a **mini display** (250 × 122) with a colored box per element
   to check the layout, and a card per element with a plain input for every field the Pi accepts. Elements are drawn in
   order, so the arrows change what overlaps what. Text and images can be fetched from a URL.
   An image element has a small **bitmap editor**: upload a `.pbm` (P1 or P4) or make a blank one at any size up to
   512×512, then draw on the grid by dragging (a black/white pen toggle, grid lines on/off, undo, clear, invert, resize).
   **Download** gives the current image back as a `.pbm`, so it can be reused elsewhere. Strokes are saved into the
   config when you lift the pen; a P1 upload is saved as P4 from the first stroke.
4. **Send to Pi** writes the whole program (`setScreens`). The Pi checks all of it; if it refuses, its reasons are shown against
   the page and element they are about, and nothing on the display changes. The bar says whether what you see matches the Pi.
5. **Settings** has the WiFi network and password (`setNetwork`). **Log** shows everything the app has done since the page
   loaded: connection steps, requests, errors. Pairing codes, keys and passwords are never put in it.

Unsent edits live only in the page: if the connection ends, they are lost.

## Using the client

```js
import { PipaperClient } from "./js/client.js";
import { WebBluetoothTransport } from "./js/transport.js";

const client = new PipaperClient(new WebBluetoothTransport());
client.on("state", ({ state, reason }) => { /* update the UI */ });

await client.connect();           // MUST be called from a click handler (device chooser)
await client.authenticate(code);  // the 12 characters the Pi shows; WRONG_CODE can be retried
await client.setTextConfig("hello", 24);   // 24 = optional largest font size
await client.ping();
const program = await client.getConfig();  // what the Pi is set to show; null if it has nothing
await client.setScreens(program);          // replace it; the Pi checks it all and says what is wrong
client.disconnect();
```

States: `disconnected` -> `connecting` -> `awaiting-code` -> `authenticating` -> `ready`, and `closed` when the
session ends on its own (link dropped, the Pi timed it out, ...). `closed` and `disconnected` both allow
`connect()` again. Every failure is a `PipaperError` with a stable `.code` (see `js/errors.js`):

| code | meaning | client afterwards |
|---|---|---|
| `UNSUPPORTED` | no Web Bluetooth (use Chrome/Edge, https or localhost) | unchanged |
| `CANCELLED` | the chooser was dismissed | `disconnected` |
| `BUSY` | the Pi already has a session | `disconnected` |
| `INVALID_CODE` | malformed code (nothing sent) | still `awaiting-code` |
| `WRONG_CODE` | well-formed but wrong; `details.attempts` | still `awaiting-code`; the Pi allows 10 tries |
| `INVALID_ARGUMENT` | bad request arguments (nothing sent) | unchanged |
| `MESSAGE_TOO_LARGE` | over the Pi's 64 KB limit (nothing sent) | unchanged |
| `REQUEST_FAILED` | the Pi answered `{ ok: false, error }` | unchanged |
| `SESSION_CLOSED`, `DISCONNECTED`, `TRANSPORT`, `TIMEOUT`, `PROTOCOL`, `CRYPTO` | the session is over | `closed` (reconnect) |

`getConfig()` resolves with `{ duration?, screens: [...] }`, the same shape a `set_screens` request takes, so it can be
edited and sent straight back (`client.request({ set_screens: program })`). A single config set with `setTextConfig`
comes back as a program of one screen, and a Pi that was configured before programs existed reports its display
config the same way. The result **includes each source's `key`**: it travels over the encrypted session to the
phone that paired, which is the party that set it, but don't log it or store it carelessly.

A request that times out ends the session on purpose: responses carry no request id, so a late answer could be
mistaken for the next request's.

The client sends a `ping` after 5 s of silence, because the Pi drops sessions idle for 15 s. Requests are
serialized internally, so you can fire them concurrently.

## Layout

| file | job |
|---|---|
| `js/constants.js` | UUIDs and sizes; **must match** `controller/receiver.py` and `crypto.py` |
| `js/crypto.js` | PBKDF2 + HKDF + AES-GCM (Web Crypto) |
| `js/protocol.js` | wire formats: chunking, STATUS/RESP/SESSION parsing, request/response JSON |
| `js/transport.js` | the only code that touches `navigator.bluetooth` |
| `js/client.js` | the session state machine, polling, heartbeat |
| `js/app.js` | DOM glue for the debug page |
| `test/` | tests, a scripted fake Pi, and `pi_bridge.py` (the real receiver behind a fake BLE layer) |

## The protocol in one screen

1. **connect**: read `SESSION` -> `salt(16) || mtu(u32)`. An empty value means busy. The Pi shows a code.
2. **keys**: `PBKDF2-SHA256(code, salt, 600000)` -> `HKDF-SHA256(info="pipaper 1")` -> 64 bytes: first 32 encrypt
   client->Pi, last 32 decrypt Pi->client. Messages are `iv(12) || AES-GCM(plaintext, aad=salt)`.
3. **send** a request: encrypt the JSON, split into `[flags][sid][chunk]` writes to `DATA` (FIRST=1, LAST=2;
   `sid` is the first 8 bytes of the salt), each at most `mtu - 3` bytes.
4. **pair** with `{"hello": {}}`. A wrong code shows up as the failed-attempt counter in `STATUS` rising
   (`<sid>:WAITING:<n>`); the Pi never replies.
5. **read the answer**: poll `RESP` (empty = not ready) -> `[sid][total][offset][bytes]`; fetch the rest by writing
   `[sid][offset]` to `RESP_I` and reading again. Decrypt to `{ok, error}`.

## What the tests cover

* `crypto.test.mjs` / `protocol.test.mjs`: byte-for-byte parity with the Python implementation (vectors generated
  from `controller/crypto.py`), tamper and wrong-key rejection, chunking and parsing edge cases.
* `transport.test.mjs`: the Web Bluetooth wrapper against a fake `navigator.bluetooth`.
* `client.test.mjs`: the state machine against a scriptable fake Pi: wrong codes, dropped links, hung
  operations, concurrency, multi-slice responses, heartbeat.
* `e2e.test.mjs`: the same client against the **real** `Receiver` (through `pi_bridge.py`): pairing, display
  backup/restore, MTU 23, multi-KB requests, second-phone rejection, timeouts, heartbeats.

**Not covered: real Bluetooth.** Nothing here has run against a physical Pi, BlueZ, or Chrome's real GATT stack. First
things to check on hardware: that `STATUS` reports `WAITING:<n>`, that the `mtu` in `SESSION` is plausible (not
the 23 fallback), and that writes of `mtu - 3` bytes aren't fragmented.
