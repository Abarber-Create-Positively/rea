// Things that float above the inbox: the picker (used for the command bar,
// labels, reminders and snippets), plain dialogs, and the toast.

import { $, fill, h } from "./dom.js";

let closeCurrent = null;
let returnFocusTo = null;

export const overlayOpen = () => !$("overlay").hidden;

export function closeOverlay() {
  if (!overlayOpen()) return;
  $("overlay").hidden = true;
  fill($("dialog"));
  const done = closeCurrent;
  closeCurrent = null;
  done?.();
  returnFocusTo?.focus?.();
  returnFocusTo = null;
}

function show(label, content, onClose) {
  closeOverlay();
  returnFocusTo = document.activeElement;
  closeCurrent = onClose ?? null;
  const dialog = $("dialog");
  dialog.setAttribute("aria-label", label);
  fill(dialog, content);
  $("overlay").hidden = false;
}

$("overlay").addEventListener("mousedown", (e) => {
  if (e.target === $("overlay")) closeOverlay();
});

/**
 * A filterable list driven from the keyboard.
 * items: [{label, hint?, mark?, run(event)}]
 * extra(query): optional items derived from what was typed (e.g. "Create label").
 */
export function openPicker({
  title,
  placeholder = "Type to filter",
  items,
  extra = () => [],
  footer = "",
  keepOpen = false,
}) {
  let active = 0;
  let visible = [];
  const input = h("input", {
    class: "picker-input",
    type: "text",
    placeholder,
    "aria-label": title,
    autocomplete: "off",
  });
  const list = h("div", { class: "picker-list", role: "listbox" });

  const currentItems = () => (typeof items === "function" ? items() : items);
  function render() {
    const q = input.value.trim().toLowerCase();
    // Existing matches come first, so Enter never creates something when a match is on screen.
    visible = [
      ...currentItems().filter(
        (it) =>
          !q ||
          it.label.toLowerCase().includes(q) ||
          it.hint?.toLowerCase().includes(q),
      ),
      ...extra(input.value.trim()),
    ];
    active = Math.min(active, Math.max(0, visible.length - 1));
    fill(
      list,
      ...visible.map((it, i) =>
        h(
          "div",
          {
            class: `picker-item${i === active ? " active" : ""}`,
            role: "option",
            "aria-selected": String(i === active),
            onmousedown: (e) => (e.preventDefault(), choose(i, e)),
          },
          h("span", { class: "picker-mark" }, it.mark ?? ""),
          h("span", { class: "picker-label" }, it.label),
          it.hint ? h("kbd", { class: "picker-hint" }, it.hint) : null,
        ),
      ),
      visible.length === 0
        ? h("div", { class: "picker-empty" }, "Nothing matches")
        : null,
    );
    list.querySelector(".active")?.scrollIntoView({ block: "nearest" });
  }
  async function choose(i, event) {
    const item = visible[i];
    if (!item) return;
    if (!keepOpen) closeOverlay();
    await item.run(event);
    if (keepOpen && overlayOpen()) {
      input.value = "";
      render();
    }
  }
  input.addEventListener("input", () => ((active = 0), render()));
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n"))
      active = Math.min(visible.length - 1, active + 1);
    else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p"))
      active = Math.max(0, active - 1);
    else if (e.key === "Enter")
      return (e.preventDefault(), void choose(active, e));
    else return;
    e.preventDefault();
    render();
  });
  show(
    title,
    h(
      "div",
      { class: "picker" },
      h("div", { class: "picker-title" }, title),
      input,
      list,
      footer ? h("div", { class: "picker-footer" }, footer) : null,
    ),
  );
  render();
  input.focus();
}

export function openDialog({ title, body, onClose, wide = false }) {
  const close = h("button", { class: "ghost", onclick: closeOverlay }, "Close");
  show(
    title,
    h(
      "div",
      { class: `sheet${wide ? " wide" : ""}` },
      h("div", { class: "sheet-head" }, h("h2", {}, title), close),
      body,
    ),
    onClose,
  );
  (body.querySelector?.("input, select, textarea, button") ?? close).focus();
}

let toastTimer = null;
export function toast(
  message,
  { action = null, error = false, ms = 5000 } = {},
) {
  const el = $("toast");
  el.className = error ? "error" : "";
  fill(
    el,
    h("span", {}, message),
    action
      ? h(
          "button",
          { class: "link", onclick: () => ((el.hidden = true), action.run()) },
          action.label,
        )
      : null,
  );
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), error ? 9000 : ms);
}
