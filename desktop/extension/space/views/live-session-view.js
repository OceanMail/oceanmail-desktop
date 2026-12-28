// The Active transfer card's body for a real session (#229): the view of
// models/live-session-model.js. Every string goes in with textContent.

import { formatBytes, formatDuration } from "../lib/freshness.js";
import { directionNode } from "../lib/transfer-direction.js";

const TEXT = Object.freeze({
  not_read: "Transfer progress: not known, because the Station was not read.",
  not_reported: "Transfer progress, rate and ETA: not reported by this Station. It may need an update.",
  none: "The link carries no session now.",
  unknown: "Whether the link carries a session now is not known: the Station's own record of it is out of date or can't be read."
});

/** HH:MM:SSZ: the figures change within a minute. */
function zuluSeconds(unix) {
  const date = new Date(unix * 1000);
  return Number.isNaN(date.getTime()) ? "an unknown time" : `${date.toISOString().slice(11, 19)}Z`;
}

/**
 * @param {ReturnType<import("../models/live-session-model.js").buildLiveSession>} live
 * @returns {Node[]}
 */
export function liveSessionNodes(live) {
  if (live.state !== "running") {
    return [el("p", "gap-note", TEXT[live.state] ?? TEXT.unknown)];
  }
  const nodes = [
    el(
      "p",
      "live-session-lead",
      `${live.placed ? "This Station called another Station" : "Another Station called this one"}. ${live.phaseText}.`
    )
  ];
  if (live.receiving) nodes.push(receiving(live.receiving));
  if (live.sending) nodes.push(sending(live.sending, live.modemBacklogBytes));
  if (!live.receiving && !live.sending) {
    nodes.push(el("p", "gap-note", "No items have been asked for in this session so far."));
  }
  nodes.push(el("p", "gap-note", `As of ${zuluSeconds(live.updatedAtUnix)}. Only a custody record shows that an item arrived.`));
  return nodes;
}

function receiving(r) {
  const moving = r.doneBytes > 0 && r.doneBytes < r.totalBytes;
  return row("incoming", moving ? "moving" : "offered", r, [
    `${formatBytes(r.doneBytes)} of ${formatBytes(r.totalBytes)} arrived`,
    ...rateAndEta(r)
  ]);
}

function sending(s, backlog) {
  const meta =
    s.doneBytes === null
      ? [`${formatBytes(s.totalBytes)} to send`, "The other Station has not reported any of it yet"]
      : [`${formatBytes(s.doneBytes)} of ${formatBytes(s.totalBytes)} reported by the other Station`, ...rateAndEta(s)];
  meta.push(`${formatBytes(s.handedToModemBytes)} handed to the modem, which is not yet sent`);
  if (backlog !== null) meta.push(`Modem still holds ${formatBytes(backlog)}`);
  return row("outgoing", "moving", s, meta);
}

function rateAndEta(p) {
  const out = [];
  if (p.rateBytesPerSecond !== null) out.push(`Average ${formatBytes(Math.round(p.rateBytesPerSecond))}/s`);
  if (p.etaSeconds !== null) out.push(`About ${formatDuration(p.etaSeconds).replace(/^~/, "")} left at that rate`);
  return out;
}

function row(direction, stage, p, meta) {
  const wrap = el("div", "transfer-progress");
  const head = el("div", "transfer-progress-head");
  const title = el("span");
  title.appendChild(directionNode(direction, stage, document));
  title.appendChild(document.createTextNode(` ${p.items} ${p.items === 1 ? "item" : "items"}`));
  head.appendChild(title);
  // No figure means no bar position: the track is drawn empty and hatched.
  const pct = p.doneBytes === null ? null : percent(p.doneBytes, p.totalBytes);
  head.appendChild(el("span", pct === null ? "meter-value" : "meter-value has-value", pct === null ? "—" : `${pct}%`));
  wrap.appendChild(head);

  const track = el("span", pct === null ? "progress-track is-empty" : "progress-track");
  if (pct === null) {
    track.setAttribute("aria-hidden", "true");
  } else {
    track.setAttribute("role", "progressbar");
    track.setAttribute("aria-label", direction === "outgoing" ? "Reported by the other Station" : "Arrived");
    track.setAttribute("aria-valuemin", "0");
    track.setAttribute("aria-valuemax", "100");
    track.setAttribute("aria-valuenow", String(pct));
    const fill = el("span", "progress-fill");
    fill.style.width = `${pct}%`;
    track.appendChild(fill);
  }
  wrap.appendChild(track);

  const metaNode = el("div", "transfer-progress-meta");
  for (const text of meta) metaNode.appendChild(el("span", "", text));
  wrap.appendChild(metaNode);
  return wrap;
}

// 100% only when every byte is there.
function percent(done, total) {
  if (total <= 0 || done >= total) return 100;
  return Math.min(99, Math.floor((done / total) * 100));
}

function el(tag, className = "", text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = String(text);
  return node;
}
