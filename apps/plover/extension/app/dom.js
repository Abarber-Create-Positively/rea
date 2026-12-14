// Small helpers for building the screen. Text always goes in as text, never as
// HTML, so nothing a correspondent types can turn into markup.

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === false || value == null) continue;
    if (key === "class") el.className = value;
    else if (key === "dataset") Object.assign(el.dataset, value);
    else if (key === "style")
      for (const [k, v] of Object.entries(value))
        k.startsWith("--") ? el.style.setProperty(k, v) : (el.style[k] = v);
    else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key in el && key !== "list") el[key] = value;
    else el.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child === false || child == null) continue;
    el.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return el;
}

/** Replaces an element's children, skipping the nulls that conditional rendering leaves behind. */
export function fill(el, ...children) {
  el.replaceChildren(
    ...children.flat(Infinity).filter((c) => c != null && c !== false),
  );
}

export const $ = (id) => document.getElementById(id);

const DAY = 86_400_000;
const startOfDay = (ts) => new Date(ts).setHours(0, 0, 0, 0);

/** "14:05" today, "Mon" this week, "3 Dec" otherwise. */
export function shortTime(ts, now = Date.now()) {
  if (!ts) return "";
  const d = new Date(ts);
  const days = Math.round((startOfDay(now) - startOfDay(ts)) / DAY);
  if (days <= 0)
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (days < 7) return d.toLocaleDateString([], { weekday: "short" });
  return d.toLocaleDateString([], { day: "numeric", month: "short" });
}

export function dayLabel(ts, now = Date.now()) {
  const days = Math.round((startOfDay(now) - startOfDay(ts)) / DAY);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return new Date(ts).toLocaleDateString([], {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: days > 300 ? "numeric" : undefined,
  });
}

export function whenLabel(ts) {
  return new Date(ts).toLocaleString([], {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function clock(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function initials(name) {
  const parts = String(name ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return (
    (
      (parts[0]?.[0] ?? "") + (parts.length > 1 ? parts.at(-1)[0] : "")
    ).toUpperCase() || "?"
  );
}

/** A stable soft colour per person, so faces are tellable apart without photos. */
export function hueOf(key) {
  let n = 0;
  for (const c of String(key)) n = (n * 31 + c.charCodeAt(0)) % 360;
  return n;
}

export const safeHttps = (url) =>
  typeof url === "string" && /^https:\/\//i.test(url) ? url : null;
export const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
export const modLabel = isMac ? "⌘" : "Ctrl";
export const modKey = (key) => (isMac ? `⌘${key}` : `Ctrl+${key}`);
