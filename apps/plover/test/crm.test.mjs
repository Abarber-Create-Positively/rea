import assert from "node:assert/strict";
import { test } from "node:test";

import { deliver, linkedinSlugOf, noteBodyFor } from "../extension/lib/crm.js";
import { createDemoLinkedIn } from "../extension/lib/demo-linkedin.js";
import { createInbox } from "../extension/lib/inbox.js";
import { createLinkedIn } from "../extension/lib/linkedin.js";
import { createMemoryStore } from "../extension/lib/store.js";

const json = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

/** A pretend HubSpot: contacts with LinkedIn URLs, and notes. */
function fakeHubSpot(contacts) {
  const notes = new Map();
  const calls = [];
  let noteSeq = 0;
  const fetchImpl = async (url, init) => {
    const path = new URL(url).pathname;
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({
      method: init.method,
      path,
      body,
      auth: init.headers.Authorization,
    });
    if (init.headers.Authorization !== "Bearer good-token")
      return json(401, { message: "Authentication credentials not found." });
    if (path === "/crm/v3/objects/contacts/search") {
      const wanted = new Set(
        body.filterGroups.flatMap((g) => g.filters[0].values),
      );
      const props = body.filterGroups.map((g) => g.filters[0].propertyName);
      return json(200, {
        results: contacts.filter((c) =>
          props.some((p) =>
            wanted.has(String(c.properties[p] ?? "").toLowerCase()),
          ),
        ),
      });
    }
    if (path === "/crm/v3/objects/contacts" && init.method === "POST") {
      const created = {
        id: String(900 + contacts.length),
        properties: body.properties,
      };
      contacts.push(created);
      return json(201, created);
    }
    if (path === "/crm/v3/objects/notes" && init.method === "POST") {
      const id = `n${++noteSeq}`;
      notes.set(id, body);
      return json(201, { id });
    }
    const m = /^\/crm\/v3\/objects\/notes\/(.+)$/.exec(path);
    if (m && init.method === "PATCH") {
      if (!notes.has(m[1])) return json(404, { message: "resource not found" });
      notes.set(m[1], { ...notes.get(m[1]), properties: body.properties });
      return json(200, { id: m[1] });
    }
    return json(404, { message: "unknown path" });
  };
  return { fetchImpl, notes, calls, contacts };
}

async function setup(crm, fetchImpl) {
  const clock = { t: Date.UTC(2026, 11, 14, 15, 0) };
  const demo = createDemoLinkedIn({ now: () => clock.t });
  const inbox = createInbox({
    linkedin: createLinkedIn({ transport: demo.transport }),
    store: createMemoryStore(),
    now: () => clock.t,
    pageGapMs: 0,
    deliver: (settings, record, prev) =>
      deliver(settings, record, prev, fetchImpl),
  });
  await inbox.init();
  await inbox.sync();
  await inbox.saveSettings({ crm });
  const find = (first) =>
    [...inbox.state.conversations.values()].find(
      (c) => inbox.personOf(c)?.firstName === first,
    );
  return { inbox, demo, clock, find };
}

test("slug matching tolerates URL variations", () => {
  assert.equal(
    linkedinSlugOf("https://www.linkedin.com/in/Priya-Raman-Demo/?utm=1"),
    "priya-raman-demo",
  );
  assert.equal(linkedinSlugOf("linkedin.com/in/tom%C3%A1s"), "tomás");
  assert.equal(linkedinSlugOf("https://www.linkedin.com/company/acme"), "");
});

