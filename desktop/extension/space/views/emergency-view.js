// Emergency view.
//
// oceanmail-station has no accepted Emergency submission API yet (see
// docs/STATION_API_CONTRACT_GAPS.md). Project-lead correction (PR #7
// review): opening a send-capable native compose window labeled EMERGENCY
// while the send itself is only ordinary SMTP is a dangerous product-
// semantic mismatch — the user could press Send and produce an ordinary
// message that visually claims Emergency handling it does not have. This
// view is therefore a non-transmitting local alpha design surface: it
// builds a draft preview in the page (read-only, copyable) and does NOT
// open a compose window under the Emergency label.
//
// An explicit, separately labeled "ordinary email" fallback is offered so a
// real situation still has a path to send something — but it opens plain
// compose with a subject/body that says outright it is ordinary mail, not
// Emergency OMail, per the review's requirement that any such fallback be
// unmistakably distinguished.
//
// Wording for position/time deliberately avoids implying Desktop knows
// anything about the Station's actual sources ("no Station position source
// connected" was rejected in review as an unsupported claim) — it says only
// that Desktop itself has no such data available.
//
// #68: the view builds every node with createElement, createTextNode and
// textContent; no markup is written, so nothing it shows is parsed as HTML.

import { claimContainer, whileLive } from "../lib/mount-guard.js";

// DT-21 (AUD-02, QS-06): every Emergency surface states, in these words, that
// OceanMail is not a replacement for official distress systems: the Emergency
// view, its local draft and the ordinary-email fallback compose body. Kept as
// one string so the surfaces cannot drift apart; the tests pin each surface.
export const EMERGENCY_DISCLAIMER =
  "OceanMail is not a replacement for official distress systems.";

const TEMPLATES = [
  { id: "medical", label: "Medical emergency" },
  { id: "fire", label: "Fire / explosion" },
  { id: "flooding", label: "Flooding / taking on water" },
  { id: "collision", label: "Collision" },
  { id: "grounding", label: "Grounding" },
  { id: "disabled", label: "Disabled / adrift" },
  { id: "overboard", label: "Person overboard" },
  { id: "abandon", label: "Abandoning vessel" },
  { id: "weather", label: "Severe weather / immediate danger" },
  { id: "security", label: "Security / piracy / violence" },
  { id: "other", label: "Other / free-form" }
];

function draftBody(template) {
  return (
    `EMERGENCY OMAIL (LOCAL DRAFT — NOT SENT) — ${template.label.toUpperCase()}\n\n` +
    "Describe the situation:\n\n\n" +
    "POSITION: unavailable to OceanMail Desktop\n" +
    "TIME: trusted time unavailable from current Station API\n\n" +
    `${EMERGENCY_DISCLAIMER}\n` +
    "This is OceanMail Emergency OMail. It does not replace DSC, GMDSS, " +
    "EPIRB, or VHF/MF/HF distress procedures. If in immediate danger, use " +
    "official distress equipment."
  );
}

function ordinaryFallbackBody(template) {
  return (
    "THIS IS ORDINARY EMAIL. It is NOT OceanMail Emergency OMail and carries " +
    "no priority, queue, or delivery guarantees beyond normal SMTP.\n\n" +
    `Situation: ${template.label}\n\n` +
    "Describe the situation:\n\n\n" +
    "Position: unavailable to OceanMail Desktop\n" +
    "Time: trusted time unavailable from current Station API\n\n" +
    `${EMERGENCY_DISCLAIMER}\n` +
    "If you are in immediate danger, use your vessel's official distress " +
    "equipment, not this message."
  );
}

