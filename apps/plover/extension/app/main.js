// The inbox screen: draws the three panes and maps keys to actions.

import { LINKEDIN_ORIGIN } from "../lib/config.js";
import { createDemoLinkedIn } from "../lib/demo-linkedin.js";
import { createInbox, fillSnippet } from "../lib/inbox.js";
import { VOICE_MAX_MS, createLinkedIn } from "../lib/linkedin.js";
import { openIndexedDbStore } from "../lib/store.js";
import { createExtensionTransport } from "../lib/transport.js";
import { canEncodeM4a, encodeM4a, startRecording } from "../lib/voice.js";
import {
  $,
  clock,
  dayLabel,
  fill,
  h,
  hueOf,
  initials,
  isMac,
  modKey,
  modLabel,
  safeHttps,
  shortTime,
  whenLabel,
} from "./dom.js";
import {
  closeOverlay,
  openDialog,
  openPicker,
  overlayOpen,
  toast,
} from "./overlays.js";
import { openSettings } from "./settings.js";

const params = new URLSearchParams(location.search);
const inExtension =
  typeof chrome !== "undefined" && Boolean(chrome.runtime?.id);
const MODE_KEY = "plover.mode";
const HOUR = 3_600_000;

let inbox = null;
const ui = {
  mode: null,
  tab: "focused",
  query: "",
  selectedId: null,
  index: 0,
  messages: [],
  threadFor: null,
  refreshedFor: null,
  voice: null,
};
const drafts = new Map();
let dwellTimer = null;
let renderQueued = false;
let crmTimer = null;
const drawn = { messages: "", side: "", selected: null };

// --- Start-up --------------------------------------------------------------

function showWelcome() {
  $("app").hidden = true;
  $("welcome").hidden = false;
  $("start-live").disabled = !inExtension;
  if (!inExtension)
    $("live-note").textContent =
      "Connecting to LinkedIn only works when Plover is installed as a browser extension. See the README.";
  $("start-demo").onclick = () => chooseMode("demo");
  $("start-live").onclick = () => chooseMode("live");
  $("start-demo").focus();
}

function chooseMode(mode) {
  localStorage.setItem(MODE_KEY, mode);
  location.replace(location.pathname);
}

async function boot() {
  const mode = params.has("demo") ? "demo" : localStorage.getItem(MODE_KEY);
  if (mode !== "demo" && !(mode === "live" && inExtension))
    return showWelcome();
  ui.mode = mode;
  let transport;
  let store;
  if (mode === "demo") {
    const demo = createDemoLinkedIn({
      origin: LINKEDIN_ORIGIN,
      autoReplyMs: params.get("autoreply") === "0" ? 0 : 5000,
    });
    transport = demo.transport;
    store = await openIndexedDbStore("plover-demo");
    await store.clear(); // Practice data starts fresh on every load.
  } else {
    transport = createExtensionTransport({ origin: LINKEDIN_ORIGIN });
    store = await openIndexedDbStore("plover");
  }
  inbox = createInbox({
    linkedin: createLinkedIn({ transport, origin: LINKEDIN_ORIGIN }),
    store,
  });
  await inbox.init();
  inbox.subscribe(scheduleRender);
  $("welcome").hidden = true;
  $("app").hidden = false;
  $("mode-badge").textContent = mode === "demo" ? "Practice data" : "";
  $("mode-badge").hidden = mode !== "demo";
  wire();
  render();
  $("list").focus();
  syncNow();
  setInterval(
    () => document.visibilityState === "visible" && syncNow({ quiet: true }),
    mode === "demo" ? 3000 : 90_000,
  );
  setInterval(flushCrm, 60_000);
  document.addEventListener(
    "visibilitychange",
    () => document.visibilityState === "visible" && syncNow({ quiet: true }),
  );
}

// --- Helpers ---------------------------------------------------------------

const selected = () =>
  ui.selectedId ? (inbox.state.conversations.get(ui.selectedId) ?? null) : null;
const rows = () => inbox.list(ui.tab, ui.query);

function friendly(err) {
  if (err.code === "signed_out")
    return "LinkedIn says you are signed out. Sign in at linkedin.com in this browser, then press Shift+R.";
  if (err.code === "rate_limited" || err.code === "blocked")
    return "LinkedIn asked for a pause. Checking for new messages is on hold for 15 minutes.";
  return err.message || "Something went wrong";
}
function report(err) {
  console.error(err);
  toast(friendly(err), { error: true });
}
async function attempt(work, done) {
  try {
    await work();
    if (done)
      toast(
        done.message,
        done.undo ? { action: { label: "Undo (Z)", run: undo } } : {},
      );
    return true;
  } catch (err) {
    report(err);
    return false;
  }
}

