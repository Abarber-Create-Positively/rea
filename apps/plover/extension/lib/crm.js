// CRM logging: turns one conversation into a record and delivers it.
//
// Two destinations:
//   webhook  POSTs the record as JSON to a URL you choose (Zapier, Make, n8n, your own server).
//   hubspot  Finds the HubSpot contact whose LinkedIn URL matches, and keeps one
//            Note per conversation up to date on that contact.
//
// The HubSpot path follows HubSpot's public CRM v3 API. It has been exercised
// against a simulated HubSpot in the tests, not against a live portal.

export class CrmError extends Error {
  constructor(message, { code = "crm_failed", status = 0 } = {}) {
    super(message);
    this.name = "CrmError";
    this.code = code;
    this.status = status;
  }
}

const pad = (n) => String(n).padStart(2, "0");

export function formatStamp(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function clock(ms) {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

function lineFor(message, names) {
  const who =
    message.kind === "system"
      ? "LinkedIn"
      : (names.get(message.author) ?? "Unknown");
  let what = message.text;
  if (message.kind === "audio")
    what = `[voice message ${clock(message.audio.durationMs)}]`;
  else if (message.kind === "image") what = `[image] ${message.text}`.trim();
  else if (message.kind === "file")
    what = `[file: ${message.file.name}] ${message.text}`.trim();
  else if (message.kind === "recalled") what = "[message deleted]";
  return `${formatStamp(message.ts)}  ${who}: ${what}`;
}

export async function sha256Hex(text) {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * The record every destination receives.
 * `messages` must be the history known locally, oldest first; `history_complete`
 * says whether older messages may exist on LinkedIn that were never loaded here.
 */
export async function buildRecord({
  me,
  conversation,
  person,
  messages,
  local,
  labels,
  historyComplete,
  now,
}) {
  const names = new Map([
    [me.key, me.fullName || "Me"],
    [person.key, person.fullName],
  ]);
  const last = messages.at(-1) ?? null;
  const record = {
    source: "plover",
    contact: {
      first_name: person.firstName,
      last_name: person.lastName,
      full_name: person.fullName,
      headline: person.headline,
      linkedin_url: person.profileUrl,
      linkedin_slug: person.slug,
    },
    conversation: {
      id: conversation.id,
      url: `https://www.linkedin.com/messaging/thread/${conversation.id}/`,
      state: conversation.archived ? "archived" : "inbox",
      status: last
        ? last.self
          ? "waiting_for_them"
          : "waiting_for_me"
        : "empty",
      starred: conversation.starred,
      labels: (local.labels ?? [])
        .map((id) => labels.find((l) => l.id === id)?.name)
        .filter(Boolean),
      note: local.note ?? "",
      latest_message_at: last ? new Date(last.ts).toISOString() : null,
      latest_message_from: last ? (last.self ? "me" : "them") : null,
      message_count: messages.length,
      history_complete: historyComplete,
      history: messages.map((m) => lineFor(m, names)).join("\n"),
    },
    owner: { full_name: me.fullName, linkedin_slug: me.slug },
  };
  const fingerprint = await sha256Hex(JSON.stringify(record));
  return {
    ...record,
    event_id: fingerprint,
    synced_at: new Date(now).toISOString(),
  };
}

// --- Webhook -------------------------------------------------------------

export async function sendToWebhook(
  { url, fetchImpl = globalThis.fetch },
  record,
) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new CrmError("The webhook address is not a valid URL", {
      code: "config",
    });
  }
  if (
    parsed.protocol !== "https:" &&
    parsed.hostname !== "localhost" &&
    parsed.hostname !== "127.0.0.1"
  ) {
    throw new CrmError("The webhook address must start with https://", {
      code: "config",
    });
  }
  let res;
  try {
    res = await fetchImpl(parsed.href, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(record),
    });
  } catch (cause) {
    throw new CrmError(
      `Could not reach the webhook (${cause?.message ?? "network error"})`,
      { code: "network" },
    );
  }
  if (!res.ok)
    throw new CrmError(`The webhook answered with HTTP ${res.status}`, {
      code: "rejected",
      status: res.status,
    });
  return { destination: "webhook", detail: `Delivered (HTTP ${res.status})` };
}

