# Plover

A keyboard-first inbox for your LinkedIn messages that runs entirely on your own
computer. Think of it as a second front door to the same mailbox: LinkedIn
still holds your messages, Plover just gives you a faster desk to work at, with
labels, reminders, snippets, voice notes and one-key CRM logging.

Plover is original code. It was written after studying how a commercial tool
in this category works, but shares no code, name or branding with it.

## Before you connect a real account

LinkedIn does not offer a public way for third-party apps to read or send
messages. Plover works the way the commercial inbox tools do: it uses the
LinkedIn session already signed in to your browser and talks to the same
private interface LinkedIn's own website uses.

- **This is against LinkedIn's User Agreement**, which prohibits third-party
  software that accesses the service. Accounts using such tools can be
  warned, restricted or closed. Plover keeps its footprint small (it only
  checks for messages while its tab is visible, one request at a time, and
  backs off for 15 minutes if LinkedIn pushes back), but nothing makes the
  risk zero. Using it on your real account is your decision.
- **The LinkedIn connection has not been tried against the real LinkedIn.**
  It was built from observing the interface and tested against a stand-in
  that behaves the same way (see "What has been tested"). Expect to fix
  small things on first contact, and expect it to break whenever LinkedIn
  changes its internals.

The practice mode involves none of this. Start there.

## Try it in two minutes (practice mode, no LinkedIn involved)

1. In Chrome, open `chrome://extensions`.
2. Switch on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `apps/plover/extension` folder.
4. Click the Plover button in the toolbar (under the puzzle-piece icon).
5. Choose **Try it with practice data**.

You get twelve invented conversations. Replies come back after a few seconds
so you can see the whole loop. Nothing is sent anywhere.

To connect your real account later: Settings (`,`) → **Switch to my
LinkedIn**. You must already be signed in to linkedin.com in the same Chrome
profile.

## Keys

| Key                     | What it does                                             |
| ----------------------- | -------------------------------------------------------- |
| `J` / `K` or arrows     | Next / previous conversation                             |
| `Enter` or `R`          | Reply                                                    |
| `⌘Enter` (`Ctrl+Enter`) | Send                                                     |
| `⌘⇧Enter`               | Send and archive                                         |
| `E`                     | Archive and move on (`Shift+E` puts it back)             |
| `[` / `]`               | Archive and go to previous / next                        |
| `U`                     | Mark read or unread                                      |
| `S`                     | Star                                                     |
| `L`                     | Label (each label becomes its own inbox tab)             |
| `H`                     | Remind me: hides the conversation until a time you pick  |
| `N`                     | Private note                                             |
| `V`                     | Record a voice note (up to 60 seconds)                   |
| `;`                     | Insert a snippet, with the person's first name filled in |
| `⌘S` (`Ctrl+S`)         | Log this conversation to your CRM                        |
| `⌘K` (`Ctrl+K`)         | Command bar: every action, searchable                    |
| `Tab`, `1`–`9`          | Switch inbox tabs                                        |
| `/`                     | Search                                                   |
| `Z`                     | Undo                                                     |
| `?`                     | Show all shortcuts                                       |

How the tabs work: **Focused** holds open conversations with no label.
Labelling one moves it to that label's tab. **Other** holds InMail.
**Reminders** holds what you have hidden until later. Archiving, starring and
read state are real LinkedIn actions, so they show up on your phone too.
Labels, notes, reminders and snippets exist only in Plover.

Reminders work like handing a letter to an assistant with "give this back
Thursday": the conversation is archived on LinkedIn and returns to the top of
Focused when due. By default a reply from the other person cancels the
reminder (it comes back on its own); press `Shift+Enter` in the picker to be
reminded regardless.

## Voice notes

Press `V`, talk, press `Enter` to stop, listen back if you like, `Enter` to
send. Plover converts the recording to the format LinkedIn's phone app uses
for voice messages (AAC audio in an `.m4a` file) and uploads it the way the
phone app does. The conversion needs Chrome on macOS or Windows; Linux builds
of Chrome usually lack the AAC encoder and Plover will say so.

There is no transcription. Commercial tools do that on their servers; Plover
has no server.

## CRM logging

Open Settings (`,`) and choose where conversations should be logged.

