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

// Builds one element. `children` may mix elements and plain strings; strings
// become text nodes, so no markup is ever parsed from a string here.
function el(tag, { id, className, text, type } = {}, children = []) {
  const node = document.createElement(tag);
  if (id) node.id = id;
  if (className) node.className = className;
  if (type) node.type = type;
  if (text !== undefined) node.textContent = text;
  if (children.length) node.append(...children);
  return node;
}

// The static page markup, built with DOM APIs only (no innerHTML). The
// wording is unchanged from the earlier markup string.
function buildMarkup() {
  const draftText = el("textarea", { id: "emergency-draft-text", className: "station-result" });
  draftText.style.width = "100%";
  draftText.style.minHeight = "10em";
  draftText.readOnly = true;
  draftText.hidden = true;

  const selectBtn = el("button", {
    id: "emergency-select-btn",
    className: "btn btn-sm emergency-copy-btn",
    type: "button",
    text: "Select all text to copy"
  });
  selectBtn.hidden = true;

  const ordinaryBtn = el("button", {
    id: "emergency-ordinary-btn",
    className: "btn",
    type: "button",
    text: "Open ordinary email (not Emergency OMail)"
  });
  ordinaryBtn.disabled = true;

  const notice = el("div", { className: "notice notice-warning" }, [
    el("span", { className: "badge badge-warning", text: "Does not transmit" }),
    " ",
    el("span", {}, [
      "This is a ",
      el("strong", { text: "non-transmitting" }),
      " preview. The Station has no Emergency sending path yet, so nothing " +
        "is sent from this screen. Choosing a situation only builds a draft " +
        "you can read and copy. It never opens a send-ready Emergency " +
        "message, because sending today would be ordinary email with no " +
        "Emergency priority behind it."
    ])
  ]);
  notice.setAttribute("role", "note");

  const banner = el("div", { className: "emergency-banner" }, [
    el("p", { id: "emergency-disclaimer", className: "emergency-disclaimer", text: EMERGENCY_DISCLAIMER }),
    "OceanMail Emergency OMail does ",
    el("strong", { text: "not" }),
    " replace DSC, GMDSS, EPIRB, VHF/MF/HF distress procedures, satellite " +
      "distress systems, or other regulated maritime safety services. If " +
      "you are in immediate danger, use your vessel's official distress " +
      "equipment now."
  ]);
  banner.setAttribute("role", "note");

  return [
    el("h1", { text: "Emergency" }),
    banner,
    notice,
    el("h2", { text: "1. Choose a situation" }),
    el("div", { id: "emergency-templates", className: "emergency-templates" }),
    el("h2", { text: "2. Local draft preview" }),
    el("p", {
      id: "emergency-draft-hint",
      className: "placeholder-copy",
      text: "Choose a situation above to see a local draft preview."
    }),
    draftText,
    selectBtn,
    el("h2", { text: "3. Ordinary email fallback (not Emergency OMail)" }),
    el("p", {
      className: "placeholder-copy",
      text:
        "If you need to send something now and accept it will be handled as " +
        "ordinary mail with no Emergency handling, you may open a normal " +
        "native compose window pre-filled with a subject and body that say " +
        "so explicitly. This is not styled or labeled as Emergency OMail."
    }),
    ordinaryBtn,
    el("pre", { id: "emergency-ordinary-result", className: "station-result", text: "Not opened yet." })
  ];
}

export function mountEmergencyView(container) {
  let selectedTemplate = null;

  render();

  function render() {
    container.replaceChildren(...buildMarkup());

    const templatesEl = container.querySelector("#emergency-templates");
    for (const template of TEMPLATES) {
      const btn = document.createElement("button");
      btn.className = "emergency-template-btn";
      btn.type = "button";
      btn.textContent = template.label;
      btn.setAttribute("aria-pressed", String(selectedTemplate === template.id));
      btn.addEventListener("click", () => {
        selectedTemplate = template.id;
        render();
      });
      templatesEl.appendChild(btn);
    }

    const hint = container.querySelector("#emergency-draft-hint");
    const draftText = container.querySelector("#emergency-draft-text");
    const selectBtn = container.querySelector("#emergency-select-btn");
    const ordinaryBtn = container.querySelector("#emergency-ordinary-btn");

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
      const resultEl = container.querySelector("#emergency-ordinary-result");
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
