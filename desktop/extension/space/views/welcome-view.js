// First-run welcome page. background.js opens it once per profile, in a
// tab, the first time OceanMail starts (ensureWelcomeShown). It explains
// where things are in plain words and states what this preview build does
// and does not do. It is not navigation: the native Spaces toolbar and
// folder pane stay the only way between OceanMail destinations
// (Decision 0007). Every string here is static text; nothing from the
// Station or the user is rendered.

import { claimContainer, whileLive } from "../lib/mount-guard.js";

const CARDS = [
  {
    title: "Mail",
    text: "Your OceanMail accounts are in Mail, in the folder list. Each account has Available, for mail waiting at the Station that you choose to download over the radio link, and Saved, for mail you want to keep."
  },
  {
    title: "Station",
    text: "The Station button in the left toolbar shows whether your boat's OceanMail Station is answering and what the radio link is doing. Each account's Sent folder shows what happened to the mail you sent."
  },
  {
    title: "Emergency",
    text: "The Emergency button helps you prepare a distress-related message. OceanMail is not distress equipment: if you are in danger, use your vessel's DSC, EPIRB or radio first."
  }
];

export function mountWelcomeView(container, { closePage } = {}) {
  // #297: the button of an earlier mount of this container does nothing.
  const isLive = claimContainer(container);
  container.replaceChildren();
  const hero = el("div", "welcome-hero");
  const icon = el("img", "welcome-icon");
  icon.setAttribute("src", "../icons/oceanmail-32.svg");
  icon.setAttribute("alt", "");
  hero.appendChild(icon);
  const heading = el("div");
  heading.appendChild(el("h1", "", "Welcome to OceanMail"));
  heading.appendChild(el("p", "page-lead",
    "Email for boats. OceanMail sends and receives your mail through your boat's OceanMail Station, over HF radio when there is no Internet."));
  hero.appendChild(heading);
  container.appendChild(hero);

  const grid = el("div", "welcome-grid");
  for (const card of CARDS) {
    const node = el("div", "card welcome-card");
    node.appendChild(el("h2", "", card.title));
    node.appendChild(el("p", "", card.text));
    grid.appendChild(node);
  }
  container.appendChild(grid);

  const notice = el("div", "notice notice-fixture");
  notice.setAttribute("role", "note");
  notice.appendChild(el("span", "badge badge-fixture", "Development preview"));
  notice.appendChild(el("span", "",
    "This build connects to the OceanMail development lab accounts (ship@station.test and bob@station.test) and shows sample data in Available and Sent status. It is for testing only."));
  container.appendChild(notice);

  container.appendChild(el("p", "page-lead",
    "Your OceanMail mail and settings stay in OceanMail's own profile. Any Thunderbird you already use on this computer is not changed."));

  const start = el("button", "btn btn-primary", "Start using OceanMail");
  start.setAttribute("type", "button");
  start.addEventListener("click", whileLive(isLive, () => {
    if (closePage) closePage();
  }));
  container.appendChild(start);
}

function el(tag, className = "", text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
