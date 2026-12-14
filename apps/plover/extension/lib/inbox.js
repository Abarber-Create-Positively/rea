// The inbox itself: what is in which tab, and what each action does.
//
// No screen code here. The page (app/main.js), the background worker and the
// Tern adapter all drive this one object, so they agree on every rule.

import { LinkedInError, previewOf } from "./linkedin.js";
import { CrmError, buildRecord, deliver as defaultDeliver } from "./crm.js";

export const DEFAULT_SETTINGS = {
  markReadOnOpen: true,
  initialPages: 3,
  crm: {
    mode: "manual",
    destination: "none",
    webhookUrl: "",
    hubspotToken: "",
    hubspotCreateMissing: false,
  },
  bridge: { enabled: false, origins: [] },
};

export const DEFAULT_LABELS = [
  { id: "lead", name: "Leads", color: "#1f7a5a" },
  { id: "client", name: "Clients", color: "#3558c8" },
  { id: "follow-up", name: "Follow up", color: "#b26a00" },
];

export const DEFAULT_SNIPPETS = [
  {
    id: "call",
    name: "Suggest a call",
    text: "Thanks {first_name}! Would a short call next week work? Happy to fit around your calendar.",
  },
  {
    id: "later",
    name: "Circle back",
    text: "Appreciate the note, {first_name}. Let me come back to you on this by the end of the week.",
  },
  {
    id: "thanks",
    name: "Thank you",
    text: "Thank you, {first_name}. Really appreciate it.",
  },
];

