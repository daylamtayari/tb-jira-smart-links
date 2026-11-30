/* global TJLUrls */
/*
 * Compose script: runs inside the message editor document.
 *
 * - Paste: a single pasted Jira/Confluence URL is inserted as a link, and a Google-Docs-style chip
 *   offers to replace it with "KEY-123: Summary" (Tab = convert, Esc = dismiss).
 * - Toolbar button: converts the user's own visible links. Quoted/forwarded mail and hidden content
 *   are skipped because they may come from someone else.
 *
 * The chip lives in a closed shadow root on a <tjl-chip> host appended outside <body>, so its
 * content never becomes part of the message. The empty host is removed before sending.
 */
(() => {
  "use strict";

  if (window.__tjlComposeLoaded) return;
  window.__tjlComposeLoaded = true;

  const HOST_TAG = "tjl-chip";
  const ERROR_AUTOHIDE_MS = 8000;
  const TOAST_MS = 4000;
  const CONVERT_ALL_MAX = 20; // links looked up per toolbar click
  const CONVERT_ALL_CONFIRM_ABOVE = 3; // ask before converting more than this many
  const CONVERT_ALL_CONCURRENCY = 4;
  // Content written by someone else: reply quotes, their attribution line, inline forwards.
  const FOREIGN_CONTENT = 'blockquote[type="cite"], .moz-cite-prefix, .moz-forward-container';

  let ctx = null; // { isPlainText, mode, sites }
  let chip = null; // { host, root, box, entry, timer }

  // -------------------------------------------------------------------------
  // Context / settings
  // -------------------------------------------------------------------------

  function applyContext(next) {
    ctx = next;
    if (ctx.isPlainText || ctx.mode === "off") dismiss();
  }

  browser.runtime
    .sendMessage({ type: "getContext" })
    .then(applyContext)
    .catch((e) => console.error("Atlassian Smart Links: no context", e));

  browser.runtime.onMessage.addListener((msg) => {
    switch (msg && msg.type) {
      case "context":
        applyContext(msg);
        return undefined;
      case "convertAll":
        return startConvertAll();
      case "cleanup":
        removeChipHosts();
        return Promise.resolve(true);
      default:
        return undefined;
    }
  });

  function enabled() {
    return ctx && !ctx.isPlainText && ctx.mode !== "off";
  }

  // -------------------------------------------------------------------------
  // HTML helpers
  // -------------------------------------------------------------------------

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function linkHtml(url, text, marker) {
    const data = marker ? ` data-tjl="${marker}"` : "";
    return `<a href="${escapeHtml(url)}"${data}>${escapeHtml(text)}</a>`;
  }

  /** Insert HTML at the current selection (undoable), returning the inserted <a>. */
  function insertLinkAtSelection(url, text) {
    const marker = "tjl" + Math.random().toString(36).slice(2);
    let ok = false;
    try {
      ok = document.execCommand("insertHTML", false, linkHtml(url, text, marker));
    } catch (e) {
      ok = false;
    }
    let a = document.querySelector(`a[data-tjl="${marker}"]`);
    if (!ok || !a) {
      // Fallback without undo support.
      const sel = window.getSelection();
      if (!sel.rangeCount) return null;
      const range = sel.getRangeAt(0);
      range.deleteContents();
      a = document.createElement("a");
      a.href = url;
      a.textContent = text;
      range.insertNode(a);
      range.setStartAfter(a);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    a.removeAttribute("data-tjl");
    return a;
  }

  /** Replace a node (or text range) with a link, keeping the caret where the user left it. */
  function replaceWithLink(target, url, text) {
    const sel = window.getSelection();
    const saved = sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
    const range = document.createRange();
    if (target instanceof Range) {
      range.setStart(target.startContainer, target.startOffset);
      range.setEnd(target.endContainer, target.endOffset);
    } else {
      range.selectNode(target);
    }
    const replacedNode = target instanceof Range ? null : target;

    sel.removeAllRanges();
    sel.addRange(range);
    const a = insertLinkAtSelection(url, text);

    // Restore the caret unless it was inside the replaced link.
    if (
      saved &&
      saved.startContainer.isConnected &&
      !(replacedNode && replacedNode.contains(saved.startContainer))
    ) {
      try {
        sel.removeAllRanges();
        sel.addRange(saved);
      } catch (e) {
        // Leave the caret after the new link.
      }
    }
    return a;
  }

  // -------------------------------------------------------------------------
  // Paste handling
  // -------------------------------------------------------------------------

  function selectionInsideLink() {
    const sel = window.getSelection();
    if (!sel.rangeCount) return false;
    let node = sel.getRangeAt(0).startContainer;
    for (; node && node !== document.body; node = node.parentNode) {
      if (node.nodeName === "A") return true;
    }
    return false;
  }

  function onPaste(e) {
    if (!enabled() || !e.clipboardData) return;
    const text = (e.clipboardData.getData("text/plain") || "").trim();
    if (!text || /\s/.test(text) || !/^https:\/\//i.test(text)) return;
    const ref = TJLUrls.parseAtlassianUrl(text, ctx.sites);
    if (!ref) return;

    const sel = window.getSelection();
    // Leave "paste URL over selected text" and pastes inside existing links alone.
    if (!sel.rangeCount || !sel.getRangeAt(0).collapsed || selectionInsideLink()) return;

    e.preventDefault();
    e.stopPropagation();
    // Insert the parsed, normalised URL (the one that will be checked), never the raw clipboard text.
    const anchor = insertLinkAtSelection(ref.url, ref.url);
    if (anchor) lookup({ anchor, url: ref.url, original: anchor.textContent, ref });
  }

  document.addEventListener("paste", onPaste, true);

  // -------------------------------------------------------------------------
  // Lookup + conversion
  // -------------------------------------------------------------------------

  function stillValid(entry) {
    return (
      entry.anchor.isConnected &&
      entry.anchor.getAttribute("href") === entry.url &&
      entry.anchor.textContent === entry.original
    );
  }

  function placeholderLabel(ref) {
    if (ref.product === "jira") return ref.key;
    return "Confluence page";
  }

  async function lookup(entry) {
    entry.state = "loading";
    const ask = ctx.mode === "ask";
    if (ask) showChip(entry);

    let res;
    try {
      res = await browser.runtime.sendMessage({ type: "resolve", url: entry.url });
    } catch (e) {
      res = { ok: false, code: "error", message: String(e && e.message ? e.message : e) };
    }

    if (res.ok && res.url !== entry.url) {
      res = { ok: false, code: "error", message: "Link changed during lookup; not converting" };
    }
    if (res.ok) {
      entry.state = "ready";
      entry.text = res.text;
      entry.verifiedUrl = res.url;
      if (!ask || entry.convertWhenReady) {
        convert(entry);
      } else if (chip && chip.entry === entry) {
        renderChip();
      }
    } else {
      entry.state = "error";
      entry.error = res;
      // In auto mode, only surface problems the user can fix.
      const actionable = ["config", "auth", "permission"].includes(res.code);
      if (ask || actionable) {
        if (!ask) showChip(entry);
        if (chip && chip.entry === entry) renderChip();
      }
    }
  }

  function convert(entry) {
    if (chip && chip.entry === entry) dismiss();
    if (!entry.text || !entry.verifiedUrl || !stillValid(entry)) return false;
    replaceWithLink(entry.anchor, entry.verifiedUrl, entry.text);
    return true;
  }

  // -------------------------------------------------------------------------
  // Toolbar button: convert the user's own visible links
  // -------------------------------------------------------------------------

  function tryDecodeURI(s) {
    try {
      return decodeURI(s);
    } catch (e) {
      return s;
    }
  }

  function isForeign(node) {
    const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    return !el || !!el.closest(FOREIGN_CONTENT);
  }

  /** Rendered and readable: not display:none / hidden / transparent / zero-size / tiny text. */
  function isVisible(el, rangeForText) {
    for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.display === "none" || cs.visibility !== "visible" || parseFloat(cs.opacity) < 0.2) return false;
      if (cs.clipPath && cs.clipPath !== "none") return false;
    }
    if (parseFloat(getComputedStyle(el).fontSize) < 6) return false;
    const target = rangeForText || el;
    if (target.getClientRects().length === 0) return false;
    const r = target.getBoundingClientRect();
    return r.width >= 4 && r.height >= 6;
  }

  function collectTargets() {
    const targets = [];
    for (const a of document.body.querySelectorAll("a[href]")) {
      const href = a.getAttribute("href");
      const label = a.textContent.trim();
      // Only links whose visible text is the URL itself; never touch hand-written link text.
      if (label !== href && label !== tryDecodeURI(href)) continue;
      if (isForeign(a) || !isVisible(a)) continue;
      const ref = TJLUrls.parseAtlassianUrl(href, ctx.sites);
      if (ref) targets.push({ kind: "anchor", node: a, original: a.textContent, ref });
    }

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!/https:\/\//i.test(node.data)) return NodeFilter.FILTER_REJECT;
        if (node.parentElement && node.parentElement.closest("a, style, script")) return NodeFilter.FILTER_REJECT;
        return isForeign(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
      },
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const re = /https:\/\/[^\s<>"']+/gi;
      let m;
      while ((m = re.exec(node.data))) {
        const raw = m[0].replace(/[.,;:!?)\]]+$/, "");
        const ref = TJLUrls.parseAtlassianUrl(raw, ctx.sites);
        if (!ref) continue;
        const range = document.createRange();
        range.setStart(node, m.index);
        range.setEnd(node, m.index + raw.length);
        if (!isVisible(node.parentElement, range)) continue;
        targets.push({ kind: "text", node, start: m.index, end: m.index + raw.length, raw, ref });
      }
    }
    return targets;
  }

  async function resolveAll(targets) {
    const results = new Array(targets.length);
    let next = 0;
    async function worker() {
      while (next < targets.length) {
        const i = next++;
        try {
          results[i] = await browser.runtime.sendMessage({ type: "resolve", url: targets[i].ref.url });
        } catch (e) {
          results[i] = { ok: false, code: "error", message: String(e && e.message ? e.message : e) };
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONVERT_ALL_CONCURRENCY, targets.length) }, worker));
    return results;
  }

  function startConvertAll() {
    if (!enabled()) return Promise.resolve({ converted: 0 });
    const all = collectTargets();
    if (all.length === 0) {
      toast("No Jira or Confluence links to convert in your text (quoted text is skipped)");
      return Promise.resolve({ converted: 0 });
    }
    const targets = all.slice(0, CONVERT_ALL_MAX);
    const extra = all.length - targets.length;
    if (targets.length > CONVERT_ALL_CONFIRM_ABOVE) {
      showChip({
        state: "confirm",
        ref: null,
        message: `Convert ${targets.length} Jira/Confluence links in your message?`,
        hint: extra > 0 ? `Only the first ${CONVERT_ALL_MAX} (${extra} more left as URLs)` : "Quoted text is skipped",
        run: () => convertTargets(targets, extra),
      });
      return Promise.resolve({ pending: targets.length });
    }
    return convertTargets(targets, extra);
  }

  async function convertTargets(targets, extra) {
    toast(`Looking up ${targets.length} link${targets.length > 1 ? "s" : ""}…`, 0);
    const results = await resolveAll(targets);

    // Replace in reverse document order so earlier text offsets stay valid.
    let converted = 0;
    let firstError = null;
    for (let i = targets.length - 1; i >= 0; i--) {
      const t = targets[i];
      const res = results[i];
      if (!res.ok || res.url !== t.ref.url) {
        firstError = firstError || (res.ok ? null : res);
        continue;
      }
      if (t.kind === "anchor") {
        if (!t.node.isConnected || t.node.textContent !== t.original) continue;
        replaceWithLink(t.node, res.url, res.text);
      } else {
        if (!t.node.isConnected || t.node.data.slice(t.start, t.end) !== t.raw) continue;
        const range = document.createRange();
        range.setStart(t.node, t.start);
        range.setEnd(t.node, t.end);
        replaceWithLink(range, res.url, res.text);
      }
      converted++;
    }

    if (firstError && converted === 0) {
      showChip({ state: "error", error: firstError, ref: null });
    } else {
      const skipped = targets.length - converted + extra;
      toast(`Converted ${converted} link${converted === 1 ? "" : "s"}` + (skipped ? ` (${skipped} left as URLs)` : ""));
    }
    return { converted };
  }

  // -------------------------------------------------------------------------
  // Chip UI
  // -------------------------------------------------------------------------

  const CHIP_CSS = `
    :host { all: initial; }
    .box {
      position: absolute;
      z-index: 2147483647;
      display: flex;
      align-items: center;
      gap: 10px;
      max-width: min(560px, calc(100vw - 24px));
      padding: 8px 10px 8px 12px;
      border-radius: 8px;
      background: #fff;
      color: #1f1f1f;
      box-shadow: 0 1px 3px rgba(0,0,0,.25), 0 4px 12px rgba(0,0,0,.15);
      font: 13px/1.35 system-ui, -apple-system, "Segoe UI", Roboto, Ubuntu, sans-serif;
      user-select: none;
      -moz-user-select: none;
      cursor: default;
    }
    .icon { flex: none; width: 18px; height: 18px; display: flex; }
    .icon svg { width: 18px; height: 18px; }
    .text { min-width: 0; display: flex; flex-direction: column; }
    .title { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .hint { color: #5f6368; font-size: 12px; }
    .error .title { color: #b3261e; font-weight: 500; white-space: normal; }
    kbd {
      font: inherit; font-size: 11px; padding: 0 4px; border-radius: 3px;
      border: 1px solid #c4c7c5; background: #f1f3f4;
    }
    .actions { flex: none; display: flex; gap: 4px; margin-left: auto; }
    button {
      font: inherit; border: 0; border-radius: 4px; padding: 4px 10px; cursor: pointer;
      background: transparent; color: #0b57d0; font-weight: 600;
    }
    button:hover { background: rgba(11,87,208,.08); }
    button.close { color: #5f6368; padding: 4px 6px; font-weight: 400; }
    .spinner {
      width: 14px; height: 14px; border-radius: 50%;
      border: 2px solid #c4c7c5; border-top-color: #0b57d0;
      animation: spin .8s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    @media (prefers-color-scheme: dark) {
      .box { background: #2b2c2f; color: #e3e3e3; box-shadow: 0 1px 3px rgba(0,0,0,.6), 0 4px 12px rgba(0,0,0,.5); }
      .hint { color: #a8abaf; }
      kbd { background: #3c3d40; border-color: #5f6368; }
      button { color: #a8c7fa; }
      button:hover { background: rgba(168,199,250,.12); }
      button.close { color: #a8abaf; }
      .error .title { color: #f2b8b5; }
    }
  `;

  // Same artwork as icons/icon.svg, so the chip matches the add-on icon.
  const ICONS = {
    link:
      '<svg viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#0C66E4"/><path fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" d="M27 37l10-10M24 30l-4 4a7 7 0 0 0 10 10l4-4M40 34l4-4a7 7 0 0 0-10-10l-4 4"/></svg>',
    warn:
      '<svg viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#E8A33D"/><path fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" d="M32 15v22"/><circle cx="32" cy="48" r="4.5" fill="#fff"/></svg>',
  };

  /** Build an icon from the static SVG markup above (never from untrusted input). */
  function svgIcon(markup) {
    const svg = new DOMParser().parseFromString(
      markup.replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" '),
      "image/svg+xml"
    ).documentElement;
    return document.importNode(svg, true);
  }

  function removeChipHosts() {
    if (chip) {
      clearTimeout(chip.timer);
      chip = null;
    }
    for (const el of document.querySelectorAll(HOST_TAG)) el.remove();
  }

  function dismiss() {
    removeChipHosts();
  }

  function createChip(entry) {
    removeChipHosts();
    const host = document.createElement(HOST_TAG);
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = CHIP_CSS;
    const box = document.createElement("div");
    box.className = "box";
    box.setAttribute("role", "dialog");
    root.append(style, box);

    // Keep the editor's caret/selection untouched when interacting with the chip.
    box.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const action = e.target.closest && e.target.closest("[data-action]");
      if (action) onChipAction(action.dataset.action);
    });

    document.documentElement.appendChild(host);
    chip = { host, root, box, entry, timer: null };
  }

  function showChip(entry) {
    createChip(entry);
    renderChip();
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function button(label, action, cls) {
    const b = el("button", cls, label);
    b.dataset.action = action;
    b.tabIndex = -1;
    return b;
  }

  function renderChip() {
    if (!chip) return;
    const { box, entry } = chip;
    box.replaceChildren();
    box.classList.toggle("error", entry.state === "error");
    clearTimeout(chip.timer);

    const icon = el("span", "icon");
    const text = el("div", "text");
    const actions = el("div", "actions");

    if (entry.state === "loading") {
      icon.appendChild(el("span", "spinner"));
      text.append(el("span", "title", `Looking up ${placeholderLabel(entry.ref)}…`));
      const hint = el("span", "hint");
      hint.append("Press ", el("kbd", null, "Tab"), " to replace the URL when ready");
      text.append(hint);
      actions.append(button("✕", "dismiss", "close"));
    } else if (entry.state === "ready") {
      icon.appendChild(svgIcon(ICONS.link));
      text.append(el("span", "title", entry.text));
      const hint = el("span", "hint");
      hint.append("Press ", el("kbd", null, "Tab"), " to replace the URL");
      text.append(hint);
      actions.append(button("Convert", "convert"), button("✕", "dismiss", "close"));
    } else if (entry.state === "error") {
      icon.appendChild(svgIcon(ICONS.warn));
      text.append(el("span", "title", errorMessage(entry.error)));
      if (["config", "auth", "permission"].includes(entry.error.code)) {
        actions.append(button("Settings", "settings"));
      }
      actions.append(button("✕", "dismiss", "close"));
      chip.timer = setTimeout(dismiss, ERROR_AUTOHIDE_MS);
    } else if (entry.state === "confirm") {
      icon.appendChild(svgIcon(ICONS.link));
      text.append(el("span", "title", entry.message));
      const hint = el("span", "hint");
      hint.append(entry.hint + " · ", el("kbd", null, "Tab"), " to convert");
      text.append(hint);
      actions.append(button("Convert", "convert"), button("✕", "dismiss", "close"));
    } else if (entry.state === "toast") {
      icon.appendChild(svgIcon(ICONS.link));
      text.append(el("span", "title", entry.message));
      if (entry.timeout) chip.timer = setTimeout(dismiss, entry.timeout);
    }

    box.append(icon, text, actions);
    positionChip();
  }

  function errorMessage(err) {
    switch (err && err.code) {
      case "config":
        return "Atlassian Smart Links isn't set up yet — add your API token in Settings";
      case "auth":
        return "Atlassian rejected your API token — check it in Settings";
      case "permission":
        return err.message + " — grant it in Settings";
      default:
        return (err && err.message) || "Lookup failed";
    }
  }

  function toast(message, timeout = TOAST_MS) {
    showChip({ state: "toast", message, timeout, ref: null });
  }

  function positionChip() {
    if (!chip) return;
    const { box, entry } = chip;
    const vw = document.documentElement.clientWidth;
    let left;
    let top;
    if (entry && entry.anchor && entry.anchor.isConnected) {
      const rects = entry.anchor.getClientRects();
      const r = rects.length ? rects[rects.length - 1] : entry.anchor.getBoundingClientRect();
      left = r.left;
      top = r.bottom + 6;
    } else {
      left = 12;
      top = 12;
    }
    const width = box.offsetWidth || 300;
    left = Math.max(8, Math.min(left, vw - width - 8));
    box.style.left = `${left + window.scrollX}px`;
    box.style.top = `${top + window.scrollY}px`;
  }

  function onChipAction(action) {
    if (!chip) return;
    const entry = chip.entry;
    if (action === "convert" && entry && entry.state === "ready") {
      convert(entry);
    } else if (action === "convert" && entry && entry.state === "confirm") {
      dismiss();
      entry.run();
    } else if (action === "settings") {
      browser.runtime.sendMessage({ type: "openOptions" });
      dismiss();
    } else {
      dismiss();
    }
  }

  // Keyboard: Tab converts, Esc dismisses, anything else that edits dismisses.
  document.addEventListener(
    "keydown",
    (e) => {
      if (!chip || !chip.entry) return;
      const entry = chip.entry;
      if (["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(e.key)) return;

      if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
        if (entry.state === "ready") {
          e.preventDefault();
          e.stopPropagation();
          convert(entry);
          return;
        }
        if (entry.state === "confirm") {
          e.preventDefault();
          e.stopPropagation();
          dismiss();
          entry.run();
          return;
        }
        if (entry.state === "loading") {
          e.preventDefault();
          e.stopPropagation();
          entry.convertWhenReady = true;
          return;
        }
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
      }
      dismiss();
    },
    true
  );

  document.addEventListener(
    "mousedown",
    (e) => {
      if (chip && e.target !== chip.host) dismiss();
    },
    true
  );
  window.addEventListener("resize", positionChip);
  document.addEventListener("scroll", positionChip, true);
  document.addEventListener("input", positionChip, true);

  // Clean up any host element saved into a draft by an autosave while a chip was visible.
  removeChipHosts();
})();