// --- HubSpot -------------------------------------------------------------

const HUBSPOT = "https://api.hubapi.com";
export const HUBSPOT_URL_PROPERTIES = [
  "hs_linkedin_url",
  "linkedin_personal_url",
];
const NOTE_TO_CONTACT = 202; // HubSpot's built-in "note to contact" association type.
const NOTE_BODY_LIMIT = 60_000; // hs_note_body holds 65,536 characters.

/** "https://www.linkedin.com/in/Jane-Doe/?x=1" -> "jane-doe"; anything else -> "". */
export function linkedinSlugOf(value) {
  if (typeof value !== "string") return "";
  const m = /linkedin\.com\/in\/([^/?#\s]+)/i.exec(value.trim());
  if (!m) return "";
  try {
    return decodeURIComponent(m[1]).toLowerCase();
  } catch {
    return m[1].toLowerCase();
  }
}

function urlVariants(slug) {
  const s = slug.toLowerCase();
  const out = [];
  for (const scheme of ["https://", "http://", ""]) {
    for (const host of ["www.linkedin.com", "linkedin.com"]) {
      out.push(`${scheme}${host}/in/${s}`, `${scheme}${host}/in/${s}/`);
    }
  }
  return out;
}

const escapeHtml = (s) =>
  s.replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );

export function noteBodyFor(record) {
  const c = record.conversation;
  const head = [
    `<strong>LinkedIn conversation with ${escapeHtml(record.contact.full_name)}</strong>`,
    `Status: ${c.status.replaceAll("_", " ")} · ${c.state}${c.labels.length ? ` · Labels: ${escapeHtml(c.labels.join(", "))}` : ""}`,
    c.note ? `Note: ${escapeHtml(c.note)}` : "",
    `<a href="${escapeHtml(c.url)}">Open on LinkedIn</a> · logged by Plover ${escapeHtml(record.synced_at.slice(0, 16).replace("T", " "))} UTC`,
  ].filter(Boolean);
  let lines = c.history.split("\n");
  let dropped = c.history_complete ? 0 : -1;
  const render = () =>
    [
      ...head,
      "",
      dropped > 0
        ? `<em>(${dropped} earlier messages not shown)</em>`
        : dropped < 0
          ? "<em>(earlier messages may exist on LinkedIn)</em>"
          : "",
      ...lines.map(escapeHtml),
    ]
      .filter((l, i) => l !== "" || i === head.length)
      .join("<br>");
  let body = render();
  while (body.length > NOTE_BODY_LIMIT && lines.length > 1) {
    const cut = Math.ceil(lines.length / 10);
    lines = lines.slice(cut);
    dropped = Math.max(dropped, 0) + cut;
    body = render();
  }
  return body;
}

export function createHubSpot({
  token,
  fetchImpl = globalThis.fetch,
  base = HUBSPOT,
}) {
  async function call(method, path, body) {
    let res;
    try {
      res = await fetchImpl(`${base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (cause) {
      throw new CrmError(
        `Could not reach HubSpot (${cause?.message ?? "network error"})`,
        { code: "network" },
      );
    }
    if (res.status === 204) return null;
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      const code =
        res.status === 401
          ? "auth"
          : res.status === 403
            ? "scope"
            : res.status === 404
              ? "not_found"
              : res.status === 429
                ? "rate_limited"
                : "rejected";
      // HubSpot's own message names the missing permission or the bad field; pass it on.
      throw new CrmError(
        `HubSpot said: ${json?.message ?? `HTTP ${res.status}`}`,
        { code, status: res.status },
      );
    }
    return json;
  }

  return {
    /** Contacts whose LinkedIn URL property points at this profile. */
    async findContacts(slug) {
      if (!slug) return [];
      const values = urlVariants(slug);
      const res = await call("POST", "/crm/v3/objects/contacts/search", {
        filterGroups: HUBSPOT_URL_PROPERTIES.map((propertyName) => ({
          filters: [{ propertyName, operator: "IN", values }],
        })),
        properties: ["firstname", "lastname", ...HUBSPOT_URL_PROPERTIES],
        limit: 10,
      });
      // The search is a coarse filter; confirm each hit by comparing the profile id itself.
      return (res?.results ?? []).filter((c) =>
        HUBSPOT_URL_PROPERTIES.some(
          (p) => linkedinSlugOf(c.properties?.[p]) === slug.toLowerCase(),
        ),
      );
    },
    async createContact(contact) {
      const res = await call("POST", "/crm/v3/objects/contacts", {
        properties: {
          firstname: contact.first_name,
          lastname: contact.last_name,
          hs_linkedin_url: contact.linkedin_url,
        },
      });
      return res.id;
    },
    async createNote(contactId, body, timestamp) {
      const res = await call("POST", "/crm/v3/objects/notes", {
        properties: { hs_timestamp: timestamp, hs_note_body: body },
        associations: [
          {
            to: { id: contactId },
            types: [
              {
                associationCategory: "HUBSPOT_DEFINED",
                associationTypeId: NOTE_TO_CONTACT,
              },
            ],
          },
        ],
      });
      return res.id;
    },
    async updateNote(noteId, body, timestamp) {
      await call(
        "PATCH",
        `/crm/v3/objects/notes/${encodeURIComponent(noteId)}`,
        { properties: { hs_timestamp: timestamp, hs_note_body: body } },
      );
    },
  };
}

/**
 * Logs one record to HubSpot. `state` is what was remembered from earlier syncs
 * of this conversation ({contactId, noteId}); the returned `state` replaces it.
 */
export async function sendToHubSpot(
  { hubspot, createMissing = false },
  record,
  state = {},
) {
  let contactId = state.contactId ?? null;
  let created = false;
  if (!contactId) {
    if (!record.contact.linkedin_slug)
      throw new CrmError(
        "This person has no public LinkedIn profile address to match on",
        { code: "no_match" },
      );
    const hits = await hubspot.findContacts(record.contact.linkedin_slug);
    if (hits.length > 1) {
      throw new CrmError(
        `${hits.length} HubSpot contacts share this LinkedIn URL. Merge them in HubSpot, then log again.`,
        { code: "ambiguous" },
      );
    }
    if (hits.length === 1) contactId = hits[0].id;
    else if (createMissing) {
      contactId = await hubspot.createContact(record.contact);
      created = true;
    } else {
      throw new CrmError(
        `No HubSpot contact has the LinkedIn URL ${record.contact.linkedin_url}`,
        { code: "no_match" },
      );
    }
  }
  const body = noteBodyFor(record);
  const timestamp = record.conversation.latest_message_at ?? record.synced_at;
  let noteId = state.noteId ?? null;
  if (noteId) {
    try {
      await hubspot.updateNote(noteId, body, timestamp);
    } catch (err) {
      if (err.code !== "not_found") throw err;
      noteId = null; // The note was deleted in HubSpot; write a fresh one.
    }
  }
  if (!noteId) noteId = await hubspot.createNote(contactId, body, timestamp);
  return {
    destination: "hubspot",
    detail: created
      ? "Created the contact and logged a note"
      : "Note updated on the matching contact",
    state: { contactId, noteId },
  };
}

/** Routes a record to whichever destination is chosen in Settings. */
export async function deliver(
  crm,
  record,
  previousState,
  fetchImpl = globalThis.fetch,
) {
  if (crm.destination === "webhook")
    return sendToWebhook({ url: crm.webhookUrl, fetchImpl }, record);
  if (crm.destination === "hubspot") {
    if (!crm.hubspotToken)
      throw new CrmError("Add your HubSpot access token in Settings first", {
        code: "config",
      });
    const hubspot = createHubSpot({ token: crm.hubspotToken, fetchImpl });
    return sendToHubSpot(
      { hubspot, createMissing: crm.hubspotCreateMissing },
      record,
      previousState,
    );
  }
  throw new CrmError(
    "Choose where conversations should be logged in Settings first",
    { code: "config" },
  );
}
