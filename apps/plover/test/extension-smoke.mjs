// Loads the real extension into Chromium and points it at a local stand-in for
// LinkedIn (an HTTP server that checks cookies and headers the way LinkedIn does
// and answers with the practice data). This exercises what the practice mode
// cannot: the extension's permissions, cookie handling, the Origin-header rule,
// binary uploads, and the Tern connection.
//
//   node test/extension-smoke.mjs
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { createDemoLinkedIn } from "../extension/lib/demo-linkedin.js";
import { serve } from "./serve.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const CSRF = "ajax:4815162342";
const seen = {
  requests: 0,
  withOrigin: [],
  badCsrf: 0,
  noCookie: 0,
  contentTypes: new Set(),
  restliMethod: null,
};

// --- The stand-in LinkedIn -------------------------------------------------
let demo;
const fake = createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks);
  seen.requests += 1;
  if (req.headers.origin)
    seen.withOrigin.push(`${req.method} ${req.url.split("?")[0]}`);
  if (!String(req.headers.cookie ?? "").includes(`JSESSIONID="${CSRF}"`))
    seen.noCookie += 1;
  if (req.headers["csrf-token"] !== CSRF) {
    seen.badCsrf += 1;
    return void res.writeHead(403).end("CSRF check failed");
  }
  if (req.headers.origin) return void res.writeHead(403).end("Foreign origin"); // As LinkedIn does.
  if (req.headers["content-type"])
    seen.contentTypes.add(req.headers["content-type"]);
  if (req.headers["x-restli-method"])
    seen.restliMethod = req.headers["x-restli-method"];
  const binary =
    req.method === "PUT" ||
    String(req.headers["content-type"]).startsWith("application/x-protobuf2");
  try {
    const body =
      raw.length === 0
        ? undefined
        : binary
          ? new Uint8Array(raw)
          : JSON.parse(raw.toString("utf8"));
    const out = await demo.transport({
      method: req.method,
      url: `${origin}${req.url}`,
      accept: req.headers.accept,
      body,
      headers: { "Content-Type": req.headers["content-type"] },
    });
    res
      .writeHead(out === null ? 201 : 200, {
        "Content-Type": "application/json",
      })
      .end(out === null ? "" : JSON.stringify(out));
  } catch (err) {
    res.writeHead(err.status || 500).end(err.message);
  }
});
await new Promise((ok) => fake.listen(0, "127.0.0.1", ok));
const origin = `http://localhost:${fake.address().port}`;
demo = createDemoLinkedIn({ origin });

// --- A copy of the extension aimed at the stand-in ------------------------
const dir = join(mkdtempSync(join(tmpdir(), "plover-ext-")), "extension");
cpSync(fileURLToPath(new URL("../extension", import.meta.url)), dir, {
  recursive: true,
});
writeFileSync(
  join(dir, "lib/config.js"),
  `export const LINKEDIN_ORIGIN = '${origin}';\n`,
);
const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
manifest.host_permissions = ["http://localhost/*"];
writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));

// A tiny page standing in for Tern, served from localhost.
const ternDir = mkdtempSync(join(tmpdir(), "plover-tern-"));
cpSync(
  fileURLToPath(new URL("../tern/plover-backend.js", import.meta.url)),
  join(ternDir, "plover-backend.js"),
);
writeFileSync(
  join(ternDir, "inbox.html"),
  '<!doctype html><title>Tern stand-in</title><script type="module">import { createPloverBackend } from "./plover-backend.js"; window.createPloverBackend = createPloverBackend;</script>',
);
const tern = await serve(ternDir);

const context = await chromium.launchPersistentContext(
  mkdtempSync(join(tmpdir(), "plover-profile-")),
  {
    channel: "chromium",
    headless: true,
    viewport: { width: 1360, height: 820 },
    args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`],
  },
);
const steps = [];
async function step(name, run) {
  try {
    await run();
    steps.push(`ok   ${name}`);
  } catch (err) {
    steps.push(
      `FAIL ${name}\n     ${String(err.message).split("\n").slice(0, 8).join("\n     ")}`,
    );
  }
}

let page;
let extensionId;
const errors = [];
await step("the extension loads and its background worker starts", async () => {
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent("serviceworker", { timeout: 15000 }));
  extensionId = new URL(worker.url()).host;
  assert.match(extensionId, /^[a-p]{32}$/);
});

await step(
  "signed out: connecting explains that you need to sign in",
  async () => {
    page = await context.newPage();
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`chrome-extension://${extensionId}/inbox.html`);
    await page.locator("#start-live").click();
    await page.waitForFunction(
      () =>
        document.getElementById("sync-status")?.textContent ===
        "Signed out of LinkedIn",
      null,
      { timeout: 15000 },
    );
    assert.equal(seen.requests, 0, "nothing is sent without a session");
  },
);

await step(
  "signed in: conversations arrive using the browser session, with no Origin header sent",
  async () => {
    await context.addCookies([
      { name: "JSESSIONID", value: `"${CSRF}"`, url: origin },
    ]);
    await page.keyboard.press("Shift+R");
    await page.waitForFunction(
      () => document.querySelectorAll(".row").length === 9,
      null,
      { timeout: 15000 },
    );
    assert.equal(seen.badCsrf, 0);
    assert.equal(seen.noCookie, 0);
    assert.deepEqual(seen.withOrigin, []);
    await page.waitForFunction(
      () => document.querySelectorAll(".msg").length === 3,
    );
  },
);

