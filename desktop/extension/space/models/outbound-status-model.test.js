import { test } from "node:test";
import assert from "node:assert/strict";
import { outboundColumnText, outboundRow } from "./outbound-status-model.js";

const message = (patch = {}) => ({
  observation_id: "o1", message_id: "<m@a.test>", strongest_recorded_step: "left_postfix_queue",
  currently_present_in_postfix: false, submitted_at_unix: 5, waiting_for_link: false, next_hop_answer: null, ...patch
});
const answer = (status, text = "wkrp said so") => ({ observed_at_unix: 9, status, peer_authenticated: true, text });
const STORED = "ocp_custody_received_by_next_hop";

test("each record gets the owner's label for what it proves, and no more", () => {
  for (const [name, patch, label, attention] of [
    ["in the mail queue", { currently_present_in_postfix: true }, "Queued", false],
    ["waits for the radio", { waiting_for_link: true }, "Queued", false],
    ["refused once, waits again", { waiting_for_link: true, next_hop_answer: answer(2) }, "Queued", true],
    ["one copy stored, one waits", { waiting_for_link: true, strongest_recorded_step: STORED, next_hop_answer: answer(0) }, "Queued", false],
    ["stored at the next hop", { strongest_recorded_step: STORED, next_hop_answer: answer(0) }, "In Transit", false],
    ["stored, older Station", { strongest_recorded_step: STORED, waiting_for_link: null }, "In Transit", false],
    ["refused, nothing waits", { next_hop_answer: answer(2) }, "Unknown", true],
    ["left the mail queue only", {}, "Unknown", true],
    ["left the mail queue, queue not readable", { waiting_for_link: null }, "Unknown", true],
    ["no step", { strongest_recorded_step: null }, "Unknown", true]
  ]) {
    const row = outboundRow(message(patch));
    assert.deepEqual([row.label, row.attention], [label, attention], name);
    assert.ok(row.detail, name);
    assert.equal(outboundColumnText(message(patch)), attention ? `${label} — see Sent status` : label, name);
    assert.doesNotMatch(`${row.label} ${row.detail}`, /deliver|reject/i, name);
  }
});

test("a refusal and custody are told in the Station's own words", () => {
  assert.match(outboundRow(message({ next_hop_answer: answer(2, "refused by wkrp") })).detail, /refused by wkrp/);
  assert.match(outboundRow(message({ next_hop_answer: answer(0, "accepted by a peer claiming wkrp (not authenticated)") })).detail,
    /claiming wkrp \(not authenticated\)/);
});

test("a stronger state or Important on the message itself changes nothing", () => {
  assert.deepEqual(outboundRow(message({ state: "received", important: true, delivered_at_unix: 7 })), outboundRow(message()));
});
