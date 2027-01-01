// The status of one message this account sent, from the Station's own record
// of it (the paired client's accountSent()).
//
// The labels are the owner's (oceanmail-project
// docs/specifications/sender-mail-status.md): Queued, Transmitting, In
// Transit, Delivered to Outbox, Left Outbox, Received. A label needs its
// evidence, and today the Station has evidence for two of them:
//   - Queued: the message is in the Station's mail queue, or a copy waits
//     there for the radio link;
//   - In Transit: the next hop stored the whole message and said so.
// Nothing tells it yet that the Server or the recipient's Station has the
// message, or which one is on the air now, so the other labels never appear.
// Missing evidence reads "Unknown", never as a failure. A refusal is not a
// label of its own: it goes in `detail`, and `attention` is set.

const row = (message, state, label, detail, attention = false) => ({
  id: message.observation_id,
  messageId: message.message_id ?? null,
  submittedAtUnix: message.submitted_at_unix ?? null,
  state, label, detail, attention
});

/**
 * @param {object} message - one of parseAccountSent()'s messages
 * @returns {{ id: string, messageId: string|null, submittedAtUnix: number|null,
 *   state: "queued"|"in_transit"|"unknown", label: string, detail: string, attention: boolean }}
 */
export function outboundRow(message) {
  const answer = message.next_hop_answer ?? null;
  const stored = answer?.status === 0 || message.strongest_recorded_step === "ocp_custody_received_by_next_hop";
  const refusal = answer && answer.status !== 0 ? `Last answer from the next hop: ${answer.text}.` : "";

  if (message.currently_present_in_postfix === true) {
    return row(message, "queued", "Queued", join("In the Station's mail queue.", refusal), Boolean(refusal));
  }
  if (message.waiting_for_link === true) {
    return row(message, "queued", "Queued", join("Waiting at the Station for the radio link.",
      stored ? "The next hop already has a copy." : refusal), Boolean(refusal));
  }
  if (stored) {
    return row(message, "in_transit", "In Transit", join(
      answer ? `The next hop has it: ${answer.text}.` : "The next hop has it.",
      "No confirmation from the recipient's side yet."));
  }
  if (refusal) {
    return row(message, "unknown", "Unknown", join(refusal, message.waiting_for_link === false
      ? "No copy waits at the Station any more." : ""), true);
  }
  if (message.strongest_recorded_step === "left_postfix_queue") {
    return row(message, "unknown", "Unknown", "It left the Station's mail queue. The Station recorded nothing after that.", true);
  }
  return row(message, "unknown", "Unknown", "The Station recorded no step that says where it is.", true);
}

const join = (...parts) => parts.filter(Boolean).join(" ");

/** The same row as one line, for the native Sent column. */
export function outboundColumnText(message) {
  const { label, attention } = outboundRow(message);
  return attention ? `${label} — see Sent status` : label;
}
