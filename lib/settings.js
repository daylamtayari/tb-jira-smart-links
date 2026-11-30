/* Settings defaults and storage helpers. Classic script; exposes globalThis.TJLSettings. */
(function (root) {
  "use strict";

  const DEFAULTS = {
    mode: "ask", // "ask" (inline chip) | "auto" | "off"
    jiraFormat: "{key}: {summary}",
    confluenceFormat: "{title}",
    sites: [
      {
        id: "cloud-default",
        type: "cloud",
        host: "", // the user's own site, e.g. "example.atlassian.net" (no wildcards)
        email: "",
        token: "",
        enabled: true,
      },
    ],
  };

  function withDefaults(stored) {
    const s = Object.assign({}, DEFAULTS, stored || {});
    if (!Array.isArray(s.sites)) s.sites = DEFAULTS.sites.map((site) => Object.assign({}, site));
    // Version 0.1.0 defaulted to "*.atlassian.net", which sent the token to any Cloud site.
    // Wildcards are no longer supported: clear the host so the user enters their own site, but
    // keep the email and token.
    s.sites = s.sites.map((site) =>
      site.type !== "server" && String(site.host || "").includes("*") ? Object.assign({}, site, { host: "" }) : site
    );
    return s;
  }

  async function load() {
    const { settings } = await browser.storage.local.get("settings");
    return withDefaults(settings);
  }

  async function save(settings) {
    await browser.storage.local.set({ settings: withDefaults(settings) });
  }

  function newId() {
    return "site-" + Math.random().toString(36).slice(2, 10);
  }

  const api = { DEFAULTS, withDefaults, load, save, newId };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.TJLSettings = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
