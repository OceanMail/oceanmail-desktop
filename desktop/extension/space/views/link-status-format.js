// Plain-text renderers for Station link/radio status and the evidence trail.
// Output goes into textContent only (no HTML), so Station strings cannot
// inject markup. Empty evidence steps are rendered as "no record" and are
// never upgraded because a later step is recorded.

const STEP_LABELS = Object.freeze({
  accepted_into_station_postfix: "Accepted into Station mail queue",
  left_postfix_queue: "Left Station mail queue",
  uucp_job_created: "UUCP transfer job created",
  queued_at_transport_attempt_start: "Queued when a link attempt started",
  sent_over_link: "Sent over the link",
  remote_mailbox_receipt_observed: "Seen in recipient's mailbox (lab)",
  returned_remote_receipt_observed: "Receipt returned to this Station",
  read_by_recipient: "Read by recipient"
});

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
  lines.push(`Currently in Station mail queue: ${trail.currently_present_in_postfix ? "yes" : "no"}`);
  lines.push("");
  for (const step of trail.steps) {
    const label = STEP_LABELS[step.step] ?? step.step;
    let state;
    if (step.recorded) {
      state = `RECORDED ${when(step.first_observed_at_unix, nowUnix)}`;
      if (step.trust_states.length) state += ` [trust: ${step.trust_states.join(", ")}]`;
    } else if (!step.recorder_exists) {
      state = "no record (OceanMail has no way to observe this yet)";
    } else if (!step.recorder_table_present) {
      state = "no record (recorder has never run on this Station)";
    } else {
      state = "no record";
    }
    lines.push(`${step.recorded ? "[x]" : "[ ]"} ${label}: ${state}`);
  }
  lines.push("");
  lines.push("Each line is filled only by its own record. An empty line does not mean it failed, and a later line does not fill an earlier one.");
  return lines.join("\n");
}
