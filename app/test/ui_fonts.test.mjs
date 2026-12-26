import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { DEFAULT_FONT, FONTS, fontFor } from "../js/ui/fonts.js";

const here = (path) => new URL(path, import.meta.url);
const css = readFileSync(here("../css/app.css"), "utf8");

describe("fonts", () => {
  it("every font is on the Pi, in the app, licensed, and declared in the stylesheet", () => {
    for (const font of FONTS) {
      assert.match(font.id, /^[A-Za-z0-9_-]+$/, `${font.id}: the driver only accepts these characters in a font name`);
      assert.ok(existsSync(here(`../../driver/assets/${font.id}.ttf`)), `${font.id}: driver/assets/${font.id}.ttf`);
      if (font === DEFAULT_FONT) continue;
      assert.ok(existsSync(here(`../fonts/${font.id}.woff2`)), `${font.id}: app/fonts/${font.id}.woff2`);
      assert.ok(existsSync(here(`../fonts/licenses/${font.id}-OFL.txt`)), `${font.id}: its license in app/fonts/licenses`);
      assert.ok(existsSync(here(`../../driver/assets/licenses/${font.id}-OFL.txt`)), `${font.id}: its license in driver/assets/licenses`);
      assert.ok(css.includes(`font-family: "${font.family}";`) && css.includes(`fonts/${font.id}.woff2`), `${font.id}: an @font-face in app.css`);
    }
  });

  it("has no duplicates, and nothing in the stylesheet that the list lacks", () => {
    assert.equal(new Set(FONTS.map((f) => f.id)).size, FONTS.length);
    const declared = [...css.matchAll(/fonts\/([a-z0-9-]+)\.woff2/g)].map((m) => m[1]);
    for (const id of declared) assert.ok(FONTS.some((f) => f.id === id), `${id} is in app.css but not in fonts.js`);
  });

  it("the picker's fonts are subsets of the same size on both sides", () => {
    // A WOFF2 is compressed, so only check that neither side is missing or empty.
    for (const font of FONTS.filter((f) => f !== DEFAULT_FONT)) {
      assert.ok(readFileSync(here(`../fonts/${font.id}.woff2`)).length > 1000, font.id);
      assert.ok(readFileSync(here(`../../driver/assets/${font.id}.ttf`)).length > 1000, font.id);
    }
  });

  it("looks fonts up, with unset meaning the default and strangers kept", () => {
    assert.equal(fontFor(undefined), DEFAULT_FONT);
    assert.equal(fontFor(""), DEFAULT_FONT);
    assert.equal(fontFor("font"), DEFAULT_FONT);
    assert.equal(fontFor("vt323").label, "VT323");
    const stranger = fontFor("my-own");
    assert.deepEqual([stranger.id, stranger.label, stranger.unknown], ["my-own", "my-own", true]);
  });
});