const PAUSE_AFTER_PUSHBACK_MS = 15 * 60_000;
const PAGE_GAP_MS = 400;
const PAGE_SIZE = 20; // LinkedIn returns message history in batches of 20.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createInbox({
  linkedin,
  store,
  now = () => Date.now(),
  deliver = defaultDeliver,
  pageGapMs = PAGE_GAP_MS,
}) {
  const state = {
    me: null,
    conversations: new Map(),
    people: new Map(),
    local: new Map(),
    labels: structuredClone(DEFAULT_LABELS),
    snippets: structuredClone(DEFAULT_SNIPPETS),
    settings: structuredClone(DEFAULT_SETTINGS),
    sync: { status: "idle", error: null, lastSyncAt: 0, pausedUntil: 0 },
  };
  const historyComplete = new Map();
  // The unbroken run of history fetched this session, per conversation, as
  // {start, end} timestamps. Cached messages older than `start` may sit behind a gap.
  const windows = new Map();
  const crmDirty = new Set();
  const undoStack = [];
  const listeners = new Set();
  let syncCount = 0;

  const emit = () => listeners.forEach((fn) => fn());
  const kvGet = async (k, fallback) =>
    (await store.get("kv", k))?.v ?? fallback;
  const kvSet = (k, v) => store.put("kv", { k, v });

  const localOf = (id) =>
    state.local.get(id) ?? {
      id,
      labels: [],
      note: "",
      reminder: null,
      crm: null,
    };
  async function saveLocal(id, patch) {
    const next = { ...localOf(id), ...patch };
    state.local.set(id, next);
    await store.put("local", next);
    emit();
    return next;
  }
  async function saveConversation(id, patch) {
    const current = state.conversations.get(id);
    if (!current) return null;
    const next = { ...current, ...patch };
    state.conversations.set(id, next);
    await store.put("conversations", next);
    emit();
    return next;
  }
  const need = (id) => {
    const c = state.conversations.get(id);
    if (!c)
      throw new LinkedInError("That conversation is not in the inbox", {
        code: "not_found",
      });
    return c;
  };
  const pushUndo = (label, run) => {
    undoStack.push({ label, run });
    if (undoStack.length > 20) undoStack.shift();
  };

  async function ingest({
    conversations = [],
    participants = [],
    messages = [],
  }) {
    for (const c of conversations) state.conversations.set(c.id, c);
    for (const p of participants) state.people.set(p.key, p);
    await store.put("conversations", conversations);
    await store.put("people", participants);
    await store.put("messages", messages);
  }

  async function sortedMessages(id) {
    const from = windows.get(id)?.start ?? 0;
    return (await store.messagesFor(id))
      .filter((m) => m.ts >= from)
      .sort((a, b) => a.ts - b.ts);
  }
  async function storeRecent(id, recent) {
    await store.put("messages", recent);
    if (recent.length === 0) return;
    const win = windows.get(id);
    const oldest = recent[0].ts;
    const newest = recent.at(-1).ts;
    if (win && oldest <= win.end) {
      windows.set(id, {
        start: Math.min(win.start, oldest),
        end: Math.max(win.end, newest),
      });
    } else {
      windows.set(id, { start: oldest, end: newest });
      historyComplete.set(id, recent.length < PAGE_SIZE);
    }
  }

  // --- Reminders -----------------------------------------------------------

  async function processReminders() {
    const fired = [];
    for (const local of [...state.local.values()]) {
      const r = local.reminder;
      const c = state.conversations.get(local.id);
      if (!r || r.fired || !c) continue;
      const replied = c.lastFromSelf === false && c.lastActivityAt > r.setAt;
      if (replied && r.ifNoReply) {
        await saveLocal(local.id, { reminder: null });
      } else if (now() >= r.dueAt) {
        if (c.archived) {
          await linkedin.setCategory([c.urn], "ARCHIVE", false);
          await saveConversation(c.id, { archived: false });
        }
        await saveLocal(local.id, { reminder: { ...r, fired: true } });
        fired.push(c.id);
      }
    }
    return fired;
  }

  // --- Views ---------------------------------------------------------------

  const pending = (id) => {
    const r = localOf(id).reminder;
    return Boolean(r && !r.fired);
  };
  const inTab = (c, tabId) => {
    const labels = localOf(c.id).labels;
    switch (tabId) {
      case "focused":
        return !c.archived && labels.length === 0 && !c.inmail;
      case "other":
        return !c.archived && labels.length === 0 && c.inmail;
      case "reminders":
        return pending(c.id);
      case "archived":
        return c.archived && !pending(c.id);
      default:
        return !c.archived && labels.includes(tabId);
    }
  };

  function personOf(conversation) {
    return state.people.get(conversation.participants[0]) ?? null;
  }
  function titleOf(conversation) {
    if (conversation.title) return conversation.title;
    const names = conversation.participants
      .map((k) => state.people.get(k)?.fullName)
      .filter(Boolean);
    return names.join(", ") || "LinkedIn conversation";
  }

  function list(tabId, query = "") {
    const q = query.trim().toLowerCase();
    const rows = [...state.conversations.values()].filter((c) => {
      if (!q) return inTab(c, tabId);
      const p = personOf(c);
      return [titleOf(c), p?.headline, c.preview, localOf(c.id).note].some(
        (s) => s?.toLowerCase().includes(q),
      );
    });
    const firedAt = (c) => (localOf(c.id).reminder?.fired ? 1 : 0);
    return rows.sort(
      (a, b) => firedAt(b) - firedAt(a) || b.lastActivityAt - a.lastActivityAt,
    );
  }

  function tabs() {
    const defs = [
      { id: "focused", name: "Focused" },
      ...state.labels.map((l) => ({ id: l.id, name: l.name, color: l.color })),
      { id: "other", name: "Other" },
      { id: "reminders", name: "Reminders" },
      { id: "archived", name: "Archived" },
    ];
    return defs.map((t) => {
      const rows = list(t.id);
      return {
        ...t,
        total: rows.length,
        unread: rows.filter((c) => c.unreadCount > 0).length,
      };
    });
  }

  // --- CRM -----------------------------------------------------------------

  function crmEligible(id) {
    const c = state.conversations.get(id);
    const p = c && personOf(c);
    return Boolean(c && !c.group && p?.kind === "member");
  }
  function crmAutoApplies(id) {
    const { mode, destination } = state.settings.crm;
    if (destination === "none" || !crmEligible(id)) return false;
    return (
      mode === "all" || (mode === "labeled" && localOf(id).labels.length > 0)
    );
  }

  async function crmSync(id, { force = false } = {}) {
    const conversation = need(id);
    if (!crmEligible(id))
      throw new CrmError(
        "Only one-to-one conversations with a person can be logged",
        { code: "unsupported" },
      );
    const local = localOf(id);
    const record = await buildRecord({
      me: state.me,
      conversation,
      person: personOf(conversation),
      messages: await sortedMessages(id),
      local,
      labels: state.labels,
      historyComplete: historyComplete.get(id) === true,
      now: now(),
    });
    if (
      !force &&
      local.crm?.status === "ok" &&
      local.crm.fingerprint === record.event_id
    )
      return { skipped: true };
    try {
      const result = await deliver(
        state.settings.crm,
        record,
        local.crm?.remote ?? {},
      );
      await saveLocal(id, {
        crm: {
          status: "ok",
          fingerprint: record.event_id,
          syncedAt: now(),
          detail: result.detail,
          destination: result.destination,
          remote: result.state ?? local.crm?.remote ?? {},
        },
      });
      crmDirty.delete(id);
      return { skipped: false, ...result };
    } catch (err) {
      await saveLocal(id, {
        crm: {
          ...local.crm,
          status: "error",
          detail: err.message,
          failedAt: now(),
        },
      });
      throw err;
    }
  }

  /** Logs every conversation that changed since its last sync and qualifies for auto-logging. */
  async function flushCrm() {
    const outcomes = [];
    for (const id of [...crmDirty]) {
      crmDirty.delete(id);
      if (!crmAutoApplies(id)) continue;
      try {
        outcomes.push({ id, ...(await crmSync(id)) });
      } catch (err) {
        outcomes.push({ id, error: err.message });
      }
    }
    return outcomes;
  }

  // --- Actions -------------------------------------------------------------

  async function setFlag(ids, field, category, on) {
    const targets = ids.map(need).filter((c) => c[field] !== on);
    if (targets.length === 0) return;
    for (const c of targets) await saveConversation(c.id, { [field]: on });
    try {
      await linkedin.setCategory(
        targets.map((c) => c.urn),
        category,
        on,
      );
    } catch (err) {
      for (const c of targets) await saveConversation(c.id, { [field]: !on });
      throw err;
    }
  }

  const api = {
    state,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    async init() {
      for (const c of await store.all("conversations"))
        state.conversations.set(c.id, c);
      for (const p of await store.all("people")) state.people.set(p.key, p);
      for (const l of await store.all("local")) state.local.set(l.id, l);
      state.me = await kvGet("me", null);
      state.labels = await kvGet("labels", state.labels);
      state.snippets = await kvGet("snippets", state.snippets);
      const saved = await kvGet("settings", {});
      state.settings = {
        ...DEFAULT_SETTINGS,
        ...saved,
        crm: { ...DEFAULT_SETTINGS.crm, ...saved.crm },
        bridge: { ...DEFAULT_SETTINGS.bridge, ...saved.bridge },
      };
      state.sync.lastSyncAt = await kvGet("lastSyncAt", 0);
      emit();
    },

    async connect() {
      state.me = await linkedin.me();
      await kvSet("me", state.me);
      emit();
      return state.me;
    },

    /** Pulls the newest conversations. The first run reads a few pages; later runs read one. */
    async sync() {
      if (now() < state.sync.pausedUntil) return { skipped: "paused" };
      if (state.sync.status === "syncing") return { skipped: "busy" };
      state.sync = { ...state.sync, status: "syncing", error: null };
      emit();
      try {
        if (!state.me) await api.connect();
        const first = state.sync.lastSyncAt === 0;
        for (const category of ["INBOX", "ARCHIVE"]) {
          const pages = first ? state.settings.initialPages : 1;
          let cursor = null;
          for (let i = 0; i < pages; i++) {
            if (i > 0) await sleep(pageGapMs);
            const page = await linkedin.listConversations(state.me, {
              category,
              nextCursor: cursor,
            });
            await ingest(page);
            cursor = page.nextCursor;
            if (!cursor) break;
          }
        }
        syncCount += 1;
        const fired = await processReminders();
        state.sync = {
          status: "idle",
          error: null,
          lastSyncAt: now(),
          pausedUntil: 0,
        };
        await kvSet("lastSyncAt", state.sync.lastSyncAt);
        emit();
        return { fired };
      } catch (err) {
        const pushback = err.code === "rate_limited" || err.code === "blocked";
        state.sync = {
          ...state.sync,
          status: "error",
          error: { code: err.code ?? "unknown", message: err.message },
          pausedUntil: pushback ? now() + PAUSE_AFTER_PUSHBACK_MS : 0,
        };
        emit();
        throw err;
      }
    },

    tabs,
    list,
    personOf,
    titleOf,
    localOf,
    messages: sortedMessages,
    historyComplete: (id) => historyComplete.get(id) === true,
    syncCount: () => syncCount,

    /** Loads the recent history of one conversation and marks it read. */
    async open(id) {
      const c = need(id);
      await storeRecent(id, await linkedin.listMessages(state.me, c.urn));
      if (c.unreadCount > 0 && state.settings.markReadOnOpen)
        await api.setRead(id, true, { undoable: false });
      if (crmAutoApplies(id)) crmDirty.add(id);
      emit();
      return sortedMessages(id);
    },

    /** Fetches recent history without marking anything read (used by background readers). */
    async refreshMessages(id) {
      await storeRecent(
        id,
        await linkedin.listMessages(state.me, need(id).urn),
      );
      return sortedMessages(id);
    },

    async loadOlder(id) {
      const c = need(id);
      const known = await sortedMessages(id);
      if (known.length === 0 || historyComplete.get(id)) return 0;
      const older = await linkedin.listMessages(state.me, c.urn, {
        before: known[0].ts,
      });
      const fresh = older.filter((m) => !known.some((k) => k.id === m.id));
      await store.put("messages", fresh);
      const win = windows.get(id);
      if (win && fresh.length > 0)
        windows.set(id, {
          ...win,
          start: Math.min(win.start, ...fresh.map((m) => m.ts)),
        });
      if (fresh.length < PAGE_SIZE) historyComplete.set(id, true);
      emit();
      return fresh.length;
    },

    /** Sends text, or a voice recording ({bytes, durationMs, previewUrl}). */
    async send(id, { text = "", voice = null }) {
      const c = need(id);
      if (c.readOnly)
        throw new LinkedInError(
          "LinkedIn does not allow replies in this conversation",
          { code: "forbidden" },
        );
      const asset = voice
        ? await linkedin.uploadVoice(voice.bytes, voice)
        : null;
      await linkedin.sendMessage(state.me, c.urn, { text, voice: asset });
      const recent = await linkedin.listMessages(state.me, c.urn);
      await storeRecent(id, recent);
      const last = recent.at(-1);
      await saveConversation(id, {
        unreadCount: 0,
        lastFromSelf: true,
        lastActivityAt: last?.ts ?? now(),
        lastMessageId: last?.id ?? c.lastMessageId,
        preview: last ? previewOf(last) : text,
      });
      if (localOf(id).reminder?.fired) await saveLocal(id, { reminder: null });
      if (crmAutoApplies(id)) crmDirty.add(id);
      return last ?? null;
    },

    async archive(ids, on = true, { undoable = true } = {}) {
      const list_ = [ids].flat();
      await setFlag(list_, "archived", "ARCHIVE", on);
      for (const id of list_)
        if (on && localOf(id).reminder?.fired)
          await saveLocal(id, { reminder: null });
      if (undoable)
        pushUndo(on ? "Archived" : "Moved to inbox", () =>
          api.archive(list_, !on, { undoable: false }),
        );
    },

    async star(id, on) {
      await setFlag([id], "starred", "STARRED", on);
      pushUndo(on ? "Starred" : "Unstarred", () =>
        setFlag([id], "starred", "STARRED", !on),
      );
    },

    async setRead(id, read, { undoable = true } = {}) {
      const c = need(id);
      const before = c.unreadCount;
      await saveConversation(id, {
        unreadCount: read ? 0 : Math.max(1, before),
      });
      try {
        await linkedin.markRead([c.urn], read);
      } catch (err) {
        await saveConversation(id, { unreadCount: before });
        throw err;
      }
      if (undoable)
        pushUndo(read ? "Marked read" : "Marked unread", () =>
          api.setRead(id, !read, { undoable: false }),
        );
    },

    async toggleLabel(id, labelId, { undoable = true } = {}) {
      need(id);
      if (!state.labels.some((l) => l.id === labelId))
        throw new LinkedInError("Unknown label", { code: "invalid" });
      const labels = localOf(id).labels;
      const on = !labels.includes(labelId);
      await saveLocal(id, {
        labels: on ? [...labels, labelId] : labels.filter((l) => l !== labelId),
      });
      crmDirty.add(id);
      if (undoable)
        pushUndo(on ? "Label added" : "Label removed", () =>
          api.toggleLabel(id, labelId, { undoable: false }),
        );
      return on;
    },

    async createLabel(name) {
      const clean = name.trim();
      if (!clean)
        throw new LinkedInError("A label needs a name", { code: "invalid" });
      const existing = state.labels.find(
        (l) => l.name.toLowerCase() === clean.toLowerCase(),
      );
      if (existing) return existing;
      const palette = [
        "#1f7a5a",
        "#3558c8",
        "#b26a00",
        "#8a3fb3",
        "#b23a48",
        "#2b7a8c",
      ];
      const label = {
        id: `label-${now().toString(36)}-${state.labels.length}`,
        name: clean,
        color: palette[state.labels.length % palette.length],
      };
      state.labels = [...state.labels, label];
      await kvSet("labels", state.labels);
      emit();
      return label;
    },

    async deleteLabel(labelId) {
      state.labels = state.labels.filter((l) => l.id !== labelId);
      await kvSet("labels", state.labels);
      for (const local of [...state.local.values()]) {
        if (local.labels.includes(labelId))
          await saveLocal(local.id, {
            labels: local.labels.filter((l) => l !== labelId),
          });
      }
      emit();
    },

    async setNote(id, note) {
      need(id);
      await saveLocal(id, { note });
      crmDirty.add(id);
    },

    /** Hides the conversation until `dueAt`. With ifNoReply, a reply cancels the reminder. */
    async setReminder(id, { dueAt, ifNoReply = true }) {
      const c = need(id);
      await saveLocal(id, {
        reminder: {
          dueAt,
          ifNoReply,
          setAt: now(),
          fired: false,
          archivedHere: !c.archived,
        },
      });
      if (!c.archived) await setFlag([id], "archived", "ARCHIVE", true);
      pushUndo("Reminder set", () => api.clearReminder(id));
    },

    async clearReminder(id) {
      const r = localOf(id).reminder;
      if (!r) return;
      await saveLocal(id, { reminder: null });
      if (!r.fired && r.archivedHere && state.conversations.get(id)?.archived)
        await setFlag([id], "archived", "ARCHIVE", false);
    },

    processReminders,

    async undo() {
      const entry = undoStack.pop();
      if (!entry) return null;
      await entry.run();
      return entry.label;
    },

    crmEligible,
    crmSync,
    flushCrm,
    crmPending: () => [...crmDirty],

    async saveSettings(patch) {
      state.settings = {
        ...state.settings,
        ...patch,
        crm: { ...state.settings.crm, ...patch.crm },
        bridge: { ...state.settings.bridge, ...patch.bridge },
      };
      await kvSet("settings", state.settings);
      emit();
    },

    async saveSnippets(snippets) {
      state.snippets = snippets;
      await kvSet("snippets", snippets);
      emit();
    },
  };
  return api;
}

/** Fills {first_name}, {last_name}, {full_name} and {my_first_name} in a snippet. */
export function fillSnippet(text, { person, me }) {
  const values = {
    first_name: person?.firstName ?? "",
    last_name: person?.lastName ?? "",
    full_name: person?.fullName ?? "",
    my_first_name: me?.firstName ?? "",
  };
  return text.replace(/\{(\w+)\}/g, (whole, key) =>
    key in values ? values[key] : whole,
  );
}
