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
    "If you are in immediate danger, use your vessel's official distress " +
    "equipment, not this message."
  );
}

export function mountEmergencyView(container) {
  let selectedTemplate = null;

  render();

  // Built with DOM APIs, never innerHTML (Desktop #68): every string below
  // reaches the page as a text node, so this safety-critical view cannot
  // carry markup injection. Text and behaviour match the earlier markup.
  function render() {
    const templatesEl = el("div", { className: "emergency-templates", id: "emergency-templates" });
    const hint = el(
      "p",
      { className: "placeholder-copy", id: "emergency-draft-hint" },
      "Choose a situation above to see a local draft preview."
    );
    const draftText = el("textarea", {
      className: "station-result",
      id: "emergency-draft-text",
      readOnly: true,
      hidden: true
    });
    draftText.setAttribute("style", "width:100%;min-height:10em;");
    const selectBtn = el(
      "button",
      { className: "btn btn-sm emergency-copy-btn", id: "emergency-select-btn", type: "button", hidden: true },
      "Select all text to copy"
    );
    const ordinaryBtn = el(
      "button",
      { className: "btn", id: "emergency-ordinary-btn", type: "button", disabled: true },
      "Open ordinary email (not Emergency OMail)"
    );
    const resultEl = el(
      "pre",
      { className: "station-result", id: "emergency-ordinary-result" },
      "Not opened yet."
    );

    container.replaceChildren(
      el("h1", {}, "Emergency"),
      el(
        "div",
        { className: "emergency-banner" },
        "OceanMail Emergency OMail does ",
        el("strong", {}, "not"),
        " replace DSC, GMDSS, EPIRB, VHF/MF/HF distress procedures, satellite " +
          "distress systems, or other regulated maritime safety services. If you " +
          "are in immediate danger, use your vessel's official distress equipment now."
      ),
      noticeEl(),
      el("h2", {}, "1. Choose a situation"),
      templatesEl,
      el("h2", {}, "2. Local draft preview"),
      hint,
      draftText,
      " ",
      selectBtn,
      el("h2", {}, "3. Ordinary email fallback (not Emergency OMail)"),
      el(
        "p",
        { className: "placeholder-copy" },
        "If you need to send something now and accept it will be handled as " +
          "ordinary mail with no Emergency handling, you may open a normal native " +
          "compose window pre-filled with a subject and body that say so " +
          "explicitly. This is not styled or labeled as Emergency OMail."
      ),
      ordinaryBtn,
      resultEl
    );

    for (const template of TEMPLATES) {
      const btn = el("button", { className: "emergency-template-btn", type: "button" }, template.label);
      btn.setAttribute("aria-pressed", String(selectedTemplate === template.id));
      btn.addEventListener("click", () => {
        selectedTemplate = template.id;
        render();
      });
      templatesEl.appendChild(btn);
    }

    if (selectedTemplate) {
      const template = TEMPLATES.find((t) => t.id === selectedTemplate);
      hint.textContent = `Selected: ${template.label}. This draft is local only — nothing is sent until you choose the ordinary-email fallback below.`;
      draftText.value = draftBody(template);
      draftText.hidden = false;
      selectBtn.hidden = false;
      ordinaryBtn.disabled = false;
    }

    selectBtn.addEventListener("click", () => {
      draftText.select();
    });

    ordinaryBtn.addEventListener("click", async () => {
      const template = TEMPLATES.find((t) => t.id === selectedTemplate);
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
    });
  }
}

function noticeEl() {
  return el(
    "div",
    { className: "notice notice-warning", role: "note" },
    el("span", { className: "badge badge-warning" }, "Does not transmit"),
    " ",
    el(
      "span",
      {},
      "This is a ",
      el("strong", {}, "non-transmitting"),
      " preview. The Station has no Emergency sending path yet, so nothing is " +
        "sent from this screen. Choosing a situation only builds a draft you can " +
        "read and copy. It never opens a send-ready Emergency message, because " +
        "sending today would be ordinary email with no Emergency priority behind it."
    )
  );
}

// Creates an element, sets the given properties (role as an attribute) and
// appends children; strings become text nodes. The " " children keep the
// spaces the old markup put between inline elements.
function el(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === "role") {
      node.setAttribute(key, value);
    } else {
      node[key] = value;
    }
  }
  node.append(...children);
  return node;
}
