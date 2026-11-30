"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const U = require("../lib/urls.js");

const cloud = { id: "c", type: "cloud", host: "example.atlassian.net" };
const override = { id: "o", type: "cloud", host: "other.atlassian.net" };
const jiraDC = { id: "j", type: "server", baseUrl: "https://jira.example.com" };
const confDC = { id: "w", type: "server", baseUrl: "https://example.com/confluence/" };
const sites = [cloud, override, jiraDC, confDC];

function parse(url) {
  return U.parseAtlassianUrl(url, sites);
}

test("Jira Cloud browse URL", () => {
  const r = parse("https://example.atlassian.net/browse/PROJ-123");
  assert.equal(r.product, "jira");
  assert.equal(r.kind, "issue");
  assert.equal(r.key, "PROJ-123");
  assert.equal(r.base, "https://example.atlassian.net");
  assert.equal(r.cloud, true);
  assert.equal(r.site, cloud);
});

test("Jira Cloud variants", () => {
  assert.equal(parse("https://example.atlassian.net/browse/proj-123?focusedCommentId=1").key, "PROJ-123");
  assert.equal(parse("https://example.atlassian.net/browse/PROJ-123/").key, "PROJ-123");
  assert.equal(parse("https://example.atlassian.net/jira/software/c/projects/PROJ/issues/PROJ-9").key, "PROJ-9");
  assert.equal(parse("https://example.atlassian.net/jira/software/c/projects/PROJ/boards/1?selectedIssue=PROJ-7").key, "PROJ-7");
  assert.equal(parse("https://example.atlassian.net/jira/servicedesk/projects/HD/queues/custom/1/HD-42").key, "HD-42");
  assert.equal(parse("https://example.atlassian.net/jira/servicedesk/projects/HD/issues/HD-43").key, "HD-43");
  assert.equal(parse("https://example.atlassian.net/jira/your-work"), null);
  assert.equal(parse("https://example.atlassian.net/browse/PROJ"), null);
});

test("only explicitly listed Cloud sites match", () => {
  assert.equal(parse("https://other.atlassian.net/browse/A-1").site, override);
  assert.equal(parse("https://EXAMPLE.atlassian.net/browse/A-1").site, cloud);
  assert.equal(parse("https://attacker.atlassian.net/browse/A-1"), null);
  assert.equal(parse("https://example.atlassian.net:8443/browse/A-1"), null);
});

test("wildcard hosts are never honoured", () => {
  const wild = [{ id: "w", type: "cloud", host: "*.atlassian.net", token: "t" }];
  assert.equal(U.parseAtlassianUrl("https://attacker.atlassian.net/browse/A-1", wild), null);
  assert.equal(U.normalizeHost("*.atlassian.net"), null);
  assert.equal(U.normalizeHost("https://Example.atlassian.net/"), "example.atlassian.net");
  assert.equal(U.normalizeHost("http://example.atlassian.net"), null);
  assert.deepEqual(U.originsForSites(wild), []);
});

test("plain http is rejected everywhere", () => {
  assert.equal(U.normalizeBaseUrl("http://jira.corp.local/jira"), null);
  assert.equal(U.normalizeBaseUrl("https://jira.corp.local/jira/"), "https://jira.corp.local/jira");
  const httpSite = [{ id: "h", type: "server", baseUrl: "http://jira.corp.local/jira", token: "pat" }];
  assert.equal(U.parseAtlassianUrl("http://jira.corp.local/jira/browse/A-1", httpSite), null);
  assert.equal(U.parseAtlassianUrl("https://jira.corp.local/jira/browse/A-1", httpSite), null);
  assert.deepEqual(U.originsForSites(httpSite), []);
  assert.equal(parse("http://jira.example.com/browse/OPS-1"), null);
});

test("non-Atlassian and unsafe URLs are ignored", () => {
  assert.equal(parse("https://atlassian.net/browse/A-1"), null);
  assert.equal(parse("https://evil.com/browse/A-1"), null);
  assert.equal(parse("https://example.atlassian.net.evil.com/browse/A-1"), null);
  assert.equal(parse("http://example.atlassian.net/browse/A-1"), null);
  assert.equal(parse("https://user:pw@example.atlassian.net/browse/A-1"), null);
  assert.equal(parse("not a url"), null);
  assert.equal(parse("javascript:alert(1)"), null);
});

test("Confluence Cloud pages", () => {
  const r = parse("https://example.atlassian.net/wiki/spaces/TEAM/pages/123456/Some+Page");
  assert.equal(r.product, "confluence");
  assert.equal(r.kind, "page");
  assert.equal(r.id, "123456");
  assert.equal(r.spaceKey, "TEAM");
  assert.equal(r.base, "https://example.atlassian.net/wiki");

  assert.equal(parse("https://example.atlassian.net/wiki/spaces/TEAM/pages/123456").id, "123456");
  assert.equal(parse("https://example.atlassian.net/wiki/spaces/TEAM/pages/edit-v2/77").id, "77");
  const blog = parse("https://example.atlassian.net/wiki/spaces/TEAM/blog/2024/01/31/999/Title");
  assert.equal(blog.kind, "blogpost");
  assert.equal(blog.id, "999");
  assert.equal(parse("https://example.atlassian.net/wiki/spaces/TEAM/whiteboard/55").kind, "whiteboard");
  const view = parse("https://example.atlassian.net/wiki/pages/viewpage.action?pageId=42");
  assert.equal(view.kind, "content");
  assert.equal(view.id, "42");
  const tiny = parse("https://example.atlassian.net/wiki/x/h9YS");
  assert.equal(tiny.kind, "tiny");
  assert.equal(tiny.tiny, "h9YS");
  assert.equal(parse("https://example.atlassian.net/wiki/spaces/TEAM/overview"), null);
  assert.equal(parse("https://example.atlassian.net/wiki/home"), null);
});

