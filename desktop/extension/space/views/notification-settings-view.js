// Notification settings (DT-15, UI-59): one checkbox per notification
// category, saved in preferences (lib/notification-categories.js). Grid
// status starts on. Emergency is shown checked and disabled, with text
// saying it is always on.
//
// space.js mounts this as `?page=settings`, reached from a link on the
// Station page; the Desktop preview mounts it on an in-memory store. It is
// not navigation (Decision 0007).
//
// Saving is local to this computer: nothing is sent to the Station. If a
// save fails, the checkbox goes back to the saved value and the page says
// so, so the page never shows a setting that was not kept.
//
// All DOM is built with createElement/textContent.

import { NOTIFICATION_CATEGORIES } from "../lib/notification-categories.js";
import { claimContainer, whileLive } from "../lib/mount-guard.js";

/**
 * @param {HTMLElement} container
 * @param {{load: () => Promise<object>, set: (partial: object) => Promise<object>}} preferences
 * @returns {Promise<void>}
 */
export async function mountNotificationSettingsView(container, preferences) {
  // #297: a newer mount of this container makes this one stop: its
  // checkboxes save nothing, and a slow first load adds nothing.
  const isLive = claimContainer(container);
  container.replaceChildren();
  container.appendChild(el("h1", "", "Notifications"));
  container.appendChild(el("p", "page-lead",
    "Choose which notices OceanMail shows on this computer."));

  const prefs = await preferences.load();
  if (!isLive()) return;

  const fieldset = el("fieldset", "card notification-categories");
  fieldset.appendChild(el("legend", "", "Notification categories"));

  const status = el("p", "gap-note notification-status");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");

  for (const category of NOTIFICATION_CATEGORIES) {
    const id = `notify-${category.id}`;
    const row = el("div", "notification-category");
    const input = el("input");
    input.setAttribute("type", "checkbox");
    input.setAttribute("id", id);
    input.setAttribute("aria-describedby", `${id}-desc`);
    input.checked = category.locked ? true : Boolean(prefs[category.prefKey]);
    if (category.locked) {
      input.disabled = true;
    }
    const label = el("label", "", category.label);
    label.setAttribute("for", id);
    const description = el("p", "notification-category-desc", category.description);
    description.setAttribute("id", `${id}-desc`);

    if (!category.locked) {
      input.addEventListener("change", whileLive(isLive, async () => {
        const wanted = Boolean(input.checked);
        try {
          await preferences.set({ [category.prefKey]: wanted });
          status.textContent = `${category.label} notifications ${wanted ? "on" : "off"}. Saved.`;
        } catch (err) {
          console.error("[OceanMail] failed to save notification setting:", err);
          // Show what is stored, not the opposite of this click: with two
          // quick clicks whose saves both fail, `!wanted` would be wrong.
          input.checked = await storedValue(preferences, category, !wanted);
          status.textContent = `Could not save ${category.label}. The setting is unchanged.`;
        }
      }));
    }

    row.appendChild(input);
    row.appendChild(label);
    row.appendChild(description);
    fieldset.appendChild(row);
  }

  container.appendChild(fieldset);
  container.appendChild(status);
  container.appendChild(el("p", "gap-note",
    "Saved on this computer only. How emergency weather notices reach you is still being decided."));
}

// The stored value of one category, or `fallback` if it cannot be read.
async function storedValue(preferences, category, fallback) {
  try {
    const prefs = await preferences.load();
    return Boolean(prefs[category.prefKey]);
  } catch {
    return fallback;
  }
}

function el(tag, className = "", text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