await step(
  "sending and archiving reach the server as LinkedIn expects",
  async () => {
    await page.keyboard.press("Enter");
    await page.keyboard.type("Thursday works.");
    await page.keyboard.press("Control+Enter");
    await page.waitForFunction(
      () => document.querySelectorAll(".msg.mine").length === 2,
      null,
      { timeout: 15000 },
    );
    assert.equal(
      demo.sim.threads[0].messages.at(-1).body.text,
      "Thursday works.",
    );
    assert.ok(seen.contentTypes.has("text/plain;charset=UTF-8"));
    await page.keyboard.press("Escape");
    await page.keyboard.press("e");
    await page.waitForFunction(
      () => document.querySelectorAll(".row").length === 8,
    );
    // The row leaves the screen at once; the request to the server follows a moment later.
    for (
      let i = 0;
      i < 50 && !demo.sim.threads[0].categories.has("ARCHIVE");
      i++
    )
      await new Promise((r) => setTimeout(r, 100));
    assert.ok(demo.sim.threads[0].categories.has("ARCHIVE"));
    assert.deepEqual(
      seen.withOrigin,
      [],
      "POST requests carry no Origin header either",
    );
  },
);

await step(
  "a voice file upload arrives byte-for-byte with the voice-message headers",
  async () => {
    const sent = await page.evaluate(async (linkedinOrigin) => {
      const { createLinkedIn } = await import("./lib/linkedin.js");
      const { createExtensionTransport } = await import("./lib/transport.js");
      const linkedin = createLinkedIn({
        transport: createExtensionTransport({ origin: linkedinOrigin }),
        origin: linkedinOrigin,
      });
      const bytes = new Uint8Array(3000).map((_, i) => (i * 7) % 256);
      const asset = await linkedin.uploadVoice(bytes, { durationMs: 3000 });
      return { asset, bytes: Array.from(bytes) };
    }, origin);
    const stored = demo.sim.uploads.get(sent.asset.assetUrn);
    assert.deepEqual(Array.from(stored.bytes), sent.bytes);
    assert.equal(seen.restliMethod, "ACTION");
    assert.ok(
      [...seen.contentTypes].some((t) =>
        t.startsWith("application/x-protobuf2"),
      ),
    );
  },
);

await step(
  "the reload keeps everything: data is stored on this computer",
  async () => {
    await page.reload();
    await page.waitForFunction(
      () => document.querySelectorAll(".row").length === 8,
      null,
      { timeout: 15000 },
    );
  },
);

let ternPage;
await step("Tern connection: refused while switched off", async () => {
  ternPage = await context.newPage();
  await ternPage.goto(`${tern.url}/inbox.html`);
  await ternPage.waitForFunction(
    () => typeof window.createPloverBackend === "function",
  );
  const result = await ternPage.evaluate(
    (id) =>
      window
        .createPloverBackend({ extensionId: id })
        .account()
        .then(
          () => "allowed",
          (e) => e.code,
        ),
    extensionId,
  );
  assert.equal(result, "forbidden");
});

await step(
  "Tern connection: once allowed in Settings, Tern can sync and act",
  async () => {
    await page.bringToFront();
    await page.keyboard.press(",");
    await page.waitForSelector(".settings");
    const checks = page.locator(".settings input[type=checkbox]");
    await checks.last().check();
    await page
      .locator('.settings input[placeholder^="http://localhost"]')
      .fill(tern.url);
    await page.locator(".settings button[type=submit]").click();
    await page.waitForFunction(() => document.getElementById("overlay").hidden);
    const out = await ternPage.evaluate(async (id) => {
      const backend = window.createPloverBackend({ extensionId: id });
      const account = await backend.account();
      const first = await backend.sync(null);
      const marcus = first.upserts
        .filter((m) => m.subject === "Marcus Oyelaran")
        .at(-1);
      const [flagged] = await backend.applyOps([
        {
          kind: "flags",
          id: "op1",
          createdAt: Date.now(),
          messageIds: [marcus.id],
          starred: true,
        },
      ]);
      return {
        account,
        count: first.upserts.length,
        reset: first.reset,
        boxes: first.mailboxes.map((m) => m.id),
        flagged: flagged.ok,
      };
    }, extensionId);
    assert.equal(out.account.address.name, "Sam Rivers");
    assert.equal(out.reset, true);
    assert.ok(out.count > 20, `messages: ${out.count}`);
    assert.ok(out.boxes.includes("inbox") && out.boxes.includes("label:lead"));
    assert.equal(out.flagged, true);
    assert.ok(demo.sim.threads[1].categories.has("STARRED"));
  },
);

await context.close();
fake.close();
tern.server.close();
console.log(steps.join("\n"));
console.log(
  `\nRequests the stand-in LinkedIn received: ${seen.requests}; with an Origin header: ${seen.withOrigin.length}; failing the CSRF check: ${seen.badCsrf}`,
);
if (errors.length) console.log(`\nPage errors:\n${errors.join("\n")}`);
const failed = steps.filter((s) => s.startsWith("FAIL")).length + errors.length;
console.log(
  failed
    ? `\n${failed} problem(s)`
    : `\nAll ${steps.length} extension checks passed`,
);
process.exit(failed ? 1 : 0);