test("webhook receives a full record and unchanged conversations are not re-sent", async () => {
  const posts = [];
  const fetchImpl = async (url, init) => (
    posts.push({ url, body: JSON.parse(init.body) }),
    json(200, {})
  );
  const { inbox, find } = await setup(
    {
      destination: "webhook",
      webhookUrl: "https://hooks.example.test/abc",
      mode: "manual",
    },
    fetchImpl,
  );
  const priya = find("Priya");
  await inbox.open(priya.id);
  await inbox.toggleLabel(priya.id, "lead");
  await inbox.setNote(priya.id, "Wants a Thursday walkthrough");
  const first = await inbox.crmSync(priya.id);
  assert.equal(first.skipped, false);
  const sent = posts[0].body;
  assert.equal(
    sent.contact.linkedin_url,
    "https://www.linkedin.com/in/priya-raman-demo",
  );
  assert.equal(sent.conversation.status, "waiting_for_me");
  assert.deepEqual(sent.conversation.labels, ["Leads"]);
  assert.equal(sent.conversation.note, "Wants a Thursday walkthrough");
  assert.equal(sent.conversation.message_count, 3);
  assert.equal(sent.conversation.history_complete, true);
  assert.match(
    sent.conversation.history.split("\n")[2],
    /^\d{4}-\d\d-\d\d \d\d:\d\d  Priya Raman: Could you do Thursday/,
  );
  assert.match(sent.event_id, /^[0-9a-f]{64}$/);
  assert.deepEqual(await inbox.crmSync(priya.id), { skipped: true });
  assert.equal(posts.length, 1);
  await inbox.setNote(priya.id, "Booked for Thursday");
  await inbox.crmSync(priya.id);
  assert.equal(posts.length, 2);
  assert.notEqual(posts[1].body.event_id, sent.event_id);
});

test("webhook failures are recorded on the conversation", async () => {
  const { inbox, find } = await setup(
    { destination: "webhook", webhookUrl: "https://hooks.example.test/abc" },
    async () => json(500, {}),
  );
  const priya = find("Priya");
  await assert.rejects(inbox.crmSync(priya.id), /HTTP 500/);
  assert.equal(inbox.localOf(priya.id).crm.status, "error");
  const plain = await setup(
    { destination: "webhook", webhookUrl: "http://insecure.example.test/x" },
    async () => json(200, {}),
  );
  await assert.rejects(plain.inbox.crmSync(plain.find("Priya").id), /https/);
});

test("HubSpot: matches by LinkedIn URL, writes one note, then updates that same note", async () => {
  const hs = fakeHubSpot([
    {
      id: "101",
      properties: {
        firstname: "Priya",
        hs_linkedin_url: "https://www.linkedin.com/in/priya-raman-demo/",
      },
    },
    {
      id: "102",
      properties: {
        firstname: "Other",
        linkedin_personal_url: "https://www.linkedin.com/in/someone-else",
      },
    },
  ]);
  const { inbox, find, demo, clock } = await setup(
    { destination: "hubspot", hubspotToken: "good-token" },
    hs.fetchImpl,
  );
  const priya = find("Priya");
  await inbox.open(priya.id);
  const result = await inbox.crmSync(priya.id);
  assert.equal(result.destination, "hubspot");
  assert.equal(hs.notes.size, 1);
  const note = hs.notes.get("n1");
  assert.equal(note.associations[0].to.id, "101");
  assert.equal(note.associations[0].types[0].associationTypeId, 202);
  assert.match(
    note.properties.hs_note_body,
    /LinkedIn conversation with Priya Raman/,
  );
  assert.match(note.properties.hs_note_body, /Could you do Thursday at 2pm/);
  assert.deepEqual(inbox.localOf(priya.id).crm.remote, {
    contactId: "101",
    noteId: "n1",
  });

  clock.t += 60_000;
  demo.sim.receive(0, "Or Friday morning?");
  await inbox.sync();
  await inbox.open(priya.id);
  await inbox.crmSync(priya.id);
  assert.equal(hs.notes.size, 1, "same note, updated");
  assert.match(
    hs.notes.get("n1").properties.hs_note_body,
    /Or Friday morning\?/,
  );
  assert.equal(
    hs.calls.filter((c) => c.path.endsWith("/search")).length,
    1,
    "contact match is remembered",
  );

  hs.notes.delete("n1");
  await inbox.setNote(priya.id, "changed");
  await inbox.crmSync(priya.id);
  assert.deepEqual(
    [...hs.notes.keys()],
    ["n2"],
    "a note deleted in HubSpot is recreated",
  );
});

