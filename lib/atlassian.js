/*
 * Atlassian REST client: resolves a parsed reference (see urls.js) to a title.
 * Classic script; exposes globalThis.TJLAtlassian. Requires TJLUrls.
 */
(function (root) {
  "use strict";

  const Urls = root.TJLUrls || (typeof require === "function" ? require("./urls.js") : null);

  const CACHE_TTL_MS = 10 * 60 * 1000;
  const TIMEOUT_MS = 15000;
  const cache = new Map(); // url -> { expires, promise }

  class AtlassianError extends Error {
    constructor(code, message, status) {
      super(message);
      this.code = code; // config | permission | auth | forbidden | notfound | network | http
      this.status = status;
    }
  }

  function base64Utf8(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
  }

  function authHeader(site) {
    if (site.type === "server") {
      if (!site.token) throw new AtlassianError("config", "No Personal Access Token configured for this site");
      return "Bearer " + site.token;
    }
    if (!site.email || !site.token) {
      throw new AtlassianError("config", "Atlassian email and API token are not configured");
    }
    return "Basic " + base64Utf8(`${site.email}:${site.token}`);
  }

  async function ensurePermission(url) {
    const origin = new URL(url).origin + "/*";
    if (root.browser && root.browser.permissions) {
      const ok = await root.browser.permissions.contains({ origins: [origin] });
      if (!ok) throw new AtlassianError("permission", `Thunderbird has not been granted access to ${new URL(url).host}`);
    }
  }

  async function request(site, url) {
    if (new URL(url).protocol !== "https:") {
      throw new AtlassianError("config", "Refusing to send credentials over an unencrypted (non-HTTPS) connection");
    }
    const headers = { Accept: "application/json", Authorization: authHeader(site) };
    await ensurePermission(url);
    let res;
    try {
      res = await fetch(url, {
        headers,
        credentials: "omit",
        cache: "no-store",
        // Never follow redirects while carrying credentials, not even same-origin ones.
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      throw new AtlassianError("network", `Could not reach ${new URL(url).host}: ${e.message}`);
    }
    if (res.ok) return res.json();
    if (res.status === 401) throw new AtlassianError("auth", "Atlassian rejected the credentials (401)", 401);
    if (res.status === 403) throw new AtlassianError("forbidden", "No permission to view this (403)", 403);
    if (res.status === 404) throw new AtlassianError("notfound", "Not found, or you don't have access", 404);
    throw new AtlassianError("http", `Atlassian returned HTTP ${res.status}`, res.status);
  }

  async function resolveJira(ref) {
    const version = ref.cloud ? 3 : 2;
    const data = await request(
      ref.site,
      `${ref.base}/rest/api/${version}/issue/${encodeURIComponent(ref.key)}?fields=summary,status,issuetype`
    );
    const fields = data.fields || {};
    return {
      product: "jira",
      key: data.key || ref.key,
      summary: fields.summary || "",
      status: fields.status && fields.status.name,
      type: fields.issuetype && fields.issuetype.name,
    };
  }

  const CLOUD_ENDPOINTS = {
    page: "pages",
    blogpost: "blogposts",
    whiteboard: "whiteboards",
    database: "databases",
    folder: "folders",
    embed: "embeds",
  };

  async function confluenceCloudById(ref, kind, id) {
    const kinds = kind === "content" ? ["page", "blogpost"] : [kind];
    let lastError;
    for (const k of kinds) {
      try {
        const data = await request(ref.site, `${ref.base}/api/v2/${CLOUD_ENDPOINTS[k]}/${encodeURIComponent(id)}`);
        return { product: "confluence", title: data.title || "", id, space: ref.spaceKey || "" };
      } catch (e) {
        lastError = e;
        if (e.code !== "notfound") throw e;
      }
    }
    throw lastError;
  }

  async function confluenceServerById(ref, id) {
    const data = await request(ref.site, `${ref.base}/rest/api/content/${encodeURIComponent(id)}?expand=space`);
    return {
      product: "confluence",
      title: data.title || "",
      id,
      space: (data.space && data.space.key) || ref.spaceKey || "",
    };
  }

  async function resolveConfluence(ref) {
    if (ref.kind === "display") {
      const params = new URLSearchParams({ spaceKey: ref.spaceKey, title: ref.title, limit: "1" });
      const data = await request(ref.site, `${ref.base}/rest/api/content?${params}`);
      const hit = data.results && data.results[0];
      if (!hit) throw new AtlassianError("notfound", "Page not found, or you don't have access", 404);
      return { product: "confluence", title: hit.title, id: hit.id, space: ref.spaceKey };
    }

    if (ref.kind === "tiny") {
      // Short links are decoded locally; the pasted URL itself is never requested.
      const id = Urls.decodeTinyId(ref.tiny);
      if (!id) throw new AtlassianError("notfound", "Could not resolve Confluence short link", 404);
      return ref.cloud ? confluenceCloudById(ref, "content", id) : confluenceServerById(ref, id);
    }

    return ref.cloud ? confluenceCloudById(ref, ref.kind, ref.id) : confluenceServerById(ref, ref.id);
  }

  /** Resolve a parsed reference. Results (and in-flight requests) are cached per URL. */
  function resolve(ref) {
    const cacheKey = ref.url;
    const now = Date.now();
    const hit = cache.get(cacheKey);
    if (hit && hit.expires > now) return hit.promise;

    const promise = (ref.product === "jira" ? resolveJira(ref) : resolveConfluence(ref)).catch((e) => {
      cache.delete(cacheKey); // don't cache failures
      throw e;
    });
    cache.set(cacheKey, { expires: now + CACHE_TTL_MS, promise });
    return promise;
  }

  function clearCache() {
    cache.clear();
  }

  /** Build the link text for a resolved item using the user's templates. */
  function linkText(info, settings) {
    if (info.product === "jira") {
      return Urls.formatTemplate(settings.jiraFormat || "{key}: {summary}", {
        key: info.key,
        summary: info.summary,
        status: info.status || "",
        type: info.type || "",
      });
    }
    return Urls.formatTemplate(settings.confluenceFormat || "{title}", {
      title: info.title,
      space: info.space || "",
    });
  }

  /** Lightweight credential check used by the options page. */
  async function testSite(site) {
    const host = site.type === "server" ? null : Urls.normalizeHost(site.host);
    const base = site.type === "server" ? Urls.normalizeBaseUrl(site.baseUrl) : host && `https://${host}`;
    if (!base) throw new AtlassianError("config", "Enter a valid site URL");
    // Jira and Confluence both answer one of these for any authenticated user.
    const probes =
      site.type === "server"
        ? [`${base}/rest/api/2/myself`, `${base}/rest/api/user/current`]
        : [`${base}/rest/api/3/myself`, `${base}/wiki/rest/api/user/current`];
    let lastError;
    for (const url of probes) {
      try {
        const me = await request(site, url);
        return me.displayName || me.publicName || me.username || me.emailAddress || "OK";
      } catch (e) {
        lastError = e;
        if (e.code !== "notfound") throw e;
      }
    }
    throw lastError;
  }

  const api = { resolve, linkText, testSite, clearCache, AtlassianError };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.TJLAtlassian = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
