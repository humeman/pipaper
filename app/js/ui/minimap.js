// The mini display: the screen at its real pixel size, with each element's bounding box in that
// element's color. Nothing is rendered, it only shows where things sit and how they overlap.

import { svg } from "./dom.js";
import { DISPLAY, elements as elementsOf, resolveBox, intrinsicSize } from "./model.js";

/**
 * @param {object} options
 * @param {(index: number) => void} [options.onSelect] a box was clicked
 */
export function createMinimap({ onSelect } = {}) {
  const { width, height } = DISPLAY;
  const layer = svg("g");
  const root = svg("svg", {
    class: "minimap",
    viewBox: `0 0 ${width} ${height}`,
    preserveAspectRatio: "xMidYMid meet",
    role: "img",
    "aria-label": `Mini display, ${width} by ${height} pixels`,
  },
  svg("rect", { x: 0, y: 0, width, height, class: "minimap-screen" }),
  layer);

  /**
   * @param {object[]} list the screen's elements, in drawing order
   * @param {number | null} selected index of the highlighted element
   * @param {(el: object) => string} colorOf
   */
  function update(list, selected, colorOf) {
    layer.replaceChildren();
    list.forEach((el, i) => {
      const box = resolveBox(el);
      const color = colorOf(el);
      const isSelected = i === selected;
      const unknownImage = el.type === "image" && !intrinsicSize(el).known && el.w === undefined && el.h === undefined;

      const group = svg("g", {
        class: `minimap-box${isSelected ? " selected" : ""}`,
        style: { "--c": color },
        onclick: () => onSelect?.(i),
      });
      if (box.line) {
        const { x1, y1, x2, y2, thickness } = box.line;
        group.append(svg("line", { x1: x1 + 0.5, y1: y1 + 0.5, x2: x2 + 0.5, y2: y2 + 0.5, class: "minimap-line", "stroke-width": thickness }));
      }
      group.append(
        svg("rect", {
          x: box.x + 0.5, y: box.y + 0.5, width: Math.max(box.w - 1, 0), height: Math.max(box.h - 1, 0),
          class: `minimap-rect${box.line || unknownImage ? " dashed" : ""}`,
        }),
        svg("text", { x: box.x + 3, y: box.y + 9, class: "minimap-label" }, String(i + 1)),
      );
      layer.append(group);
    });
  }

  return { el: root, update };
}

/** The elements to draw for a screen: none for a TEXT screen (it fills the display). */
export function drawableElements(screen) {
  return elementsOf(screen);
}
