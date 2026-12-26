# pipaper driver

A C++ daemon that shows whatever a JSON config file says on a [Waveshare 2.13-inch Black/White E-Ink Display HAT V4](https://www.waveshare.com/wiki/2.13inch_e-Paper_HAT). It talks to the panel directly over SPI through [WiringPi](http://wiringpi.com/), with none of the bloat of the vendor's C and Python libraries.

## How it works

Every 5 seconds the daemon (`pipaper-driver`):

1. reads the config file,
2. hands its `config` to the renderer named by its `type`, which returns a finished bitmap,
3. compares that bitmap with the last one it put on the display, and
4. only if they differ, wakes the panel, redraws it (about 2 seconds), and puts it back to sleep.

Renderers are pluggable. They take a JSON config and return pixels; they know nothing about the display or about when to draw. The `LAYOUT` renderer is itself made of small pieces: it resolves each element's box, draws the element's content into a bitmap the size of that box, and blends it onto the screen.

## Config file

```json
{"type": "TEXT", "config": {"text": "Hello, pipaper!"}}
```

`type` picks a renderer and `config` is passed to it untouched.

| type     | config | what it draws |
|----------|--------|---------------|
| `TEXT`   | `{"text": "...", "max_size": 24}` | The text, wrapped on words (newlines are kept) and centered, in the largest font that fits, up to `max_size` pixels (optional, default 24, minimum 8). Words stay whole unless that would shrink the text below 12px; then long words are split. Too much text is cut off at 8px. |
| `LAYOUT` | `{"elements": [...]}` | A list of positioned text, image, rectangle and line elements, described below. |

The built-in font only covers basic ASCII. Accented letters, smart quotes and dashes draw as empty boxes.

If the config is missing, half-written, or invalid, the problem is logged once and the display keeps showing whatever it last drew. Writers should replace the file atomically (write a temp file in the same directory, then `rename()` it over `config.json`) so the daemon never sees a partial file.

## LAYOUT

```json
{"type": "LAYOUT", "config": {"elements": [
  {"type": "rect", "h": 22, "fill": true},
  {"type": "text", "x": 4, "h": 22, "text": "{hostname}", "size": 14, "align": "left", "invert": true},
  {"type": "image", "asset": "logo.pbm", "x": 6, "y": 30},
  {"type": "text", "x": 70, "y": 28, "h": 70, "text": "All systems nominal", "align": "left", "valign": "top"}
]}}
```

(`examples/status.json` is a bigger one; try it with `task driver:preview -- examples/status.json out.pbm`.)

The screen is a white canvas, 250 wide and 122 high (the panel is 122x250, rotated). Coordinates are in that rotated space, with (0, 0) at the top left. Elements are drawn **in order**, so later ones paint over earlier ones. Anything that falls outside the screen, or outside its own box, is clipped.

A problem with any element (unknown type, misspelled field, out-of-range number, bad image) rejects the whole config. The display keeps showing what it had, and the error is logged.

### Boxes

`text`, `image` and `rect` each occupy a box and share these fields:

| field     | meaning |
|-----------|---------|
| `x`, `y`  | Top-left corner in pixels (default 0). A negative value counts from the right/bottom edge: `"x": -60, "w": 60` is flush against the right edge. |
| `w`, `h`  | Size in pixels, or `"fill"` to run to the screen edge. Default `"fill"`, except for images, which default to their own size. |
| `padding` | Pixels between the border and the content (default 0). |
| `border`  | Border thickness in pixels (default 0; for `rect`, 1). |
| `invert`  | Flip every pixel of the box, so text becomes white on black (default false). |
| `blend`   | How the box meets what is already on screen. `"over"`: only its black pixels are drawn. `"replace"`: the whole box overwrites. `"xor"`: black pixels flip what is underneath. Default `"over"`, or `"replace"` when `invert` is on (an inverted box is opaque). |

### text

| field          | meaning |
|----------------|---------|
| `text`         | Required. Wrapped on words inside the box; newlines are kept. See placeholders below. |
| `size`         | A font size in pixels (4 to 500), or `"fit"` (the default): the largest size at which the text fits the box, up to `max_size`. |
| `max_size`     | Only with `"fit"`: the biggest size to try (default 24, floor 8). Like `TEXT`, words are only split mid-word when keeping them whole would drop the text below 12px. |
| `align`        | `"left"`, `"center"` (default) or `"right"`. |
| `valign`       | `"top"`, `"middle"` (default) or `"bottom"`. |
| `line_spacing` | Extra pixels between lines, may be negative (default 0). |
| `overflow`     | What to do with text that doesn't fit: `"clip"` (default) draws the lines that fit; `"ellipsis"` also ends the last one with `...`. |
| `font`         | Name of a `NAME.ttf` file in the assets directory (default `font`, i.e. `font.ttf`). Shipped: `jetbrains-mono`, `unbounded`, `righteous`, `vt323`, `changa-one`, `lilita-one`, `bungee`, `press-start-2p` (all under the SIL Open Font License, texts in `assets/licenses/`). A font is read the first time something uses it, so adding a file needs no restart. |

**Placeholders.** These are replaced when the screen is rendered, so they stay current: `{time}` (`HH:MM`, 24 hour, in the Pi's timezone), `{date}` (`YYYY-MM-DD`), `{hostname}` and `{ip}` (the first non-loopback IPv4 address, or `no network`). Write `{{` and `}}` for literal braces. An unknown placeholder or a stray brace is an error.

The driver re-renders every poll and only redraws the panel if the pixels changed, so `{time}` costs one ~2 second refresh per minute. E-paper is happier with fewer refreshes, so don't put a clock on a screen that doesn't need one.

### image

| field                | meaning |
|----------------------|---------|
| `pbm`                | A whole PBM file (`P1` ASCII or `P4` binary), base64 encoded. |
| `asset`              | Instead of `pbm`: the name of a `.pbm` file in the assets directory, such as `logo.pbm`. Give exactly one of the two. |
| `scale`              | Whole-number magnification, 1 to 16 (default 1). |
| `align`, `valign`    | Where the image sits in a box bigger than itself (default centered). A box smaller than the image crops it. |

Without `w`/`h` the box is exactly the (scaled) image, plus any border and padding. In a PBM, 1 is black. PNGs and the like are not accepted: convert them to a 1-bit PBM (dithering included) before sending. A request to the controller can be at most 64 KB, and a full-screen P4 PBM is about 5 KB once base64 encoded; an image that is fetched from a `source` (see the controller) does not travel over Bluetooth at all.

### rect

A rectangle: an outline with the given `border` (default 1), or solid black with `"fill": true`. `{"type": "rect", "fill": true, "invert": true}` is a white box that wipes out whatever is under it.

### line

| field                    | meaning |
|--------------------------|---------|
| `x1`, `y1`, `x2`, `y2`   | Required endpoints, inclusive. Negative values count from the right/bottom edge, so `"x2": -1` is the last column. |
| `thickness`              | Pixels, 1 to 50 (default 1). |
| `color`                  | `"black"` (default) or `"white"`, to cut a line out of something black. |

### Content from elsewhere

`text` and `image` elements can also be given a `source`: a URL the controller fetches, optionally with a bearer key, on a refresh interval. The driver never sees that: the controller puts the fetched text or PBM into the element before writing `config.json`, so everything above is all the driver understands. See [the controller README](../controller/README.md), which also covers cycling through several layouts and switching one off with `disabled`.

### Top level

`"debug": true` outlines every element's box (XORed, so it shows on black and white). Handy for working out why something is not where you expect.

## Running

The installer (below) sets this up as the `pipaper-driver` systemd service. Settings come from environment variables:

| variable             | default                         | meaning |
|----------------------|---------------------------------|---------|
| `PIPAPER_CONFIG`     | `config.json` (in the cwd)      | config file to poll; the systemd service sets it to `/var/lib/pipaper/config.json` |
| `PIPAPER_ASSETS_DIR` | `assets` (relative to the cwd)  | directory containing `font.ttf`, any other fonts, and the `.pbm` images layouts can name |

To run it by hand from this directory (assets are also found relative to the cwd), put a config in `driver/config.json` and run `sudo build/pipaper-driver`, or point it elsewhere with `PIPAPER_CONFIG=/path/to/config.json`.

Logs go to stderr, so `journalctl -u pipaper-driver -f` follows them. The panel needs SPI enabled (`sudo raspi-config nonint do_spi 0`, then reboot) and root, or an account with GPIO and SPI access.

## Building

From the repo root (or this directory without the `driver:` prefix):

```bash
task driver:build     # on the Pi: build/pipaper-driver
task driver:install   # build, then install to /opt/pipaper/driver and (re)start the service
```

The installer also starts `bluetoothd` without its MIDI plugin, through a systemd drop-in (`bluetooth.service.d/no-midi.conf`). Without it, Linux laptops running BlueZ can't stay connected to the Pi: the Pi probes the laptop's Bluetooth MIDI service, which needs an encrypted link, and since the Pi isn't pairable the connection is dropped a second or two later. Bluetooth is only restarted if the drop-in changed, and when that happens the controller has to be restarted too (the `pipaper-controller` service does that by itself).

On the Pi you need `build-essential cmake task`, `nlohmann-json3-dev`, `libstb-dev`, and WiringPi (`libwiringpi-dev`, or the release `.deb` from the WiringPi project on newer OS images). `copy.sh` at the repo root rsyncs the project to a Pi: `PI_HOST=pi@pipaper.local ./copy.sh`.

The renderers and the polling logic don't touch hardware, so they build and test on any machine that has `cmake`, `nlohmann-json3-dev` and `libstb-dev`:

```bash
task driver:test                                   # run the tests
task driver:preview -- config.json out.pbm         # render a config to a PBM (open with ../pbm_draw)
```

`task driver:clean` removes the build directories.

## Adding a renderer

1. Add a value to `RendererType` and to `ALL_RENDERER_TYPES` in `src/renderer.hpp`.
2. Handle it in `RendererTypeName` and `CreateRenderer` in `src/renderer.cpp`.
3. Write a `Renderer` subclass (see `src/text_renderer.*`) whose `Render(config, width, height)` returns the bitmap, or throws `ConfigError` if the config is unusable.
4. Add it to `pipaper_render` in `CMakeLists.txt` and cover it in `tests/frontend_test.cpp`.

## Hardware driver

Underneath is a small standalone driver class, which can be used without the daemon.

## API Usage

The core driver lies within `src/epd2in13v4.hpp` and `src/epd2in13v4.cpp` providing the `EPD2In13V4` class.

### Example Code Snippet:
```cpp
#include "epd2in13v4.hpp"
#include <vector>

int main() {
    EPD2In13V4 display; // Automatically initializes WiringPi and the HAT.
    display.Clear();

    // Create a boolean array where 'true' is a black pixel, and 'false' is white.
    std::vector<bool> imageBuffer(EPD2In13V4::WIDTH * EPD2In13V4::HEIGHT, false);

    // Write text to the buffer (Make sure you have font.ttf in your directory)
    Font font("font.ttf", 24.0f);
    font.DrawText(imageBuffer, EPD2In13V4::WIDTH, EPD2In13V4::HEIGHT, 10, 50, "Hello, E-Paper!");

    display.Display(imageBuffer);
    display.Sleep(); // Recommended: put into deep sleep to prevent voltage damage to the panel.
}
```

### Display Resolution Constant

```cpp
EPD2In13V4::WIDTH = 122;
EPD2In13V4::HEIGHT = 250;
```

### Class `EPD2In13V4` Functions

- `EPD2In13V4()` 
  Initialize the driver, set up pins, start SPI at 10 MHz, and send the device initialization sequence. 
  Throws `std::runtime_error` if `wiringPiSetupGpio()` or  `wiringPiSPISetup()` fails.
- `~EPD2In13V4()` 
  Destructor automatically invokes `Sleep()`.
- `void Clear()`
  Refreshes the EPD with a completely white screen.
- `void ClearBlack()`
  Refreshes the EPD with a completely black screen.
- `void Display(const bool* image)`
  Renders a raw pointer buffer of size 30,500 (122*250) bools representing pixel states.
- `void Display(const std::vector<bool>& image)`
  Renders a `std::vector<bool>` representing pixel states.
- `void Sleep()`
  Sends the Deep Sleep command. **Important:** You must invoke `Wake()` (or reconstruct the object) to interact with the device again.
- `void Wake()`
  Wakes up the screen from deep sleep and sends the init device sequence.
