# Font candidates

Where fonts are tried before they are added to the display and the web app.

- `original/`: the files as downloaded (here from github.com/google/fonts, `ofl/`), with their OFL license texts.
- `prepared/`: what `prepare.py` made from them: `NAME.ttf` (for the Pi) and `NAME.woff2` (for the web app). Variable fonts are
  pinned to Regular, and everything is cut down to Latin.
- `preview.png`: each candidate as the Pi's text renderer draws it at 12, 16 and 24, at 2x. Rendered with the `preview`
  tool (`task driver:preview`) using a layout that sets `font` on text elements.

Lora was tried and dropped: its thin serifs break up at 12 and 16.

To add a font: `python prepare.py original/NAME.ttf prepared`, then see "Fonts for text elements" in `app/README.md`.