async function syncNow({ quiet = false } = {}) {
  try {
    const result = await inbox.sync();
    for (const id of result.fired ?? [])
      toast(
        `Reminder: ${inbox.titleOf(inbox.state.conversations.get(id))} is back in your inbox`,
      );
  } catch (err) {
    if (!quiet) report(err);
  }
}

async function flushCrm() {
  for (const outcome of await inbox.flushCrm()) {
    if (outcome.error)
      toast(`CRM logging failed: ${outcome.error}`, { error: true });
  }
}
function scheduleCrmFlush() {
  clearTimeout(crmTimer);
  crmTimer = setTimeout(flushCrm, 10_000);
}

// --- Selection and thread loading -----------------------------------------

function select(id) {
  if (ui.selectedId === id) return;
  if (ui.selectedId) drafts.set(ui.selectedId, $("reply").value);
  if (ui.voice) discardVoice();
  ui.selectedId = id;
  ui.messages = [];
  ui.threadFor = null;
  ui.refreshedFor = null;
  $("reply").value = (id && drafts.get(id)) || "";
  clearTimeout(dwellTimer);
  if (id) {
    inbox.messages(id).then((cached) => {
      if (ui.selectedId === id && ui.threadFor !== id)
        ((ui.messages = cached), scheduleRender());
    });
    // Wait for a short dwell before fetching, so skimming with J/K does not mark everything read.
    dwellTimer = setTimeout(() => openThread(id), 350);
  }
  scheduleRender();
}

async function openThread(id) {
  try {
    const messages = await inbox.open(id);
    if (ui.selectedId !== id) return;
    ui.messages = messages;
    ui.threadFor = id;
    scheduleRender();
    scheduleCrmFlush();
  } catch (err) {
    report(err);
  }
}

function move(delta) {
  const list = rows();
  if (list.length === 0) return;
  const at = Math.max(
    0,
    list.findIndex((c) => c.id === ui.selectedId),
  );
  select(list[Math.min(list.length - 1, Math.max(0, at + delta))].id);
}

function setTab(id) {
  ui.tab = id;
  ui.index = 0;
  ui.selectedId && drafts.set(ui.selectedId, $("reply").value);
  ui.selectedId = null;
  scheduleRender();
}
function cycleTab(delta) {
  const tabs = inbox.tabs();
  const at = tabs.findIndex((t) => t.id === ui.tab);
  setTab(tabs[(at + delta + tabs.length) % tabs.length].id);
}

// --- Drawing ---------------------------------------------------------------

function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => ((renderQueued = false), render()));
}

function avatar(person, name) {
  const label = person?.fullName ?? name;
  const picture = safeHttps(person?.picture);
  return picture
    ? h("img", {
        class: "avatar",
        src: picture,
        alt: "",
        referrerPolicy: "no-referrer",
      })
    : h(
        "span",
        {
          class: "avatar",
          style: { background: `hsl(${hueOf(person?.key ?? label)} 45% 42%)` },
          "aria-hidden": "true",
        },
        initials(label),
      );
}

function renderTabs() {
  fill(
    $("tabs"),
    ...inbox.tabs().map((t, i) =>
      h(
        "button",
        {
          class: `tab${t.id === ui.tab && !ui.query ? " active" : ""}`,
          role: "tab",
          "aria-selected": String(t.id === ui.tab),
          dataset: { tab: t.id },
          title: i < 9 ? `Press ${i + 1}` : "",
          onclick: () => setTab(t.id),
        },
        t.color
          ? h("span", { class: "dot", style: { background: t.color } })
          : null,
        t.name,
        t.unread > 0 ? h("span", { class: "count" }, t.unread) : null,
      ),
    ),
  );
}

