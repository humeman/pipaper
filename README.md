# pipaper

Show things on a Waveshare 2.13" e-paper display attached to a Raspberry Pi, controlled by writing a small JSON config.

- [`driver/`](driver/README.md): C++ daemon that polls a config file, renders it to a bitmap, and redraws the panel when the bitmap changes.
- `controller/`: Python interface for changing the config (not written yet).
- `pbm_draw/`: small pygame editor for making `.pbm` bitmaps.

Tasks are namespaced per component: `task driver:build`, `task driver:test`, `task controller:setup`; `task --list` shows them all. `PI_HOST=pi@host ./copy.sh` syncs the project to a Pi.

The driver and controller communicate through one JSON file (`config.json` in the cwd by default; `/var/lib/pipaper/config.json` under systemd, set with `PIPAPER_CONFIG`), described in the driver README.
