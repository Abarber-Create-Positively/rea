import assert from "node:assert/strict";
import { test } from "node:test";

import { createDemoLinkedIn } from "../extension/lib/demo-linkedin.js";
import { createInbox, fillSnippet } from "../extension/lib/inbox.js";
import {
  createLinkedIn,
  encodeUrn,
  threadKeyOf,
  voiceUploadRequestBody,
} from "../extension/lib/linkedin.js";
import { createMemoryStore } from "../extension/lib/store.js";

function setup({ deliver, clock = { t: Date.UTC(2026, 11, 14, 15, 0) } } = {}) {
  const now = () => clock.t;
  const demo = createDemoLinkedIn({ now });
  const linkedin = createLinkedIn({ transport: demo.transport });
  const store = createMemoryStore();
  const inbox = createInbox({ linkedin, store, now, deliver, pageGapMs: 0 });
  return { demo, linkedin, store, inbox, clock };
}
const byName = (inbox, first) =>
  [...inbox.state.conversations.values()].find(
    (c) => inbox.personOf(c)?.firstName === first,
  );

test("URN helpers match what LinkedIn expects", () => {
  assert.equal(
    encodeUrn("urn:li:msg_conversation:(urn:li:fsd_profile:AB,2-x==)"),
    "urn%3Ali%3Amsg_conversation%3A%28urn%3Ali%3Afsd_profile%3AAB%2C2-x%3D%3D%29",
  );
  assert.equal(
    threadKeyOf("urn:li:msg_conversation:(urn:li:fsd_profile:AB,2-x==)"),
    "2-x==",
  );
  assert.equal(threadKeyOf("urn:li:messagingThread:2-x=="), "2-x==");
});

test("voice upload request embeds a 40-byte file name", () => {
  const body = voiceUploadRequestBody("0F8FAD5B-D9CB-469F-A165-70867728950E");
  assert.equal(body[14], 40);
  assert.equal(
    new TextDecoder().decode(body.slice(15, 55)),
    "0F8FAD5B-D9CB-469F-A165-70867728950E.m4a",
  );
  assert.throws(() => voiceUploadRequestBody("short"));
});

test("first sync fills the tabs from LinkedIn folders", async () => {
  const { inbox } = setup();
  await inbox.init();
  await inbox.sync();
  assert.equal(inbox.state.me.fullName, "Sam Rivers");
  const tabs = Object.fromEntries(inbox.tabs().map((t) => [t.id, t]));
  assert.equal(tabs.focused.total, 9);
  assert.equal(tabs.other.total, 1, "InMail goes to Other");
  assert.equal(tabs.archived.total, 2);
  assert.equal(tabs.focused.unread, 4);
  const top = inbox.list("focused")[0];
  assert.equal(inbox.personOf(top).fullName, "Priya Raman");
  assert.equal(top.preview, "Could you do Thursday at 2pm for a walkthrough?");
  assert.equal(
    inbox.personOf(top).profileUrl,
    "https://www.linkedin.com/in/priya-raman-demo",
  );
  const group = inbox.list("focused").find((c) => c.group);
  assert.equal(inbox.titleOf(group), "Quill x Northwind intro");
});

test("opening marks read on LinkedIn; archive, star and undo round-trip", async () => {
  const { inbox, demo } = setup();
  await inbox.init();
  await inbox.sync();
  const priya = byName(inbox, "Priya");
  const messages = await inbox.open(priya.id);
  assert.equal(messages.length, 3);
  assert.equal(messages[0].self, true);
  assert.equal(demo.sim.threads[0].unreadCount, 0);
  assert.equal(inbox.state.conversations.get(priya.id).unreadCount, 0);

  await inbox.archive(priya.id);
  assert.ok(demo.sim.threads[0].categories.has("ARCHIVE"));
  assert.ok(!inbox.list("focused").some((c) => c.id === priya.id));
  assert.equal(await inbox.undo(), "Archived");
  assert.ok(demo.sim.threads[0].categories.has("INBOX"));
  assert.ok(inbox.list("focused").some((c) => c.id === priya.id));

  await inbox.star(priya.id, true);
  assert.ok(demo.sim.threads[0].categories.has("STARRED"));
  await inbox.setRead(priya.id, false);
  assert.equal(demo.sim.threads[0].unreadCount, 1);
});

test("labels move a conversation out of Focused into its own tab", async () => {
  const { inbox } = setup();
  await inbox.init();
  await inbox.sync();
  const marcus = byName(inbox, "Marcus");
  await inbox.toggleLabel(marcus.id, "lead");
  assert.ok(!inbox.list("focused").some((c) => c.id === marcus.id));
  assert.deepEqual(
    inbox.list("lead").map((c) => c.id),
    [marcus.id],
  );
  const label = await inbox.createLabel("Partners");
  assert.equal(
    (await inbox.createLabel("partners")).id,
    label.id,
    "names are unique ignoring case",
  );
  await inbox.deleteLabel("lead");
  assert.ok(inbox.list("focused").some((c) => c.id === marcus.id));
});