function renderList() {
  const list = rows();
  if (!list.some((c) => c.id === ui.selectedId))
    select(list[Math.min(ui.index, list.length - 1)]?.id ?? null);
  ui.index = Math.max(
    0,
    list.findIndex((c) => c.id === ui.selectedId),
  );
  const labelsById = new Map(inbox.state.labels.map((l) => [l.id, l]));
  fill(
    $("list"),
    ...list.map((c) => {
      const person = inbox.personOf(c);
      const local = inbox.localOf(c.id);
      const unread = c.unreadCount > 0;
      return h(
        "div",
        {
          class: `row${c.id === ui.selectedId ? " selected" : ""}${unread ? " unread" : ""}`,
          role: "option",
          "aria-selected": String(c.id === ui.selectedId),
          dataset: { id: c.id },
          onclick: () => select(c.id),
        },
        avatar(person, inbox.titleOf(c)),
        h(
          "div",
          { class: "row-main" },
          h(
            "div",
            { class: "row-top" },
            h("span", { class: "row-name" }, inbox.titleOf(c)),
            c.starred
              ? h("span", { class: "star", title: "Starred" }, "★")
              : null,
            h("span", { class: "row-time" }, shortTime(c.lastActivityAt)),
          ),
          h(
            "div",
            { class: "row-preview" },
            c.lastFromSelf ? h("span", { class: "you" }, "You: ") : null,
            c.preview || " ",
          ),
          h(
            "div",
            { class: "row-tags" },
            local.reminder?.fired
              ? h("span", { class: "chip due" }, "Reminder due")
              : null,
            local.reminder && !local.reminder.fired
              ? h(
                  "span",
                  { class: "chip" },
                  `Returns ${shortTime(local.reminder.dueAt)}`,
                )
              : null,
            ...local.labels
              .map((id) => labelsById.get(id))
              .filter(Boolean)
              .map((l) =>
                h(
                  "span",
                  {
                    class: "chip",
                    style: { borderColor: l.color, color: l.color },
                  },
                  l.name,
                ),
              ),
            c.inmail ? h("span", { class: "chip" }, "InMail") : null,
          ),
        ),
        unread ? h("span", { class: "unread-dot", title: "Unread" }) : null,
      );
    }),
    list.length === 0
      ? h(
          "div",
          { class: "empty" },
          ui.query
            ? "No conversation matches that search."
            : inbox.state.sync.lastSyncAt
              ? "Nothing here. All caught up."
              : "Fetching your conversations…",
        )
      : null,
  );
  if (drawn.selected !== ui.selectedId) {
    drawn.selected = ui.selectedId;
    $("list").querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  }
}

function messageBody(m) {
  if (m.kind === "audio") {
    return h(
      "div",
      { class: "voice-msg" },
      h("audio", { controls: true, preload: "none", src: m.audio.url }),
      h(
        "span",
        { class: "voice-len" },
        `Voice message · ${clock(m.audio.durationMs)}`,
      ),
    );
  }
  if (m.kind === "recalled") return h("em", {}, "This message was deleted");
  const file = m.file && safeHttps(m.file.url);
  return [
    m.kind === "image" && file
      ? h("img", {
          class: "attachment-img",
          src: file,
          alt: "Image attachment",
          loading: "lazy",
        })
      : null,
    m.kind === "file" && file
      ? h(
          "a",
          { href: file, target: "_blank", rel: "noopener noreferrer" },
          `Attachment: ${m.file.name}`,
        )
      : null,
    m.text ? h("span", {}, m.text) : null,
  ];
}

function renderThread() {
  const c = selected();
  $("thread").classList.toggle("none", !c);
  if (!c) {
    drawn.messages = "";
    fill($("thread-head"));
    fill($("messages"), h("div", { class: "empty" }, "Select a conversation"));
    return;
  }
  const person = inbox.personOf(c);
  const profile = safeHttps(person?.profileUrl);
  fill(
    $("thread-head"),
    h(
      "div",
      { class: "thread-title" },
      profile && !c.group
        ? h(
            "a",
            { href: profile, target: "_blank", rel: "noopener noreferrer" },
            inbox.titleOf(c),
          )
        : inbox.titleOf(c),
    ),
    h(
      "div",
      { class: "thread-sub" },
      c.group ? `${c.participants.length} people` : (person?.headline ?? ""),
    ),
  );

  // A new message arrived for the open conversation: fetch it once.
  if (
    ui.threadFor === c.id &&
    c.lastMessageId &&
    ui.messages.at(-1)?.id !== c.lastMessageId &&
    ui.refreshedFor !== c.lastMessageId &&
    document.visibilityState === "visible"
  ) {
    ui.refreshedFor = c.lastMessageId;
    openThread(c.id);
  }

  const complete = inbox.historyComplete(c.id);
  const signature = `${c.id}|${ui.threadFor === c.id}|${complete}|${ui.messages.map((m) => m.id + (m.edited ? "e" : "")).join(",")}`;
  if (signature !== drawn.messages) {
    const box = $("messages");
    const stick =
      drawn.messages.split("|")[0] !== c.id ||
      box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    drawn.messages = signature;
    const out = [];
    if (ui.threadFor === c.id && !complete && ui.messages.length > 0) {
      out.push(
        h(
          "button",
          {
            class: "ghost older",
            onclick: () =>
              attempt(
                async () => (
                  await inbox.loadOlder(c.id),
                  (ui.messages = await inbox.messages(c.id)),
                  scheduleRender()
                ),
              ),
          },
          "Load earlier messages",
        ),
      );
    }
    let lastDay = "";
    for (const m of ui.messages) {
      const day = dayLabel(m.ts);
      if (day !== lastDay)
        out.push(h("div", { class: "day" }, (lastDay = day)));
      if (m.kind === "system") out.push(h("div", { class: "system" }, m.text));
      else {
        const who = m.self
          ? "You"
          : (inbox.state.people.get(m.author)?.firstName ?? "They");
        out.push(
          h(
            "div",
            { class: `msg${m.self ? " mine" : ""}` },
            h("div", { class: "bubble" }, messageBody(m)),
            h(
              "div",
              { class: "meta" },
              `${who} · ${shortTime(m.ts)}${m.edited ? " · edited" : ""}`,
            ),
          ),
        );
      }
    }
    fill(box, ...out);
    if (stick) box.scrollTop = box.scrollHeight;
  }
  const reply = $("reply");
  reply.disabled = c.readOnly;
  reply.placeholder = c.readOnly
    ? "LinkedIn does not allow replies in this conversation"
    : "Press Enter to reply";
  $("send").disabled = c.readOnly;
  $("voice").disabled = c.readOnly;
  $("composer-hint").textContent =
    `${modLabel}+Enter send · ${modLabel}+Shift+Enter send and archive · ; snippets`;
}

