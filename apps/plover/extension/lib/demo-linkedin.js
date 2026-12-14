// An in-memory stand-in for LinkedIn's messaging endpoints.
//
// It answers the same URLs, with the same response shapes, that linkedin.js
// asks for. It powers Demo mode (no LinkedIn account involved) and the tests.
// Every person and message in here is invented.

import { LinkedInError } from "./linkedin.js";

const ME = {
  key: "ACoAADemoSelf0000000000000000000000000",
  memberId: "900000001",
  first: "Sam",
  last: "Rivers",
  headline: "Founder at Northwind Studio",
  slug: "sam-rivers-demo",
};

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** [slug, first, last, headline] */
const PEOPLE = [
  ["priya-raman-demo", "Priya", "Raman", "VP Sales at Lumen Freight"],
  [
    "marcus-oyelaran-demo",
    "Marcus",
    "Oyelaran",
    "Head of Revenue Operations at Calloway",
  ],
  ["ingrid-solberg-demo", "Ingrid", "Solberg", "Chief of Staff at Fjordline"],
  ["tomas-vega-demo", "Tomás", "Vega", "Founder, Vega & Hart"],
  [
    "hannah-whitlock-demo",
    "Hannah",
    "Whitlock",
    "Director of Enablement at Brightwater",
  ],
  ["dev-malhotra-demo", "Dev", "Malhotra", "Account Executive at Parallel"],
  ["aiko-tanaka-demo", "Aiko", "Tanaka", "Marketing Lead at Kumo Labs"],
  ["george-abara-demo", "George", "Abara", "Sales Manager at Tidewater Supply"],
  ["lena-fischer-demo", "Lena", "Fischer", "Talent Partner at Atlas Search"],
  ["ruth-okafor-demo", "Ruth", "Okafor", "COO at Meridian Health Partners"],
  ["caleb-stone-demo", "Caleb", "Stone", "Regional Director at Harbor & Pine"],
  ["noor-haddad-demo", "Noor", "Haddad", "Partnerships at Quill"],
];

/**
 * Each thread: who, flags, and messages as [minutesAgo, fromMe, text | {audio: seconds}].
 * `unread` counts trailing inbound messages the owner has not read.
 */
