import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { explainPiError } from "../js/ui/explain.js";

const program = { screens: [{ name: "Clock", type: "LAYOUT", config: { elements: [] } }, { type: "LAYOUT", config: { elements: [] } }] };

describe("explainPiError", () => {
  it("says which page, element and field", () => {
    const pi = "invalid request: set_screens.screens.1.config.elements.0.rect.w.constrained-int: Input should be a valid integer; set_screens.screens.1.config.elements.0.rect.w.literal['fill']: Input should be 'fill'";
    assert.equal(
      explainPiError(pi, program),
      "Page 2, element 1 (rect), w: Input should be a valid integer\nPage 2, element 1 (rect), w: Input should be 'fill'",
    );
  });

  it("uses the page's name, and drops pydantic's 'Value error' prefix", () => {
    const pi = "invalid request: set_screens.screens.0.config.elements.2.text.text: Value error, unknown placeholder {nope} (known: date, hostname, ip, time)";
    assert.equal(explainPiError(pi, program), "Clock, element 3 (text), text: unknown placeholder {nope} (known: date, hostname, ip, time)");
  });

  it("handles problems with the page and the program itself", () => {
    assert.equal(explainPiError("invalid request: set_screens.screens.0.duration: Input should be greater than or equal to 10", program),
      "Clock, duration: Input should be greater than or equal to 10");
    assert.equal(explainPiError("invalid request: set_screens.duration: Input should be less than or equal to 86400", program),
      "duration: Input should be less than or equal to 86400");
    assert.equal(explainPiError("invalid request: set_screens.screens: List should have at most 16 items after validation, not 17", program),
      "screens: List should have at most 16 items after validation, not 17");
  });

  it("copes with a message the Pi cut short", () => {
    const pi = "invalid request: set_screens.screens.0.config.elements.0.text.text: Value error, text needs either text or a source; set_screens.screens.0.config.elem...";
    const out = explainPiError(pi, program);
    assert.match(out, /^Clock, element 1 \(text\), text: text needs either text or a source\n/);
  });

  it("leaves anything else alone", () => {
    assert.equal(explainPiError("request too large", program), "request too large");
    assert.equal(explainPiError("unexpected error", program), "unexpected error");
    assert.equal(explainPiError("invalid request: exactly one request required", program), "exactly one request required");
  });
});