function renderSide() {
  const c = selected();
  if (!c) return void ((drawn.side = ""), fill($("side")));
  const person = inbox.personOf(c);
  const local = inbox.localOf(c.id);
  const signature = JSON.stringify([
    c.id,
    c.lastFromSelf,
    c.starred,
    c.archived,
    local.labels,
    local.reminder,
    local.crm,
    inbox.state.labels,
    inbox.state.settings.crm.destination,
    person?.headline,
  ]);
  if (signature === drawn.side) return;
  drawn.side = signature;
  const typing =
    document.activeElement?.id === "note"
      ? {
          value: $("note").value,
          start: $("note").selectionStart,
          end: $("note").selectionEnd,
        }
      : null;
  const status =
    c.lastFromSelf === null
      ? ""
      : c.lastFromSelf
        ? "Waiting for their reply"
        : "Waiting for your reply";
  const crm = local.crm;
  const destination = inbox.state.settings.crm.destination;
  let noteTimer = null;
  const note = h("textarea", {
    id: "note",
    rows: 4,
    placeholder: "Private note (N)",
    "aria-label": "Private note",
    value: typing?.value ?? local.note,
    oninput: (e) => {
      clearTimeout(noteTimer);
      const value = e.target.value;
      noteTimer = setTimeout(
        () => inbox.setNote(c.id, value).then(scheduleCrmFlush, report),
        400,
      );
    },
  });
  fill(
    $("side"),
    h(
      "div",
      { class: "card person" },
      avatar(person, inbox.titleOf(c)),
      h(
        "div",
        {},
        h("div", { class: "person-name" }, inbox.titleOf(c)),
        h(
          "div",
          { class: "person-headline" },
          c.group ? "Group conversation" : (person?.headline ?? ""),
        ),
      ),
    ),
    status
      ? h(
          "div",
          { class: `status ${c.lastFromSelf ? "theirs" : "yours"}` },
          status,
        )
      : null,
    h(
      "div",
      { class: "card" },
      h("div", { class: "card-title" }, "Labels ", h("kbd", {}, "L")),
      h(
        "div",
        { class: "chips" },
        ...inbox.state.labels.map((l) =>
          h(
            "button",
            {
              class: `chip toggle${local.labels.includes(l.id) ? " on" : ""}`,
              style: { "--c": l.color },
              "aria-pressed": String(local.labels.includes(l.id)),
              onclick: () => attempt(() => inbox.toggleLabel(c.id, l.id)),
            },
            l.name,
          ),
        ),
      ),
    ),
    h(
      "div",
      { class: "card" },
      h("div", { class: "card-title" }, "Reminder ", h("kbd", {}, "H")),
      local.reminder
        ? h(
            "div",
            { class: "reminder-line" },
            `${local.reminder.fired ? "Was due" : "Returns"} ${whenLabel(local.reminder.dueAt)}${local.reminder.ifNoReply ? ", unless they reply" : ""} `,
            h(
              "button",
              {
                class: "link",
                onclick: () => attempt(() => inbox.clearReminder(c.id)),
              },
              "Clear",
            ),
          )
        : h("div", { class: "muted" }, "None"),
    ),
    h(
      "div",
      { class: "card" },
      h("div", { class: "card-title" }, "Note ", h("kbd", {}, "N")),
      note,
    ),
    h(
      "div",
      { class: "card" },
      h("div", { class: "card-title" }, "CRM ", h("kbd", {}, modKey("S"))),
      destination === "none"
        ? h(
            "div",
            { class: "muted" },
            "Not set up. Choose HubSpot or a webhook in Settings.",
          )
        : !inbox.crmEligible(c.id)
          ? h(
              "div",
              { class: "muted" },
              "Group and page conversations are not logged.",
            )
          : h(
              "div",
              {},
              h(
                "div",
                {
                  id: "crm-status",
                  class: crm?.status === "error" ? "crm-error" : "muted",
                },
                crm?.status === "ok"
                  ? `Logged ${whenLabel(crm.syncedAt)}. ${crm.detail}`
                  : crm?.status === "error"
                    ? crm.detail
                    : "Not logged yet",
              ),
              h(
                "button",
                { class: "secondary small", onclick: logToCrm },
                "Log now",
              ),
            ),
    ),
  );
  if (typing) {
    note.focus();
    note.setSelectionRange(typing.start, typing.end);
  }
}

