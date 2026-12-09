// One shared HTML escaper for the Space views that still build markup as
// strings (#67). Pure string replacement, no DOM, so it is unit testable and
// escapes quotes too: the result is safe in element text and in a quoted
// attribute value. It does not make a value safe as a URL, a style or an
// unquoted attribute.

const ENTITIES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;"
};

/**
 * @param {unknown} text - any value; non-strings go through String()
 * @returns {string} the value with & < > " ' replaced by entities
 */
export function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ENTITIES[c]);
}