export function mountEmergencyView(container) {
  // #297: a handler of an earlier mount of this container does nothing.
  const isLive = claimContainer(container);
  let selectedTemplate = null;

  render();

  function render() {
    const template = TEMPLATES.find((t) => t.id === selectedTemplate) ?? null;

    const disclaimer = el("p", "emergency-disclaimer", EMERGENCY_DISCLAIMER);
    disclaimer.id = "emergency-disclaimer";
    const banner = el("div", "emergency-banner");
    banner.setAttribute("role", "note");
    banner.append(
      disclaimer,
      text("OceanMail Emergency OMail does "),
      el("strong", "", "not"),
      text(
        " replace DSC, GMDSS, EPIRB, VHF/MF/HF distress procedures, satellite " +
        "distress systems, or other regulated maritime safety services. If you " +
        "are in immediate danger, use your vessel's official distress equipment now."
      )
    );

    const preview = el("div", "notice notice-warning");
    preview.setAttribute("role", "note");
    const previewCopy = el("span");
    previewCopy.append(
      text("This is a "),
      el("strong", "", "non-transmitting"),
      text(
        " preview. The Station has no Emergency sending path yet, so nothing is " +
        "sent from this screen. Choosing a situation only builds a draft you can " +
        "read and copy. It never opens a send-ready Emergency message, because " +
        "sending today would be ordinary email with no Emergency priority behind it."
      )
    );
    preview.append(el("span", "badge badge-warning", "Does not transmit"), previewCopy);

    const templatesEl = el("div", "emergency-templates");
    templatesEl.id = "emergency-templates";
    for (const option of TEMPLATES) {
      const btn = el("button", "emergency-template-btn", option.label);
      btn.type = "button";
      btn.setAttribute("aria-pressed", String(selectedTemplate === option.id));
      btn.addEventListener("click", whileLive(isLive, () => {
        selectedTemplate = option.id;
        render();
      }));
      templatesEl.appendChild(btn);
    }

    const hint = el(
      "p",
      "placeholder-copy",
      template
        ? `Selected: ${template.label}. This draft is local only — nothing is sent until you choose the ordinary-email fallback below.`
        : "Choose a situation above to see a local draft preview."
    );
    hint.id = "emergency-draft-hint";

    const draftText = el("textarea", "station-result");
    draftText.id = "emergency-draft-text";
    draftText.style.width = "100%";
    draftText.style.minHeight = "10em";
    draftText.readOnly = true;
    // Named for screen readers (#275); the hint above says what it is for.
    draftText.setAttribute("aria-label", "Emergency message draft (local only, not sent)");
    draftText.setAttribute("aria-describedby", hint.id);
    draftText.hidden = !template;
    if (template) draftText.value = draftBody(template);

    const selectBtn = el("button", "btn btn-sm emergency-copy-btn", "Select all text to copy");
    selectBtn.id = "emergency-select-btn";
    selectBtn.type = "button";
    selectBtn.hidden = !template;
    selectBtn.addEventListener("click", whileLive(isLive, () => {
      draftText.select();
    }));

    const ordinaryBtn = el("button", "btn", "Open ordinary email (not Emergency OMail)");
    ordinaryBtn.id = "emergency-ordinary-btn";
    ordinaryBtn.type = "button";
    ordinaryBtn.disabled = !template;

    const resultEl = el("pre", "station-result", "Not opened yet.");
    resultEl.id = "emergency-ordinary-result";

    ordinaryBtn.addEventListener("click", whileLive(isLive, async () => {
      resultEl.textContent = "Opening native compose (ordinary mail)…";
      try {
        const tab = await browser.compose.beginNew(undefined, {
          subject: `(Ordinary mail — not Emergency OMail) ${template.label}`,
          plainTextBody: ordinaryFallbackBody(template)
        });
        resultEl.textContent = `Opened native compose tab: ${JSON.stringify(tab, null, 2)}`;
      } catch (err) {
        resultEl.textContent = `Failed: ${err.message}`;
      }
    }));

    container.replaceChildren(
      el("h1", "", "Emergency"),
      banner,
      preview,
      el("h2", "", "1. Choose a situation"),
      templatesEl,
      el("h2", "", "2. Local draft preview"),
      hint,
      draftText,
      selectBtn,
      el("h2", "", "3. Ordinary email fallback (not Emergency OMail)"),
      el(
        "p",
        "placeholder-copy",
        "If you need to send something now and accept it will be handled as " +
        "ordinary mail with no Emergency handling, you may open a normal native " +
        "compose window pre-filled with a subject and body that say so " +
        "explicitly. This is not styled or labeled as Emergency OMail."
      ),
      ordinaryBtn,
      resultEl
    );
  }
}

function el(tag, className = "", content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = String(content);
  return node;
}

function text(content) {
  return document.createTextNode(content);
}