function renderStatus() {
  const s = inbox.state.sync;
  const el = $("sync-status");
  el.className = `sync${s.status === "error" ? " error" : ""}`;
  if (s.status === "syncing" && !s.lastSyncAt) el.textContent = "Fetching…";
  else if (s.status === "error")
    el.textContent =
      s.error.code === "signed_out"
        ? "Signed out of LinkedIn"
        : s.pausedUntil
          ? `Paused until ${shortTime(s.pausedUntil)}`
          : "Could not sync";
  else
    el.textContent = s.lastSyncAt
      ? `Up to date ${shortTime(s.lastSyncAt)}`
      : "";
  el.title = s.error?.message ?? "";
}

function renderHints() {
  const keys = ui.voice
    ? ui.voice.phase === "recording"
      ? [
          ["Enter", "stop"],
          ["Esc", "cancel"],
        ]
      : [
          ["Enter", "send"],
          ["Esc", "discard"],
        ]
    : [
        ["J / K", "move"],
        ["Enter", "reply"],
        ["E", "archive"],
        ["H", "remind"],
        ["L", "label"],
        ["V", "voice note"],
        [modKey("S"), "log to CRM"],
        [modKey("K"), "all commands"],
        ["?", "shortcuts"],
      ];
  fill(
    $("hints"),
    ...keys.map(([k, label]) =>
      h("span", { class: "hint-item" }, h("kbd", {}, k), ` ${label}`),
    ),
  );
}

function render() {
  renderTabs();
  renderList();
  renderThread();
  renderSide();
  renderStatus();
  renderHints();
}

// --- Actions ---------------------------------------------------------------

async function undo() {
  try {
    const label = await inbox.undo();
    toast(label ? `Undone: ${label}` : "Nothing to undo");
  } catch (err) {
    report(err);
  }
}

function archiveSelected(on, direction = 1) {
  const c = selected();
  if (!c || c.archived === on) return;
  if (direction < 0) ui.index = Math.max(0, ui.index - 1);
  return attempt(() => inbox.archive(c.id, on), {
    message: on ? "Archived" : "Moved back to the inbox",
    undo: true,
  });
}

function focusReply() {
  if (selected() && !$("reply").disabled) $("reply").focus();
}

async function sendReply({ thenArchive = false } = {}) {
  const c = selected();
  const text = $("reply").value.trim();
  if (!c || !text) return;
  $("send").disabled = true;
  const ok = await attempt(
    async () => {
      await inbox.send(c.id, { text });
      $("reply").value = "";
      drafts.delete(c.id);
      if (ui.selectedId === c.id) ui.messages = await inbox.messages(c.id);
      if (thenArchive) await inbox.archive(c.id, true);
    },
    { message: thenArchive ? "Sent and archived" : "Sent", undo: thenArchive },
  );
  $("send").disabled = false;
  if (ok) {
    scheduleCrmFlush();
    scheduleRender();
    if (thenArchive) $("list").focus();
  }
}

function insertIntoReply(text) {
  const reply = $("reply");
  reply.focus();
  reply.setRangeText(text, reply.selectionStart, reply.selectionEnd, "end");
}

function openSnippets() {
  const c = selected();
  if (!c) return;
  openPicker({
    title: "Insert a snippet",
    placeholder: "Search snippets",
    items: inbox.state.snippets.map((s) => ({
      label: s.name,
      hint: s.text.slice(0, 48),
      run: () =>
        insertIntoReply(
          fillSnippet(s.text, {
            person: inbox.personOf(c),
            me: inbox.state.me,
          }),
        ),
    })),
    footer: "Edit snippets in Settings. {first_name} is filled in for you.",
  });
}

