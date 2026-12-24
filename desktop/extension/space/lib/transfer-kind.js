// Transfer kind as its own short label (owner decision Q44, #310, #332).
//
// The direction words (lib/transfer-direction.js) follow direction and
// stage only: INCOMING and RECEIVING never say what kind of traffic it is.
// The kind is shown separately, with this label:
//  - mail     "Mail"             mail for someone aboard
//  - charts   "Charts"           chart or regional data
//  - update   "Software update"  an OceanMail or Station update
// A kind this module does not know reads "Kind not reported": it is never
// guessed from the item name or the direction.

export const TRANSFER_KINDS = Object.freeze({
  mail: Object.freeze({ id: "mail", text: "Mail" }),
  charts: Object.freeze({ id: "charts", text: "Charts" }),
  update: Object.freeze({ id: "update", text: "Software update" })
});

const UNKNOWN = Object.freeze({ id: "unknown", text: "Kind not reported" });

/**
 * @param {string} kind - "mail", "charts" or "update" (any case)
 * @returns {{ id: string, text: string }}
 */
export function transferKind(kind) {
  const key = typeof kind === "string" ? kind.toLowerCase() : "";
  return Object.hasOwn(TRANSFER_KINDS, key) ? TRANSFER_KINDS[key] : UNKNOWN;
}

/** "Charts", or "Kind not reported". */
export function kindText(kind) {
  return transferKind(kind).text;
}

/**
 * The kind as a DOM node, for views built with createElement. Text only;
 * no markup strings.
 * @param {string} kind
 * @param {Document} [doc]
 */
export function kindNode(kind, doc = globalThis.document) {
  const k = transferKind(kind);
  const node = doc.createElement("span");
  node.className = `transfer-kind is-${k.id}`;
  node.setAttribute("data-kind", k.id);
  node.textContent = k.text;
  return node;
}
