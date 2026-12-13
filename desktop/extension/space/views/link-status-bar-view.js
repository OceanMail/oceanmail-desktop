// Renders the link status bar model (models/link-status-bar-model.js) into
// the persistent status control in index.html. Text goes into textContent
// only, so Station strings cannot inject markup. Each dot repeats what its
// label already says and is hidden from assistive technology; the control's
// accessible name carries all five fields (Station, Internet, Radio, Grid,
// Queued).

/**
 * @param {Document|{getElementById: Function}} doc
 * @param {{ fields: object[], summary: string }} bar
 */
export function applyLinkStatusBar(doc, bar) {
  for (const f of bar.fields) {
    const dot = doc.getElementById(`status-dot-${f.id}`);
    const label = doc.getElementById(`status-label-${f.id}`);
    if (dot) dot.className = `status-dot is-${f.tone}`;
    if (label) label.textContent = f.text;
  }
  const control = doc.getElementById("status-pill");
  if (control) control.setAttribute("aria-label", `Link status: ${bar.summary}. Open Dashboard.`);
}