test("HubSpot: no match, duplicate match, create-if-missing and bad token", async () => {
  const hs = fakeHubSpot([
    {
      id: "1",
      properties: {
        hs_linkedin_url: "https://www.linkedin.com/in/marcus-oyelaran-demo",
      },
    },
    {
      id: "2",
      properties: {
        linkedin_personal_url: "linkedin.com/in/marcus-oyelaran-demo/",
      },
    },
  ]);
  const a = await setup(
    { destination: "hubspot", hubspotToken: "good-token" },
    hs.fetchImpl,
  );
  await assert.rejects(
    a.inbox.crmSync(a.find("Priya").id),
    /No HubSpot contact has the LinkedIn URL/,
  );
  await assert.rejects(
    a.inbox.crmSync(a.find("Marcus").id),
    /2 HubSpot contacts share/,
  );
  assert.equal(
    hs.notes.size,
    0,
    "nothing is written when the match is uncertain",
  );

  const b = await setup(
    {
      destination: "hubspot",
      hubspotToken: "good-token",
      hubspotCreateMissing: true,
    },
    hs.fetchImpl,
  );
  const made = await b.inbox.crmSync(b.find("Priya").id);
  assert.match(made.detail, /Created the contact/);
  assert.equal(
    hs.contacts.at(-1).properties.hs_linkedin_url,
    "https://www.linkedin.com/in/priya-raman-demo",
  );

  const c = await setup(
    { destination: "hubspot", hubspotToken: "wrong" },
    hs.fetchImpl,
  );
  await assert.rejects(
    c.inbox.crmSync(c.find("Priya").id),
    /HubSpot said: Authentication credentials not found/,
  );
});

test("auto-logging follows the chosen mode and skips group chats", async () => {
  const posts = [];
  const fetchImpl = async (url, init) => (
    posts.push(JSON.parse(init.body)),
    json(200, {})
  );
  const { inbox, find } = await setup(
    {
      destination: "webhook",
      webhookUrl: "https://hooks.example.test/abc",
      mode: "labeled",
    },
    fetchImpl,
  );
  const priya = find("Priya");
  const marcus = find("Marcus");
  await inbox.open(priya.id);
  await inbox.open(marcus.id);
  await inbox.toggleLabel(marcus.id, "lead");
  await inbox.flushCrm();
  assert.deepEqual(
    posts.map((p) => p.contact.first_name),
    ["Marcus"],
    "only the labelled conversation",
  );
  await inbox.saveSettings({ crm: { mode: "all" } });
  await inbox.open(priya.id);
  const group = [...inbox.state.conversations.values()].find((c) => c.group);
  await inbox.setNote(group.id, "group note");
  await inbox.flushCrm();
  assert.deepEqual(
    posts.map((p) => p.contact.first_name),
    ["Marcus", "Priya"],
  );
  await assert.rejects(inbox.crmSync(group.id), /one-to-one/);
});

test("long histories are trimmed from the oldest end to fit a HubSpot note", () => {
  const history = Array.from(
    { length: 4000 },
    (_, i) => `2026-01-01 10:00  A: message number ${i} <b>&`,
  ).join("\n");
  const body = noteBodyFor({
    synced_at: "2026-12-14T15:00:00.000Z",
    contact: { full_name: "A <B>" },
    conversation: {
      status: "waiting_for_me",
      state: "inbox",
      labels: [],
      note: "",
      url: "https://www.linkedin.com/messaging/thread/x/",
      history,
      history_complete: true,
    },
  });
  assert.ok(body.length <= 60_000);
  assert.match(body, /earlier messages not shown/);
  assert.match(body, /message number 3999 &lt;b&gt;&amp;/);
  assert.ok(!body.includes("message number 0 "));
  assert.match(body, /A &lt;B&gt;/);
});