const THREADS = [
  {
    who: [0],
    unread: 1,
    msgs: [
      [
        (3 * DAY) / MIN,
        true,
        "Priya, great meeting you at the logistics roundtable. Did the forecasting idea land with your team?",
      ],
      [26 * 60, false, "It did. Two of my regional leads want to see it."],
      [38, false, "Could you do Thursday at 2pm for a walkthrough?"],
    ],
  },
  {
    who: [1],
    unread: 2,
    msgs: [
      [
        (5 * DAY) / MIN,
        true,
        "Marcus, saw your post on pipeline hygiene. We built a short checklist for exactly that. Want it?",
      ],
      [95, false, "Yes please, send it over."],
      [92, false, "Also, do you work with teams under 20 reps?"],
    ],
  },
  {
    who: [2],
    unread: 0,
    starred: true,
    msgs: [
      [
        (9 * DAY) / MIN,
        false,
        "Sam, following up from the intro Tomás made. We are reviewing coaching vendors this quarter.",
      ],
      [
        (8 * DAY) / MIN,
        true,
        "Thanks Ingrid. Happy to share how we would approach it. What does your timeline look like?",
      ],
      [
        (7 * DAY) / MIN,
        false,
        "Decision by end of January. Proposal by the 10th would be ideal.",
      ],
      [(6 * DAY) / MIN, true, "Perfect, you will have it by the 8th."],
    ],
  },
  {
    who: [3],
    unread: 0,
    msgs: [
      [(2 * DAY) / MIN, false, { audio: 14 }],
      [
        (2 * DAY) / MIN - 5,
        false,
        "Left you a quick voice note. Short version: intro to Ingrid is done.",
      ],
      [47 * 60, true, "Got it, thank you. I owe you a coffee."],
    ],
  },
  {
    who: [4],
    unread: 1,
    msgs: [
      [
        4 * 60,
        false,
        "Hi Sam, we met briefly at the Denver workshop. I would love to compare notes on onboarding new reps.",
      ],
    ],
  },
  {
    who: [5],
    unread: 0,
    msgs: [
      [(12 * DAY) / MIN, true, "Dev, congrats on the new role at Parallel!"],
      [
        (11 * DAY) / MIN,
        false,
        "Thanks Sam! Settling in. Let us catch up in the new year.",
      ],
      [(11 * DAY) / MIN - 30, true, "Deal. I will ping you in January."],
    ],
  },
  {
    who: [6],
    unread: 0,
    msgs: [
      [
        20 * 60,
        true,
        "Aiko, would your team be open to a joint webinar in February?",
      ],
      [
        19 * 60,
        false,
        "Possibly. Send me a one-paragraph outline and I will take it to our content lead.",
      ],
      [18 * 60, true, "Will do, by tomorrow."],
    ],
  },
  {
    who: [7],
    unread: 1,
    msgs: [
      [
        (15 * DAY) / MIN,
        true,
        "George, checking whether the Q1 kickoff date is fixed yet.",
      ],
      [6 * 60, false, "Locked for January 19. Can you hold the morning slot?"],
    ],
  },
  {
    who: [8],
    unread: 1,
    inmail: true,
    subject: "Opportunity: Head of Sales Coaching",
    msgs: [
      [
        30 * 60,
        false,
        "Hello Sam, I am recruiting for a Head of Sales Coaching role and your background stood out. Open to a conversation?",
      ],
    ],
  },
  {
    who: [9],
    unread: 0,
    archived: true,
    msgs: [
      [
        (40 * DAY) / MIN,
        true,
        "Ruth, thank you for the time today. Recap attached to the email.",
      ],
      [(39 * DAY) / MIN, false, "Appreciated. Talk in the spring."],
    ],
  },
  {
    who: [10],
    unread: 0,
    archived: true,
    msgs: [
      [(60 * DAY) / MIN, false, "Thanks for connecting, Sam."],
      [(60 * DAY) / MIN - 10, true, "Likewise, Caleb."],
    ],
  },
  {
    who: [11, 3],
    unread: 0,
    title: "Quill x Northwind intro",
    msgs: [
      [
        (3 * DAY) / MIN,
        false,
        "Looping you both in. Tomás, Sam is the person I mentioned.",
      ],
      [
        (3 * DAY) / MIN - 20,
        true,
        "Thanks Noor. Tomás, good to be connected here too.",
      ],
    ],
  },
];

const REPLIES = [
  "Sounds good, thank you!",
  "Let me check with the team and come back to you.",
  "That works. Talk soon.",
  "Great, appreciate the quick reply.",
];

function b64(s) {
  return globalThis.btoa(unescape(encodeURIComponent(s)));
}
function unb64(s) {
  return decodeURIComponent(escape(globalThis.atob(s)));
}

