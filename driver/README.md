# pipaper driver

A C++ daemon that shows whatever a JSON config file says on a [Waveshare 2.13-inch Black/White E-Ink Display HAT V4](https://www.waveshare.com/wiki/2.13inch_e-Paper_HAT). It talks to the panel directly over SPI through [WiringPi](http://wiringpi.com/), with none of the bloat of the vendor's C and Python libraries.

## How it works

Every 5 seconds the daemon (`pipaper-driver`):

1. reads the config file,
2. hands its `config` to the renderer named by its `type`, which returns a finished bitmap,
3. compares that bitmap with the last one it put on the display, and
4. only if they differ, wakes the panel, redraws it (about 2 seconds), and puts it back to sleep.

Renderers are pluggable. They take a JSON config and return pixels; they know nothing about the display or about when to draw.

## Config file

```json
{"type": "TEXT", "config": {"text": "Hello, pipaper!"}}
```

`type` picks a renderer and `config` is passed to it untouched.

| type   | config            | what it draws |
|--------|-------------------|---------------|
| `TEXT` | `{"text": "...", "max_size": 24}` | The text, wrapped on words (newlines are kept) and centered, in the largest font that fits, up to `max_size` pixels (optional, default 24, minimum 8). Words stay whole unless that would shrink the text below 12px; then long words are split. Too much text is cut off at 8px. |

The built-in font only covers basic ASCII. Accented letters, smart quotes and dashes draw as empty boxes.

If the config is missing, half-written, or invalid, the problem is logged once and the display keeps showing whatever it last drew. Writers should replace the file atomically (write a temp file in the same directory, then `rename()` it over `config.json`) so the daemon never sees a partial file.

## Running

The installer (below) sets this up as the `pipaper-driver` systemd service. Settings come from environment variables:

| variable             | default                         | meaning |
|----------------------|---------------------------------|---------|
| `PIPAPER_CONFIG`     | `config.json` (in the cwd)      | config file to poll; the systemd service sets it to `/var/lib/pipaper/config.json` |
| `PIPAPER_ASSETS_DIR` | `assets` (relative to the cwd)  | directory containing `font.ttf` |

To run it by hand from this directory (assets are also found relative to the cwd), put a config in `driver/config.json` and run `sudo build/pipaper-driver`, or point it elsewhere with `PIPAPER_CONFIG=/path/to/config.json`.

Logs go to stderr, so `journalctl -u pipaper-driver -f` follows them. The panel needs SPI enabled (`sudo raspi-config nonint do_spi 0`, then reboot) and root, or an account with GPIO and SPI access.

## Building

From the repo root (or this directory without the `driver:` prefix):

```bash
task driver:build     # on the Pi: build/pipaper-driver
task driver:install   # build, then install to /opt/pipaper/driver and (re)start the service
```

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
