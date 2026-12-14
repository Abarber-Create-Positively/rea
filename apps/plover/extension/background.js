// The extension's background worker. It does three small jobs:
//   1. opens the inbox when you click the toolbar button,
//   2. brings conversations back when a reminder falls due (and tells you),
//   3. answers the Tern mail app, if you switched that connection on.
// It never checks LinkedIn on a timer unless a reminder is actually due.

import { LINKEDIN_ORIGIN } from "./lib/config.js";
import { createInbox } from "./lib/inbox.js";
import { createLinkedIn } from "./lib/linkedin.js";
import { openIndexedDbStore } from "./lib/store.js";
import { createTernBackend } from "./lib/tern-backend.js";
import { createExtensionTransport, ensureHeaderRule } from "./lib/transport.js";

const REMINDER_ALARM = "plover-reminders";
const transport = createExtensionTransport({ origin: LINKEDIN_ORIGIN });

async function loadInbox() {
  const store = await openIndexedDbStore("plover");
  const inbox = createInbox({
    linkedin: createLinkedIn({ transport, origin: LINKEDIN_ORIGIN }),
    store,
  });
  await inbox.init(); // Reads what the inbox page last saved, so both agree.
  return { inbox, store };
}

async function openInbox() {
  const url = chrome.runtime.getURL("inbox.html");
  const [existing] = await chrome.tabs.query({ url: `${url}*` });
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true });
    await chrome.windows.update(existing.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url });
  }
}

chrome.runtime.onInstalled.addListener(() => {
  ensureHeaderRule(LINKEDIN_ORIGIN);
  chrome.alarms.create(REMINDER_ALARM, { periodInMinutes: 15 });
});
chrome.action.onClicked.addListener(openInbox);
chrome.notifications.onClicked.addListener(openInbox);

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== REMINDER_ALARM) return;
  try {
    const { inbox } = await loadInbox();
    if (!inbox.state.me) return; // Never connected to LinkedIn: nothing to do.
    const due = [...inbox.state.local.values()].some(
      (l) => l.reminder && !l.reminder.fired && l.reminder.dueAt <= Date.now(),
    );
    if (!due) return;
    const { fired = [] } = await inbox.sync();
    for (const id of fired) {
      const conversation = inbox.state.conversations.get(id);
      chrome.notifications.create(`reminder-${id}`, {
        type: "basic",
        iconUrl:
          "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI5NiIgaGVpZ2h0PSI5NiI+PHJlY3Qgd2lkdGg9Ijk2IiBoZWlnaHQ9Ijk2IiByeD0iMjAiIGZpbGw9IiMxZjVmOGIiLz48dGV4dCB4PSI0OCIgeT0iNjYiIGZvbnQtc2l6ZT0iNTYiIGZvbnQtZmFtaWx5PSJzYW5zLXNlcmlmIiBmb250LXdlaWdodD0iNzAwIiB0ZXh0LWFuY2hvcj0ibWlkZGxlIiBmaWxsPSIjZmZmIj5QPC90ZXh0Pjwvc3ZnPg==",
        title: "Reminder",
        message: `${inbox.titleOf(conversation)} is back in your inbox`,
      });
    }
  } catch (err) {
    console.warn("[plover] reminder check failed", err);
  }
});

// --- Tern connection ---------------------------------------------------------
// Off by default. When on, only pages at the exact addresses listed in Settings
// may call it, and only with these four requests; it is not a general-purpose
// door to LinkedIn.

async function answerTern(message, sender) {
  const { inbox, store } = await loadInbox();
  const { enabled, origins } = inbox.state.settings.bridge;
  if (!enabled || !sender.origin || !origins.includes(sender.origin)) {
    throw Object.assign(
      new Error(
        "The Tern connection is switched off for this address. Turn it on in Plover Settings.",
      ),
      { code: "forbidden" },
    );
  }
  const backend = createTernBackend({ inbox, store });
  switch (message?.method) {
    case "account":
      return backend.account();
    case "sync":
      return backend.sync(message.cursor ?? null);
    case "message":
      return backend.message(String(message.id));
    case "applyOps":
      return backend.applyOps(Array.isArray(message.ops) ? message.ops : []);
    default:
      throw Object.assign(new Error("Unknown request"), { code: "invalid" });
  }
}

chrome.runtime.onMessageExternal.addListener((message, sender, respond) => {
  answerTern(message, sender).then(
    (value) => respond({ ok: true, value }),
    (err) =>
      respond({
        ok: false,
        error: { code: err.code ?? "failed", message: err.message },
      }),
  );
  return true; // The answer arrives later.
});
