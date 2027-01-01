// Incoming mail that the Station was told about before it crosses the radio
// link (ADR-016 approve-before-transit), from the paired client's
// accountApprovals().
//
// The labels are the owner's for incoming mail (oceanmail-project
// docs/specifications/sender-mail-status.md): Available, Queued, Downloading,
// Received. "Received" here is the Station's own custody of the message, not
// that it is in the mailbox or was read.

import { own } from "../lib/own-key.js";
import { formatBytes } from "../lib/freshness.js";

const LABEL = Object.freeze({
  notice_received: "Available",
  approved: "Queued",
  download_in_progress: "Downloading",
  downloaded: "Received",
  declined: "Declined"
});
const BADGE = Object.freeze({
  notice_received: "badge-info",
  approved: "badge-info",
  download_in_progress: "badge-info",
  downloaded: "badge-success",
  declined: "badge-neutral"
});
const ORDER = Object.freeze(Object.keys(LABEL));

const WAITING = Object.freeze({
  user_quota: "Waits for your own limit",
  station_quota: "Waits for the Station's limit",
  no_link: "Waits for a radio link",
  queued: "Waits its turn"
});
const RULE = Object.freeze({
  sender_in_address_book: "the sender is in your address book",
  sender_in_auto_approve_group: "the sender is in your auto-approve group",
  message_under_size_limit: "the message is under the size limit",
  attachments_under_size_limit: "the attachments are under the size limit"
});

/** What one item shows. An item never says more than its state does. */
export function inboundRow(item) {
  const notes = [];
  if (item.state === "approved") notes.push(own(WAITING, item.waiting, "Waits at the Station"));
  if (item.state === "download_in_progress") {
    notes.push(`${formatBytes(item.bytes_received)} of ${formatBytes(item.total_bytes)} so far`);
  }
  if (item.state === "downloaded") notes.push("The Station has the whole message");
  if (item.state === "declined") notes.push("Not downloaded");
  if (item.rule) notes.push(`Chosen by your rule: ${own(RULE, item.rule, item.rule)}`);
  return {
    fingerprint: item.fingerprint,
    state: item.state,
    label: own(LABEL, item.state, "Unknown"),
    badge: own(BADGE, item.state, "badge-neutral"),
    sender: item.sender,
    bytes: item.message_bytes,
    attachments: item.attachment_bytes,
    note: notes.join(". "),
    canDownload: item.state === "notice_received",
    // The Station refuses once any of the message has come over.
    canDecline: item.state === "notice_received" || item.state === "approved"
  };
}

/** Rows to choose from first, then by how far they are. The Station gives no dates. */
export function inboundRows(items) {
  return items.map(inboundRow).sort((a, b) =>
    ORDER.indexOf(a.state) - ORDER.indexOf(b.state) ||
    a.sender.localeCompare(b.sender) || a.fingerprint.localeCompare(b.fingerprint));
}
