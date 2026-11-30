"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const U = require("../lib/urls.js");
const A = require("../lib/atlassian.js");

const cloud = { id: "c", type: "cloud", host: "a.atlassian.net", email: "me@example.com", token: "tok" };
const dc = { id: "d", type: "server", baseUrl: "https://wiki.example.com", token: "pat" };
const settings = { jiraFormat: "{key}: {summary}", confluenceFormat: "{title}" };

function mockFetch(routes) {
  const calls = [];
  global.fetch = async (url, opts) => {
    calls.push({ url, opts });
    const route = routes[url];
    if (!route) return { ok: false, status: 404, url, json: async () => ({}) };
    return { ok: true, status: 200, url, json: async () => route };
  };
  return calls;
}

test.beforeEach(() => A.clearCache());

test("resolves a Jira Cloud issue with basic auth", async () => {
  const calls = mockFetch({
    "https://a.atlassian.net/rest/api/3/issue/PROJ-123?fields=summary,status,issuetype": {
      key: "PROJ-123",
      fields: { summary: "Fix <login> & redirect loop", status: { name: "Done" } },
    },
  });
  const ref = U.parseAtlassianUrl("https://a.atlassian.net/browse/PROJ-123", [cloud]);
  const info = await A.resolve(ref);
  assert.equal(A.linkText(info, settings), "PROJ-123: Fix <login> & redirect loop");
  assert.equal(calls[0].opts.headers.Authorization, "Basic " + Buffer.from("me@example.com:tok").toString("base64"));
  assert.equal(calls[0].opts.credentials, "omit");
});

test("caches results per URL", async () => {
  const calls = mockFetch({
    "https://a.atlassian.net/rest/api/3/issue/A-1?fields=summary,status,issuetype": { key: "A-1", fields: { summary: "x" } },
  });
  const ref = U.parseAtlassianUrl("https://a.atlassian.net/browse/A-1", [cloud]);
  await A.resolve(ref);
  await A.resolve(ref);
  assert.equal(calls.length, 1);
});

test("Confluence Cloud viewpage falls back from pages to blogposts", async () => {
  const calls = mockFetch({
    "https://a.atlassian.net/wiki/api/v2/blogposts/42": { title: "Team news" },
  });
  const ref = U.parseAtlassianUrl("https://a.atlassian.net/wiki/pages/viewpage.action?pageId=42", [cloud]);
  const info = await A.resolve(ref);
  assert.equal(A.linkText(info, settings), "Team news");
  assert.deepEqual(
    calls.map((c) => c.url),
    ["https://a.atlassian.net/wiki/api/v2/pages/42", "https://a.atlassian.net/wiki/api/v2/blogposts/42"]
  );
});

test("Confluence Cloud tiny link is decoded to a page id", async () => {
  mockFetch({ "https://a.atlassian.net/wiki/api/v2/pages/1234567": { title: "Runbook" } });
  const ref = U.parseAtlassianUrl("https://a.atlassian.net/wiki/x/h9YS", [cloud]);
  assert.equal((await A.resolve(ref)).title, "Runbook");
});

test("Data Center Confluence uses bearer PAT and v1 content API", async () => {
  const calls = mockFetch({
    "https://wiki.example.com/rest/api/content/7?expand=space": { title: "Design", space: { key: "ENG" } },
  });
  const ref = U.parseAtlassianUrl("https://wiki.example.com/spaces/ENG/pages/7/Design", [dc]);
  const info = await A.resolve(ref);
  assert.equal(A.linkText(info, { confluenceFormat: "{space}: {title}" }), "ENG: Design");
  assert.equal(calls[0].opts.headers.Authorization, "Bearer pat");
});

test("missing credentials and HTTP errors map to error codes", async () => {
  mockFetch({});
  const noCreds = U.parseAtlassianUrl("https://a.atlassian.net/browse/A-1", [{ ...cloud, token: "" }]);
  await assert.rejects(A.resolve(noCreds), { code: "config" });

  global.fetch = async () => ({ ok: false, status: 401, json: async () => ({}) });
  const ref = U.parseAtlassianUrl("https://a.atlassian.net/browse/A-2", [cloud]);
  await assert.rejects(A.resolve(ref), { code: "auth" });
});

test("API calls refuse redirects", async () => {
  const calls = mockFetch({ "https://a.atlassian.net/rest/api/3/issue/A-9?fields=summary,status,issuetype": { key: "A-9", fields: {} } });
  await A.resolve(U.parseAtlassianUrl("https://a.atlassian.net/browse/A-9", [cloud]));
  assert.equal(calls[0].opts.redirect, "error");
});

test("migration clears wildcard hosts but keeps credentials", () => {
  const S = require("../lib/settings.js");
  const s = S.withDefaults({ sites: [{ id: "x", type: "cloud", host: "*.atlassian.net", email: "e", token: "t" }] });
  assert.equal(s.sites[0].host, "");
  assert.equal(s.sites[0].token, "t");
  assert.equal(S.withDefaults(undefined).sites[0].host, "");
});

test("short links never request the pasted URL", async () => {
  const calls = mockFetch({});
  const ref = U.parseAtlassianUrl("https://a.atlassian.net/wiki/x/h9YS?token=secret", [cloud]);
  await assert.rejects(A.resolve(ref), { code: "notfound" });
  assert.ok(calls.length > 0);
  for (const c of calls) {
    assert.ok(!c.url.includes("/wiki/x/"), c.url);
    assert.equal(c.opts.redirect, "error");
  }
});
