// Transfer direction as an arrow plus words (DT-10; UI-41, A11Y-05; 0.1
// USER-INTERFACE-DESIGN "Active mode uses arrows and explicit OUTGOING,
// INCOMING, or RECEIVING text as well as color").
//
// Every transfer names its direction in capital words, with an arrow beside
// them. Colour may repeat the direction but never carries it alone, so the
// direction still reads in greyscale, high contrast, or to a screen reader
// (the arrow is hidden from assistive technology; the word is read).
//
// The words follow the transfer's direction and, for inbound work, its stage
// (owner decision Q44, #310). They never say what kind of traffic it is:
// mail for someone aboard and charts or updates read the same way, and the
// kind is shown separately.
//  - OUTGOING  ↑  leaving this Station over the link, at any stage.
//  - INCOMING  ↓  inbound, queued or offered: the manifest or notice is
//                 here, but no bytes are moving yet.
//  - RECEIVING ⇣  inbound, bytes moving now.
// Inbound work whose stage is not reported reads INCOMING: RECEIVING is
// shown only when bytes are known to be moving. A direction this module
// does not know reads "Direction not reported" with no arrow: it is never
// guessed.

export const TRANSFER_DIRECTIONS = Object.freeze({
  outgoing: Object.freeze({ id: "outgoing", arrow: "↑", text: "OUTGOING" }),
  incoming: Object.freeze({ id: "incoming", arrow: "↓", text: "INCOMING" }),
  receiving: Object.freeze({ id: "receiving", arrow: "⇣", text: "RECEIVING" })
});

/** The stages a transfer reports. Only "moving" means bytes are moving. */
export const TRANSFER_STAGES = Object.freeze(["queued", "offered", "moving"]);

const UNKNOWN = Object.freeze({ id: "unknown", arrow: "", text: "Direction not reported" });

const lower = (value) => (typeof value === "string" ? value.toLowerCase() : "");

/**
 * @param {string} direction - "outgoing" or "incoming" (any case)
 * @param {string} [stage] - "queued", "offered" or "moving" (any case)
 * @returns {{ id: string, arrow: string, text: string }}
 */
export function transferDirection(direction, stage) {
  switch (lower(direction)) {
    case "outgoing": return TRANSFER_DIRECTIONS.outgoing;
    case "incoming": return lower(stage) === "moving" ? TRANSFER_DIRECTIONS.receiving : TRANSFER_DIRECTIONS.incoming;
    default: return UNKNOWN;
  }
}

/** "↑ OUTGOING", or "Direction not reported". */
export function directionText(direction, stage) {
  const d = transferDirection(direction, stage);
  return d.arrow ? `${d.arrow} ${d.text}` : d.text;
}

/**
 * The direction as a DOM node, for views built with createElement. The
 * arrow and the word are separate spans; the arrow's margin spaces them.
 * @param {string} direction
 * @param {string} [stage]
 * @param {Document} [doc]
 */
export function directionNode(direction, stage, doc = globalThis.document) {
  const d = transferDirection(direction, stage);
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
