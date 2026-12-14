// Drop-in backend for the Tern mail app: makes the Plover extension's LinkedIn
// inbox look like one more mail account.
//
//   import { createPloverBackend } from './plover-backend.js';
//   const linkedin = createPloverBackend({ extensionId: '<id shown on chrome://extensions>' });
//   await linkedin.account();   // { address: { name, email }, backend: 'plover-linkedin' }
//
// It implements the four calls Tern's backends expose: account(), sync(cursor),
// message(id) and applyOps(ops). Every call is forwarded to the extension,
// which does the work; this file holds no LinkedIn logic of its own.
//
// Requirements: Tern must be running as a web page in the same Chrome profile
// where Plover is installed, on http://localhost or http://127.0.0.1, and that
// exact address must be listed under "Tern connection" in Plover's Settings.

export class PloverUnavailable extends Error {
  constructor(message, code = "unavailable") {
    super(message);
    this.name = "PloverUnavailable";
    this.code = code;
  }
}

export function createPloverBackend({
  extensionId,
  runtime = globalThis.chrome?.runtime,
}) {
  function call(request) {
    if (!runtime?.sendMessage) {
      return Promise.reject(
        new PloverUnavailable(
          "This page cannot reach browser extensions. Open Tern in Chrome on http://localhost.",
        ),
      );
    }
    return new Promise((resolve, reject) => {
      runtime.sendMessage(extensionId, request, (reply) => {
        if (runtime.lastError || !reply) {
          return reject(
            new PloverUnavailable(
              `Plover did not answer (${runtime.lastError?.message ?? "no reply"}). Is the extension installed and enabled?`,
            ),
          );
        }
        if (!reply.ok)
          return reject(
            new PloverUnavailable(
              reply.error?.message ?? "Plover refused the request",
              reply.error?.code,
            ),
          );
        resolve(reply.value);
      });
    });
  }
  return {
    account: () => call({ method: "account" }),
    sync: (cursor) => call({ method: "sync", cursor }),
    message: (id) => call({ method: "message", id }),
    applyOps: (ops) => call({ method: "applyOps", ops }),
  };
}