test("sending text appends to the thread and updates the row", async () => {
  const { inbox, demo, clock } = setup();
  await inbox.init();
  await inbox.sync();
  const hannah = byName(inbox, "Hannah");
  await inbox.open(hannah.id);
  clock.t += 60_000;
  const sent = await inbox.send(hannah.id, { text: "Happy to. Next Tuesday?" });
  assert.equal(sent.text, "Happy to. Next Tuesday?");
  assert.equal(sent.self, true);
  const row = inbox.state.conversations.get(hannah.id);
  assert.equal(row.lastFromSelf, true);
  assert.equal(row.preview, "Happy to. Next Tuesday?");
  const created = demo.sim.log.filter((l) =>
    l.search.includes("createMessage"),
  );
  assert.equal(created.length, 1);
  await assert.rejects(
    inbox.send(hannah.id, { text: "   " }),
    /Nothing to send/,
  );
});

test("voice note: asks for a slot, uploads the bytes, sends an audio message", async () => {
  const { inbox, demo } = setup();
  await inbox.init();
  await inbox.sync();
  const george = byName(inbox, "George");
  const bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]);
  const sent = await inbox.send(george.id, {
    voice: { bytes, durationMs: 4200 },
  });
  assert.equal(sent.kind, "audio");
  assert.equal(sent.audio.durationMs, 4200);
  assert.deepEqual([...demo.sim.uploads.values()][0].bytes, bytes);
  assert.equal(
    inbox.state.conversations.get(george.id).preview,
    "Voice message",
  );
  await assert.rejects(
    inbox.send(george.id, { voice: { bytes, durationMs: 75_000 } }),
    /60 seconds/,
  );
});

test("reminder hides until due, then returns; a reply cancels an if-no-reply reminder", async () => {
  const { inbox, demo, clock } = setup();
  await inbox.init();
  await inbox.sync();
  const aiko = byName(inbox, "Aiko");
  const dev = byName(inbox, "Dev");
  await inbox.setReminder(aiko.id, {
    dueAt: clock.t + 3_600_000,
    ifNoReply: true,
  });
  await inbox.setReminder(dev.id, {
    dueAt: clock.t + 3_600_000,
    ifNoReply: true,
  });
  assert.ok(
    demo.sim.threads[6].categories.has("ARCHIVE"),
    "archived on LinkedIn while waiting",
  );
  assert.deepEqual(
    inbox
      .list("reminders")
      .map((c) => c.id)
      .sort(),
    [aiko.id, dev.id].sort(),
  );
  assert.ok(!inbox.list("archived").some((c) => c.id === aiko.id));

  clock.t += 600_000;
  demo.sim.receive(5, "Actually, free this week?");
  await inbox.sync();
  assert.equal(inbox.localOf(dev.id).reminder, null, "reply cancelled it");
  assert.ok(inbox.list("focused").some((c) => c.id === dev.id));

  clock.t += 3_600_000;
  const { fired } = await inbox.sync();
  assert.deepEqual(fired, [aiko.id]);
  assert.ok(demo.sim.threads[6].categories.has("INBOX"));
  assert.equal(
    inbox.list("focused")[0].id,
    aiko.id,
    "due reminders sort first",
  );
});

test("older history loads in pages and reports completeness", async () => {
  const { inbox, demo, clock } = setup();
  await inbox.init();
  await inbox.sync();
  const ingrid = byName(inbox, "Ingrid");
  for (let i = 0; i < 30; i++) {
    clock.t += 1000;
    demo.sim.receive(2, `follow-up ${i}`);
  }
  assert.equal((await inbox.open(ingrid.id)).length, 20);
  assert.equal(inbox.historyComplete(ingrid.id), false);
  assert.equal(await inbox.loadOlder(ingrid.id), 14);
  assert.equal(inbox.historyComplete(ingrid.id), true);
  assert.equal((await inbox.messages(ingrid.id)).length, 34);
});

test("LinkedIn push-back pauses syncing", async () => {
  const clock = { t: 1_800_000_000_000 };
  const demo = createDemoLinkedIn({ now: () => clock.t });
  let calls = 0;
  const transport = async (req) => {
    calls += 1;
    if (req.url.includes("graphql"))
      throw Object.assign(new Error("Too many requests"), {
        code: "rate_limited",
        status: 429,
      });
    return demo.transport(req);
  };
  const inbox = createInbox({
    linkedin: createLinkedIn({ transport }),
    store: createMemoryStore(),
    now: () => clock.t,
    pageGapMs: 0,
  });
  await inbox.init();
  await assert.rejects(inbox.sync());
  const before = calls;
  assert.deepEqual(await inbox.sync(), { skipped: "paused" });
  assert.equal(calls, before, "no requests while paused");
  clock.t += 16 * 60_000;
  await assert.rejects(inbox.sync());
  assert.ok(calls > before);
});

test("snippets fill in names and leave unknown fields alone", () => {
  assert.equal(
    fillSnippet("Hi {first_name} {x}", {
      person: { firstName: "Priya" },
      me: {},
    }),
    "Hi Priya {x}",
  );
});