test("Data Center Jira and Confluence", () => {
  const j = parse("https://jira.example.com/browse/OPS-12");
  assert.equal(j.product, "jira");
  assert.equal(j.cloud, false);
  assert.equal(j.base, "https://jira.example.com");

  const c = parse("https://example.com/confluence/pages/viewpage.action?pageId=1001");
  assert.equal(c.product, "confluence");
  assert.equal(c.kind, "content");
  assert.equal(c.base, "https://example.com/confluence");

  const d = parse("https://example.com/confluence/display/ENG/Release+Notes");
  assert.equal(d.kind, "display");
  assert.equal(d.spaceKey, "ENG");
  assert.equal(d.title, "Release Notes");

  assert.equal(parse("https://example.com/confluence/spaces/ENG/pages/5/X").kind, "content");
  assert.equal(parse("https://example.com/confluencex/display/ENG/X"), null);
  assert.equal(parse("https://example.com/display/ENG/X"), null);
});

test("disabled sites are ignored", () => {
  assert.equal(U.parseAtlassianUrl("https://example.atlassian.net/browse/A-1", [{ ...cloud, enabled: false }]), null);
});

test("tiny link round trip", () => {
  assert.equal(U.encodeTinyId("1234567"), "h9YS");
  assert.equal(U.decodeTinyId("h9YS"), "1234567");
  for (const id of ["1", "65", "98765", "2147483648", "4294967296", "123456789012"]) {
    assert.equal(U.decodeTinyId(U.encodeTinyId(id)), id, id);
  }
  assert.equal(U.decodeTinyId("!!"), null);
  assert.equal(U.decodeTinyId("AAAAAAAAAAAAAAAA"), null);
});

test("formatTemplate", () => {
  assert.equal(U.formatTemplate("{key}: {summary}", { key: "PROJ-123", summary: "Fix login" }), "PROJ-123: Fix login");
  assert.equal(U.formatTemplate("{key} [{status}]", { key: "A-1", status: "Done" }), "A-1 [Done]");
  assert.equal(U.formatTemplate("{key} {nope}", { key: "A-1" }), "A-1 {nope}");
});

test("originsForSites", () => {
  assert.deepEqual(U.originsForSites(sites).sort(), [
    "https://example.atlassian.net/*",
    "https://example.com/*",
    "https://jira.example.com/*",
    "https://other.atlassian.net/*",
  ]);
});

test("parser-differential URLs are rejected", () => {
  assert.equal(parse("https://example.atlassian.net\\@evil.com/issues/PROJ-1"), null);
  assert.equal(parse("https://example.atlassian.net\\browse\\PROJ-1"), null);
  assert.equal(parse("https://example.atlassian.net%2F@evil.com/browse/PROJ-1"), null);
  assert.equal(parse("https://evil.com@example.atlassian.net/browse/PROJ-1"), null);
  assert.equal(parse("https://example.atlassian.net:443/browse/PROJ-1"), null);
  assert.equal(parse("https://example.atlassian.net/browse/PROJ-1\n").key, "PROJ-1"); // surrounding whitespace is trimmed
  assert.equal(parse("https://example.atlassian.net/bro\twse/PROJ-1"), null);
  assert.equal(parse("HTTPS://EXAMPLE.atlassian.net/browse/PROJ-1").url, "https://example.atlassian.net/browse/PROJ-1");
});

test("Jira issue paths are anchored to real layouts", () => {
  assert.equal(parse("https://example.atlassian.net/anything/at/all/issues/PROJ-1"), null);
  assert.equal(parse("https://example.atlassian.net/x/browse/PROJ-1"), null);
  assert.equal(parse("https://example.atlassian.net/browse/PROJ-1/extra"), null);
  assert.equal(parse("https://example.atlassian.net/jira/core/projects/OPS/issues/OPS-3").key, "OPS-3");
  assert.equal(parse("https://example.atlassian.net/jira/servicedesk/projects/HD/queues/custom/1/x/HD-42"), null);
  assert.equal(parse("https://jira.example.com/projects/OPS/issues/OPS-5").key, "OPS-5");
  assert.equal(parse("https://jira.example.com/foo/projects/OPS/issues/OPS-5"), null);
});

test("parsed url is the normalised href", () => {
  assert.equal(parse("https://example.atlassian.net/browse/PROJ-1?a=b#c").url, "https://example.atlassian.net/browse/PROJ-1?a=b#c");
});