/** A one-second tone as a WAV data URI, so demo voice messages can be played. */
function toneDataUri(seconds = 1) {
  const rate = 8000;
  const n = rate * seconds;
  const bytes = new Uint8Array(44 + n);
  const view = new DataView(bytes.buffer);
  const put = (off, s) =>
    [...s].forEach((c, i) => view.setUint8(off + i, c.charCodeAt(0)));
  put(0, "RIFF");
  view.setUint32(4, 36 + n, true);
  put(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  put(36, "data");
  view.setUint32(40, n, true);
  for (let i = 0; i < n; i++) {
    const fade = Math.min(1, i / 400, (n - i) / 400);
    view.setUint8(
      44 + i,
      128 + Math.round(40 * fade * Math.sin((2 * Math.PI * 330 * i) / rate)),
    );
  }
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return `data:audio/wav;base64,${globalThis.btoa(bin)}`;
}

export function createDemoLinkedIn({
  origin = "https://www.linkedin.com",
  now = () => Date.now(),
  autoReplyMs = 0,
  setTimer = globalThis.setTimeout,
} = {}) {
  const meUrn = `urn:li:fsd_profile:${ME.key}`;
  const people = PEOPLE.map(([slug, first, last, headline], i) => ({
    key: `ACoAADemo${String(i).padStart(4, "0")}${"x".repeat(25)}`,
    memberId: String(100000 + i),
    slug,
    first,
    last,
    headline,
  }));
  const t0 = now();
  let seq = 0;
  const uploads = new Map();
  const log = [];

  const participant = (p) => ({
    backendUrn: `urn:li:member:${p.memberId}`,
    hostIdentityUrn: `urn:li:fsd_profile:${p.key}`,
    participantType: {
      member: {
        firstName: { text: p.first },
        lastName: { text: p.last },
        headline: { text: p.headline },
        profileUrl: `https://www.linkedin.com/in/${p.slug}`,
        profilePicture: null,
        distance: "DISTANCE_1",
      },
    },
  });

  function makeMessage(
    thread,
    { at, fromMe, sender, text = "", audio = null },
  ) {
    const id = `2-${b64(`${at}-${seq++}`)}`;
    const who = fromMe ? ME : sender;
    return {
      entityUrn: `urn:li:msg_message:(${meUrn},${id})`,
      backendConversationUrn: `urn:li:messagingThread:${thread.key}`,
      sender: participant(who),
      body: { text, attributes: [] },
      deliveredAt: at,
      messageBodyRenderFormat: "DEFAULT",
      reactionSummaries: [],
      renderContent: audio ? [{ audio }] : [],
    };
  }

  const threads = THREADS.map((spec, i) => {
    const members = spec.who.map((n) => people[n]);
    const thread = {
      key: `2-${b64(`demo-thread-${i}`)}`,
      members,
      categories: new Set([spec.archived ? "ARCHIVE" : "INBOX"]),
      title: spec.title ?? "",
      subject: spec.subject ?? "",
      unreadCount: spec.unread ?? 0,
      readOnly: false,
      messages: [],
    };
    if (spec.starred) thread.categories.add("STARRED");
    if (spec.inmail) thread.categories.add("INMAIL");
    thread.urn = `urn:li:msg_conversation:(${meUrn},${thread.key})`;
    for (const [minutesAgo, fromMe, content] of spec.msgs) {
      const at = Math.round(t0 - minutesAgo * MIN);
      thread.messages.push(
        typeof content === "string"
          ? makeMessage(thread, {
              at,
              fromMe,
              sender: members[0],
              text: content,
            })
          : makeMessage(thread, {
              at,
              fromMe,
              sender: members[0],
              audio: { url: toneDataUri(1), duration: content.audio * 1000 },
            }),
      );
    }
    thread.createdAt = thread.messages[0].deliveredAt;
    return thread;
  });

  const byUrn = (urn) =>
    threads.find(
      (t) =>
        t.urn === urn ||
        urn.endsWith(`,${t.key})`) ||
        urn.endsWith(`:${t.key}`),
    );
  const lastActivity = (t) => t.messages.at(-1).deliveredAt;
  const meParticipant = participant(ME);

  const conversationJson = (t) => ({
    entityUrn: t.urn,
    backendUrn: `urn:li:messagingThread:${t.key}`,
    categories: [...t.categories],
    disabledFeatures: t.readOnly ? [{ disabledFeature: "REPLY" }] : [],
    conversationParticipants: [meParticipant, ...t.members.map(participant)],
    notificationStatus: "ACTIVE",
    lastActivityAt: lastActivity(t),
    createdAt: t.createdAt,
    lastReadAt: t.unreadCount ? 0 : lastActivity(t),
    unreadCount: t.unreadCount,
    title: t.title || null,
    messages: {
      elements: [{ ...t.messages.at(-1), subject: t.subject || null }],
    },
  });

  const param = (query, name) => {
    const m = new RegExp(`${name}:([^,)]+)`).exec(query);
    return m ? decodeURIComponent(m[1]) : null;
  };

  function graphql(url) {
    const query = url.search;
    const queryId = url.searchParams.get("queryId") ?? "";
    if (queryId.startsWith("messengerConversations.cee0")) {
      const category = param(query, "category") ?? "INBOX";
      const count = Number(param(query, "count") ?? 25);
      const cursor = param(query, "nextCursor");
      const offset = cursor ? Number(unb64(cursor).split("=")[1]) : 0;
      const all = threads
        .filter((t) =>
          category === "INBOX"
            ? t.categories.has("INBOX")
            : t.categories.has(category),
        )
        .sort((a, b) => lastActivity(b) - lastActivity(a));
      const page = all.slice(offset, offset + count);
      const more = offset + count < all.length;
      return {
        data: {
          messengerConversationsByCategoryQuery: {
            elements: page.map(conversationJson),
            metadata: {
              nextCursor: more ? b64(`offset=${offset + count}`) : null,
            },
          },
        },
      };
    }
    if (queryId.startsWith("messengerConversations.de3c")) {
      const list = /conversationIds:List\(([^)]*)\)/.exec(query)?.[1] ?? "";
      const found = list
        .split(",")
        .map((u) => byUrn(decodeURIComponent(u)))
        .filter(Boolean);
      return {
        data: {
          messengerConversationsByIds: {
            elements: found.map(conversationJson),
          },
        },
      };
    }
    if (queryId.startsWith("messengerMessages.")) {
      const thread = byUrn(param(query, "conversationUrn") ?? "");
      if (!thread)
        throw new LinkedInError("Conversation not found", {
          status: 404,
          code: "not_found",
        });
      const before = param(query, "deliveredAt");
      const pool = before
        ? thread.messages.filter((m) => m.deliveredAt < Number(before))
        : thread.messages;
      const key = before
        ? "messengerMessagesByAnchorTimestamp"
        : "messengerMessagesBySyncToken";
      return { data: { [key]: { elements: pool.slice(-20).reverse() } } };
    }
    throw new LinkedInError(`Demo: unknown query ${queryId}`, {
      status: 400,
      code: "bad_request",
    });
  }

  function receive(thread, text) {
    thread.messages.push(
      makeMessage(thread, {
        at: now(),
        fromMe: false,
        sender: thread.members[0],
        text,
      }),
    );
    thread.unreadCount += 1;
    thread.categories.delete("ARCHIVE");
    thread.categories.add("INBOX");
  }

  function post(url, req) {
    const path = url.pathname;
    const action = url.searchParams.get("action");
    if (
      path.endsWith("/voyagerMessagingDashMessengerMessages") &&
      action === "createMessage"
    ) {
      const thread = byUrn(req.body?.message?.conversationUrn ?? "");
      if (!thread)
        throw new LinkedInError("Conversation not found", {
          status: 404,
          code: "not_found",
        });
      if (thread.readOnly)
        throw new LinkedInError("Replies are disabled", {
          status: 403,
          code: "forbidden",
        });
      const audioPart = req.body.message.renderContentUnions?.[0]?.audio;
      if (audioPart && !uploads.get(audioPart.assetUrn)?.bytes) {
        throw new LinkedInError("Unknown media asset", {
          status: 422,
          code: "bad_request",
        });
      }
      const message = makeMessage(thread, {
        at: now(),
        fromMe: true,
        text: req.body.message.body.text,
        audio: audioPart
          ? {
              url: audioPart.url || toneDataUri(1),
              duration: audioPart.duration,
            }
          : null,
      });
      thread.messages.push(message);
      thread.unreadCount = 0;
      if (autoReplyMs > 0)
        setTimer(
          () =>
            receive(thread, REPLIES[thread.messages.length % REPLIES.length]),
          autoReplyMs,
        );
      return { value: { ...message, conversationUrn: thread.urn } };
    }
    if (
      path.endsWith("/voyagerMessagingDashMessengerConversations") &&
      (action === "addCategory" || action === "removeCategory")
    ) {
      const { conversationUrns = [], category } = req.body ?? {};
      for (const urn of conversationUrns) {
        const thread = byUrn(urn);
        if (!thread) continue;
        if (category === "ARCHIVE") {
          thread.categories.delete(
            action === "addCategory" ? "INBOX" : "ARCHIVE",
          );
          thread.categories.add(action === "addCategory" ? "ARCHIVE" : "INBOX");
        } else if (action === "addCategory") thread.categories.add(category);
        else thread.categories.delete(category);
      }
      return {};
    }
    if (
      path.endsWith("/voyagerMessagingDashMessengerConversations") &&
      url.search.includes("ids=List(")
    ) {
      for (const [urn, change] of Object.entries(req.body?.entities ?? {})) {
        const thread = byUrn(urn);
        if (thread)
          thread.unreadCount = change?.patch?.$set?.read
            ? 0
            : Math.max(1, thread.unreadCount);
      }
      return { results: {} };
    }
    if (
      path.endsWith("/voyagerVideoDashMediaUploadMetadata") &&
      action === "upload"
    ) {
      const body = req.body;
      const isVoiceRequest =
        body instanceof Uint8Array && body.length === 115 && body[14] === 0x28;
      if (
        !isVoiceRequest ||
        !String(req.headers?.["Content-Type"]).startsWith(
          "application/x-protobuf2",
        )
      ) {
        throw new LinkedInError("Malformed upload request", {
          status: 400,
          code: "bad_request",
        });
      }
      const id = `demo-${uploads.size + 1}`;
      const urn = `urn:li:digitalmediaAsset:${id}`;
      uploads.set(urn, { bytes: null });
      return {
        data: {
          value: {
            urn,
            singleUploadUrl: `${origin}/dms-uploads/demo/${id}`,
            singleUploadHeaders: { "media-type-family": "AUDIO" },
            recipes: ["urn:li:digitalmediaRecipe:voicemessaging-audio"],
          },
        },
      };
    }
    throw new LinkedInError(`Demo: unknown endpoint ${path}`, {
      status: 404,
      code: "not_found",
    });
  }

  async function transport(req) {
    const url = new URL(req.url);
    log.push({ method: req.method, path: url.pathname, search: url.search });
    if (url.origin !== origin)
      throw new LinkedInError("Demo: wrong origin", {
        status: 0,
        code: "network",
      });
    if (req.method === "GET" && url.pathname.endsWith("/voyager/api/me")) {
      return {
        data: { plainId: Number(ME.memberId), premiumSubscriber: false },
        included: [
          {
            entityUrn: `urn:li:fs_miniProfile:${ME.key}`,
            firstName: ME.first,
            lastName: ME.last,
            occupation: ME.headline,
            publicIdentifier: ME.slug,
            picture: null,
          },
        ],
      };
    }
    if (
      req.method === "GET" &&
      url.pathname.endsWith("/voyagerMessagingGraphQL/graphql")
    )
      return graphql(url);
    if (req.method === "POST") return post(url, req);
    if (req.method === "PUT" && url.pathname.startsWith("/dms-uploads/demo/")) {
      const urn = `urn:li:digitalmediaAsset:${url.pathname.split("/").at(-1)}`;
      if (!uploads.has(urn))
        throw new LinkedInError("Unknown upload", {
          status: 404,
          code: "not_found",
        });
      uploads.set(urn, { bytes: req.body });
      return null;
    }
    throw new LinkedInError(`Demo: unsupported ${req.method} ${url.pathname}`, {
      status: 404,
      code: "not_found",
    });
  }

  return {
    transport,
    /** Test hooks: inspect or drive the simulated mailbox. */
    sim: {
      me: ME,
      threads,
      uploads,
      log,
      receive: (index, text) => receive(threads[index], text),
    },
  };
}
