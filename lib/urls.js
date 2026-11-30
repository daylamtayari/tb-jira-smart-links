/*
 * Atlassian URL recognition. Classic script (no ES modules) so it can be loaded by
 * the background page, the compose script, the options page and Node tests.
 */
(function (root) {
  "use strict";

  const KEY = "[A-Za-z][A-Za-z0-9_]*-\\d+";
  const ISSUE_KEY_RE = new RegExp(`^${KEY}$`);

  // Confluence Cloud URL segment -> v2 API content type.
  const CLOUD_CONTENT_SEGMENTS = {
    pages: "page",
    blog: "blogpost",
    whiteboard: "whiteboard",
    database: "database",
    folder: "folder",
    embed: "embed",
  };

  function stripTrailingSlash(s) {
    return s.replace(/\/+$/, "");
  }

  function normalizeBaseUrl(baseUrl) {
    try {
      const u = new URL(baseUrl.trim());
      // HTTPS only: tokens must never travel in cleartext.
      if (u.protocol !== "https:" || u.username || u.password) return null;
      return stripTrailingSlash(u.origin + u.pathname);
    } catch (e) {
      return null;
    }
  }

  /** Validate and normalise a Cloud site host ("example.atlassian.net"). Wildcards are not allowed. */
  function normalizeHost(host) {
    const h = String(host || "")
      .trim()
      .toLowerCase()
      .replace(/^https:\/\//, "")
      .replace(/\/.*$/, "");
    return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(h) ? h : null;
  }

  /**
   * Pick the site configuration responsible for a URL. Only sites the user listed explicitly
   * match, and only over HTTPS. Server sites: longest matching base URL prefix wins.
   */
  function matchSite(url, sites) {
    let best = null;
    let bestScore = -1;
    for (const site of sites || []) {
      if (site.enabled === false) continue;
      if (site.type === "server") {
        const base = normalizeBaseUrl(site.baseUrl || "");
        if (!base) continue;
        const target = url.origin + url.pathname;
        if (target === base || target.startsWith(base + "/")) {
          const score = 1000 + base.length;
          if (score > bestScore) {
            best = { site, base };
            bestScore = score;
          }
        }
      } else {
        const host = normalizeHost(site.host);
        if (!host || url.hostname !== host || url.port !== "") continue;
        const score = 500;
        if (score > bestScore) {
          best = { site, base: url.origin };
          bestScore = score;
        }
      }
    }
    return best;
  }

  function safeDecode(s) {
    try {
      return decodeURIComponent(s.replace(/\+/g, " "));
    } catch (e) {
      return s;
    }
  }

  function parseJira(rel, searchParams) {
    // Only the real Jira layouts, anchored at the site root:
    //   /browse/KEY-1
    //   /projects/P/issues/KEY-1                               (Data Center)
    //   /jira/{software,core,servicedesk,…}[/c]/projects/P/issues/KEY-1   (Cloud)
    //   /jira/servicedesk/projects/P/queues/custom/1/KEY-1     (Cloud service desk queue)
    let m = rel.match(new RegExp(`^/browse/(${KEY})$`));
    if (!m) m = rel.match(new RegExp(`^(?:/jira/[a-z]+(?:/c)?)?/projects/[A-Za-z0-9_]+/issues/(${KEY})$`));
    if (!m) m = rel.match(new RegExp(`^/jira/servicedesk/projects/[A-Za-z0-9_]+/queues/[a-z]+/\\d+/(${KEY})$`));
    let key = m ? m[1] : null;
    if (!key) {
      const selected = searchParams.get("selectedIssue");
      if (selected && ISSUE_KEY_RE.test(selected) && (rel.startsWith("/jira/") || rel.startsWith("/secure/"))) {
        key = selected;
      }
    }
    return key ? { product: "jira", kind: "issue", key: key.toUpperCase() } : null;
  }

  function parseConfluence(rel, searchParams, isCloud) {
    let m;
    if (rel === "/pages/viewpage.action" || rel === "/pages/editpage.action") {
      const id = searchParams.get("pageId");
      if (id && /^\d+$/.test(id)) return { product: "confluence", kind: "content", id };
      return null;
    }
    if ((m = rel.match(/^\/x\/([A-Za-z0-9_-]+)\/?$/))) {
      return { product: "confluence", kind: "tiny", tiny: m[1] };
    }
    // /spaces/SPACE/pages/123/Title, /spaces/SPACE/pages/edit-v2/123,
    // /spaces/SPACE/blog/2024/01/31/123/Title, /spaces/SPACE/whiteboard/123 ...
    if ((m = rel.match(/^\/spaces\/([^/]+)\/([a-z]+)\/(.*)$/))) {
      const segment = m[2];
      const rest = m[3].split("/");
      let type = CLOUD_CONTENT_SEGMENTS[segment];
      if (!type) return null;
      let id = null;
      if (segment === "blog") {
        id = rest[0] === "edit-v2" ? rest[1] : /^\d{4}$/.test(rest[0]) ? rest[3] : rest[0];
      } else {
        id = rest[0] === "edit-v2" || rest[0] === "edit" ? rest[1] : rest[0];
      }
      if (!id || !/^\d+$/.test(id)) return null;
      if (!isCloud) type = "content"; // Data Center: single content endpoint
      return { product: "confluence", kind: type, id, spaceKey: safeDecode(m[1]) };
    }
    if (!isCloud && (m = rel.match(/^\/display\/([^/]+)\/([^/]+)\/?$/))) {
      return { product: "confluence", kind: "display", spaceKey: safeDecode(m[1]), title: safeDecode(m[2]) };
    }
    return null;
  }

  /**
   * Parse a URL into an Atlassian reference, or null if it isn't one we can resolve.
   * Result: { url, site, base, cloud, product, kind, key | id | tiny | spaceKey + title }
   *   url   – the normalised href; this is what gets looked up and inserted into the message
   *   base  – Jira base URL for Jira refs, Confluence base URL (…/wiki on Cloud) for Confluence refs
   */
  function parseAtlassianUrl(urlString, sites) {
    const raw = String(urlString).trim();
    // Reject characters that different URL parsers treat differently (backslashes, whitespace,
    // control characters). Userinfo ("user@host") is rejected after parsing.
    if (/[\\\s\u0000-\u001f\u007f]/.test(raw)) return null;
    let url;
    try {
      url = new URL(raw);
    } catch (e) {
      return null;
    }
    if (url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    // The authority as literally written must be exactly the host we check (no percent-encoding,
    // IDN tricks or default-port games), followed by the path/query/fragment or the end.
    const authority = raw.slice("https://".length).split(/[/?#]/, 1)[0];
    if (raw.slice(0, 8).toLowerCase() !== "https://" || authority.toLowerCase() !== url.host) return null;

    const match = matchSite(url, sites);
    if (!match) return null;
    const { site, base } = match;
    const isCloud = site.type !== "server";
    const fullPath = stripTrailingSlash(url.origin + url.pathname);
    let rel = fullPath.slice(base.length) || "/";

    let ref = null;
    let refBase = base;
    if (isCloud) {
      if (rel === "/wiki" || rel.startsWith("/wiki/")) {
        refBase = base + "/wiki";
        ref = parseConfluence(rel.slice(5) || "/", url.searchParams, true);
      } else {
        ref = parseJira(rel, url.searchParams);
      }
    } else {
      ref = parseJira(rel, url.searchParams) || parseConfluence(rel, url.searchParams, false);
    }
    if (!ref) return null;
    return Object.assign({ url: url.href, site, base: refBase, cloud: isCloud }, ref);
  }

  /**
   * Decode a Confluence tiny link ("/x/AbCd") into a numeric content ID.
   * The tiny code is the little-endian content ID, base64 encoded with '/'->'-' and
   * '+'->'_' and trailing 'A' / '=' characters stripped.
   */
  function decodeTinyId(tiny) {
    let s = String(tiny).replace(/-/g, "/").replace(/_/g, "+");
    if (!/^[A-Za-z0-9+/]{1,11}$/.test(s)) return null;
    s = s.padEnd(11, "A") + "=";
    let bin;
    try {
      bin = atob(s);
    } catch (e) {
      return null;
    }
    let id = 0n;
    for (let i = bin.length - 1; i >= 0; i--) {
      id = (id << 8n) | BigInt(bin.charCodeAt(i));
    }
    return id > 0n ? id.toString() : null;
  }

  function encodeTinyId(id) {
    let n = BigInt(id);
    let bin = "";
    for (let i = 0; i < 8; i++) {
      bin += String.fromCharCode(Number(n & 0xffn));
      n >>= 8n;
    }
    return btoa(bin).replace(/=+$/, "").replace(/A+$/, "").replace(/\//g, "-").replace(/\+/g, "_");
  }

  /** Fill a "{key}: {summary}" style template. Unknown placeholders are left as-is. */
  function formatTemplate(template, values) {
    return String(template).replace(/\{(\w+)\}/g, (whole, name) =>
      Object.prototype.hasOwnProperty.call(values, name) && values[name] != null ? String(values[name]) : whole
    ).trim();
  }

  /** Origins (host permission match patterns) needed for a list of sites. */
  function originsForSites(sites) {
    const origins = new Set();
    for (const site of sites || []) {
      if (site.enabled === false) continue;
      if (site.type === "server") {
        const base = normalizeBaseUrl(site.baseUrl || "");
        if (base) origins.add(new URL(base).origin + "/*");
      } else {
        const host = normalizeHost(site.host);
        if (host) origins.add(`https://${host}/*`);
      }
    }
    return [...origins];
  }

  const api = {
    parseAtlassianUrl,
    matchSite,
    normalizeHost,
    normalizeBaseUrl,
    decodeTinyId,
    encodeTinyId,
    formatTemplate,
    originsForSites,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.TJLUrls = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