function openLabels() {
  const c = selected();
  if (!c) return;
  openPicker({
    title: `Label ${inbox.titleOf(c)}`,
    placeholder: "Find or create a label",
    keepOpen: true,
    items: () =>
      inbox.state.labels.map((l) => ({
        label: l.name,
        mark: inbox.localOf(c.id).labels.includes(l.id) ? "✓" : "",
        run: () => attempt(() => inbox.toggleLabel(c.id, l.id)),
      })),
    extra: (q) =>
      q &&
      !inbox.state.labels.some((l) => l.name.toLowerCase() === q.toLowerCase())
        ? [
            {
              label: `Create label “${q}”`,
              mark: "+",
              run: () =>
                attempt(async () =>
                  inbox.toggleLabel(c.id, (await inbox.createLabel(q)).id),
                ),
            },
          ]
        : [],
    footer: "Enter toggles · Esc when done",
  });
}

function reminderChoices(nowTs) {
  const at9 = (days) => {
    const d = new Date(nowTs);
    d.setDate(d.getDate() + days);
    d.setHours(9, 0, 0, 0);
    return d.getTime();
  };
  return [
    ["In 3 hours", nowTs + 3 * HOUR],
    ["Tomorrow morning", at9(1)],
    ["In 3 days", at9(3)],
    ["In a week", at9(7)],
    ["In 2 weeks", at9(14)],
    ["In a month", at9(30)],
  ];
}

/** "45m", "3h", "5d", "2w" -> a timestamp; anything else -> null. */
function parseDelay(text, nowTs) {
  const m = /^(\d{1,3})\s*(m|min|h|hr|d|day|days|w|wk|weeks?)$/i.exec(
    text.trim(),
  );
  if (!m) return null;
  const unit = m[2][0].toLowerCase();
  return (
    nowTs +
    Number(m[1]) * { m: 60_000, h: HOUR, d: 24 * HOUR, w: 7 * 24 * HOUR }[unit]
  );
}

function openReminder() {
  const c = selected();
  if (!c) return;
  const nowTs = Date.now();
  const item = (label, dueAt) => ({
    label,
    hint: whenLabel(dueAt),
    run: (event) =>
      attempt(
        () => inbox.setReminder(c.id, { dueAt, ifNoReply: !event?.shiftKey }),
        {
          message: `Hidden until ${whenLabel(dueAt)}${event?.shiftKey ? "" : ", unless they reply"}`,
          undo: true,
        },
      ),
  });
  openPicker({
    title: `Remind me about ${inbox.titleOf(c)}`,
    placeholder: "Pick one, or type 3h, 5d, 2w",
    items: reminderChoices(nowTs).map(([label, dueAt]) => item(label, dueAt)),
    extra: (q) => {
      const dueAt = parseDelay(q, nowTs);
      return dueAt ? [item(`In ${q}`, dueAt)] : [];
    },
    footer:
      "Enter: only if they have not replied · Shift+Enter: remind me regardless",
  });
}

async function logToCrm() {
  const c = selected();
  if (!c) return;
  if (ui.threadFor !== c.id) await openThread(c.id);
  try {
    const result = await inbox.crmSync(c.id, { force: true });
    toast(`CRM: ${result.detail}`);
  } catch (err) {
    toast(`CRM: ${err.message}`, { error: true });
  }
}

// --- Voice notes -----------------------------------------------------------

function drawVoice() {
  const box = $("recording");
  const v = ui.voice;
  box.hidden = !v;
  $("reply").hidden = Boolean(v);
  if (!v) return void fill(box);
  if (v.phase === "recording") {
    fill(
      box,
      h("span", { class: "rec-dot" }),
      h("span", { id: "rec-time" }, "0:00"),
      h("span", { class: "muted" }, ` / ${clock(VOICE_MAX_MS)}`),
      h("span", { class: "level" }, h("span", { id: "rec-level" })),
      h("span", { class: "muted" }, "Recording. Enter to stop, Esc to cancel."),
    );
  } else {
    fill(
      box,
      h("audio", { controls: true, src: v.url }),
      h(
        "span",
        { class: "muted" },
        v.phase === "sending"
          ? "Sending…"
          : `${clock(v.durationMs)}. Enter to send, Esc to discard.`,
      ),
    );
  }
  renderHints();
}

