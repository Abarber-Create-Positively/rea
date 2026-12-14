// LinkedIn messaging client.
//
// Pure module: every network call goes through the injected `transport`, so the
// same code runs in the extension, in the in-page demo and in Node tests.
//
// The endpoints and field names below describe LinkedIn's private web API as
// observed in December 2026. LinkedIn does not document or guarantee them, and
// this client has only been exercised against the bundled simulator
// (demo-linkedin.js), not against the live service.

export const QUERY_IDS = {
  conversationsByCategory:
    "messengerConversations.cee0648f17e09c88a360194008a806c5",
  conversationsByIds: "messengerConversations.de3cb2a3e8fe576a5d0908f4e00f64cc",
  messagesBySyncToken: "messengerMessages.29de52858e0fd96b4168ff9be9362b5e",
  messagesByAnchorTimestamp:
    "messengerMessages.cbeff7626f577ed0bb86eee77ca82563",
};

export const VOICE_MAX_MS = 60_000;

export class LinkedInError extends Error {
  constructor(message, { status = 0, code = "unknown" } = {}) {
    super(message);
    this.name = "LinkedInError";
    this.status = status;
    this.code = code;
  }
}

/** RFC 3986 encoding, as LinkedIn's Rest.li variables expect. */
export function encodeUrn(value) {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** Last colon-separated segment of a simple URN ("urn:li:fsd_profile:ABC" -> "ABC"). */
export function urnTail(urn) {
  if (typeof urn !== "string" || !urn) return "";
  return urn.split(":").at(-1) ?? "";
}

/** Thread key from "urn:li:msg_conversation:(urn:li:fsd_profile:ME,THREAD)". */
export function threadKeyOf(conversationUrn) {
  if (typeof conversationUrn !== "string") return "";
  const m = /\(urn:li:[a-z_]+:[^,]+,(.+)\)$/i.exec(conversationUrn);
  return m ? m[1] : urnTail(conversationUrn);
}

function text(v) {
  return typeof v === "string" ? v : typeof v?.text === "string" ? v.text : "";
}

function pictureUrl(vector, width = 100) {
  const artifacts = vector?.artifacts;
  if (!vector?.rootUrl || !Array.isArray(artifacts) || artifacts.length === 0)
    return "";
  const pick = artifacts.find((a) => a.width === width) ?? artifacts.at(-1);
  return vector.rootUrl + (pick?.fileIdentifyingUrlPathSegment ?? "");
}

function slugFromProfileUrl(url, fallback) {
  try {
    const last = new URL(url).pathname.split("/").filter(Boolean).at(-1);
    return last ? decodeURIComponent(last) : fallback;
  } catch {
    return fallback;
  }
}

export function normalizeParticipant(raw) {
  const key = urnTail(raw?.hostIdentityUrn);
  if (!key || key === "UNKNOWN") return null;
  const member = raw.participantType?.member;
  const org = raw.participantType?.organization;
  if (member) {
    const firstName = text(member.firstName).trim();
    const lastName = text(member.lastName).trim();
    const slug = slugFromProfileUrl(member.profileUrl, key);
    return {
      key,
      memberId: urnTail(raw.backendUrn),
      kind: "member",
      firstName,
      lastName,
      fullName:
        [firstName, lastName].filter(Boolean).join(" ") || "LinkedIn Member",
      headline: text(member.headline),
      picture: pictureUrl(member.profilePicture),
      slug,
      profileUrl: `https://www.linkedin.com/in/${encodeURIComponent(slug)}`,
    };
  }
  if (org) {
    const name = text(org.name);
    return {
      key,
      memberId: urnTail(raw.backendUrn),
      kind: "organization",
      firstName: name,
      lastName: "",
      fullName: name || "LinkedIn Page",
      headline: text(org.tagline),
      picture: pictureUrl(org.logo),
      slug: "",
      profileUrl: "",
    };
  }
  return null;
}

export function normalizeMessage(me, raw) {
  if (!raw?.entityUrn) return null;
  const author = urnTail(raw.sender?.hostIdentityUrn);
  const base = {
    id: raw.entityUrn,
    conversationId: threadKeyOf(
      raw.backendConversationUrn ?? raw.conversation?.entityUrn ?? "",
    ),
    author,
    self: author === me.key,
    ts: Number(raw.deliveredAt) || 0,
    text: text(raw.body),
    edited: raw.messageBodyRenderFormat === "EDITED",
    kind: "text",
  };
  if (raw.messageBodyRenderFormat === "RECALLED")
    return { ...base, kind: "recalled", text: "" };
  if (raw.messageBodyRenderFormat === "SYSTEM")
    return { ...base, kind: "system", author: "", self: false };
  for (const part of raw.renderContent ?? []) {
    if (part?.audio?.url) {
      return {
        ...base,
        kind: "audio",
        audio: {
          url: part.audio.url,
          durationMs: Number(part.audio.duration) || 0,
        },
      };
    }
    if (part?.file?.url) {
      const f = part.file;
      return {
        ...base,
        kind: f.mediaType?.startsWith("image") ? "image" : "file",
        file: {
          name: f.name ?? "attachment",
          url: f.url,
          mediaType: f.mediaType ?? "",
          byteSize: Number(f.byteSize) || 0,
        },
      };
    }
    if (part?.vectorImage?.rootUrl) {
      return {
        ...base,
        kind: "image",
        file: {
          name: "image",
          url: part.vectorImage.rootUrl,
          mediaType: "image/*",
          byteSize: 0,
        },
      };
    }
    if (part?.video)
      return { ...base, kind: "other", text: base.text || "[video]" };
  }
  if (!base.text && (raw.renderContent?.length ?? 0) > 0)
    return { ...base, kind: "other", text: "[attachment]" };
  return base;
}

export function normalizeConversation(me, raw) {
  if (!raw?.entityUrn) return null;
  const people = (raw.conversationParticipants ?? [])
    .map(normalizeParticipant)
    .filter(Boolean);
  const others = people.filter((p) => p.key !== me.key);
  const messages = (raw.messages?.elements ?? [])
    .map((m) =>
      normalizeMessage(me, { backendConversationUrn: raw.entityUrn, ...m }),
    )
    .filter(Boolean)
    .sort((a, b) => a.ts - b.ts);
  const last = messages.at(-1) ?? null;
  const categories = Array.isArray(raw.categories) ? raw.categories : [];
  return {
    conversation: {
      id: threadKeyOf(raw.entityUrn),
      urn: raw.entityUrn,
      categories,
      archived: categories.includes("ARCHIVE"),
      starred: categories.includes("STARRED"),
      inmail: categories.includes("INMAIL"),
      muted: raw.notificationStatus === "MUTE",
      readOnly: (raw.disabledFeatures ?? []).some(
        (f) => f?.disabledFeature === "REPLY",
      ),
      group: others.length > 1,
      participants: others.map((p) => p.key),
      title: text(raw.title),
      unreadCount: Number(raw.unreadCount) || 0,
      lastActivityAt: Number(raw.lastActivityAt) || 0,
      createdAt: Number(raw.createdAt) || 0,
      lastReadAt: Number(raw.lastReadAt) || 0,
      lastMessageId: last?.id ?? null,
      lastFromSelf: last ? last.self : null,
      preview: last ? previewOf(last) : "",
    },
    participants: others,
    messages,
  };
}

export function previewOf(message) {
  switch (message.kind) {
    case "audio":
      return "Voice message";
    case "image":
      return message.text || "Image";
    case "file":
      return message.text || `File: ${message.file?.name ?? ""}`.trim();
    case "recalled":
      return "Message deleted";
    default:
      return message.text.replace(/\s+/g, " ").trim();
  }
}

function normalizeMe(payload) {
  const mini =
    payload?.miniProfile ??
    payload?.included?.find?.((x) => x?.publicIdentifier) ??
    payload?.included?.[0];
  const plainId = payload?.plainId ?? payload?.data?.plainId;
  const key = urnTail(mini?.entityUrn ?? mini?.dashEntityUrn);
  if (!key)
    throw new LinkedInError(
      "LinkedIn did not return a profile. Are you signed in?",
      { status: 401, code: "signed_out" },
    );
  const vector =
    mini.picture?.["com.linkedin.common.VectorImage"] ?? mini.picture;
  return {
    key,
    memberId: plainId == null ? "" : String(plainId),
    firstName: mini.firstName ?? "",
    lastName: mini.lastName ?? "",
    fullName: [mini.firstName, mini.lastName].filter(Boolean).join(" "),
    headline: mini.occupation ?? "",
    slug: mini.publicIdentifier ?? "",
    picture: pictureUrl(vector),
  };
}

/** Hex helpers for the binary upload-metadata request. */
function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++)
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function asciiToHex(s) {
  return Array.from(s, (c) =>
    c.charCodeAt(0).toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * Body of the "give me an upload slot for a voice message" request.
 *
 * LinkedIn's web client has no voice-message upload; the mobile clients ask for
 * one with a Rest.li protobuf2 body that references a server-side symbol table
 * ("voyager-20190"). The bytes around the file name are those symbol references
 * and cannot be derived without that table, so they are reproduced verbatim.
 * The layout fixes the file name at 40 bytes: a 36-character id plus ".m4a".
 */
export function voiceUploadRequestBody(baseName) {
  if (!/^[A-Za-z0-9-]{36}$/.test(baseName)) {
    throw new LinkedInError("Voice file name must be a 36-character id", {
      code: "invalid",
    });
  }
  return hexToBytes(
    `000503bf800105caee01039d051428${asciiToHex(baseName)}2e6d3461` +
      "140f6861734f7665726c6179496d616765" +
      "0903821f038f1f" +
      "142164697361626c6553796e6368726f6e6f757355706c6f61644d656368616e69736d08",
  );
}

export function createLinkedIn({
  transport,
  origin = "https://www.linkedin.com",
}) {
  const api = `${origin}/voyager/api`;
  const graphql = (queryId, variables) =>
    `${api}/voyagerMessagingGraphQL/graphql?queryId=${queryId}&variables=(${variables})`;
  const mailbox = (me) =>
    `mailboxUrn:${encodeUrn(`urn:li:fsd_profile:${me.key}`)}`;
  const get = (url, accept = "application/graphql") =>
    transport({ method: "GET", url, accept });
  const post = (url, body, extra = {}) =>
    transport({
      method: "POST",
      url,
      accept: "application/json",
      body,
      ...extra,
    });

  function collect(me, elements) {
    const conversations = [];
    const participants = new Map();
    const messages = [];
    for (const el of elements ?? []) {
      const n = normalizeConversation(me, el);
      if (!n) continue;
      conversations.push(n.conversation);
      for (const p of n.participants) participants.set(p.key, p);
      messages.push(...n.messages);
    }
    return {
      conversations,
      participants: [...participants.values()],
      messages,
    };
  }

  return {
    origin,

    async me() {
      return normalizeMe(
        await get(`${api}/me`, "application/vnd.linkedin.normalized+json+2.1"),
      );
    },

    /** One page of conversations in a LinkedIn folder (INBOX, ARCHIVE, ...), newest first. */
    async listConversations(
      me,
      { category = "INBOX", nextCursor = null, count = 25 } = {},
    ) {
      const vars = [
        `query:(predicateUnions:List((conversationCategoryPredicate:(category:${category}))))`,
        `count:${count}`,
        mailbox(me),
        nextCursor ? `nextCursor:${encodeUrn(nextCursor)}` : "",
      ].filter(Boolean);
      const res = await get(
        graphql(QUERY_IDS.conversationsByCategory, vars.join(",")),
      );
      const page = res?.data?.messengerConversationsByCategoryQuery ?? {};
      return {
        ...collect(me, page.elements),
        nextCursor: page.metadata?.nextCursor ?? null,
      };
    },

    async getConversation(me, conversationUrn) {
      const res = await get(
        graphql(
          QUERY_IDS.conversationsByIds,
          `conversationIds:List(${encodeUrn(conversationUrn)}),count:1`,
        ),
      );
      const out = collect(me, res?.data?.messengerConversationsByIds?.elements);
      return {
        conversation: out.conversations[0] ?? null,
        participants: out.participants,
        messages: out.messages,
      };
    },

    /** Most recent messages, or the 20 before `before` (a timestamp) for older history. */
    async listMessages(me, conversationUrn, { before = null } = {}) {
      const res = before
        ? await get(
            graphql(
              QUERY_IDS.messagesByAnchorTimestamp,
              [
                `deliveredAt:${before}`,
                `conversationUrn:${encodeUrn(conversationUrn)}`,
                "countBefore:20",
                "countAfter:0",
              ].join(","),
            ),
          )
        : await get(
            graphql(
              QUERY_IDS.messagesBySyncToken,
              `conversationUrn:${encodeUrn(conversationUrn)}`,
            ),
          );
      const data = res?.data ?? {};
      const elements =
        (
          data.messengerMessagesByAnchorTimestamp ??
          data.messengerMessagesBySyncToken
        )?.elements ?? [];
      return elements
        .map((m) =>
          normalizeMessage(me, {
            backendConversationUrn: conversationUrn,
            ...m,
          }),
        )
        .filter(Boolean)
        .sort((a, b) => a.ts - b.ts);
    },

    /** Sends text and/or one uploaded attachment into an existing conversation. */
    async sendMessage(
      me,
      conversationUrn,
      { text: body = "", voice = null } = {},
    ) {
      if (!body.trim() && !voice)
        throw new LinkedInError("Nothing to send", { code: "invalid" });
      const token = globalThis.crypto.randomUUID();
      const renderContentUnions = voice
        ? [
            {
              audio: {
                assetUrn: voice.assetUrn,
                duration: Math.max(1000, Math.ceil(voice.durationMs)),
                url: voice.previewUrl ?? "",
              },
            },
          ]
        : [];
      const res = await post(
        `${api}/voyagerMessagingDashMessengerMessages?action=createMessage`,
        {
          dedupeByClientGeneratedToken: false,
          mailboxUrn: `urn:li:fsd_profile:${me.key}`,
          trackingId: token.replaceAll("-", "").slice(4, 20),
          message: {
            body: { attributes: [], text: body },
            conversationUrn,
            originToken: token,
            renderContentUnions,
          },
        },
      );
      return res?.value ?? null;
    },

    /** Adds or removes a LinkedIn folder/flag: ARCHIVE or STARRED. */
    async setCategory(conversationUrns, category, on) {
      if (!conversationUrns.length) return;
      await post(
        `${api}/voyagerMessagingDashMessengerConversations?action=${on ? "addCategory" : "removeCategory"}`,
        { conversationUrns, category },
      );
    },

    async markRead(conversationUrns, read) {
      if (!conversationUrns.length) return;
      const entities = Object.fromEntries(
        conversationUrns.map((u) => [u, { patch: { $set: { read } } }]),
      );
      await post(
        `${api}/voyagerMessagingDashMessengerConversations?ids=List(${conversationUrns.map(encodeUrn).join(",")})`,
        { entities },
      );
    },

    /**
     * Uploads an .m4a recording and returns what sendMessage needs.
     * @param {Uint8Array} bytes AAC audio in an MP4 container.
     */
    async uploadVoice(bytes, { durationMs, previewUrl = "" }) {
      if (durationMs > VOICE_MAX_MS + 500)
        throw new LinkedInError("Voice messages are limited to 60 seconds", {
          code: "invalid",
        });
      const name = globalThis.crypto.randomUUID().toUpperCase();
      const meta = await transport({
        method: "POST",
        url: `${api}/voyagerVideoDashMediaUploadMetadata?action=upload`,
        accept: "application/vnd.linkedin.normalized+json+2.1",
        body: voiceUploadRequestBody(name),
        headers: {
          "Content-Type": "application/x-protobuf2; symbol-table=voyager-20190",
          "X-RestLi-Method": "ACTION",
          "X-Restli-Symbol-Table-Name": "voyager-20190",
        },
      });
      const slot = meta?.data?.value ?? meta?.value;
      if (!slot?.urn || !slot?.singleUploadUrl) {
        throw new LinkedInError(
          "LinkedIn did not return an upload slot for the voice message",
          { code: "upload_slot" },
        );
      }
      if (
        !slot.recipes?.some?.((r) => String(r).includes("voicemessaging-audio"))
      ) {
        // Not fatal: the asset may still be accepted, but it is not what we asked for.
        console.warn(
          "[plover] upload slot is not a voice-message slot",
          slot.recipes,
        );
      }
      await transport({
        method: "PUT",
        url: slot.singleUploadUrl,
        accept: "*/*",
        body: bytes,
        headers: {
          "Content-Type": "application/octet-stream",
          ...(slot.singleUploadHeaders ?? {}),
        },
        expect: "none",
      });
      return { assetUrn: slot.urn, durationMs, previewUrl };
    },
  };
}
