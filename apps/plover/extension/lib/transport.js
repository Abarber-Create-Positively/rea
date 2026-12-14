// The real connection to LinkedIn, used only inside the browser extension.
//
// Requests go out from this extension's own page with the cookies of the
// LinkedIn session already open in this browser. Nothing is sent anywhere else,
// and the session cookie itself is never read or stored: only the anti-forgery
// token (JSESSIONID), which LinkedIn requires echoed back as a header.

import { LinkedInError } from "./linkedin.js";

const HEADER_RULE_ID = 1;
const MIN_GAP_MS = 350;

/**
 * LinkedIn rejects API calls that carry a foreign Origin header. This rule
 * removes that header, and only from requests this extension itself makes to
 * LinkedIn; it does not touch LinkedIn tabs or any other site.
 */
export async function ensureHeaderRule(origin) {
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [HEADER_RULE_ID],
    addRules: [
      {
        id: HEADER_RULE_ID,
        priority: 1,
        action: {
          type: "modifyHeaders",
          requestHeaders: [{ header: "Origin", operation: "remove" }],
        },
        condition: {
          urlFilter: `|${origin}/`,
          initiatorDomains: [chrome.runtime.id],
          resourceTypes: ["xmlhttprequest"],
        },
      },
    ],
  });
}

function codeFor(status) {
  if (status === 401 || status === 403) return "signed_out";
  if (status === 429) return "rate_limited";
  if (status === 999) return "blocked"; // LinkedIn's "we think you are a robot" answer.
  if (status === 404) return "not_found";
  return status >= 500 ? "server" : "rejected";
}

export function createExtensionTransport({ origin }) {
  let ready = null;
  let queue = Promise.resolve();
  let lastAt = 0;

  async function csrfToken() {
    const cookie = await chrome.cookies.get({
      url: `${origin}/`,
      name: "JSESSIONID",
    });
    if (!cookie?.value)
      throw new LinkedInError(
        "You are not signed in to LinkedIn in this browser",
        { status: 401, code: "signed_out" },
      );
    return cookie.value.replaceAll('"', "");
  }

  async function send(req) {
    if (new URL(req.url).origin !== origin)
      throw new LinkedInError(
        "Refusing to send a LinkedIn request to another site",
        { code: "invalid" },
      );
    ready ??= ensureHeaderRule(origin);
    await ready;
    const binary = req.body instanceof Uint8Array || req.body instanceof Blob;
    const headers = {
      Accept: req.accept,
      "Csrf-Token": await csrfToken(),
      "X-Restli-Protocol-Version": "2.0.0",
      ...(req.body !== undefined && !binary
        ? { "Content-Type": "text/plain;charset=UTF-8" }
        : {}),
      ...req.headers,
    };
    let res;
    try {
      res = await fetch(req.url, {
        method: req.method,
        headers,
        body:
          req.body === undefined
            ? undefined
            : binary
              ? req.body
              : JSON.stringify(req.body),
        credentials: "include",
        redirect: "error", // A redirect means a sign-in or checkpoint page, not data.
      });
    } catch (cause) {
      throw new LinkedInError(
        `Could not reach LinkedIn (${cause?.message ?? "network error"})`,
        { code: "network" },
      );
    }
    if (!res.ok)
      throw new LinkedInError(`LinkedIn answered with HTTP ${res.status}`, {
        status: res.status,
        code: codeFor(res.status),
      });
    if (req.expect === "none" || res.status === 204) return null;
    const text = await res.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      throw new LinkedInError(
        "LinkedIn sent something that is not data (possibly a sign-in page)",
        { code: "signed_out" },
      );
    }
  }

  /** One request at a time, with a short pause between them. */
  return (req) => {
    const run = queue.then(async () => {
      const wait = lastAt + MIN_GAP_MS - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      try {
        return await send(req);
      } finally {
        lastAt = Date.now();
      }
    });
    queue = run.catch(() => {});
    return run;
  };
}