async function startVoice() {
  const c = selected();
  if (!c || c.readOnly || ui.voice) return;
  try {
    const session = await startRecording({
      onLevel: (level) =>
        $("rec-level") &&
        ($("rec-level").style.width =
          `${Math.min(100, Math.round(level * 140))}%`),
      onAutoStop: (result) => reviewVoice(result),
    });
    ui.voice = { phase: "recording", session, conversationId: c.id };
    ui.voice.ticker = setInterval(
      () =>
        $("rec-time") &&
        ($("rec-time").textContent = clock(
          performance.now() - session.startedAt,
        )),
      200,
    );
    drawVoice();
  } catch (err) {
    report(err);
  }
}

function reviewVoice(result) {
  if (!ui.voice || !result) return;
  clearInterval(ui.voice.ticker);
  ui.voice = {
    ...ui.voice,
    phase: "review",
    blob: result.blob,
    durationMs: result.durationMs,
    url: URL.createObjectURL(result.blob),
  };
  drawVoice();
}

async function stopVoice() {
  if (ui.voice?.phase === "recording")
    reviewVoice(await ui.voice.session.stop());
}

function discardVoice() {
  const v = ui.voice;
  if (!v) return;
  clearInterval(v.ticker);
  if (v.phase === "recording") v.session.cancel();
  if (v.url) URL.revokeObjectURL(v.url);
  ui.voice = null;
  drawVoice();
}

async function sendVoice() {
  const v = ui.voice;
  if (v?.phase !== "review") return;
  ui.voice = { ...v, phase: "sending" };
  drawVoice();
  const ok = await attempt(
    async () => {
      let payload;
      if (ui.mode === "demo" && !(await canEncodeM4a())) {
        // Practice mode on a browser without an AAC encoder: keep the recording as recorded.
        payload = {
          bytes: new Uint8Array(await v.blob.arrayBuffer()),
          durationMs: v.durationMs,
        };
      } else {
        payload = await encodeM4a(v.blob);
      }
      await inbox.send(v.conversationId, {
        voice: { ...payload, previewUrl: ui.mode === "demo" ? v.url : "" },
      });
      if (ui.selectedId === v.conversationId)
        ui.messages = await inbox.messages(v.conversationId);
    },
    { message: "Voice note sent" },
  );
  if (ok) {
    clearInterval(v.ticker);
    ui.voice = null; // Keep the blob URL alive: the practice mailbox plays it back.
    drawVoice();
    scheduleRender();
  } else if (ui.voice) {
    ui.voice = { ...v, phase: "review" };
    drawVoice();
  }
}

// --- Commands and keys -----------------------------------------------------

const commands = [
  { title: "Next conversation", keys: ["j", "arrowdown"], run: () => move(1) },
  {
    title: "Previous conversation",
    keys: ["k", "arrowup"],
    run: () => move(-1),
  },
  { title: "Reply", keys: ["enter", "r"], run: focusReply },
  { title: "Archive", keys: ["e", "y"], run: () => archiveSelected(true) },
  {
    title: "Move back to the inbox",
    keys: ["shift+e", "shift+y"],
    run: () => archiveSelected(false),
  },
  {
    title: "Archive and go to the next one",
    keys: ["]"],
    run: () => archiveSelected(true, 1),
  },
  {
    title: "Archive and go to the previous one",
    keys: ["["],
    run: () => archiveSelected(true, -1),
  },
  {
    title: "Mark read or unread",
    keys: ["u"],
    run: () =>
      selected() &&
      attempt(() => inbox.setRead(ui.selectedId, selected().unreadCount > 0)),
  },
  {
    title: "Star or unstar",
    keys: ["s"],
    run: () =>
      selected() &&
      attempt(() => inbox.star(ui.selectedId, !selected().starred)),
  },
  { title: "Label…", keys: ["l"], run: openLabels },
  { title: "Remind me…", keys: ["h"], run: openReminder },
  { title: "Write a private note", keys: ["n"], run: () => $("note")?.focus() },
  { title: "Record a voice note", keys: ["v"], run: startVoice },
  { title: "Insert a snippet…", keys: [";"], run: openSnippets },
  { title: "Log this conversation to the CRM", keys: ["mod+s"], run: logToCrm },
  { title: "Next inbox tab", keys: ["tab"], run: () => cycleTab(1) },
  { title: "Previous inbox tab", keys: ["shift+tab"], run: () => cycleTab(-1) },
  { title: "Undo", keys: ["z"], run: undo },
  { title: "Search", keys: ["/"], run: () => $("search").focus() },
  {
    title: "Open this person's LinkedIn profile",
    keys: ["o"],
    run: () => {
      const url = safeHttps(
        inbox.personOf(selected() ?? { participants: [] })?.profileUrl,
      );
      if (url) window.open(url, "_blank", "noopener");
    },
  },
  {
    title: "Check for new messages now",
    keys: ["shift+r"],
    run: () => syncNow(),
  },
  {
    title: "Settings",
    keys: [","],
    run: () => openSettings({ inbox, mode: ui.mode, inExtension, chooseMode }),
  },
  { title: "All commands", keys: ["mod+k"], run: openPalette },
  { title: "Keyboard shortcuts", keys: ["?"], run: openHelp },
];

