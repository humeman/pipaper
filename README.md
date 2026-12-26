# pipaper

A mini Raspberry Pi e-paper thingy.

![](doc/image.png)

[pipaper.csenneff.dev](https://pipaper.csenneff.dev)

---

## hardware

This uses a Raspberry Pi Zero 2 W with a [Waveshare 2.13 inch e-ink display](https://www.amazon.com/dp/B07P9T64BK),
along with a custom 3D printed case (see [stl/](stl/)). Assembled with M2 screws.

The Pi itself has no buttons or I/O, just the power port. It's controlled via a GATT Bluetooth service.

---

## software

This has a few more components than I'd like, because I was lazy:

- A C++ display driver ([driver/](driver/)). This continously watches a config file defining what to
  show on the screen, and when the screen content changes, re-renders everything. I already had this
  from another project.
- A Python Bluetooth/GATT server ([controller/](controller/)). Not in the driver because I didn't
  feel like writing all that in C++, and there's a nice Python library for GATT (`bless`). This 
  accepts incoming connections and writes out the config file that the driver reads.
- A regular old HTML/JS webapp ([app/](app/)). No React or anything, and can be deployed
  statically. This uses the Chrome GATT API to communicate with the device and exposes the control
  interface. Hosted at [pipaper.csenneff.dev](https://pipaper.csenneff.dev).

---

## develoment

Use [Taskfile](https://taskfile.dev/). Run `task` to see the targets.

---

## ai disclosure

Most of the driver code was rewritten by Claude, and the frontend management panel was completely
written by Claude. I tried to do most of the controller on my own, but it did some bugfixing and
improvements as I added features.
