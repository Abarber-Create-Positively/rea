import assert from "node:assert/strict";
import { test } from "node:test";

import { createDemoLinkedIn } from "../extension/lib/demo-linkedin.js";
import { createInbox } from "../extension/lib/inbox.js";
import { createLinkedIn } from "../extension/lib/linkedin.js";
import { createMemoryStore } from "../extension/lib/store.js";
import { createTernBackend } from "../extension/lib/tern-backend.js";

async function setup() {
  const clock = { t: Date.UTC(2026, 11, 14, 15, 0) };
  const demo = createDemoLinkedIn({ now: () => clock.t });
  const store = createMemoryStore();
  const inbox = createInbox({
    linkedin: createLinkedIn({ transport: demo.transport }),
    store,
    now: () => clock.t,
    pageGapMs: 0,
  });
  await inbox.init();
  return {
    demo,
    inbox,
    store,
    clock,
    backend: createTernBackend({ inbox, store }),
  };
}

test("account and first sync describe LinkedIn as mail", async () => {
  const { backend, demo } = await setup();
  assert.deepEqual(await backend.account(), {
    address: { name: "Sam Rivers", email: "sam-rivers-demo@linkedin.invalid" },
    backend: "plover-linkedin",
  });
  const first = await backend.sync(null);
  assert.equal(first.reset, true);
  assert.deepEqual(
    first.mailboxes.slice(0, 3).map((m) => m.role),
    ["inbox", "sent", "archive"],
  );
  assert.ok(first.mailboxes.some((m) => m.id === "label:lead"));
  const priya = first.upserts.filter((m) => m.subject === "Priya Raman");
  assert.equal(priya.length, 3, "full thread, not just the last message");
  assert.deepEqual(
    priya.map((m) => m.mailboxes[0]),
    ["sent", "inbox", "inbox"],
  );
  assert.deepEqual(
    priya.map((m) => m.unread),
    [false, false, true],
  );
  assert.equal(priya[1].from.email, "priya-raman-demo@linkedin.invalid");
  assert.equal(new Set(priya.map((m) => m.threadId)).size, 1);
  assert.ok(first.upserts.some((m) => m.text === "[Voice message 0:14]"));
  assert.ok(first.upserts.some((m) => m.mailboxes[0] === "archive"));
  assert.equal(
    demo.sim.threads[0].unreadCount,
    1,
    "reading for Tern does not mark anything read",
  );
  assert.equal(
    (await backend.message(priya[2].id)).text,
    "Could you do Thursday at 2pm for a walkthrough?",
  );
});

test("later syncs only report what changed", async () => {
  const { backend, demo, clock } = await setup();
  const first = await backend.sync(null);
  const quiet = await backend.sync(first.cursor);
  assert.equal(quiet.reset, false);
  assert.equal(quiet.upserts.length, 0);
  clock.t += 60_000;
  demo.sim.receive(4, "Any thoughts?");
  const next = await backend.sync(quiet.cursor);
  assert.deepEqual(
    [...new Set(next.upserts.map((m) => m.subject))],
    ["Hannah Whitlock"],
  );
  assert.equal(next.upserts.at(-1).text, "Any thoughts?");
  assert.equal((await backend.sync("stale-cursor")).reset, true);
});

test("Tern operations act on LinkedIn: archive, flags, labels, reply", async () => {
  const { backend, demo, inbox } = await setup();
  const first = await backend.sync(null);
  const last = (name) => first.upserts.filter((m) => m.subject === name).at(-1);
  const priya = last("Priya Raman");
  const results = await backend.applyOps([
    {
      kind: "move",
      id: "op1",
      createdAt: 1,
      messageIds: [priya.id],
      add: ["archive"],
      remove: ["inbox"],
    },
    {
      kind: "flags",
      id: "op2",
      createdAt: 2,
      messageIds: [last("Marcus Oyelaran").id],
      unread: false,
      starred: true,
    },
    {
      kind: "move",
      id: "op3",
      createdAt: 3,
      messageIds: [last("Marcus Oyelaran").id],
      add: ["label:lead"],
      remove: [],
    },
    {
      kind: "send",
      id: "op4",
      createdAt: 4,
      draft: {
        to: [],
        cc: [],
        subject: "x",
        text: "See you then.",
        messageId: "<a@b>",
        threadId: last("George Abara").threadId,
      },
    },
    {
      kind: "send",
      id: "op5",
      createdAt: 5,
      draft: {
        to: [{ email: "new@person.test" }],
        cc: [],
        subject: "Hi",
        text: "Hello",
        messageId: "<c@d>",
      },
    },
    {
      kind: "move",
      id: "op6",
      createdAt: 6,
      messageIds: [priya.id],
      add: ["trash"],
      remove: [],
    },
  ]);
  assert.deepEqual(
    results.map((r) => r.ok),
    [true, true, true, true, false, false],
  );
  assert.ok(demo.sim.threads[0].categories.has("ARCHIVE"));
  assert.ok(results[0].upserts.every((m) => m.mailboxes[0] !== "inbox"));
  assert.equal(demo.sim.threads[1].unreadCount, 0);
  assert.ok(demo.sim.threads[1].categories.has("STARRED"));
  assert.ok(results[2].upserts[0].mailboxes.includes("label:lead"));
  assert.deepEqual(
    inbox.list("lead").map((c) => inbox.titleOf(c)),
    ["Marcus Oyelaran"],
  );
  assert.equal(results[3].upserts.at(-1).text, "See you then.");
  assert.equal(results[3].upserts.at(-1).mailboxes[0], "sent");
  assert.equal(results[4].code, "unsupported");
  assert.equal(results[4].retryable, false);
  assert.equal(results[5].code, "unsupported");
});