const pretty = (key) =>
  key
    .split("+")
    .map(
      (p) =>
        ({
          mod: modLabel,
          shift: "Shift",
          arrowdown: "↓",
          arrowup: "↑",
          enter: "Enter",
          tab: "Tab",
        })[p] ?? p.toUpperCase(),
    )
    .join(isMac ? "" : "+")
    .replace("Shift", isMac ? "⇧" : "Shift");

function openPalette() {
  openPicker({
    title: "Commands",
    placeholder: "What do you want to do?",
    items: commands
      .filter((c) => c.run !== openPalette)
      .map((c) => ({ label: c.title, hint: pretty(c.keys[0]), run: c.run })),
  });
}

function openHelp() {
  openDialog({
    title: "Keyboard shortcuts",
    body: h(
      "div",
      { class: "help" },
      ...commands.map((c) =>
        h(
          "div",
          { class: "help-row" },
          h("span", {}, c.title),
          h("span", {}, ...c.keys.map((k) => h("kbd", {}, pretty(k)))),
        ),
      ),
      h(
        "div",
        { class: "help-row" },
        h("span", {}, "Jump to a tab"),
        h("span", {}, h("kbd", {}, "1"), "…", h("kbd", {}, "9")),
      ),
    ),
  });
}

function keyOf(e) {
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (e.altKey || (isMac ? e.ctrlKey : e.metaKey)) return null;
  const key = e.key.toLowerCase();
  const shift = e.shiftKey && (key.length > 1 || /[a-z]/.test(key));
  return `${mod ? "mod+" : ""}${shift ? "shift+" : ""}${key}`;
}

const isTyping = (el) =>
  el instanceof HTMLTextAreaElement ||
  el instanceof HTMLSelectElement ||
  (el instanceof HTMLInputElement &&
    !["checkbox", "radio", "button"].includes(el.type));

function onKey(e) {
  if (overlayOpen()) {
    if (e.key === "Escape") (e.preventDefault(), closeOverlay());
    return;
  }
  if ($("app").hidden) return;
  const key = keyOf(e);
  if (!key) return;
  if (ui.voice) {
    const stopKeys = ["enter", "v", " ", "mod+enter"];
    if (key === "escape") discardVoice();
    else if (ui.voice.phase === "recording" && stopKeys.includes(key))
      stopVoice();
    else if (
      ui.voice.phase === "review" &&
      (key === "enter" || key === "mod+enter")
    )
      sendVoice();
    else return;
    return e.preventDefault();
  }
  if (isTyping(e.target)) {
    const el = e.target;
    if (key === "escape")
      return (e.preventDefault(), el.blur(), $("list").focus());
    if (el.id === "reply") {
      if (key === "mod+enter") return (e.preventDefault(), void sendReply());
      if (key === "mod+shift+enter")
        return (e.preventDefault(), void sendReply({ thenArchive: true }));
      if (key === ";" && /(^|\s)$/.test(el.value.slice(0, el.selectionStart)))
        return (e.preventDefault(), openSnippets());
    }
    if (el.id === "search" && (key === "enter" || key === "arrowdown"))
      return (e.preventDefault(), $("list").focus());
    if (key !== "mod+k" && key !== "mod+s") return;
  }
  if (/^[1-9]$/.test(key)) {
    const tab = inbox.tabs()[Number(key) - 1];
    if (tab) (e.preventDefault(), setTab(tab.id));
    return;
  }
  const command = commands.find((c) => c.keys.includes(key));
  if (!command) return;
  e.preventDefault();
  command.run();
}

function wire() {
  document.addEventListener("keydown", onKey);
  $("search").addEventListener(
    "input",
    (e) => ((ui.query = e.target.value), (ui.index = 0), scheduleRender()),
  );
  $("send").addEventListener("click", () => sendReply());
  $("voice").addEventListener("click", startVoice);
  $("open-palette").addEventListener("click", openPalette);
  $("open-settings").addEventListener("click", () =>
    openSettings({ inbox, mode: ui.mode, inExtension, chooseMode }),
  );
  $("sync-status").addEventListener("click", () => syncNow());
  $("open-palette").textContent = `Commands ${modKey("K")}`;
}

boot().catch((err) => {
  console.error(err);
  document.body.append(
    h("pre", { class: "fatal" }, `Plover could not start: ${err.message}`),
  );
});
