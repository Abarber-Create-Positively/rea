// Presents the LinkedIn inbox in the shape the Tern mail app expects from a
// mail backend: account(), sync(cursor), message(id), applyOps(ops).
//
// A LinkedIn conversation becomes a thread, each LinkedIn message becomes a
// mail-shaped message, and folders map like this:
//   LinkedIn inbox -> "inbox"      archived -> "archive"      my own messages -> "sent"
//   starred        -> starred flag  each Plover label -> a mailbox "label:<id>"
//
// The interface was read from Tern's published demo, not from its source code,
// so field details (notably the date format) may need adjusting once the two
// are run together.

const DOMAIN = "linkedin.invalid"; // A reserved domain: these addresses can never receive real mail.
const MAX_THREAD_FETCHES_PER_SYNC = 15;
const SNAPSHOT_KEY = "ternSnapshot";

const RETRYABLE = new Set(["network", "server", "rate_limited"]);

function clock(ms) {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function createTernBackend({ inbox, store }) {
  const state = inbox.state;
  const addressOf = (person) => ({
    name: person?.fullName ?? "LinkedIn Member",
    email: `${(person?.slug || person?.key || "unknown").toLowerCase()}@${DOMAIN}`,
  });
  const myAddress = () => ({
    name: state.me.fullName,
    email: `${(state.me.slug || state.me.key).toLowerCase()}@${DOMAIN}`,
  });

  function bodyOf(m) {
    if (m.kind === "audio")
      return `[Voice message ${clock(m.audio.durationMs)}]`;
    if (m.kind === "recalled") return "[Message deleted]";
    if (m.kind === "file" || m.kind === "image")
      return [m.text, `[Attachment: ${m.file?.name ?? "file"}]`]
        .filter(Boolean)
        .join("\n");
    return m.text;
  }

  function mailboxes() {
    return [
      { id: "inbox", name: "LinkedIn", role: "inbox", order: 0 },
      { id: "sent", name: "Sent", role: "sent", order: 1 },
      { id: "archive", name: "Archived", role: "archive", order: 2 },
      ...state.labels.map((l, i) => ({
        id: `label:${l.id}`,
        name: l.name,
        order: 10 + i,
      })),
    ];
  }

  function toMail(conversation, messages) {
    const local = inbox.localOf(conversation.id);
    const others = conversation.participants.map((k) =>
      addressOf(state.people.get(k)),
    );
    const labelBoxes = local.labels.map((id) => `label:${id}`);
    const inbound = messages.filter((m) => !m.self && m.kind !== "system");
    const unreadIds = new Set(
      inbound
        .slice(Math.max(0, inbound.length - conversation.unreadCount))
        .map((m) => m.id),
    );
    return messages
      .filter((m) => m.kind !== "system")
      .map((m) => {
        const text = bodyOf(m);
        return {
          id: m.id,
          threadId: conversation.id,
          from: m.self ? myAddress() : addressOf(state.people.get(m.author)),
          to: m.self ? others : [myAddress()],
          cc: [],
          date: new Date(m.ts).toISOString(),
          subject: inbox.titleOf(conversation),
          snippet: text.replace(/\s+/g, " ").slice(0, 140),
          text,
          hasBody: true,
          unread: conversation.unreadCount > 0 && unreadIds.has(m.id),
          starred: conversation.starred,
          mailboxes: [
            m.self ? "sent" : conversation.archived ? "archive" : "inbox",
            ...labelBoxes,
          ],
          messageId: `<${encodeURIComponent(m.id)}@${DOMAIN}>`,
          references: [],
        };
      });
  }

  const versionOf = (c) =>
    JSON.stringify([
      c.lastMessageId,
      c.unreadCount,
      c.starred,
      c.archived,
      inbox.localOf(c.id).labels,
    ]);
  const mailFor = async (id) =>
    toMail(state.conversations.get(id), await inbox.messages(id));

  async function conversationOfMessage(messageId) {
    const m = await store.get("messages", messageId);
    return m ? (state.conversations.get(m.conversationId) ?? null) : null;
  }

  const fail = (id, err, fallbackCode = "failed") => ({
    id,
    ok: false,
    code: err.code ?? fallbackCode,
    message: err.message,
    retryable: RETRYABLE.has(err.code),
  });
  const unsupported = (id, message) => ({
    id,
    ok: false,
    code: "unsupported",
    message,
    retryable: false,
  });

  async function applyOne(op) {
    const conversations = new Map();
    for (const messageId of op.messageIds ?? []) {
      const c = await conversationOfMessage(messageId);
      if (c) conversations.set(c.id, c);
    }
    if (op.kind === "move") {
      const add = new Set(op.add ?? []);
      const remove = new Set(op.remove ?? []);
      if ([...add].some((b) => ["trash", "junk", "drafts", "sent"].includes(b)))
        return unsupported(
          op.id,
          "LinkedIn conversations can be archived, not deleted or moved there",
        );
      for (const c of conversations.values()) {
        if (add.has("archive") || (remove.has("inbox") && !add.has("inbox")))
          await inbox.archive(c.id, true, { undoable: false });
        else if (add.has("inbox") || remove.has("archive"))
          await inbox.archive(c.id, false, { undoable: false });
        const labels = inbox.localOf(c.id).labels;
        for (const box of [...add, ...remove].filter((b) =>
          b.startsWith("label:"),
        )) {
          const labelId = box.slice(6);
          if (labels.includes(labelId) !== add.has(box))
            await inbox.toggleLabel(c.id, labelId, { undoable: false });
        }
      }
    } else if (op.kind === "flags") {
      for (const c of conversations.values()) {
        if (typeof op.unread === "boolean" && c.unreadCount > 0 !== op.unread)
          await inbox.setRead(c.id, !op.unread, { undoable: false });
        if (typeof op.starred === "boolean" && c.starred !== op.starred)
          await inbox.star(c.id, op.starred);
      }
    } else if (op.kind === "send") {
      const draft = op.draft ?? {};
      const c = state.conversations.get(draft.threadId) ?? null;
      if (!c)
        return unsupported(
          op.id,
          "Starting a new LinkedIn conversation from Tern is not supported; reply inside an existing one",
        );
      await inbox.send(c.id, { text: draft.text ?? "" });
      conversations.set(c.id, c);
    } else {
      return unsupported(op.id, `Unknown operation: ${op.kind}`);
    }
    const upserts = [];
    for (const id of conversations.keys()) upserts.push(...(await mailFor(id)));
    return { id: op.id, ok: true, upserts };
  }

  return {
    async account() {
      if (!state.me) await inbox.connect();
      return { address: myAddress(), backend: "plover-linkedin" };
    },

    async sync(cursor) {
      await inbox.sync();
      const saved = (await store.get("kv", SNAPSHOT_KEY))?.v ?? null;
      const reset =
        !cursor || !saved || String(saved.generation) !== String(cursor);
      const before = reset ? {} : saved.versions;
      const versions = {};
      const upserts = [];
      let fetches = 0;
      for (const c of state.conversations.values()) {
        const version = versionOf(c);
        if (before[c.id] === version) {
          versions[c.id] = version;
          continue;
        }
        let messages = await inbox.messages(c.id);
        const stale =
          c.lastMessageId && !messages.some((m) => m.id === c.lastMessageId);
        if (stale || messages.length <= 1) {
          if (fetches >= MAX_THREAD_FETCHES_PER_SYNC) continue; // Left for the next sync; its version stays unrecorded.
          fetches += 1;
          messages = await inbox.refreshMessages(c.id);
        }
        versions[c.id] = version;
        upserts.push(...toMail(c, messages));
      }
      const generation = (saved?.generation ?? 0) + 1;
      await store.put("kv", { k: SNAPSHOT_KEY, v: { generation, versions } });
      return {
        cursor: String(generation),
        reset,
        upserts,
        deletes: [],
        mailboxes: mailboxes(),
        more: Object.keys(versions).length < state.conversations.size,
      };
    },

    async message(id) {
      const c = await conversationOfMessage(id);
      const found = c && (await mailFor(c.id)).find((m) => m.id === id);
      if (!found)
        throw Object.assign(new Error("Message not found"), {
          code: "not_found",
        });
      return found;
    },

    async applyOps(ops) {
      const results = [];
      for (const op of ops ?? []) {
        try {
          results.push(await applyOne(op));
        } catch (err) {
          results.push(fail(op.id, err));
        }
      }
      return results;
    },
  };
}
