// Plain-text renderers for Station link/radio status and the evidence trail.
// Output goes into textContent only (no HTML), so Station strings cannot
// inject markup. Empty evidence steps are rendered as "no record" and are
// never upgraded because a later step is recorded.

// One label per evidence step, shared by every Desktop view of the trail
// (this plain-text renderer and the Station preview screens).
import { TRAIL_STEP_RECORD_MAX } from "../../station/status-parse.js";
import { own } from "../lib/own-key.js";

export const TRAIL_STEP_LABELS = Object.freeze({
  ocp_custody_given: "Taken in from another station",
  handed_to_postfix: "Handed to this Station's mail server",
  accepted_into_station_postfix: "Accepted into Station mail queue",
  left_postfix_queue: "Left Station mail queue",
  sent_over_link: "Sent over the link",
  ocp_custody_received_by_next_hop: "Stored by the next hop",
  remote_mailbox_receipt_observed: "Reached the recipient's mailbox",
  returned_remote_receipt_observed: "Receipt returned to this Station",
  read_by_recipient: "Read by recipient"
});

export function trailStepLabel(step) {
  return own(TRAIL_STEP_LABELS, step, step);
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// Extra facts about one step's own records. Never upgrades the step.
function stepNotes(step) {
  const notes = [];
  const custody = step.ocp_records.filter((r) => !r.message_id_conflict && r.status !== null && r.status !== 0);
  if (custody.length) notes.push(`${plural(custody.length, "custody record")} not stored (mismatch or refused)`);
  if (step.recorded && step.ocp_records.some((r) => r.fills && r.joined_by === "fingerprint")) {
    notes.push("matched by fingerprint, not Message-ID");
  }
  const conflicts = step.ocp_records.filter((r) => r.message_id_conflict).length;
  if (conflicts) notes.push(`${plural(conflicts, "record")} with this fingerprint name a different Message-ID`);
  if (step.reappeared_count) notes.push(`reappeared in the queue ${plural(step.reappeared_count, "time")}`);
  if (step.records_truncated) {
    notes.push(`only the first ${TRAIL_STEP_RECORD_MAX} of ${step.record_count} records read, so the counts here are partial`);
  }
  return notes.length ? ` [${notes.join("; ")}]` : "";
}

const when = (unix, now) => {
  if (unix === null) return "never recorded";
  const age = Math.max(0, now - unix);
  const iso = new Date(unix * 1000).toISOString().replace(".000Z", "Z");
  return `${iso} (${age}s ago)`;
};

// Counts cover only the lines Station read (see the read caps).
function ocpKindLines(label, k, nowUnix) {
  if (!k.file_present) return [`  ${label}: no file, no records`];
  let summary = `  ${label}: ${k.records} record(s)`;
  if (k.custody_stored !== null) summary += `, ${k.custody_stored} stored`;
  const out = [summary, `    latest record ${when(k.latest_record_at_unix, nowUnix)}`];
  if (k.malformed_lines) out.push(`    ${k.malformed_lines} unreadable line(s) skipped`);
  if (k.truncated) out.push("    Older lines not read (read cap reached); counts are partial.");
  return out;
}

export function formatLinkStatus(link, nowUnix = Math.floor(Date.now() / 1000)) {
  const lines = [];
  const r = link.radio;
  lines.push("RADIO");
  if (r.observer === "not_configured") {
    lines.push("  Not observed: no radio observer configured. State unknown, not idle.");
  } else if (r.last_snapshot === null) {
    lines.push(`  No reading yet (failures: ${r.consecutive_failures}${r.last_error ? `, last error: ${r.last_error}` : ""}).`);
  } else {
    const s = r.last_snapshot;
    const freq = s.frequency_hz === null ? "unknown" : `${(s.frequency_hz / 1000).toFixed(1)} kHz`;
    const ptt = s.ptt_active === null ? "unknown" : s.ptt_active ? "TRANSMITTING" : "off";
    lines.push(`  Frequency ${freq}, mode ${s.mode ?? "unknown"}, PTT ${ptt}`);
    lines.push(`  Reading taken ${when(s.observed_at_unix, nowUnix)}`);
    if (r.consecutive_failures > 0) {
      lines.push(`  STALE: last ${r.consecutive_failures} poll(s) failed${r.last_error ? ` (${r.last_error})` : ""}.`);
    }
    for (const e of s.command_errors) lines.push(`  Radio did not answer: ${e}`);
  }
  lines.push("  Radio readings are not message evidence.");
  lines.push("");
  lines.push("LINK RECORDS (OCP spool on this Station)");
  if (!link.transport_recorder_present) {
    lines.push("  No OCP spool state directory is readable on this Station. No link records can be shown.");
  } else if (link.ocp_spool === null) {
    lines.push("  This Station does not report OCP spool counts.");
  } else {
    const spool = link.ocp_spool;
    lines.push(...ocpKindLines("Custody taken from a peer (custody-given)", spool.custody_given, nowUnix));
    lines.push(...ocpKindLines("Handed to this Station's mail server (handed-to-postfix)", spool.handed_to_postfix, nowUnix));
    lines.push(...ocpKindLines("Custody reported by the next hop (custody-received)", spool.custody_received, nowUnix));
  }
  // Older Stations listed per-remote caller records here; a current one sends none.
  for (const s of link.remote_systems) {
    lines.push(`  ${s.remote_system}: ${s.attempts_recorded} attempt(s), ${s.attempts_without_finish} without a recorded finish`);
    lines.push(`    last started   ${when(s.last_started_at_unix, nowUnix)}`);
    lines.push(`    last progress  ${when(s.last_progress_at_unix, nowUnix)}`);
    lines.push(`    last process success ${when(s.last_process_success_at_unix, nowUnix)}`);
    lines.push(`    last process failure ${when(s.last_process_failure_at_unix, nowUnix)}`);
  }
  lines.push("  Custody and hand-off are not delivery, mailbox receipt or reading. Link sessions are not recorded, so no records is not proof that no call happened.");
  if (link.warnings === null) {
    lines.push("");
    lines.push("STATION WARNINGS");
    lines.push("  Not reported by this Station.");
  } else if (link.warnings.length) {
    lines.push("");
    lines.push("STATION WARNINGS");
    for (const w of link.warnings) lines.push(`  ! ${w}`);
  }
  if (link.not_available.length) {
    lines.push("");
    lines.push("NOT AVAILABLE FROM STATION YET");
    for (const gap of link.not_available) lines.push(`  - ${gap}`);
  }
  return lines.join("\n");
}

export function formatEvidenceTrail(trail, nowUnix = Math.floor(Date.now() / 1000)) {
  const lines = [`Message ${trail.message_id ?? "(no Message-ID recorded)"}`];
  if (trail.postfix_observation_recorded) {
    lines.push(`Currently in Station mail queue: ${trail.currently_present_in_postfix ? "yes" : "no"}`);
  } else {
    lines.push("This Station's mail queue has no record of this message. Only the OCP link records below matched its Message-ID.");
  }
  lines.push("");
  for (const step of trail.steps) {
    const label = trailStepLabel(step.step);
    let state;
    if (step.recorded) {
      state = `RECORDED ${when(step.first_observed_at_unix, nowUnix)}`;
    } else if (!step.recorder_exists) {
      state = "no record (OceanMail has no way to observe this yet)";
    } else if (!step.recorder_table_present) {
      state = "no record (recorder has never run on this Station)";
    } else {
      state = "no record";
    }
    lines.push(`${step.recorded ? "[x]" : "[ ]"} ${label}: ${state}${stepNotes(step)}`);
  }
  lines.push("");
  lines.push("Each line is filled only by its own record. An empty line does not mean it failed, and a later line does not fill an earlier one.");
  return lines.join("\n");
}
