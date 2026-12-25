// The Pi describes a refused request by where the problem is, as a path into what was sent:
//
//   invalid request: set_screens.screens.1.config.elements.0.rect.w.constrained-int: Input should be a valid integer; ...
//
// Say that in terms of the page and element the person is looking at instead.

import * as model from "./model.js";

const NOISE = /^(constrained-int|constrained-str|literal\[.*\]|function-after\[.*\]|function-before\[.*\]|json-or-python\[.*\]|.*Config|.*Element|.*Request)$/;

/**
 * @param {string} message the Pi's error text
 * @param {{ screens: object[] }} program what was sent, to name pages
 * @returns {string} the same problems, one per line, or the original text if it isn't in the Pi's usual form
 */
export function explainPiError(message, program) {
  const body = message.replace(/^invalid request:\s*/, "");
  if (body === message && !/^set_(screens|config)\./.test(message)) return message;

  const lines = [];
  for (const item of body.split(/;\s+(?=set_(?:screens|config)\.)/)) {
    const match = item.match(/^(set_(?:screens|config)\.[^\s:]*):\s*(.*)$/s);
    if (!match) {
      lines.push(item.trim());
      continue;
    }
    const line = describePath(match[1].split("."), match[2].replace(/^Value error,\s*/, ""), program);
    if (!lines.includes(line)) lines.push(line);
  }
  return lines.join("\n");
}

function describePath(path, problem, program) {
  const [request, ...rest] = path;
  let where = "";
  let parts = rest;

  if (request === "set_screens" && parts[0] === "screens" && /^\d+$/.test(parts[1] ?? "")) {
    const index = Number(parts[1]);
    const screen = program?.screens?.[index];
    where = screen ? model.screenLabel(screen, index) : `Page ${index + 1}`;
    parts = parts.slice(2);

    if (parts[0] === "config" && parts[1] === "elements" && /^\d+$/.test(parts[2] ?? "")) {
      where += `, element ${Number(parts[2]) + 1}`;
      parts = parts.slice(3);
      // pydantic names the union member that was tried, e.g. "rect"; say it once, in brackets.
      if (model.ELEMENT_TYPES.includes(parts[0])) {
        where += ` (${parts[0]})`;
        parts = parts.slice(1);
      }
    } else if (parts[0] === "config") {
      parts = parts.slice(1);
    }
  }

  const field = parts.filter((p) => !NOISE.test(p)).join(" › ");
  return `${where}${where && field ? ", " : ""}${field}${where || field ? ": " : ""}${problem}`;
}
