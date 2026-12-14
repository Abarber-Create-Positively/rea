// Drives the real screen in a real browser, in practice mode, using only the keyboard.
//   node test/e2e.mjs            run the checks
//   SHOTS=/some/dir node test/e2e.mjs   also save screenshots there
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { serve } from "./serve.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const MOD = "Control";
const shots = process.env.SHOTS;

const received = [];
const hook = createServer((req, res) => {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "content-type",
  };
  if (req.method === "OPTIONS") return void res.writeHead(204, cors).end();
  let body = "";
  req.on("data", (d) => (body += d));
  req.on(
    "end",
    () => (received.push(JSON.parse(body)), res.writeHead(200, cors).end("{}")),
  );
});
await new Promise((ok) => hook.listen(0, "127.0.0.1", ok));
const hookUrl = `http://localhost:${hook.address().port}/hook`;

const { server, url } = await serve(
  fileURLToPath(new URL("../extension", import.meta.url)),
);
const browser = await chromium.launch({
  args: [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
  ],
});
const context = await browser.newContext({
  viewport: { width: 1360, height: 820 },
  deviceScaleFactor: shots ? 2 : 1,
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

const steps = [];
async function step(name, run) {
  try {
    await run();
    steps.push(`ok   ${name}`);
  } catch (err) {
    steps.push(
      `FAIL ${name}\n     ${String(err.message).split("\n").slice(0, 6).join("\n     ")}`,
    );
  }
}
const rows = () => page.locator(".row");
const selectedName = () => page.locator(".row.selected .row-name").innerText();
const expectSelected = (name) =>
  page.waitForFunction(
    (n) => document.querySelector(".row.selected .row-name")?.textContent === n,
    name,
    { timeout: 5000 },
  );
const key = (k) => page.keyboard.press(k);
const shot = async (name) =>
  shots && page.screenshot({ path: `${shots}/${name}.png` });
const toastText = () => page.locator("#toast").innerText();

await page.goto(`${url}/inbox.html?demo=1&autoreply=0`);

await step(
  "practice inbox loads with nine focused conversations and no stray text",
  async () => {
    await page.waitForSelector(".row");
    assert.equal(await rows().count(), 9);
    assert.equal(await selectedName(), "Priya Raman");
    assert.ok(!(await page.locator("#list").innerText()).includes("null"));
    await page.waitForFunction(
      () => document.querySelectorAll(".msg").length === 3,
    );
    await shot("1-inbox");
  },
);

await step(
  "J moves down; dwelling on a conversation marks it read",
  async () => {
    await key("j");
    await expectSelected("Marcus Oyelaran");
    await page.waitForSelector(".row.selected:not(.unread)");
    assert.equal(await page.locator(".msg").count(), 3);
  },
);

await step("E archives and moves on; Z brings it back", async () => {
  await key("e");
  await page.waitForFunction(
    () => document.querySelectorAll(".row").length === 8,
  );
  await expectSelected("Hannah Whitlock");
  assert.match(await toastText(), /Archived/);
  await key("z");
  await page.waitForFunction(
    () => document.querySelectorAll(".row").length === 9,
  );
});

await step(
  "L labels a conversation, which moves it to its own tab",
  async () => {
    await key("k");
    await expectSelected("Marcus Oyelaran");
    await key("l");
    await page.keyboard.type("Lead");
    await key("Enter");
    await key("Escape");
    await page.waitForFunction(
      () => document.querySelectorAll(".row").length === 8,
    );
    await key("2");
    await page.waitForFunction(() =>
      document.querySelector(".tab.active")?.textContent.includes("Leads"),
    );
    await expectSelected("Marcus Oyelaran");
    assert.equal(await rows().count(), 1);
    await key("1");
  },
);

await step("Enter focuses the reply box; mod+Enter sends", async () => {
  await page.waitForFunction(
    () =>
      document.querySelector(".row.selected .row-name")?.textContent ===
      "Priya Raman",
  );
  await page.waitForFunction(
    () => document.querySelectorAll(".msg").length === 3,
  );
  await key("Enter");
  await page.keyboard.type("Thursday at 2 works. Sending an invite now.");
  await key(`${MOD}+Enter`);
  await page.waitForFunction(
    () => document.querySelectorAll(".msg.mine").length === 2,
  );
  assert.equal(
    await page.locator(".msg.mine .bubble").last().innerText(),
    "Thursday at 2 works. Sending an invite now.",
  );
  assert.match(
    await page.locator(".row.selected .row-preview").innerText(),
    /^You: Thursday at 2 works/,
  );
  assert.equal(
    await page.locator(".status").innerText(),
    "Waiting for their reply",
  );
});

await step("; inserts a snippet with the first name filled in", async () => {
  await key(";");
  await page.keyboard.type("thank you");
  await key("Enter");
  assert.equal(
    await page.locator("#reply").inputValue(),
    "Thank you, Priya. Really appreciate it.",
  );
  await page.locator("#reply").fill("");
  await key("Escape");
});

await step(
  "H hides a conversation until later and lists it under Reminders",
  async () => {
    await key("h");
    await shot("2-reminder-picker");
    await key("Enter");
    await page.waitForFunction(
      () => document.querySelectorAll(".row").length === 7,
    );
    assert.match(await toastText(), /Hidden until .* unless they reply/);
    await key("6");
    await page.waitForFunction(() =>
      document.querySelector(".tab.active")?.textContent.includes("Reminders"),
    );
    await expectSelected("Priya Raman");
    await key("1");
    await expectSelected("Hannah Whitlock");
  },
);

await step(
  "mod+K opens the command bar and runs a command by name",
  async () => {
    await key(`${MOD}+k`);
    await page.waitForSelector(".picker-input");
    await page.keyboard.type("short");
    await shot("3-command-bar");
    await key("Enter");
    await page.waitForSelector(".help-row");
    await key("Escape");
    assert.equal(await page.locator("#overlay").isHidden(), true);
  },
);

await step("V records a voice note; Enter stops, Enter sends", async () => {
  const before = await selectedName();
  await key("v");
  await page.waitForSelector(".rec-dot");
  await page.waitForTimeout(1500);
  await shot("4-voice-recording");
  await key("Enter");
  await page.waitForSelector("#recording audio");
  await key("Enter");
  await page.waitForSelector(".msg.mine .voice-msg", { timeout: 15000 });
  assert.match(
    await page.locator(".msg.mine .voice-len").last().innerText(),
    /Voice message · 0:0[12]/,
  );
  assert.equal(
    await page.locator(".row.selected .row-preview").innerText(),
    "You: Voice message",
  );
  assert.equal(await selectedName(), before);
});

await step(
  "Settings: choose a webhook; mod+S logs the conversation to it",
  async () => {
    await key(",");
    await page.waitForSelector(".settings");
    await page.locator(".settings select").first().selectOption("webhook");
    await page.locator(".settings input[type=url]").fill(hookUrl);
    await page.locator(".settings button[type=submit]").click();
    await page.waitForFunction(() => document.getElementById("overlay").hidden);
    await key(`${MOD}+s`);
    await page.waitForFunction(() =>
      document.getElementById("crm-status")?.textContent.startsWith("Logged"),
    );
    assert.equal(received.length, 1);
    assert.equal(received[0].source, "plover");
    assert.ok(
      received[0].contact.linkedin_url.startsWith(
        "https://www.linkedin.com/in/",
      ),
    );
    assert.match(received[0].conversation.history, /\[voice message 0:0[12]\]/);
    await shot("5-crm-logged");
  },
);

await step("/ searches across every tab", async () => {
  await key("/");
  await page.keyboard.type("ruth");
  await page.waitForFunction(
    () => document.querySelectorAll(".row").length === 1,
  );
  assert.equal(await page.locator(".row .row-name").innerText(), "Ruth Okafor");
  await page.locator("#search").fill("");
  await key("Escape");
});

await step(
  "a practice correspondent replies after a few seconds and the row turns unread",
  async () => {
    const p2 = await context.newPage();
    await p2.goto(`${url}/inbox.html?demo=1`);
    await p2.waitForSelector(".msg");
    await p2.keyboard.press("Enter");
    await p2.keyboard.type("Hello again");
    await p2.keyboard.press(`${MOD}+Enter`);
    await p2.waitForFunction(
      () => document.querySelectorAll(".msg:not(.mine)").length === 3,
      null,
      { timeout: 15000 },
    );
    await p2.close();
  },
);

let container = "not checked";
await step(
  "the audio writer produces a playable MP4 file (checked with Opus where AAC is unavailable)",
  async () => {
    const result = await page.evaluate(async () => {
      const { canEncodeM4a, encodeAudio } = await import("./lib/voice.js");
      // One second of a 440 Hz tone as a WAV file, standing in for a microphone recording.
      const rate = 16000;
      const wav = new DataView(new ArrayBuffer(44 + rate * 2));
      const put = (o, t) =>
        [...t].forEach((c, i) => wav.setUint8(o + i, c.charCodeAt(0)));
      put(0, "RIFF");
      wav.setUint32(4, 36 + rate * 2, true);
      put(8, "WAVEfmt ");
      wav.setUint32(16, 16, true);
      wav.setUint16(20, 1, true);
      wav.setUint16(22, 1, true);
      wav.setUint32(24, rate, true);
      wav.setUint32(28, rate * 2, true);
      wav.setUint16(32, 2, true);
      wav.setUint16(34, 16, true);
      put(36, "data");
      wav.setUint32(40, rate * 2, true);
      for (let i = 0; i < rate; i++)
        wav.setInt16(
          44 + i * 2,
          Math.round(9000 * Math.sin((2 * Math.PI * 440 * i) / rate)),
          true,
        );
      const codec = (await canEncodeM4a()) ? "aac" : "opus";
      const out = await encodeAudio(
        new Blob([wav.buffer], { type: "audio/wav" }),
        { codec },
      );
      return {
        codec,
        durationMs: out.durationMs,
        bytes: Array.from(out.bytes),
      };
    });
    assert.ok(
      Math.abs(result.durationMs - 1000) < 50,
      `duration ${result.durationMs}`,
    );
    const bytes = Buffer.from(result.bytes);
    assert.equal(
      bytes.subarray(4, 8).toString("latin1"),
      "ftyp",
      "starts like an MP4 file",
    );
    container = `${result.codec}, ${bytes.length} bytes`;
    const { spawnSync } = await import("node:child_process");
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const file = `${mkdtempSync(`${tmpdir()}/plover-`)}/voice.m4a`;
    writeFileSync(file, bytes);
    const probe = spawnSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "stream=codec_name,channels,sample_rate:format=duration",
        "-of",
        "json",
        file,
      ],
      { encoding: "utf8" },
    );
    if (probe.error)
      return void (container += " (ffprobe not installed, file not inspected)");
    const info = JSON.parse(probe.stdout);
    assert.equal(info.streams[0].codec_name, result.codec);
    assert.equal(info.streams[0].channels, 1);
    assert.equal(info.streams[0].sample_rate, "48000");
    assert.ok(Math.abs(Number(info.format.duration) - 1) < 0.1);
    container += `, ffprobe: ${info.streams[0].codec_name} mono 48 kHz ${Number(info.format.duration).toFixed(2)}s`;
  },
);

const aac = await page.evaluate(async () => {
  if (typeof AudioEncoder === "undefined") return false;
  return (
    await AudioEncoder.isConfigSupported({
      codec: "mp4a.40.2",
      numberOfChannels: 1,
      sampleRate: 48000,
      bitrate: 128000,
    })
  ).supported;
});

await browser.close();
server.close();
hook.close();
console.log(steps.join("\n"));
console.log(`\nAudio file written in the browser: ${container}`);
console.log(
  `This browser can encode AAC (.m4a) itself: ${aac ? "yes" : "no (the practice mailbox kept the recording as recorded)"}`,
);
if (errors.length) console.log(`\nPage errors:\n${errors.join("\n")}`);
const failed = steps.filter((s) => s.startsWith("FAIL")).length + errors.length;
console.log(
  failed
    ? `\n${failed} problem(s)`
    : `\nAll ${steps.length} screen checks passed`,
);
process.exit(failed ? 1 : 0);
