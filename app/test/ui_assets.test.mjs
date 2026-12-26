import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const read = (path) => readFileSync(new URL(path, import.meta.url));

describe("assets", () => {
  it("the web UI's font is the display's font", () => {
    assert.ok(read("../fonts/font.ttf").equals(read("../../driver/assets/font.ttf")),
      "app/fonts/font.ttf has drifted from driver/assets/font.ttf: copy the driver's over it");
  });

  it("the stylesheet loads that font", () => {
    assert.match(read("../css/app.css").toString(), /url\("\.\.\/fonts\/font\.ttf"\)/);
  });

  it("nothing the UI draws needs a glyph the font lacks", () => {
    // RCT2 covers ASCII except { | } ~. The UI's own strings should stay inside that (user text may fall back).
    const sources = ["../js/ui/app.js", "../js/ui/views/connect.js", "../js/ui/views/home.js", "../js/ui/views/parts.js",
      "../js/ui/views/settings.js", "../js/ui/views/log.js", "../index.html"];
    for (const path of sources) {
      const strings = read(path).toString().split("\n").filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line));
      for (const [i, line] of strings.entries()) {
        assert.doesNotMatch(line, /[^\x00-\x7f]/, `${path}:${i + 1} has a character the display font can't draw`);
      }
    }
  });
});
