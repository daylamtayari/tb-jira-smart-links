# Development

Atlassian Smart Links is a Thunderbird MailExtension (manifest v3) using only
stable WebExtension APIs, no experiments. The code is plain JavaScript with no
bundler. npm is only used for the pinned `web-ext` (lint and packaging) and for
running the unit tests.

## Running from source

1. Thunderbird ▸ Tools ▸ Developer Tools ▸ **Debug Add-ons**.
2. **Load Temporary Add-on…** and select `manifest.json`.
3. Click **Reload** on the same page after code changes. A temporary add-on is
   removed when Thunderbird restarts.

## Commands

```sh
npm ci          # install the pinned web-ext (needed for lint/build only)
npm test        # unit tests (Node 20+)
npm run lint    # web-ext lint
npm run build   # package dist/tb-jira-smart-links-<version>.xpi
```

- **Lint warnings:** expect 3, all from Firefox-only checks: Firefox doesn't
  know Thunderbird's `compose` permission, and two warnings that
  `data_collection_permissions` is newer than `strict_min_version` in Firefox
  terms. Lint only fails on errors.
- **Pinned build tool:** `web-ext` is pinned to an exact version in
  `package-lock.json`, so a build never fetches a newer release. Dependabot
  proposes updates, including for web-ext's own dependencies.
- **Packaged files:** `web-ext build` includes everything except dotfiles and
  the `--ignore-files` list in `package.json` (tests, npm files, `DEV.md`,
  `dist/`, `node_modules/`). Add new dev-only files there.
- **Version:** `version` lives in `manifest.json` (what Thunderbird uses) and
  in `package.json` / `package-lock.json`. Keep them in sync.

## Layout

```
manifest.json         MV3 manifest
background.js         compose-script registration, messaging, toolbar button
lib/urls.js           URL recognition, short-link decoding, link text templates
lib/atlassian.js      Atlassian REST client and cache
lib/settings.js       settings defaults, storage and migration
compose/compose.js    paste handling, inline chip, toolbar conversion (runs in the compose editor)
options/              settings page
tests/                unit tests (node:test)
```

`lib/urls.js` is a classic script with a `module.exports` guard, so the same
parser loads in the background page, the compose script, the options page and
the Node tests.

## How it works

### Sites

Users list each site explicitly:

- **Atlassian Cloud:** a host such as `example.atlassian.net`, with the account
  email and an API token, sent as HTTP Basic auth (`email:token`).
- **Data Center / Server:** an `https://` base URL including any context path
  (such as `https://example.com/jira`), with a Personal Access Token sent as
  `Authorization: Bearer <token>`.

No wildcards are accepted, because anyone can create a `*.atlassian.net`
tenant, and only HTTPS is allowed. The manifest declares `https://*/*` as an
*optional* host permission and each listed site's origin is requested when the
user saves.

**Migration from 0.1.0:** 0.1.0 defaulted to a `*.atlassian.net` wildcard
host, which sent the token to any Cloud site. `withDefaults()` in
`lib/settings.js` clears any wildcard Cloud host on load (keeping the email and
token) so the settings page asks for a real site.

### API calls (`lib/atlassian.js`)

| Lookup | Cloud | Data Center / Server |
|---|---|---|
| Jira issue | `GET /rest/api/3/issue/{key}?fields=summary,status,issuetype` | `GET /rest/api/2/issue/{key}?fields=…` |
| Confluence by ID | `GET /wiki/api/v2/{pages\|blogposts\|whiteboards\|databases\|folders\|embeds}/{id}` | `GET /rest/api/content/{id}?expand=space` |
| Confluence `/display/SPACE/Title` | n/a | `GET /rest/api/content?spaceKey=…&title=…&limit=1` |
| Test connection | `/rest/api/3/myself`, `/wiki/rest/api/user/current` | `/rest/api/2/myself`, `/rest/api/user/current` |

- `viewpage.action?pageId=` links on Cloud may be a page or a blog post, so the
  pages endpoint is tried first, then blog posts.
- Confluence short links (`/wiki/x/AbCd`) are decoded locally to a content ID.
  The pasted URL is never requested.
- Requests use `credentials: "omit"`, `redirect: "error"` (credentials are
  never carried across a redirect, not even same-origin) and a 15-second
  timeout.
- Successful lookups are cached for 10 minutes; failures are not cached.

### Compose script (`compose/compose.js`)

- **Paste:** single-URL pastes are intercepted and re-inserted as
  `<a href=url>url</a>` via `execCommand("insertHTML")`, so the add-on holds a
  direct reference to the inserted link and <kbd>Ctrl</kbd>+<kbd>Z</kbd> undoes
  a conversion. The parsed, normalised URL is inserted, never the raw
  clipboard text.
- **Rejected URLs:** anything parsers could disagree on (backslashes, control
  characters, userinfo, or a written authority that differs from the parsed
  host). Jira issue paths are anchored to real layouts.
- **Chip:** a shadow-DOM host element (`<tjl-chip>`) appended outside
  `<body>`, so the chip's contents never serialize into the message. The empty
  host is removed before send (`compose.onBeforeSend` → message to the compose
  script), and any stray host is cleaned up when a draft is reopened.
  <kbd>Tab</kbd> converts, <kbd>Esc</kbd> dismisses.
- **Toolbar button (convert all):** skips `blockquote[type=cite]`,
  `.moz-cite-prefix`, `.moz-forward-container` and invisible content
  (display, visibility, opacity, clip-path, zero-size boxes, font smaller than
  6px). This stops hidden links planted by a sender from having their titles
  looked up and leaked into a reply. At most 20 links per click, 4 lookups at a
  time, with a confirmation above 3.
- **Isolation:** the compose script never sees tokens. Only the background
  script talks to Atlassian.
- **Insertion:** titles are inserted with `textContent`, never as HTML.

### Data disclosure

Because credentials leave the add-on, the manifest declares
`data_collection_permissions: { required: ["authenticationInfo"] }`. The README's
Privacy & security section opens with the matching data-disclosure table; keep
the two in sync when anything new is sent.

## CI and releases

- `.github/workflows/build.yml` runs on every push to `main` and every pull
  request: `npm ci`, a check that `manifest.json` and `package.json` versions
  match, `npm test`, `npm run lint`, `npm run build`, and uploads the `.xpi` as
  a workflow artifact.
- `.github/workflows/autorelease.yml` runs when a `vX.Y` or `vX.Y.Z` tag is
  pushed. It checks that the tag matches the `manifest.json` version, runs the
  tests, builds the `.xpi`, and publishes a GitHub release with the `.xpi` plus
  `SHA256SUMS` and `MD5SUMS`.
- Dependabot keeps the GitHub Actions and npm versions up to date.

To cut a release:

```sh
# bump "version" in manifest.json, then sync package.json and the lockfile:
npm version --no-git-tag-version 1.0.1
git commit -am "Release 1.0.1"
git tag v1.0.1
git push origin main v1.0.1
```
