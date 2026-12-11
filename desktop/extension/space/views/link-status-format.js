// Plain-text renderers for Station link/radio status and the evidence trail.
// Output goes into textContent only (no HTML), so Station strings cannot
// inject markup. Empty evidence steps are rendered as "no record" and are
// never upgraded because a later step is recorded.

// One label per evidence step, shared by every Desktop view of the trail
// (this plain-text renderer and the Station preview screens).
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
  return TRAIL_STEP_LABELS[step] ?? step;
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
  return notes.length ? ` [${notes.join("; ")}]` : "";
}

const when = (unix, now) => {
  if (unix === null) return "never recorded";
  const age = Math.max(0, now - unix);
  const iso = new Date(unix * 1000).toISOString().replace(".000Z", "Z");
  return `${iso} (${age}s ago)`;
};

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
  lines.push("LINK ATTEMPTS (UUCP caller process records)");
  if (!link.transport_recorder_present) {
    lines.push("  No transport recorder has run on this Station.");
  } else if (link.remote_systems.length === 0) {
    lines.push("  No attempts recorded.");
  }
  for (const s of link.remote_systems) {
    lines.push(`  ${s.remote_system}: ${s.attempts_recorded} attempt(s), ${s.attempts_without_finish} without a recorded finish`);
    lines.push(`    last started   ${when(s.last_started_at_unix, nowUnix)}`);
    lines.push(`    last progress  ${when(s.last_progress_at_unix, nowUnix)}`);
    lines.push(`    last process success ${when(s.last_process_success_at_unix, nowUnix)}`);
    lines.push(`    last process failure ${when(s.last_process_failure_at_unix, nowUnix)}`);
  }
  lines.push("  Process success is not delivery. No recorded finish is not 'connected'.");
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
