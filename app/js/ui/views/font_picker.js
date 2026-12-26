// A dropdown that shows each font's name in that font. (A native <select> can't: phones ignore the styling of
// its options.) It follows the listbox pattern: the button opens the list, arrows move, Enter picks, Escape closes.

import { h } from "../dom.js";
import { DEFAULT_FONT, FONTS, fontFor } from "../fonts.js";

/**
 * @param {object} options
 * @param {string | undefined} options.value the element's `font`; undefined is the default font
 * @param {(id: string | undefined) => void} options.onChange undefined when the default is picked
 */
export function fontPicker({ value, onChange }) {
  let current = fontFor(value);
  const entries = current.unknown ? [...FONTS, current] : [...FONTS];
  let active = entries.findIndex((f) => f.id === current.id);
  let isOpen = false;

  const face = (font) => ({ fontFamily: font.family ? `"${font.family}", var(--fallback)` : "var(--fallback)", fontSize: `${font.size}px` });

  const label = h("span", { class: "fontpicker-name" });
  const button = h("button", {
    type: "button", class: "fontpicker-button", "aria-haspopup": "listbox", "aria-expanded": "false",
    onclick: () => (isOpen ? close() : open()),
    onkeydown: (event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (!isOpen) open();
        else move(event.key === "ArrowDown" ? 1 : -1);
      } else if (event.key === "Escape" && isOpen) {
        event.preventDefault();
        close();
      } else if ((event.key === "Enter" || event.key === " ") && isOpen) {
        event.preventDefault();
        choose(entries[active]);
      }
    },
  }, label, h("span", { class: "fontpicker-caret", "aria-hidden": "true" }, "v"));

  const list = h("ul", { class: "fontpicker-list", role: "listbox", hidden: true, tabindex: "-1" },
    entries.map((font, i) => h("li", {
      role: "option", class: "fontpicker-option", dataset: { index: i }, "aria-selected": String(font.id === current.id),
      style: face(font),
      onmousedown: (event) => event.preventDefault(),   // keep focus on the button
      onclick: () => choose(font),
    }, font.unknown ? `${font.label} (not in this list)` : font.label)));

  const root = h("div", { class: "fontpicker" }, button, list);

  function paint() {
    label.textContent = current.unknown ? `${current.label} (not in this list)` : current.label;
    Object.assign(label.style, face(current));
    [...list.children].forEach((li, i) => {
      li.setAttribute("aria-selected", String(entries[i].id === current.id));
      li.classList.toggle("active", i === active);
    });
  }

  function open() {
    isOpen = true;
    active = Math.max(0, entries.findIndex((f) => f.id === current.id));
    list.classList.remove("up");
    list.hidden = false;
    button.setAttribute("aria-expanded", "true");
    paint();
    // Open upward if the list would run under the send bar (about 120px at the bottom) and there is more room above.
    const below = innerHeight - 120 - button.getBoundingClientRect().bottom;
    const above = button.getBoundingClientRect().top - 70;
    if (list.getBoundingClientRect().height > below && above > below) list.classList.add("up");
    list.children[active]?.scrollIntoView({ block: "nearest" });
    // Close when anything else is clicked.
    setTimeout(() => document.addEventListener("pointerdown", outside), 0);
  }

  function close() {
    isOpen = false;
    list.hidden = true;
    button.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", outside);
  }

  function outside(event) {
    if (!root.contains(event.target)) close();
  }

  function move(delta) {
    active = Math.min(entries.length - 1, Math.max(0, active + delta));
    paint();
    list.children[active]?.scrollIntoView({ block: "nearest" });
  }

  function choose(font) {
    current = font;
    close();
    paint();
    onChange(font.id === DEFAULT_FONT.id ? undefined : font.id);
  }

  paint();
  return root;
}
