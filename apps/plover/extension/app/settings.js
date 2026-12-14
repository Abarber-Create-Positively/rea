// The Settings sheet.

import { LINKEDIN_ORIGIN } from "../lib/config.js";
import { fill, h } from "./dom.js";
import { closeOverlay, openDialog, toast } from "./overlays.js";

/** Asks the browser for permission to talk to one more site (needed for CRM destinations). */
async function allowSite(url, inExtension) {
  if (!inExtension) return true;
  const origin = `${new URL(url).origin}/*`;
  if (await chrome.permissions.contains({ origins: [origin] })) return true;
  return chrome.permissions.request({ origins: [origin] });
}

const field = (label, control, help) =>
  h(
    "label",
    { class: "field" },
    h("span", { class: "field-label" }, label),
    control,
    help ? h("span", { class: "fine" }, help) : null,
  );

export function openSettings({ inbox, mode, inExtension, chooseMode }) {
  const s = inbox.state.settings;
  const destination = h(
    "select",
    {},
    ...[
      ["none", "Nowhere (off)"],
      ["hubspot", "HubSpot"],
      ["webhook", "A webhook (Zapier, Make, n8n…)"],
    ].map(([v, t]) =>
      h("option", { value: v, selected: s.crm.destination === v }, t),
    ),
  );
  const crmMode = h(
    "select",
    {},
    ...[
      ["manual", "Only when I press the shortcut"],
      ["labeled", "Automatically, for labelled conversations"],
      ["all", "Automatically, for every conversation I open"],
    ].map(([v, t]) => h("option", { value: v, selected: s.crm.mode === v }, t)),
  );
  const token = h("input", {
    type: "password",
    value: s.crm.hubspotToken,
    placeholder: "pat-…",
    autocomplete: "off",
    spellcheck: false,
  });
  const createMissing = h("input", {
    type: "checkbox",
    checked: s.crm.hubspotCreateMissing,
  });
  const webhook = h("input", {
    type: "url",
    value: s.crm.webhookUrl,
    placeholder: "https://…",
    spellcheck: false,
  });
  const markRead = h("input", { type: "checkbox", checked: s.markReadOnOpen });
  const bridgeOn = h("input", { type: "checkbox", checked: s.bridge.enabled });
  const bridgeOrigins = h("input", {
    type: "text",
    value: s.bridge.origins.join(", "),
    placeholder: "http://localhost:5173",
    spellcheck: false,
  });

  const hubspotBox = h(
    "div",
    { class: "sub" },
    field(
      "HubSpot private app access token",
      token,
      "Stored only in this browser profile. Needs permission to read contacts and write notes; if HubSpot refuses, its message names what is missing.",
    ),
    h(
      "label",
      { class: "check" },
      createMissing,
      " Create the contact when nobody in HubSpot has that LinkedIn URL",
    ),
  );
  const webhookBox = h(
    "div",
    { class: "sub" },
    field(
      "Webhook address",
      webhook,
      "Each log sends one JSON record describing the contact and the conversation.",
    ),
  );
  const showBoxes = () => (
    (hubspotBox.hidden = destination.value !== "hubspot"),
    (webhookBox.hidden = destination.value !== "webhook")
  );
  destination.addEventListener("change", showBoxes);
  showBoxes();

  let snippets = structuredClone(inbox.state.snippets);
  const snippetList = h("div", { class: "snippets" });
  const drawSnippets = () =>
    fill(
      snippetList,
      ...snippets.map((sn, i) =>
        h(
          "div",
          { class: "snippet" },
          h("input", {
            type: "text",
            value: sn.name,
            placeholder: "Name",
            "aria-label": "Snippet name",
            oninput: (e) => (sn.name = e.target.value),
          }),
          h("textarea", {
            rows: 2,
            value: sn.text,
            placeholder: "Text. Use {first_name} for their first name.",
            "aria-label": "Snippet text",
            oninput: (e) => (sn.text = e.target.value),
          }),
          h(
            "button",
            {
              class: "link",
              type: "button",
              onclick: () => (snippets.splice(i, 1), drawSnippets()),
            },
            "Remove",
          ),
        ),
      ),
      h(
        "button",
        {
          class: "secondary small",
          type: "button",
          onclick: () => (
            snippets.push({
              id: `s-${Date.now().toString(36)}`,
              name: "",
              text: "",
            }),
            drawSnippets()
          ),
        },
        "Add a snippet",
      ),
    );
  drawSnippets();

  const labelList = h("div", { class: "chips" });
  const drawLabels = () =>
    fill(
      labelList,
      ...inbox.state.labels.map((l) =>
        h(
          "span",
          { class: "chip", style: { borderColor: l.color, color: l.color } },
          l.name,
          " ",
          h(
            "button",
            {
              class: "link",
              type: "button",
              title: `Delete ${l.name}`,
              onclick: () => inbox.deleteLabel(l.id).then(drawLabels),
            },
            "×",
          ),
        ),
      ),
    );
  drawLabels();

  async function save(e) {
    e.preventDefault();
    try {
      const crm = {
        destination: destination.value,
        mode: crmMode.value,
        hubspotToken: token.value.trim(),
        hubspotCreateMissing: createMissing.checked,
        webhookUrl: webhook.value.trim(),
      };
      if (crm.destination === "hubspot" && !crm.hubspotToken)
        throw new Error(
          "Paste a HubSpot access token, or choose another destination.",
        );
      if (
        crm.destination === "webhook" &&
        !/^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)[:/])/i.test(
          crm.webhookUrl,
        )
      )
        throw new Error("The webhook address must start with https://");
      const site =
        crm.destination === "hubspot"
          ? "https://api.hubapi.com/"
          : crm.destination === "webhook"
            ? crm.webhookUrl
            : null;
      if (site && !(await allowSite(site, inExtension)))
        throw new Error(
          "The browser did not give permission to contact that site, so nothing was changed.",
        );
      const origins = bridgeOrigins.value
        .split(",")
        .map((o) => o.trim())
        .filter(Boolean);
      for (const o of origins)
        if (new URL(o).origin !== o)
          throw new Error(
            `“${o}” is not a plain site address like http://localhost:5173`,
          );
      await inbox.saveSettings({
        markReadOnOpen: markRead.checked,
        crm,
        bridge: { enabled: bridgeOn.checked, origins },
      });
      await inbox.saveSnippets(
        snippets.filter((sn) => sn.name.trim() && sn.text.trim()),
      );
      closeOverlay();
      toast("Settings saved");
    } catch (err) {
      toast(err.message, { error: true });
    }
  }

  const body = h(
    "form",
    { class: "settings", onsubmit: save },
    h("h3", {}, "Connection"),
    h(
      "p",
      { class: "fine" },
      mode === "demo"
        ? "You are using practice data. Nothing here touches LinkedIn."
        : `Connected to ${new URL(LINKEDIN_ORIGIN).host} through the session signed in to this browser.`,
    ),
    h(
      "button",
      {
        class: "secondary small",
        type: "button",
        disabled: mode === "demo" && !inExtension,
        onclick: () => chooseMode(mode === "demo" ? "live" : "demo"),
      },
      mode === "demo" ? "Switch to my LinkedIn" : "Switch to practice data",
    ),
    h(
      "label",
      { class: "check" },
      markRead,
      " Mark a conversation read when I open it",
    ),
    h("h3", {}, "CRM logging"),
    field("Log conversations to", destination),
    hubspotBox,
    webhookBox,
    field("When", crmMode),
    h("h3", {}, "Labels"),
    labelList,
    h(
      "p",
      { class: "fine" },
      "Create labels with L on any conversation. Each label gets its own inbox tab.",
    ),
    h("h3", {}, "Snippets"),
    snippetList,
    h("h3", {}, "Tern connection"),
    h(
      "label",
      { class: "check" },
      bridgeOn,
      " Let the Tern mail app read and act on this inbox",
    ),
    field(
      "Allowed Tern addresses",
      bridgeOrigins,
      "Only pages at exactly these addresses may connect. Leave off unless you use it.",
    ),
    h(
      "div",
      { class: "sheet-foot" },
      h("button", { class: "primary", type: "submit" }, "Save"),
    ),
  );
  openDialog({ title: "Settings", body, wide: true });
}
