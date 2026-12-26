// The fonts a text element can use. `id` is what goes in the element's `font` field: the name of a .ttf in the
// Pi's assets folder (driver/assets), so it has to match a file there. `family` is the CSS name of the same font,
// loaded from fonts/<id>.woff2, which is only used to show the name in its own face in the picker.
//
// To add a font: put NAME.ttf in driver/assets and NAME.woff2 in app/fonts (driver/font-candidates/prepare.py makes
// both), an @font-face in css/app.css, and a line here. A test checks that all of that agrees.

/** The display's own font (assets/font.ttf), used when an element has no `font`. */
export const DEFAULT_FONT = Object.freeze({ id: "font", label: "RCT2", family: "RCT2", size: 24 });

export const FONTS = Object.freeze([
  DEFAULT_FONT,
  { id: "jetbrains-mono", label: "JetBrains Mono", family: "JetBrains Mono", size: 24 },
  { id: "unbounded", label: "Unbounded", family: "Unbounded", size: 24 },
  { id: "righteous", label: "Righteous", family: "Righteous", size: 24 },
  { id: "vt323", label: "VT323", family: "VT323", size: 24 },
  { id: "changa-one", label: "Changa One", family: "Changa One", size: 24 },
  { id: "lilita-one", label: "Lilita One", family: "Lilita One", size: 24 },
  { id: "bungee", label: "Bungee", family: "Bungee", size: 24 },
  // Drawn on an 8px grid and very wide: 16px keeps it sharp and the name on one line.
  { id: "press-start-2p", label: "Press Start 2P", family: "Press Start 2P", size: 16 },
]);

/** The entry for a `font` value; unset means the default. Unknown names (a font someone added on the Pi) get a plain entry. */
export function fontFor(id) {
  if (id === undefined || id === null || id === "" || id === DEFAULT_FONT.id) return DEFAULT_FONT;
  return FONTS.find((f) => f.id === id) ?? { id, label: id, family: null, size: 24, unknown: true };
}
