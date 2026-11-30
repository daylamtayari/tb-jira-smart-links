# Atlassian Smart Links for Thunderbird

Paste a Jira or Confluence link while writing an email and Thunderbird offers to turn it into a
readable link, like Google Docs smart chips:

```
https://example.atlassian.net/browse/PROJ-123   →   PROJ-123: Fix login redirect loop
                                                    (linked to the issue)
```

Works with Thunderbird 128+ on Windows, macOS and Linux.

## Features

- **Readable titles for pasted links.** Jira issues become `PROJ-123: Issue summary` and
  Confluence pages show their title.
- **Jira and Confluence, Cloud and Data Center / Server**, across as many sites as you need.
- **Convert existing links** in your own text with one click, skipping quoted mail and hidden content.
- **Customisable link text** for Jira and Confluence.
- **No server and no telemetry.** Lookups go straight from Thunderbird to your Atlassian sites.

## Usage

- **Paste a link.** A chip appears under it showing the issue or page title.
  - Press <kbd>Tab</kbd> or click **Convert** to replace the URL.
  - Press <kbd>Esc</kbd> or keep typing to leave it as is.
  - Press <kbd>Ctrl</kbd>+<kbd>Z</kbd> to undo a conversion.
- **Convert links already in your message.** Use this for links typed earlier or where you dismissed
  the chip: click **Smart links** in the compose toolbar.
  - It converts bare URLs and links whose text is the URL itself. Links with custom text are left alone.
  - Quoted replies, forwarded messages and hidden content are skipped (see [Security](#privacy--security)).
  - It handles up to 20 links per click and asks first when there are more than 3.

**Plain-text messages are ignored.** Plain text can't contain hyperlinks, so the add-on does
nothing in plain-text compose windows.

## Supported links

| Product | URL forms |
|---|---|
| Jira Cloud | `/browse/KEY-1`, `/jira/…/projects/P/issues/KEY-1`, board `?selectedIssue=KEY-1`, service desk queues |
| Confluence Cloud | `/wiki/spaces/S/pages/123/…`, blog posts, whiteboards, databases, folders, `/wiki/pages/viewpage.action?pageId=123`, short links `/wiki/x/AbCd` |
| Jira Data Center / Server | `/browse/KEY-1`, `/projects/P/issues/KEY-1` |
| Confluence Data Center / Server | `/pages/viewpage.action?pageId=…`, `/display/SPACE/Title`, `/spaces/S/pages/123/…`, `/x/AbCd` |

Only HTTPS links on sites you've listed in settings are recognised.

## Installation

1. Download the latest `tb-jira-smart-links-<version>.xpi` from the
   [Releases page](https://github.com/daylamtayari/tb-jira-smart-links/releases/latest).
2. In Thunderbird open ☰ ▸ **Add-ons and Themes**.
3. Click the gear icon ▸ **Install Add-on From File…** and pick the downloaded `.xpi`.
4. The settings page opens. Follow [Setup](#setup) below.

The `.xpi` is not signed by Mozilla. If Thunderbird refuses to install it, check
`xpinstall.signatures.required` in Settings ▸ General ▸ **Config Editor…**.

To update, install the newer `.xpi` the same way. Your settings and tokens are kept.

## Setup

The settings page opens after installation. You can also reach it from
**Tools → Add-ons and Themes → Atlassian Smart Links → Options**.

1. **Atlassian Cloud:** enter your site's host (e.g. `example.atlassian.net`), your Atlassian
   account email and an API token.
   - Create the token at <https://id.atlassian.com/manage-profile/security/api-tokens> with
     **Create API token**. The "with scopes" variant doesn't work with site URLs.
   - Click **Test connection** to check it.
2. **More sites (optional):**
   - **+ Atlassian Cloud site:** add one per extra site. You can reuse the same email and token.
   - **+ Data Center / Server site:** enter the `https://` base URL, including any context path
     (e.g. `https://example.com/jira`), and a Personal Access Token. If Jira and Confluence live on
     different URLs, add each one separately.
3. Click **Save** and approve Thunderbird's permission prompt for the sites you listed.

Other settings:

| Setting | Options |
|---|---|
| Behaviour | Offer with a chip (default), convert automatically, or off |
| Jira link text | Default `{key}: {summary}`. Also available: `{status}`, `{type}` |
| Confluence link text | Default `{title}`. Also available: `{space}` |

## Privacy & security

**Data disclosure**

This add-on has no server, and the developer receives no data. To work, it sends the following
over HTTPS, and only to the Atlassian sites you list in settings:

| Data | Why |
|---|---|
| Your Atlassian email and API token, or your Data Center Personal Access Token | To authenticate the lookup |
| The issue key or Confluence page ID from each link you convert | To look up its title |

Links are found by reading the message you're writing locally, in Thunderbird. Nothing else from
your messages, contacts or accounts is read or sent, and there is no telemetry. Because credentials
leave the add-on, the manifest declares the `authenticationInfo` data category. Thunderbird
versions with the built-in data-consent prompt show it when you install.

**Credentials**
- Your token is stored unencrypted in the add-on's local storage in your Thunderbird profile, like
  other add-on settings. Use a token you can revoke.
- It is sent only to sites you listed explicitly, and only over HTTPS. `http://` sites are rejected.
- Wildcards such as `*.atlassian.net` aren't allowed, because anyone can create a site there.
- The add-on starts with no site access and asks permission for each site you add.
- Requests omit cookies and never follow redirects.
- The compose window never sees your token. Only the add-on's background script talks to Atlassian.

**What gets looked up**
- Only a URL you paste, or your own links when you click **Smart links**.
- The toolbar button skips:
  - quoted replies, the "On … wrote:" line and inline-forwarded messages
  - hidden content: `display:none`, `visibility:hidden`, transparent, clipped, zero-size or tiny text

  So a received email with hidden links can't make the add-on look up issue titles and quote them
  back in your reply.
- Limitation: text coloured to match its background, e.g. white on white, isn't detected. Because
  quoted mail is skipped, such text can only come from something you wrote or pasted yourself.

**What gets inserted**
- Titles are inserted as text, never as HTML.
- The link written into your email is the cleaned-up URL that was checked, not the raw pasted text.
- URLs that different parsers might read differently, e.g. containing `\`, `@` or encoded hosts,
  are ignored.

## Development

See [DEV.md](DEV.md) for running from source, tests, linting, building and project layout.

## License

Released into the public domain under [The Unlicense](LICENSE).

## AI Disclosure

This project was designed and tested by humans but all code was generated by Claude Fable 5.1 and Opus 5.5.
