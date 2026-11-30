/* global TJLUrls, TJLSettings, TJLAtlassian */
"use strict";

const $ = (sel, root = document) => root.querySelector(sel);
const sitesEl = $("#sites");
const statusEl = $("#status");
const template = $("#siteTemplate");

let current = null; // loaded settings

function setStatus(text, cls = "") {
  statusEl.textContent = text;
  statusEl.className = cls;
}

// ---------------------------------------------------------------------------
// Site cards
// ---------------------------------------------------------------------------

function updateCardMode(card) {
  const type = $(".type", card).value;
  card.classList.toggle("cloud", type === "cloud");
  card.classList.toggle("server", type === "server");
  $(".token-label", card).textContent = type === "cloud" ? "API token" : "Personal Access Token";
}

function addSiteCard(site) {
  const card = template.content.firstElementChild.cloneNode(true);
  card.dataset.id = site.id || TJLSettings.newId();
  $(".type", card).value = site.type || "cloud";
  $(".enabled", card).checked = site.enabled !== false;
  $(".host", card).value = site.host || "";
  $(".baseUrl", card).value = site.baseUrl || "";
  $(".email", card).value = site.email || "";
  $(".token", card).value = site.token || "";

  $(".type", card).addEventListener("change", () => updateCardMode(card));
  $(".remove", card).addEventListener("click", () => card.remove());
  $(".reveal", card).addEventListener("click", (e) => {
    const input = $(".token", card);
    input.type = input.type === "password" ? "text" : "password";
    e.target.textContent = input.type === "password" ? "Show" : "Hide";
  });
  $(".test", card).addEventListener("click", () => testCard(card));

  updateCardMode(card);
  sitesEl.appendChild(card);
  return card;
}

function readCard(card) {
  const type = $(".type", card).value;
  const site = {
    id: card.dataset.id,
    type,
    enabled: $(".enabled", card).checked,
    token: $(".token", card).value.trim(),
  };
  if (type === "cloud") {
    const raw = $(".host", card).value.trim();
    site.host = TJLUrls.normalizeHost(raw) || raw;
    site.email = $(".email", card).value.trim();
  } else {
    site.baseUrl = $(".baseUrl", card).value.trim();
  }
  return site;
}

function validate(site) {
  if (site.type === "cloud") {
    if (/^http:/i.test(site.host || "")) return "Only HTTPS is supported; enter just the host, e.g. example.atlassian.net";
    if ((site.host || "").includes("*")) return "Wildcards aren't allowed; list each site, e.g. example.atlassian.net";
    if (!TJLUrls.normalizeHost(site.host)) return "Enter your site's host, e.g. example.atlassian.net";
  } else {
    if (/^http:/i.test((site.baseUrl || "").trim())) {
      return "Plain http:// is not supported: your token would be sent unencrypted. Use https://";
    }
    if (!TJLUrls.normalizeBaseUrl(site.baseUrl || "")) return "Enter a full base URL like https://jira.example.com";
  }
  return null;
}

function readForm() {
  return {
    mode: (document.querySelector('input[name="mode"]:checked') || {}).value || "ask",
    jiraFormat: $("#jiraFormat").value.trim() || TJLSettings.DEFAULTS.jiraFormat,
    confluenceFormat: $("#confluenceFormat").value.trim() || TJLSettings.DEFAULTS.confluenceFormat,
    sites: [...sitesEl.querySelectorAll(".site")].map(readCard),
  };
}

// ---------------------------------------------------------------------------
// Permissions — must be requested synchronously inside the click handler.
// ---------------------------------------------------------------------------

function requestOrigins(origins) {
  if (origins.length === 0) return Promise.resolve(true);
  return browser.permissions.request({ origins });
}

function siteBase(site) {
  return site.type === "server" ? TJLUrls.normalizeBaseUrl(site.baseUrl) : `https://${TJLUrls.normalizeHost(site.host)}`;
}

function testCard(card) {
  const out = $(".test-result", card);
  const site = readCard(card);
  const problem = validate(site);
  if (problem) {
    out.textContent = problem;
    out.className = "test-result err";
    return;
  }
  out.textContent = "Testing…";
  out.className = "test-result";
  requestOrigins([new URL(siteBase(site)).origin + "/*"])
    .then((granted) => {
      if (!granted) throw new Error("Permission to access the site was declined");
      return TJLAtlassian.testSite(site);
    })
    .then((who) => {
      out.textContent = `✓ Connected as ${who}`;
      out.className = "test-result ok";
    })
    .catch((e) => {
      out.textContent = `✗ ${e.message}`;
      out.className = "test-result err";
    });
}

function save() {
  const settings = readForm();
  for (const [i, site] of settings.sites.entries()) {
    const problem = validate(site);
    if (problem) {
      setStatus(`Site ${i + 1}: ${problem}`, "err");
      return;
    }
  }
  const origins = TJLUrls.originsForSites(settings.sites);
  requestOrigins(origins)
    .then(async (granted) => {
      await TJLSettings.save(settings);
      current = settings;
      if (granted) {
        setStatus("Saved", "ok");
      } else {
        setStatus("Saved, but Thunderbird was not granted access to some sites — links there won't be converted", "err");
      }
    })
    .catch((e) => setStatus(`Could not save: ${e.message}`, "err"));
}

// ---------------------------------------------------------------------------

async function init() {
  current = await TJLSettings.load();
  const mode = document.querySelector(`input[name="mode"][value="${current.mode}"]`);
  if (mode) mode.checked = true;
  $("#jiraFormat").value = current.jiraFormat;
  $("#confluenceFormat").value = current.confluenceFormat;
  for (const site of current.sites) addSiteCard(site);

  $("#addCloud").addEventListener("click", () =>
    $(".host", addSiteCard({ type: "cloud", host: "", enabled: true })).focus()
  );
  $("#addServer").addEventListener("click", () =>
    $(".baseUrl", addSiteCard({ type: "server", baseUrl: "", enabled: true })).focus()
  );
  $("#save").addEventListener("click", save);
  document.querySelector(".sample").addEventListener("click", (e) => e.preventDefault());
}

init();
