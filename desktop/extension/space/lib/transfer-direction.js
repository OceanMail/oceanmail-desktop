// Transfer direction as an arrow plus words (DT-10; UI-41, A11Y-05; 0.1
// USER-INTERFACE-DESIGN "Active mode uses arrows and explicit OUTGOING,
// INCOMING, or RECEIVING text as well as color").
//
// Every active transfer names its direction in capital words, with an arrow
// beside them. Colour may repeat the direction but never carries it alone,
// so the direction still reads in greyscale, high contrast, or to a screen
// reader (the arrow is hidden from assistive technology; the word is read).
//
// The three directions, as this Desktop uses them:
//  - OUTGOING  ↑  mail or data leaving this Station over the link.
//  - INCOMING  ↓  mail for someone aboard coming in over the link, such as
//                 an approved message downloading.
//  - RECEIVING ⇣  data that is not mail for someone aboard coming in, such
//                 as a chart or software update.
// A direction this module does not know reads "Direction not reported" with
// no arrow: it is never guessed.

export const TRANSFER_DIRECTIONS = Object.freeze({
  outgoing: Object.freeze({ id: "outgoing", arrow: "↑", text: "OUTGOING" }),
  incoming: Object.freeze({ id: "incoming", arrow: "↓", text: "INCOMING" }),
  receiving: Object.freeze({ id: "receiving", arrow: "⇣", text: "RECEIVING" })
});

const UNKNOWN = Object.freeze({ id: "unknown", arrow: "", text: "Direction not reported" });

/**
 * @param {string} direction - "outgoing", "incoming" or "receiving" (any case)
 * @returns {{ id: string, arrow: string, text: string }}
 */
export function transferDirection(direction) {
  const key = typeof direction === "string" ? direction.toLowerCase() : "";
  return Object.hasOwn(TRANSFER_DIRECTIONS, key) ? TRANSFER_DIRECTIONS[key] : UNKNOWN;
}

/** "↑ OUTGOING", or "Direction not reported". */
export function directionText(direction) {
  const d = transferDirection(direction);
  return d.arrow ? `${d.arrow} ${d.text}` : d.text;
}

/**
 * Markup for string-rendered views. Every part is a fixed string from this
 * module, so nothing needs escaping.
 */
export function directionHtml(direction) {
  const d = transferDirection(direction);
  const arrow = d.arrow ? `<span class="transfer-arrow" aria-hidden="true">${d.arrow}</span> ` : "";
  return `<span class="transfer-direction is-${d.id}" data-direction="${d.id}">${arrow}<span class="transfer-direction-text">${d.text}</span></span>`;
}

/**
 * The same as a DOM node, for views built with createElement. The arrow and
 * the word are separate spans; the arrow's margin spaces them.
 * @param {string} direction
 * @param {Document} [doc]
 */
export function directionNode(direction, doc = globalThis.document) {
  const d = transferDirection(direction);
  const wrap = doc.createElement("span");
  wrap.className = `transfer-direction is-${d.id}`;
  wrap.setAttribute("data-direction", d.id);
  if (d.arrow) {
    const arrow = doc.createElement("span");
    arrow.className = "transfer-arrow";
    arrow.setAttribute("aria-hidden", "true");
    arrow.textContent = d.arrow;
    wrap.appendChild(arrow);
  }
  const text = doc.createElement("span");
  text.className = "transfer-direction-text";
  text.textContent = d.text;
  wrap.appendChild(text);
  return wrap;
}