**HubSpot.** Paste a private app access token. Plover finds the contact whose
_LinkedIn URL_ (`hs_linkedin_url`) or _LinkedIn Personal URL_
(`linkedin_personal_url`) points at the person, then keeps **one Note per
conversation** on that contact, updating the same note as the conversation
grows rather than piling up duplicates. If nobody matches it tells you (or
creates the contact, if you tick that box). If two contacts match, it stops
and asks you to merge them instead of guessing. To make the token: HubSpot →
Settings → Integrations → Private Apps → create an app that can read contacts
and write notes (plus write contacts if you want contact creation). If a
permission is missing, HubSpot's reply names it and Plover shows you that
message.

**Webhook.** Paste an address from Zapier, Make, n8n or your own server. Each
log sends one JSON record: who the contact is, their LinkedIn URL, the
conversation status (waiting for you / for them), labels, your note and the
message history.

Then choose when: only when you press `⌘S`, automatically for labelled
conversations, or automatically for every conversation you open. Only
one-to-one conversations are logged. A conversation that has not changed is
not sent twice.

Your token is stored in this browser profile only. It is sent to HubSpot and
nowhere else.

## Using it inside Tern

`tern/plover-backend.js` makes Plover look like one more mail account to the
Tern mail app: conversations become threads, archive and star map across,
labels become mailboxes, and replying in Tern sends a LinkedIn message.

1. In Plover's Settings, tick **Let the Tern mail app read and act on this
   inbox** and list Tern's address (for example `http://localhost:5173`).
2. In Tern, register the backend:

   ```js
   import { createPloverBackend } from "./plover-backend.js";
   const linkedin = createPloverBackend({
     extensionId: "<Plover's ID from chrome://extensions>",
   });
   ```

Limits to know about: this works when Tern runs as a web page in the same
Chrome profile on `localhost`. A packaged Mac app cannot talk to a Chrome
extension, so that build would need a different bridge. The adapter was
written from Tern's published demo rather than its source code, so details
such as the date format may need a small adjustment when the two first meet.

## Where your data lives

Everything is in this browser profile's local storage for the extension:
cached conversations, labels, notes, reminders, settings. There is no Plover
server and no analytics. The only places data goes are LinkedIn (your own
actions) and the CRM destination you configure. Plover never reads or stores
your LinkedIn login cookie; it reads only the anti-forgery token LinkedIn
requires on each request. Removing the extension deletes all of it.

## What has been tested

Run from `apps/plover` (Node 22 or newer; the browser tests need Playwright's
Chromium):

```bash
npm test
```

```bash
npm run test:e2e
```

```bash
npm run test:extension
```

| Check                               | What it proves                                                                                                                                                                                                                | What it does not                                  |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `npm test` (21 tests)               | Inbox rules, reminders, labels, undo, CRM records, HubSpot matching and note updates, the Tern adapter                                                                                                                        | Uses a simulated LinkedIn and a simulated HubSpot |
| `npm run test:e2e` (13 checks)      | The real screen, driven only by keyboard in a real browser: every shortcut flow, voice recording with a fake microphone, webhook delivery to a local server                                                                   | Practice data only                                |
| `npm run test:extension` (8 checks) | The real extension loaded in Chromium against a local stand-in for LinkedIn that enforces cookies, the anti-forgery header and a no-foreign-Origin rule; binary voice upload; the Tern connection being refused, then allowed | The stand-in is not LinkedIn                      |

Not verified anywhere yet: the live LinkedIn interface, a live HubSpot portal,
AAC encoding (unavailable in the Linux test browser; the same code path was
checked producing an Opus file instead), and Tern itself.

## Layout

```
extension/            the app (load this folder in Chrome)
  inbox.html, inbox.css, app/   the screen and shortcuts
  lib/linkedin.js     LinkedIn requests and how answers are read
  lib/transport.js    the real connection (extension only)
  lib/demo-linkedin.js  the practice mailbox / simulator
  lib/inbox.js        tabs, actions, reminders, undo
  lib/crm.js          HubSpot and webhook logging
  lib/voice.js        recording and conversion
  lib/tern-backend.js the Tern adapter
  third_party/        Mediabunny (MPL-2.0), unmodified, for writing .m4a files
tern/                 the small file Tern imports
test/                 the three test suites
```
