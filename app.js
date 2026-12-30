/* AI HUB v3 — application logic.
   Talks to the Cloudflare Worker in /worker (POST /chat, /image, /title, GET /health).
   v3 adds attachments (images, PDF, Word, Excel, PowerPoint, text), live web/data answers with sources,
   deep thinking, message editing, code preview and custom instructions.
   v4 adds website projects with ZIP download (see builder.js and zip.js).
   It still works with the older worker that only returned { response } JSON. */
(function () {
  "use strict";

  const CFG = window.AI_HUB_CONFIG || {};
  const MD = window.AIHubMD, I18N = window.AIHubI18n, ORB = window.AIHubOrb;
  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
  const NS = "http://www.w3.org/2000/svg";
  const FILES = window.AIHubFiles, BUILDER = window.AIHubBuilder, ZIP = window.AIHubZip;

  const KEY_CHATS = "ai-hub-chats", KEY_SETTINGS = "ai-hub-settings";
  const ACCENTS = { mint: "#4FE3C8", violet: "#8F6BFF", amber: "#FFAE3D", rose: "#FF5E93", sky: "#4DAAFF" };
  const ACCENT_NAMES = { mint: "Mint", violet: "Violet", amber: "Amber", rose: "Rose", sky: "Sky" };
  const LANGS = [["auto", "Auto"], ["en", "English"], ["ur", "Urdu"], ["roman", "Roman Urdu"], ["hi", "Hindi"]];
  const MODES = [
    { id: "general", name: "General", desc: "Everyday questions and ideas", icon: "sparkles" },
    { id: "tutor", name: "Tutor", desc: "Step-by-step lessons and practice", icon: "cap" },
    { id: "coder", name: "Coder", desc: "Write, explain and debug code", icon: "code" },
    { id: "writer", name: "Writer", desc: "Drafts, emails and rewrites", icon: "pen" },
    { id: "translator", name: "Translator", desc: "Urdu, Roman Urdu, Hindi, English", icon: "globe" }
  ];
  const IMG_STYLES = [
    { id: "auto", name: "Auto" }, { id: "photo", name: "Photo" }, { id: "cinematic", name: "Cinematic" },
    { id: "anime", name: "Anime" }, { id: "3d", name: "3D render" }, { id: "watercolor", name: "Watercolor" }, { id: "minimal", name: "Minimal" }
  ];

  /* ---------- helpers ---------- */
  const store = {
    read(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (_) { return d; } },
    write(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (_) { return false; } }
  };
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const slug = (s) => String(s || "chat").toLowerCase().replace(/[^a-z0-9\u0600-\u06ff\u0900-\u097f]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "chat";

  function h(tag, attrs) {
    const el = document.createElement(tag);
    for (const k in attrs || {}) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    Array.prototype.slice.call(arguments, 2).flat().forEach((c) => {
      if (c == null || c === false) return;
      el.append(c.nodeType ? c : document.createTextNode(c));
    });
    return el;
  }
  function icon(name) {
    const s = document.createElementNS(NS, "svg"); s.setAttribute("class", "i");
    const u = document.createElementNS(NS, "use"); u.setAttribute("href", "#i-" + name);
    s.appendChild(u); return s;
  }
  function toast(text, opts) {
    opts = opts || {};
    const type = opts.type || (/couldn't|could not|failed|blocked|storage is full|not supported|isn't supported|larger than|wrong/i.test(text) ? "error" : "info");
    const box = $("#toasts");
    Array.from(box.children).filter((e) => e.firstChild.textContent === text).forEach((e) => e.remove());
    while (box.children.length > 2) box.firstChild.remove();
    const el = h("div", { class: "toast " + type, role: type === "error" ? "alert" : null }, h("span", { text }));
    const dismiss = () => { el.classList.add("out"); setTimeout(() => el.remove(), 260); };
    if (opts.action) el.append(h("button", { type: "button", text: opts.action, onclick: () => { dismiss(); opts.onAction && opts.onAction(); } }));
    if (type === "error") el.append(h("button", { type: "button", class: "close", "aria-label": "Dismiss", text: "✕", onclick: dismiss }));
    box.append(el);
    setTimeout(dismiss, opts.duration || (opts.action || type === "error" ? 7000 : 2600));
  }
  async function copyText(text, btn) {
    try { await navigator.clipboard.writeText(text); }
    catch (_) {
      const t = h("textarea", { style: "position:fixed;opacity:0" }); t.value = text;
      (btn && btn.closest("dialog") || document.body).append(t); t.select();
      let ok = false; try { ok = document.execCommand("copy"); } catch (__) {} t.remove();
      if (!ok) { toast("Couldn't copy. Select the text and copy it manually.", { type: "error" }); return; }
    }
    if (btn && btn.hasAttribute("data-copy-code")) {
      const o = btn.textContent; btn.textContent = "Copied"; setTimeout(() => { btn.textContent = o; }, 1400);
    } else toast("Copied to clipboard", { type: "success" });
  }
  function download(name, text, type) { ZIP.save(new Blob([text], { type }), name); }
  const scriptOf = (t) => (/[\u0600-\u06FF]/.test(t) ? (/[\u0679\u0688\u0691\u06BA\u06BE\u06C1\u06D2\u06A9\u06AF\u0686\u067E\u0698\u06CC]/.test(t) ? "ur" : "ar") : /[\u0900-\u097F]/.test(t) ? "hi" : "");

  /* ---------- elements ---------- */
  const app = $("#app"), stage = $("#stage"), messagesEl = $("#messages"), welcomeEl = $("#welcome");
  const input = $("#promptInput"), form = $("#chatForm"), sendBtn = $("#sendBtn");
  const chipsEl = $("#chips"), menuEl = $("#toolsMenu"), toolsBtn = $("#toolsBtn") || document.createElement("button"), micBtn = $("#micBtn");
  const historyEl = $("#historyList"), searchEl = $("#chatSearch"), langSel = $("#languageSelect");
  const toBottomBtn = $("#toBottom");
  const settingsDlg = $("#settingsDialog"), palDlg = $("#paletteDialog"), palInput = $("#palInput"), palList = $("#palList");

  /* ---------- settings ---------- */
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const defaults = { theme: "system", accent: "mint", size: "md", motion: !reduce, enterSend: true, stream: true, language: "auto", apiBase: CFG.apiBase || "", collapsed: false, web: "auto", think: false, name: "", about: "" };
  const savedSettings = store.read(KEY_SETTINGS, null);
  let settings = Object.assign({}, defaults, savedSettings || {});
  if (!savedSettings) {
    try {
      const lt = localStorage.getItem("ai-hub-theme"), ll = localStorage.getItem("ai-hub-language");
      if (lt === "light" || lt === "dark") settings.theme = lt;
      if (ll) settings.language = ll;
    } catch (_) {}
  }
  const resolvedTheme = () => (settings.theme === "system" ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : settings.theme);
  const isMobile = () => matchMedia("(max-width: 860px)").matches;

  function patch(p) { Object.assign(settings, p); store.write(KEY_SETTINGS, settings); applySettings(); }
  function applySettings() {
    const r = document.documentElement, t = resolvedTheme();
    r.dataset.theme = t; r.dataset.accent = settings.accent; r.dataset.motion = settings.motion ? "on" : "off";
    r.style.setProperty("--scale", { sm: 0.94, md: 1, lg: 1.1 }[settings.size] || 1);
    $("#metaTheme").content = t === "dark" ? "#080E1F" : "#F4F7FC";
    $("#themeToggle use").setAttribute("href", t === "dark" ? "#i-sun" : "#i-moon");
    app.classList.toggle("collapsed", !!settings.collapsed && !isMobile());
    if (langSel) langSel.value = settings.language;
    ORB.setMotion(settings.motion); ORB.refreshColor();
    I18N.apply(settings.language);
    renderChips();
    syncSettingsUI();
  }
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (settings.theme === "system") applySettings(); });
  const toggleTheme = () => patch({ theme: resolvedTheme() === "dark" ? "light" : "dark" });
  settings.apiBase = CFG.apiBase || settings.apiBase; settings.language = "auto"; settings.web = "auto";
  const api = (path) => String(settings.apiBase || "").replace(/\/+$/, "") + path;

  /* ---------- chat data ---------- */
  let chats = [], activeId = null, busy = false, busyChatId = null, controller = null, imageMode = false, imageStyle = "auto", stick = true;
  const imgCache = new Map();

  function normalizeChats(raw) {
    return (Array.isArray(raw) ? raw : []).filter((c) => c && typeof c.id === "string" && Array.isArray(c.messages)).map((c) => {
      const msgs = [];
      c.messages.forEach((m) => {
        if (!m || typeof m !== "object" || m.isImagePending) return;
        const text = String(m.text || "");
        if (m.role === "assistant" && (text === "" || text === "Thinking...") && m.type !== "image") return;
        let msg = { id: m.id || uid(), role: m.role === "user" ? "user" : "assistant", text, ts: m.ts || c.updated || Date.now() };
        const im = /^\[Generated image\]\s*([\s\S]*)$/.exec(text);
        if (msg.role === "assistant" && (im || m.type === "image")) {
          const prompt = im ? im[1] : String(m.prompt || text);
          msg = { id: msg.id, role: "assistant", type: "image", prompt, text: prompt, style: m.style, ts: msg.ts, state: m.state === "error" ? "error" : "expired", errorText: m.errorText };
        }
        if (m.error) msg.error = true;
        if (m.stopped) msg.stopped = true;
        if (m.cut) msg.cut = true;
        if (m.note) msg.note = String(m.note).slice(0, 300);
        if (msg.type === "image" && imgCache.has(msg.id)) msg.state = "ready";
        if (Array.isArray(m.atts) && msg.role === "user") msg.atts = m.atts.filter((a) => a && a.id).slice(0, 8).map(cleanAtt);
        if (Array.isArray(m.sources) && msg.role === "assistant") msg.sources = cleanSources(m.sources);
        if (m.thinking && msg.role === "assistant") msg.thinking = String(m.thinking).slice(0, 20000);
        msgs.push(msg);
      });
      return { id: c.id, title: String(c.title || ""), autoTitle: !!c.autoTitle, pinned: !!c.pinned, mode: MODES.some((x) => x.id === c.mode) ? c.mode : "general", messages: msgs, created: c.created || c.updated || Date.now(), updated: c.updated || Date.now() };
    });
  }
  const cleanAtt = (a) => ({ id: String(a.id), name: String(a.name || "file").slice(0, 120), mime: String(a.mime || ""), kind: a.kind === "image" ? "image" : "text", size: +a.size || 0, note: a.note ? String(a.note).slice(0, 120) : undefined });
  const cleanSources = (arr) => arr.filter((x) => x && /^https?:\/\//i.test(String(x.url || ""))).slice(0, 12).map((x, i) => ({ n: +x.n || i + 1, title: String(x.title || x.url).slice(0, 140), url: String(x.url).slice(0, 600) }));
  function serialize(c) {
    return {
      id: c.id, title: c.title, autoTitle: c.autoTitle, pinned: c.pinned, mode: c.mode, created: c.created, updated: c.updated,
      messages: c.messages.filter((m) => !(m.pending && !m.text)).map((m) => {
        const o = { id: m.id, role: m.role, text: m.text, ts: m.ts };
        if (m.error) o.error = true;
        if (m.stopped) o.stopped = true;
        if (m.cut) o.cut = true;
        if (m.note) o.note = m.note;
        if (m.atts && m.atts.length) o.atts = m.atts.map(cleanAtt);
        if (m.sources && m.sources.length) o.sources = cleanSources(m.sources);
        if (m.thinking) o.thinking = m.thinking.slice(0, 20000);
        if (m.type === "image") { o.type = "image"; o.prompt = m.prompt; o.style = m.style; o.state = m.state === "error" ? "error" : "expired"; o.errorText = m.errorText; }
        return o;
      })
    };
  }
  let saveTimer = 0;
  function persist(now) {
    clearTimeout(saveTimer);
    const run = () => {
      const ok = store.write(KEY_CHATS, chats.filter((c) => c.messages.length).map(serialize));
      if (!ok && !persist.warned) { persist.warned = true; toast("Browser storage is full. Delete old chats to free space."); }
    };
    if (now) run(); else saveTimer = setTimeout(run, 250);
  }
  window.addEventListener("pagehide", () => persist(true));
  window.AIHubData = {
    busy: () => busy,
    get: () => chats.filter((c) => c.messages.length).map(serialize),
    set(list) { if (busy) return false; chats = normalizeChats(list); persist(true); if (!activeChat()) { activeId = null; newChat(); } renderHistory(); renderChat(); return true; },
    getSettings: () => ({ theme: settings.theme, accent: settings.accent, size: settings.size, name: settings.name || "", about: settings.about || "" }),
    setSettings: (s) => patch(s)
  };

  const activeChat = () => chats.find((c) => c.id === activeId);
  const titleOf = (c) => c.title || (c.messages.find((m) => m.role === "user") || {}).text?.replace(/\s+/g, " ").slice(0, 48) || "New chat";
  function ensureChat() { let c = activeChat(); if (!c) { newChat(); c = activeChat(); } return c; }

  /* ---------- rendering: messages ---------- */
  const SUP = "\u2070\u00B9\u00B2\u00B3\u2074\u2075\u2076\u2077\u2078\u2079";
  function withCites(text, sources) {
    if (!sources || !sources.length) return text;
    return text.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/).map((seg, i) => i % 2 ? seg : seg.replace(/\[(\d{1,2})\](?!\()/g, (m, n) => {
      const s = sources[+n - 1];
      return s && s.url ? "[" + String(n).replace(/\d/g, (d) => SUP[d]) + "](" + s.url.replace(/\)/g, "%29") + ")" : m;
    })).join("");
  }
  /* was this reply written for a "build me a website" request? (decides how unnamed files are named) */
  function buildAsked(msg) {
    const c = chats.find((x) => x.messages.includes(msg)); if (!c) return false;
    for (let i = c.messages.indexOf(msg) - 1; i >= 0; i--) if (c.messages[i].role === "user") return BUILDER.isBuild(c.messages[i].text);
    return false;
  }
  function paintContent(msg, el) {
    const sc = scriptOf(msg.text || "");
    el.classList.toggle("ur", sc === "ur"); el.classList.toggle("ar", sc === "ar"); el.classList.toggle("hi", sc === "hi");
    if (msg.text) {
      const scrolled = new Map($$(".codeblock.asfile", el).map((b) => [b.dataset.name, $("pre", b).scrollTop]));
      el.innerHTML = MD.render(withCites(msg.text, msg.sources), { build: buildAsked(msg), streaming: !!msg.streaming });
      $$(".codeblock.asfile", el).forEach((b) => {
        if (!msg.openFiles || !msg.openFiles.has(b.dataset.name)) return;
        setCollapsed(b, false); $("pre", b).scrollTop = scrolled.get(b.dataset.name) || 0;
      });
      MD.math(el);
    }
    else el.innerHTML = '<span class="typing"><i></i><i></i><i></i></span><span class="status-line">' + MD.esc(msg.status || "Thinking…") + "</span>";
    el.classList.toggle("caret", !!msg.streaming && !!msg.text);
  }
  function setCollapsed(block, closed) {
    block.classList.toggle("collapsed", closed);
    const t = $("[data-toggle-code]", block); if (t) t.setAttribute("aria-expanded", String(!closed));
  }

  /* ---------- website projects ---------- */
  const zips = new Map(); // message id -> { blob, name, info }
  const kb = (n) => (n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KB" : (n / 1048576).toFixed(1) + " MB");
  function projectOf(chat, msg) {
    if (!chat || !msg || msg.role !== "assistant" || msg.type === "image" || !msg.text || msg.text.indexOf("```") < 0) return null;
    const p = BUILDER.project(chat.messages, msg.id);
    return p.lastId === msg.id && p.files.length ? p : null;
  }
  const safeName = (n) => String(n || "image").replace(/\s+/g, "-").replace(/[^\w.\-\u0600-\u06ff\u0900-\u097f]/g, "") || "image";
  /* pictures in this chat that a generated website may refer to by name */
  function assetList(chat) {
    const out = [];
    chat.messages.forEach((m) => {
      (m.atts || []).filter((a) => a.kind === "image").forEach((a) => out.push({ name: safeName(a.name), id: a.id }));
      if (m.type === "image" && m.state !== "error") out.push({ name: "ai-" + slug(m.prompt).slice(0, 30) + ".jpg", id: "img_" + m.id });
    });
    return out;
  }
  async function loadAssets(chat) {
    const out = [];
    for (const a of assetList(chat)) { const r = await FILES.store.get(a.id); if (r && r.data) out.push({ name: a.name, data: r.data }); }
    return out.reverse(); // newest first
  }
  async function resolveProject(chat, msg) {
    const proj = projectOf(chat, msg);
    if (!proj) throw new Error("There are no website files in this reply.");
    return BUILDER.resolve(proj, await loadAssets(chat));
  }
  function notesFor(info) {
    const out = [];
    if (info.incomplete.length) out.push("Cut off before the end: " + info.incomplete.join(", ") + ". Use Continue to get the full file.");
    if (info.missing.length) out.push("Referenced but not available: " + info.missing.join(", "));
    if (info.placeholders.length) out.push("Placeholder pictures added (replace with your own): " + info.placeholders.join(", "));
    if (info.fixed) out.push("Repaired " + info.fixed + " file path" + (info.fixed > 1 ? "s" : "") + ".");
    if (info.remote) out.push(info.remote + " file" + (info.remote > 1 ? "s load" : " loads") + " from the internet, so the site needs a connection to show " + (info.remote > 1 ? "them" : "it") + ".");
    return out;
  }
  const cardOf = (id) => messagesEl.querySelector('[data-id="' + id + '"] .project');
  function showZip(card, z) {
    if (!card) return;
    const status = $(".pj-status", card), file = z.file;
    status.replaceChildren(h("p", { class: "ok", text: z.name + " is ready · " + z.count + " files · ZIP size " + kb(z.blob.size) }), ...notesFor(z.info).map((t) => h("p", { text: t })));
    $(".pj-zip span", card).textContent = "Download ZIP";
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) $(".pj-share", card).hidden = false;
  }
  async function buildZip(chat, msg, save) {
    let z = zips.get(msg.id);
    if (z && z.blob) { if (save) { ZIP.save(z.blob, z.name); toast("Downloading " + z.name, { type: "success" }); } return; }
    if (z && z.busy) { z.save = z.save || save; return; }
    z = { busy: true, save }; zips.set(msg.id, z);
    const progress = (pct, label) => {
      const card = cardOf(msg.id); if (!card) return;
      const bar = $("progress", card); bar.hidden = false; bar.value = pct;
      $(".pj-status", card).replaceChildren(h("p", { text: label }));
      $(".pj-zip", card).disabled = true;
    };
    try {
      progress(2, "Preparing files…");
      const info = await resolveProject(chat, msg);
      const blob = await ZIP.build(info.entries, (pct, path) => progress(pct, "Adding " + path + " (" + pct + "%)"));
      Object.assign(z, { busy: false, blob, info, count: info.entries.length, name: BUILDER.zipName(info.entries, titleOf(chat)) });
      try { z.file = new File([blob], z.name, { type: "application/zip" }); } catch (_) {}
      if (z.save) { ZIP.save(blob, z.name); toast("Downloading " + z.name, { type: "success" }); }
      showZip(cardOf(msg.id), z);
    } catch (err) {
      zips.delete(msg.id);
      const card = cardOf(msg.id), text = "Couldn't create the ZIP: " + ((err && err.message) || "unknown error");
      if (card) $(".pj-status", card).replaceChildren(h("p", { class: "bad", text }));
      toast(text, { type: "error" });
    } finally {
      const card = cardOf(msg.id);
      if (card) { $("progress", card).hidden = true; $(".pj-zip", card).disabled = false; }
    }
  }
  function projectCard(chat, msg) {
    const proj = projectOf(chat, msg); if (!proj) return null;
    const size = proj.files.reduce((n, f) => n + new Blob([f.code]).size, 0), cut = proj.files.filter((f) => f.incomplete);
    const list = h("ul", { class: "pj-files", hidden: true }, proj.files.map((f) => h("li", null,
      h("span", { class: "nm" }, icon("file"), h("b", { text: f.path })), h("small", { text: kb(new Blob([f.code]).size) + (f.incomplete ? " · incomplete" : "") }),
      h("button", { class: "mini", type: "button", "aria-label": "View " + f.path, title: "View", "data-pj": "view", "data-path": f.path }, icon("code")),
      h("button", { class: "mini", type: "button", "aria-label": "Copy " + f.path, title: "Copy", "data-pj": "copy", "data-path": f.path }, icon("copy")),
      h("button", { class: "mini", type: "button", "aria-label": "Download " + f.path, title: "Download", "data-pj": "file", "data-path": f.path }, icon("download")))));
    const hasPage = proj.files.some((f) => /\.html?$/i.test(f.path));
    return h("div", { class: "project" },
      h("div", { class: "pj-head" }, h("span", { class: "pj-ico" }, icon("code")), h("div", null, h("b", { text: hasPage ? "Your website files" : "Project files" }),
        h("small", { text: proj.files.length + (proj.files.length === 1 ? " file · " : " files · ") + kb(size) }))),
      cut.length ? h("p", { class: "pj-warn", text: "Some files were cut off: " + cut.map((f) => f.path).join(", ") }) : null,
      h("div", { class: "pj-btns" },
        h("button", { class: "btn primary pj-zip", type: "button", "data-pj": "zip" }, icon("download"), h("span", { text: "Download ZIP" })),
        hasPage ? h("button", { class: "btn", type: "button", "data-pj": "preview" }, icon("play"), "Preview") : null,
        h("button", { class: "btn", type: "button", "data-pj": "files", "aria-expanded": "false" }, icon("file"), "Files"),
        h("button", { class: "btn pj-share", type: "button", "data-pj": "share", hidden: true }, icon("ext"), "Share / Save"),
        msg.cut || cut.length ? h("button", { class: "btn", type: "button", "data-pj": "continue" }, icon("refresh"), "Continue") : null),
      h("progress", { max: "100", value: "0", hidden: true, "aria-label": "ZIP progress" }),
      h("div", { class: "pj-status", role: "status" }),
      list);
  }
  function continueReply(chat, msg) {
    if (busy) { toast("Wait for the current reply to finish."); return; }
    const p = projectOf(chat, msg), cut = p ? p.files.filter((f) => f.incomplete).map((f) => f.path) : [];
    send(cut.length
      ? "Your reply was cut off. Send these files again, complete from the first line to the last: " + cut.join(", ") + ". Then send any files you had not written yet. Keep the same filenames and do not repeat files that were already complete."
      : "Continue exactly from where you stopped.", []);
  }
  async function projectAction(chat, msg, b) {
    const act = b.dataset.pj, card = b.closest(".project"), proj = projectOf(chat, msg); if (!proj) return;
    const file = proj.files.find((f) => f.path === b.dataset.path);
    if (act === "zip") buildZip(chat, msg, true);
    else if (act === "files") { const l = $(".pj-files", card); l.hidden = !l.hidden; b.setAttribute("aria-expanded", String(!l.hidden)); }
    else if (act === "file" && file) { download(file.path.split("/").pop(), file.code, "text/plain;charset=utf-8"); toast("Downloading " + file.path.split("/").pop(), { type: "success" }); }
    else if (act === "copy" && file) copyText(file.code);
    else if (act === "view" && file) openViewer(file.path, file.code);
    else if (act === "preview") previewProject(chat, msg);
    else if (act === "continue") continueReply(chat, msg);
    else if (act === "share") {
      const z = zips.get(msg.id);
      if (z && z.file) navigator.share({ files: [z.file], title: z.name }).catch((e) => { if (e.name !== "AbortError") toast("Sharing failed. Use Download ZIP instead.", { type: "error" }); });
    }
  }

  const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch (_) { return "source"; } };
  function syncExtras(msg, row) {
    const body = row && row.querySelector(".body"), md = body && body.querySelector(".md"); if (!md) return;
    let th = body.querySelector(".think");
    if (msg.thinking) {
      if (!th) { th = h("details", { class: "think" }, h("summary"), h("div", { class: "tx", dir: "auto" })); if (msg.streaming && !msg.text) th.open = true; body.insertBefore(th, md); }
      th.querySelector(".tx").textContent = msg.thinking;
      th.querySelector("summary").textContent = msg.streaming && !msg.text ? "Thinking…" : "Thought process";
    } else if (th) th.remove();
    let sr = body.querySelector(".sources");
    if (msg.sources && msg.sources.length) {
      if (!sr) { sr = h("div", { class: "sources" }, msg.sources.map((x) => h("a", { class: "src", href: x.url, target: "_blank", rel: "noopener noreferrer", title: x.title }, h("i", { text: String(x.n) }), h("span", { text: hostOf(x.url) + " · " + x.title })))); md.after(sr); }
    } else if (sr) sr.remove();
    let pj = body.querySelector(".project");
    if (!msg.pending && !msg.streaming && !pj) {
      pj = projectCard(chats.find((c) => c.messages.includes(msg)), msg);
      if (pj) {
        md.after(pj);
        const z = zips.get(msg.id); if (z && z.blob) showZip(pj, z);
      }
    }
  }
  function actBtn(act, ic, label) {
    return h("button", { class: "act", type: "button", "data-act": act, "aria-label": label }, icon(ic), label);
  }
  function imageCard(msg) {
    const url = imgCache.get(msg.id), loading = msg.state === "loading";
    const frame = h("div", { class: "imgframe" + (loading ? " loading" : "") });
    if (loading) frame.append(h("div", { class: "ph", text: "Painting your idea…" }));
    else if (url && msg.state === "ready") {
      const img = h("img", { src: url, alt: msg.prompt, tabindex: "0", role: "button", title: "View larger", "data-act": "img-view" });
      img.addEventListener("error", () => frame.replaceChildren(h("div", { class: "ph", text: "The image could not be displayed." })), { once: true });
      frame.append(img);
    } else if (msg.state === "error") frame.append(h("div", { class: "ph", text: msg.errorText || "The image could not be created." }));
    else if (!msg.looked) { msg.looked = true; restoreImage(msg); frame.append(h("div", { class: "ph", text: "Loading image…" })); }
    else frame.append(h("div", { class: "ph", text: "This image isn't stored on this device. Create it again to see it here." }));
    const btns = h("div", { class: "imgbtns" });
    if (url && msg.state === "ready") btns.append(h("button", { class: "btn", type: "button", "data-act": "img-dl" }, icon("download"), "Download"));
    btns.append(h("button", { class: "btn", type: "button", "data-act": "img-copy" }, icon("copy"), "Copy prompt"));
    if (!loading) btns.append(h("button", { class: "btn", type: "button", "data-act": "img-again" }, icon("refresh"), url && msg.state === "ready" ? "New variation" : "Create again"));
    return h("div", { class: "imgcard" }, frame, h("div", { class: "imgmeta" }, h("p", { dir: "auto", text: msg.prompt }), btns));
  }
  function messageEl(msg, fresh) {
    const cls = "msg " + msg.role + (msg.error ? " err" : "") + (msg.pending ? " pending" : "") + (fresh ? " fresh" : "");
    const row = h("div", { class: cls, "data-id": msg.id });
    if (msg.role === "user") {
      row.append(h("div", { class: "body" },
        msg.atts && msg.atts.length ? h("div", { class: "bubble-atts" }, msg.atts.map(attView)) : null,
        msg.text ? h("div", { class: "bubble", dir: "auto", text: msg.text }) : null,
        h("div", { class: "actions", style: "justify-content:flex-end" }, actBtn("copy", "copy", "Copy"), actBtn("edit", "pencil", "Edit"))));
      return row;
    }
    const body = h("div", { class: "body" });
    if (msg.type === "image") body.append(imageCard(msg));
    else {
      const md = h("div", { class: "md", dir: "auto" }); paintContent(msg, md); body.append(md);
      if (msg.stopped) body.append(h("div", { class: "note", text: "Stopped" }));
      if (msg.note) body.append(h("div", { class: "note warn", text: msg.note }));
      if (!msg.pending) {
        const acts = h("div", { class: "actions" });
        if (!msg.error) acts.append(actBtn("copy", "copy", "Copy"), actBtn("speak", "speaker", "Read aloud"));
        if (msg.cut) acts.append(actBtn("continue", "down", "Continue"));
        acts.append(actBtn("regen", "refresh", msg.error ? "Try again" : "Retry"));
        body.append(acts);
      }
    }
    row.append(h("div", { class: "avatar" }, icon("sparkles")), body);
    if (msg.type !== "image") syncExtras(msg, row);
    return row;
  }
  function attChip(a, state) {
    const ico = h("span", { class: "th" }, icon(a.kind === "image" ? "image" : "file"));
    return h("div", { class: "att" + (state === "bad" ? " bad" : "") }, ico, h("span", { class: "nm" }, h("b", { text: a.name }), h("small", { text: state === "gone" ? "Not stored" : a.note || (a.size ? Math.max(1, Math.round(a.size / 1024)) + " KB" : "") })));
  }
  function attView(a) {
    if (a.kind !== "image") return h("button", { class: "att-open", type: "button", "aria-label": "View " + a.name, "data-att": a.id }, attChip(a));
    const img = h("img", { class: "big", alt: a.name, loading: "lazy" });
    const open = h("button", { class: "att-open", type: "button", "aria-label": "View " + a.name, "data-att": a.id }, img);
    FILES.store.get(a.id).then((r) => { if (r && r.data) img.src = r.data; else open.replaceWith(attChip(a, "gone")); });
    return open;
  }
  const rowOf = (id) => messagesEl.querySelector('[data-id="' + id + '"]');
  function markLast() {
    $$(".msg.last", messagesEl).forEach((e) => e.classList.remove("last"));
    const last = messagesEl.lastElementChild;
    if (last && last.classList.contains("assistant")) last.classList.add("last");
  }
  function replaceRow(msg) { const old = rowOf(msg.id); if (old) { old.replaceWith(messageEl(msg)); markLast(); } }
  function scrollDown(force) { if (force || stick) stage.scrollTo({ top: stage.scrollHeight, behavior: "auto" }); }
  stage.addEventListener("scroll", () => {
    stick = stage.scrollHeight - stage.scrollTop - stage.clientHeight < 90;
    const c = activeChat(); toBottomBtn.hidden = stick || !(c && c.messages.length);
  }, { passive: true });
  toBottomBtn.addEventListener("click", () => { stick = true; stage.scrollTo({ top: stage.scrollHeight, behavior: "smooth" }); });

  let dirty = new Set(), paintRaf = 0, paintTimer = 0, painted = 0;
  function schedulePaint(msg) {
    dirty.add(msg);
    if (paintRaf || paintTimer) return;
    // long replies are repainted less often so large websites don't freeze the page
    const wait = Math.min(700, Math.floor((msg.text || "").length / 200)) - (performance.now() - painted);
    const queue = () => {
      paintTimer = 0;
      paintRaf = requestAnimationFrame(() => {
        paintRaf = 0; painted = performance.now();
        dirty.forEach((m) => { const r = rowOf(m.id), md = r && r.querySelector(".md"); if (md) { paintContent(m, md); syncExtras(m, r); } });
        dirty = new Set(); scrollDown();
      });
    };
    if (wait > 16) paintTimer = setTimeout(queue, wait); else queue();
  }

  function addMsg(chat, msg) {
    msg.id = uid(); msg.ts = Date.now(); chat.messages.push(msg); chat.updated = msg.ts;
    if (msg.role === "user" && !chat.title) { chat.title = msg.text.replace(/\s+/g, " ").slice(0, 48); chat.autoTitle = true; }
    if (chat.id === activeId) {
      welcomeEl.hidden = true; messagesEl.append(messageEl(msg, true)); markLast(); updateTitleBar();
    }
    persist(); renderHistory();
    return msg;
  }
  function renderChat() {
    messagesEl.replaceChildren();
    const c = activeChat(), has = !!(c && c.messages.length);
    welcomeEl.hidden = has;
    if (has) c.messages.forEach((m) => messagesEl.append(messageEl(m)));
    markLast(); updateTitleBar(); renderChips(); renderHistory();
    stick = true; stage.scrollTop = has ? stage.scrollHeight : 0; toBottomBtn.hidden = true;
  }
  function updateTitleBar() {
    const c = activeChat(); $("#chatTitle").textContent = c && c.messages.length ? titleOf(c) : "New chat";
  }

  /* ---------- sidebar history ---------- */
  function groupOf(c) {
    if (c.pinned) return "Pinned";
    const now = new Date(), d = new Date(c.updated);
    const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(now) - day(d)) / 864e5);
    return diff <= 0 ? "Today" : diff === 1 ? "Yesterday" : diff <= 7 ? "Previous 7 days" : "Older";
  }
  function mini(ic, label, fn, on) {
    return h("button", { class: "mini" + (on ? " on" : ""), type: "button", "aria-label": label, title: label, onclick: (e) => { e.stopPropagation(); fn(); } }, icon(ic));
  }
  const terms = () => searchEl.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  function findIn(c, q) {
    const title = titleOf(c).toLowerCase();
    if (!q.every((w) => title.includes(w) || c.messages.some((m) => (m.text || "").toLowerCase().includes(w)))) return null;
    const m = c.messages.find((x) => q.some((w) => (x.text || "").toLowerCase().includes(w)));
    if (!m) return { id: null, snippet: "" };
    const text = m.text.replace(/\s+/g, " "), low = text.toLowerCase(), at = Math.max(0, Math.min(...q.map((w) => low.indexOf(w)).filter((i) => i >= 0), text.length) - 24);
    return { id: m.id, snippet: (at ? "…" : "") + text.slice(at, at + 80) };
  }
  function marked(text, q) {
    const re = new RegExp("(" + q.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + ")", "gi");
    return text.split(re).map((part, i) => (i % 2 ? h("mark", { text: part }) : part));
  }
  function renderHistory() {
    const q = terms(), hits = new Map();
    const list = chats.filter((c) => {
      if (!c.messages.length) return false;
      if (!q.length) return true;
      const hit = findIn(c, q); if (hit) hits.set(c.id, hit); return !!hit;
    }).sort((a, b) => b.updated - a.updated);
    historyEl.replaceChildren();
    if (!list.length) {
      historyEl.append(h("div", { class: "empty-history", text: q.length ? "No chats match your search." : "Your conversations will appear here." }));
      return;
    }
    if (q.length) historyEl.append(h("div", { class: "group-label", role: "status", text: list.length + (list.length === 1 ? " chat found" : " chats found") }));
    ["Pinned", "Today", "Yesterday", "Previous 7 days", "Older"].forEach((g) => {
      const items = list.filter((c) => groupOf(c) === g);
      if (!items.length) return;
      historyEl.append(h("div", { class: "group-label", text: g }));
      items.forEach((c) => {
        const hit = hits.get(c.id), title = titleOf(c);
        const row = h("div", { class: "chat-row" + (c.id === activeId ? " active" : "") + (busy && c.id === busyChatId ? " working" : ""), "data-id": c.id });
        row.append(
          h("button", { class: "chat-main", type: "button", title, "aria-current": c.id === activeId ? "true" : null,
            onclick: () => openChat(c.id, hit && hit.id), ondblclick: () => startRename(c, rowFor(c.id)),
            onkeydown: (e) => { if (e.key === "F2") { e.preventDefault(); startRename(c, rowFor(c.id)); } else if (e.key === "Delete") { e.preventDefault(); deleteChat(c.id); } } },
            icon("chat"), h("span", { class: "chat-text" }, h("span", { class: "chat-title", dir: "auto" }, q.length ? marked(title, q) : title),
              hit && hit.snippet ? h("small", { dir: "auto" }, marked(hit.snippet, q)) : null)),
          h("div", { class: "row-actions" },
            mini("pin", c.pinned ? "Unpin" : "Pin", () => { c.pinned = !c.pinned; persist(); renderHistory(); }, c.pinned),
            mini("pencil", "Rename", () => startRename(c, row)),
            mini("trash", "Delete", () => deleteChat(c.id))));
        historyEl.append(row);
      });
    });
  }
  const rowFor = (id) => historyEl.querySelector('.chat-row[data-id="' + id + '"]');
  function startRename(c, row) {
    if (!row || !row.querySelector(".chat-main")) return;
    const input2 = h("input", { class: "chat-rename", value: titleOf(c), maxlength: "80", "aria-label": "Rename chat" });
    row.querySelector(".chat-main").replaceWith(input2); input2.focus(); input2.select();
    let done = false;
    const finish = (ok) => {
      if (done) return; done = true;
      const v = input2.value.trim();
      if (ok && v) { c.title = v; c.autoTitle = false; persist(); }
      renderHistory(); updateTitleBar();
    };
    input2.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); finish(true); } else if (e.key === "Escape") finish(false); });
    input2.addEventListener("blur", () => finish(true));
  }
  function deleteChat(id) {
    const idx = chats.findIndex((c) => c.id === id); if (idx < 0) return;
    if (busy && id === busyChatId) stopGeneration();
    const removed = chats.splice(idx, 1)[0];
    if (id === activeId) { activeId = null; newChat(); }
    persist(); renderHistory();
    toast("Chat deleted", { action: "Undo", onAction: () => { chats.splice(Math.min(idx, chats.length), 0, removed); persist(); renderHistory(); } });
  }
  function newChat() {
    const cur = activeChat();
    if (cur && !cur.messages.length) { imageMode = false; renderChat(); input.focus(); closeMobileSidebar(); return; }
    const c = { id: uid(), title: "", autoTitle: true, pinned: false, mode: "general", messages: [], created: Date.now(), updated: Date.now() };
    chats.unshift(c); activeId = c.id; imageMode = false;
    renderChat(); if (!isMobile()) input.focus(); closeMobileSidebar();
  }
  function openChat(id, msgId) {
    if (!chats.find((c) => c.id === id)) return;
    activeId = id; imageMode = false; renderChat(); closeMobileSidebar();
    const row = msgId && rowOf(msgId);
    if (row) { stick = false; row.scrollIntoView({ block: "center" }); row.classList.add("found"); setTimeout(() => row.classList.remove("found"), 1800); }
  }
  let searchTimer = 0;
  searchEl.addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(renderHistory, 120); });
  searchEl.addEventListener("keydown", (e) => { if (e.key === "Escape") { searchEl.value = ""; renderHistory(); } });

  /* ---------- composer ---------- */
  function autosize() { input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight, 200) + "px"; }
  /* attachments waiting in the composer */
  let pending = [];
  const readyAtts = () => pending.filter((a) => !a.busy && !a.bad);
  function updateSend() { sendBtn.disabled = !busy && (pending.some((a) => a.busy) || !(input.value.trim() || readyAtts().length)); }
  function renderAtts() {
    const box = $("#atts"); box.hidden = !pending.length; box.replaceChildren();
    pending.forEach((a) => {
      const el = h("div", { class: "att" + (a.busy ? " busy" : "") + (a.bad ? " bad" : "") }, a.thumb ? h("img", { class: "th", src: a.thumb, alt: "", title: "Preview", onclick: () => openViewer(a.name, a.data, true) }) : h("span", { class: "th" }, a.busy ? null : icon("file")),
        h("span", { class: "nm" }, h("b", { text: a.name }), h("small", { text: a.busy ? "Reading…" : a.note || Math.max(1, Math.round((a.size || 0) / 1024)) + " KB" })),
        h("button", { class: "x", type: "button", "aria-label": "Remove " + a.name, onclick: () => { pending = pending.filter((x) => x !== a); if (a.id) FILES.store.del([a.id]); renderAtts(); updateSend(); } }, icon("x")));
      box.append(el);
    });
    updateSend();
  }
  async function addFiles(list) {
    const files = Array.from(list || []); if (!files.length) return;
    if (pending.length + files.length > FILES.MAX_ATT) { toast("You can attach up to " + FILES.MAX_ATT + " files per message."); files.length = Math.max(0, FILES.MAX_ATT - pending.length); }
    files.forEach(async (f) => {
      if (!f.size) { toast(f.name + " is empty, so it wasn't attached.", { type: "error" }); return; }
      if (pending.some((p) => p.name === f.name && p.size === f.size)) { toast(f.name + " is already attached."); return; }
      const slot = { name: f.name || "image", size: f.size, busy: true, kind: /^image\//.test(f.type) ? "image" : "text" };
      pending.push(slot); renderAtts();
      try { const rec = await FILES.process(f); Object.assign(slot, rec, { busy: false }); FILES.store.put(rec); }
      catch (err) { pending = pending.filter((x) => x !== slot); toast(err && err.message || "Couldn't read " + slot.name, { duration: 4200 }); }
      renderAtts();
    });
    if (!isMobile()) input.focus();
  }
  const takeAtts = () => { const r = readyAtts(); pending = []; renderAtts(); return r; };
  $("#attachBtn").addEventListener("click", () => $("#fileInput").click());
  $("#fileInput").addEventListener("change", (e) => { addFiles(e.target.files); e.target.value = ""; });
  input.addEventListener("paste", (e) => { const fs = e.clipboardData && e.clipboardData.files; if (fs && fs.length) { e.preventDefault(); addFiles(fs); } });
  (function dragDrop() {
    const zone = $("#dropzone"); let depth = 0;
    const has = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");
    document.addEventListener("dragenter", (e) => { if (has(e)) { depth++; zone.hidden = false; } });
    document.addEventListener("dragover", (e) => { if (has(e)) e.preventDefault(); });
    document.addEventListener("dragleave", (e) => { if (has(e) && --depth <= 0) { depth = 0; zone.hidden = true; } });
    document.addEventListener("drop", (e) => { if (!has(e)) return; e.preventDefault(); depth = 0; zone.hidden = true; addFiles(e.dataTransfer.files); });
  })();
  function setBusy(b) {
    busy = b; busyChatId = b ? activeId : null; sendBtn.classList.toggle("stop", b);
    sendBtn.querySelector("use").setAttribute("href", b ? "#i-stop" : "#i-send");
    sendBtn.setAttribute("aria-label", b ? "Stop generating" : "Send message");
    ORB.setBusy(b); updateSend(); renderHistory();
  }
  function stopGeneration() { if (controller) controller.abort(); }
  input.addEventListener("input", () => { autosize(); updateSend(); });
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    const wants = settings.enterSend ? !e.shiftKey : (e.ctrlKey || e.metaKey);
    if (wants) { e.preventDefault(); if (!busy) form.requestSubmit(); }
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (busy) {
      if (busyChatId !== activeId && input.value.trim()) toast("A reply is still being written in another chat. Wait for it, or clear the box and press stop.");
      else stopGeneration();
      return;
    }
    const t = input.value; if (!t.trim() && !readyAtts().length) return;
    if (pending.some((a) => a.busy)) { toast("Still reading your file…"); return; }
    input.value = ""; autosize(); send(t, takeAtts());
  });

  function setImageMode(on) {
    imageMode = !!on; renderChips();
    if (on) { input.focus(); toast("Image mode on — describe what you want to see"); }
  }
  function setMode(id) {
    const c = ensureChat(), m = MODES.find((x) => x.id === id) || MODES[0];
    c.mode = m.id; persist(); renderChips();
    if (m.id !== "general") toast(m.name + " mode on");
  }
  function chip(ic, label, offLabel, onOff) {
    return h("span", { class: "chip" }, icon(ic), label, h("button", { type: "button", "aria-label": offLabel, onclick: onOff }, icon("x")));
  }
  function renderChips() {
    const c = activeChat(), mode = (c && c.mode) || "general";
    chipsEl.replaceChildren(); form.classList.toggle("imagemode", imageMode);
    if (imageMode) {
      const sel = h("select", { "aria-label": "Image style" }, IMG_STYLES.map((s) => h("option", { value: s.id, selected: s.id === imageStyle, text: s.name })));
      sel.addEventListener("change", () => { imageStyle = sel.value; });
      chipsEl.append(h("span", { class: "chip" }, icon("image"), "Image", sel,
        h("button", { type: "button", "aria-label": "Turn off image mode", onclick: () => setImageMode(false) }, icon("x"))));
    }
    if (mode !== "general") {
      const m = MODES.find((x) => x.id === mode);
      chipsEl.append(chip(m.icon, m.name + " mode", "Switch to General mode", () => setMode("general")));
    }
    if (settings.think) chipsEl.append(chip("brain", "Deep thinking", "Turn off deep thinking", () => patch({ think: false })));
    input.placeholder = imageMode ? "Describe the image you want" : I18N.t(settings.language, "placeholder");
  }

  /* tools menu */
  function menuItem(ic, title, desc, checked, fn) {
    return h("button", { class: "menu-item", type: "button", role: "menuitemradio", "aria-checked": String(!!checked), onclick: fn },
      h("span", { class: "mi" }, icon(ic)), h("span", { class: "t" }, h("b", { text: title }), h("small", { text: desc })), h("span", { class: "tick" }, icon("check")));
  }
  function openMenu() {
    const cur = (activeChat() || {}).mode || "general";
    menuEl.replaceChildren(
      h("div", { class: "menu-label", text: "Add" }),
      menuItem("clip", "Attach files or images", "Photos, PDF, Word, Excel, PowerPoint, code", false, () => { closeMenu(); $("#fileInput").click(); }),
      h("div", { class: "menu-label", text: "Create" }),
      menuItem("image", "Create an image", "Turn a description into a picture", imageMode, () => { setImageMode(!imageMode); closeMenu(); }),
      h("div", { class: "menu-label", text: "Tools" }),
      menuItem("brain", "Think deeper", "Slower, better on hard problems", settings.think, () => { patch({ think: !settings.think }); closeMenu(); }),
      h("div", { class: "menu-label", text: "Mode" }),
      ...MODES.map((m) => menuItem(m.icon, m.name, m.desc, cur === m.id, () => { setMode(m.id); closeMenu(); })));
    menuEl.hidden = false; toolsBtn.setAttribute("aria-expanded", "true");
    const first = $(".menu-item", menuEl); if (first) first.focus();
  }
  function closeMenu() { if (menuEl.hidden) return; menuEl.hidden = true; toolsBtn.setAttribute("aria-expanded", "false"); }
  toolsBtn.addEventListener("click", () => (menuEl.hidden ? openMenu() : closeMenu()));
  menuEl.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = $$(".menu-item", menuEl), i = items.indexOf(document.activeElement);
    items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
  });
  document.addEventListener("click", (e) => { if (!menuEl.hidden && !menuEl.contains(e.target) && !toolsBtn.contains(e.target)) closeMenu(); });

  /* voice input */
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null;
  if (!SR) micBtn.hidden = true;
  micBtn.addEventListener("click", () => {
    if (rec) { rec.stop(); return; }
    rec = new SR();
    rec.lang = { ur: "ur-PK", roman: "ur-PK", hi: "hi-IN", en: "en-US" }[settings.language] || navigator.language || "en-US";
    rec.interimResults = true; rec.continuous = false;
    const base = input.value ? input.value.trimEnd() + " " : "";
    rec.onresult = (e) => { let t = ""; for (let i = 0; i < e.results.length; i++) t += e.results[i][0].transcript; input.value = base + t; autosize(); updateSend(); };
    rec.onerror = (ev) => { if (ev.error === "not-allowed") toast("Microphone access was blocked."); else if (ev.error !== "aborted" && ev.error !== "no-speech") toast("Voice input failed. Try again."); };
    rec.onend = () => { rec = null; micBtn.classList.remove("live"); input.focus(); };
    try { rec.start(); micBtn.classList.add("live"); } catch (_) { rec = null; }
  });

  /* ---------- sending ---------- */
  function friendly(err) {
    const m = String((err && err.message) || err);
    if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return "Couldn't reach the AI service. Check your connection and the API address in Settings, then try again.";
    return m;
  }
  const DEFAULT_ATT_PROMPT = "Please analyse the attached file(s) and tell me what is in them.";
  const IMG_INTENT = /^(?!.*\b(?:how|kaise|explain|website|app)\b)(?:.*\b(?:draw|generate|create|make|design|render|bana\w*|bna\w*)\b.*\b(?:image|picture|photo|pic|tasveer|tasweer|logo|poster|wallpaper|illustration)\b|.*\b(?:image|picture|photo|pic|tasveer|tasweer|logo|poster|wallpaper)\b.*\b(?:bana\w*|bna\w*|generate)\b|(?=.*(?:تصویر|तस्वीर|फोटो))(?=.*(?:بنا|बना)))/i;
  const NOT_IMG = /\b(web ?sites?|web ?pages?|web ?apps?|apps?|page|portfolio|landing|dashboard|game|store|blog|site|form|navbar|section|button|python|javascript|code|function|api|model|classif|dataset|css|html|react|sql|script|class|algorithm|training|opencv|pillow|canvas)\b/i;
  const meta = (a) => cleanAtt(a);
  const EDIT_Q = /^\s*(what|why|how|who|where|which|describe|explain|kya|kyun|kaise|kaun)\b/i;
  const EDIT_INTENT = /\b(crop|resize|rotate|flip|mirror|gr[ae]yscale|black and white|b&w|sepia|invert|blur|brighten|brighter|darken|darker|contrast|saturat\w*|filter|watermark|compress|convert|border|rounded|round corners|add (?:the )?text|write on|caption|edit|chhota|chota|bara|bada|kato|kaat\w*|ghuma\w*|ulta|kala safed|rang)\b|काट|घुमा|ब्लर|फ़िल्टर|کاٹ|گھما|دھندلا|فلٹر|ایڈٹ|سائز/i;
  const EDIT_VERB = /\b(change|remove|replace|add|make|turn|convert|apply|put|set|cut|erase|delete|fix|enhance|improve|bana\w*|bna\w*|badal\w*|hata\w*|laga\w*|nikal\w*|kar ?do|karo|de ?do)\b|بدل|ہٹا|لگا|بنا|बदल|हटा|लगा|बना/i;
  async function findImage(chat, atts, depth) {
    const a = (atts || []).find((x) => x.kind === "image");
    if (a) { if (a.data) return a.data; const r = a.id && await FILES.store.get(a.id); if (r && r.data) return r.data; }
    for (const m of chat.messages.slice(-(depth || 8)).reverse()) {
      if (m.type === "image" && m.state === "ready" && imgCache.get(m.id)) return imgCache.get(m.id);
      for (const t of m.atts || []) { const r = await FILES.store.get(t.id); if (r && r.kind === "image") return r.data; }
    }
    return null;
  }
  // Returns false when the message is not a simple edit, so the normal chat can answer it
  async function editImage(chat, text, src, atts) {
    if (busy) return;
    setBusy(true); controller = new AbortController();
    let d, img;
    try {
      img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
      const res = await fetch(api("/imgedit"), { method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal, body: JSON.stringify({ instruction: text, width: img.naturalWidth, height: img.naturalHeight }) });
      if (!res.ok) return false;
      d = await res.json();
    } catch (_) { return false; } finally { controller = null; setBusy(false); }
    const user = { role: "user", text, atts: atts && atts.length ? atts.map(meta) : undefined };
    if (!d.ops || !d.ops.length) {
      if (!d.unsupported) return false;
      addMsg(chat, user); addMsg(chat, { role: "assistant", text: d.unsupported }); persist(); scrollDown(true);
      return true;
    }
    addMsg(chat, user);
    const msg = addMsg(chat, { role: "assistant", type: "image", prompt: text, text: "Edited image", state: "loading" });
    try { const out = window.AIHubImageEdit.apply(img, d.ops); imgCache.set(msg.id, out); msg.state = "ready"; keepImage(msg, out); }
    catch (err) { msg.state = "error"; msg.errorText = friendly(err); }
    stick = true; replaceRow(msg); persist(); scrollDown(true);
    return true;
  }
  let sending = false;
  async function send(text, atts) {
    text = String(text || "").trim(); atts = atts || [];
    if ((!text && !atts.length) || busy || sending) return;
    const chat = ensureChat();
    sending = true;
    try {
      if (text && text.length < 300 && !EDIT_Q.test(text) && !BUILDER.isBuild(text) && (EDIT_INTENT.test(text) || EDIT_VERB.test(text))) {
        const hasSite = BUILDER.project(chat.messages).files.length > 0;
        const src = hasSite && !atts.length ? null : await findImage(chat, atts, EDIT_INTENT.test(text) ? 8 : 2);
        if (src && (await editImage(chat, text, src, atts)) !== false) return;
      }
      if (!atts.length && text) {
        if (imageMode) { makeImage(chat, text); return; }
        if (IMG_INTENT.test(text) && !NOT_IMG.test(text) && text.length < 400) { makeImage(chat, text); return; }
      }
      addMsg(chat, { role: "user", text: text || DEFAULT_ATT_PROMPT, atts: atts.length ? atts.map(meta) : undefined });
      const reply = addMsg(chat, { role: "assistant", text: "", pending: true });
      stick = true; scrollDown(true);
      runReply(chat, reply);
    } finally { sending = false; }
  }
  /** Messages sent to the Worker. Files/images are re-read from local storage so follow-up questions keep working. */
  async function hydrate(atts, withImages) {
    const out = [];
    for (const a of atts || []) {
      const rec = await FILES.store.get(a.id);
      if (!rec) { out.push({ kind: "text", name: a.name, text: "(This file is no longer stored in this browser, so its content isn't available. Ask the user to attach it again if you need it.)" }); continue; }
      if (rec.kind === "image") { out.push(withImages ? { kind: "image", name: rec.name, data: rec.data } : { kind: "text", name: rec.name, text: "(An image the user attached earlier; it is not re-sent.)" }); continue; }
      out.push({ kind: "text", name: rec.name, note: rec.note, text: rec.text, images: withImages && rec.images ? rec.images : undefined });
    }
    return out;
  }
  async function buildPayload(chat, reply) {
    const list = [];
    for (const m of chat.messages) {
      if (m === reply) break;
      if (m.type === "image" || m.error || (!m.text && !(m.atts && m.atts.length))) continue;
      list.push(m);
    }
    const recent = list.slice(-24), out = []; let imageTurns = 0;
    for (let i = recent.length - 1; i >= 0; i--) {
      const m = recent[i], o = { role: m.role, content: String(m.text || "").slice(0, 100000) };
      if (m.role === "user" && m.atts && m.atts.length) { o.attachments = await hydrate(m.atts, imageTurns < 3); if (m.atts.some((a) => a.kind === "image")) imageTurns++; }
      out.unshift(o);
    }
    while (out.length && out[0].role !== "user") out.shift();
    const last = out[out.length - 1];
    if (last && last.role === "user" && BUILDER.isBuild(last.content)) {
      const names = assetList(chat).map((a) => "images/" + a.name);
      if (names.length) last.content += "\n\n[Pictures from this chat that the website may use, at exactly these paths: " + Array.from(new Set(names)).slice(-12).join(", ") + "]";
    }
    return out;
  }
  const LIMIT_NOTE = /\n*\*Reply reached the length limit\. Ask me to continue\.\*/g;
  const pause = (ms, signal) => new Promise((ok, no) => {
    const t = setTimeout(ok, ms);
    signal.addEventListener("abort", () => { clearTimeout(t); no(new DOMException("Aborted", "AbortError")); }, { once: true });
  });
  /* one automatic retry when the connection or the server hiccups before any text arrives */
  async function postChat(body, reply, signal) {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetch(api("/chat"), { method: "POST", headers: { "Content-Type": "application/json" }, signal, body });
        if (res.ok) return res;
        if (attempt || ![502, 503, 504].includes(res.status)) {
          const d = await res.json().catch(() => ({}));
          throw Object.assign(new Error(d.error || "Chat request failed (" + res.status + ")"), { final: true });
        }
      } catch (err) {
        if (attempt || err.final || err.name === "AbortError") throw err;
      }
      reply.status = "Connection problem. Retrying…"; schedulePaint(reply);
      await pause(1500, signal);
    }
  }
  async function runReply(chat, reply) {
    setBusy(true); busyChatId = chat.id; controller = new AbortController();
    const ctl = controller;
    let idle = 0, timedOut = false;
    const alive = () => { clearTimeout(idle); idle = setTimeout(() => { timedOut = true; ctl.abort(); }, 120000); };
    reply.pending = true; reply.streaming = false; reply.error = false; reply.stopped = false; reply.cut = false; reply.note = ""; reply.text = "";
    reply.status = BUILDER.isBuild((chat.messages[chat.messages.indexOf(reply) - 1] || {}).text) ? "Planning your website…" : ""; reply.sources = null; reply.thinking = ""; reply.tools = null;
    replaceRow(reply); renderHistory();
    try {
      const ctx = await buildPayload(chat, reply);
      if (!settings.apiBase) throw new Error("AI HUB could not find its server. Please try again later.");
      const last = ctx.length ? ctx[ctx.length - 1].content : "";
      const body = JSON.stringify({
        message: last, messages: ctx, language: settings.language, mode: chat.mode || "general", stream: !!settings.stream,
        tz: (Intl.DateTimeFormat().resolvedOptions() || {}).timeZone || "", locale: navigator.language || "", search: settings.web, think: !!settings.think,
        build: BUILDER.isBuild(last) || BUILDER.project(chat.messages).files.length > 0,
        profile: { name: settings.name, about: settings.about }
      });
      if (body.length > 19e6) throw new Error("These attachments are too large to send together. Start a new chat or attach fewer files.");
      alive();
      const res = await postChat(body, reply, ctl.signal);
      const ct = res.headers.get("content-type") || "";
      if (ct.includes("text/event-stream") && res.body) await readStream(res, reply, alive);
      else {
        const d = await res.json();
        const ans = d.response || d.reply || d.result || d.text;
        if (typeof ans !== "string" || !ans.trim()) throw new Error("The AI returned an empty answer. Please try again.");
        reply.text = ans;
        if (d.truncated) reply.cut = true;
        if (Array.isArray(d.sources)) reply.sources = cleanSources(d.sources);
        if (d.thinking) reply.thinking = String(d.thinking);
      }
      if (!reply.text.trim()) throw new Error("The AI returned an empty answer. Please try again.");
    } catch (err) {
      if (err && err.name === "AbortError" && !timedOut) { reply.stopped = true; if (!reply.text) { reply.text = "Generation stopped."; reply.error = true; } }
      else {
        const why = timedOut ? "The server stopped responding. Please retry." : friendly(err);
        if (reply.text) { reply.cut = true; reply.note = why; } else { reply.error = true; reply.text = why; }
      }
    } finally {
      clearTimeout(idle);
      if (LIMIT_NOTE.test(reply.text)) { reply.cut = true; }
      LIMIT_NOTE.lastIndex = 0;
      if (reply.cut && !reply.note) reply.note = "This reply was cut off before the end. Press Continue to finish it.";
      reply.pending = false; reply.streaming = false; reply.status = ""; controller = null;
      chat.updated = Date.now(); setBusy(false); replaceRow(reply); persist(); renderHistory(); scrollDown();
      $("#srStatus").textContent = reply.error ? "Reply failed" : "Reply ready";
      if (!reply.error && chat.autoTitle && chat.messages.length <= 2) refineTitle(chat);
      // package finished websites straight away, so the ZIP is ready when the button is pressed
      if (!reply.error && !reply.cut && !reply.stopped && projectOf(chat, reply)) buildZip(chat, reply, false);
    }
  }
  async function readStream(res, reply, alive) {
    const reader = res.body.getReader(), dec = new TextDecoder();
    let buf = "", done = false;
    const handle = (line) => {
      line = line.trim(); if (!line.startsWith("data:")) return false;
      const data = line.slice(5).trim(); if (data === "[DONE]") return true;
      let j; try { j = JSON.parse(data); } catch (_) { return false; }
      if (j.error) throw new Error(String(j.error));
      if (j.truncated) reply.cut = true;
      if (j.status !== undefined) { reply.status = j.status; if (!reply.text) schedulePaint(reply); }
      if (Array.isArray(j.sources)) { reply.sources = cleanSources(j.sources); schedulePaint(reply); }
      if (Array.isArray(j.tools)) reply.tools = j.tools;
      if (j.thinking) { reply.thinking = (reply.thinking || "") + j.thinking; reply.streaming = true; schedulePaint(reply); }
      if (j.promote) { reply.text = (reply.thinking || "") + reply.text; reply.thinking = ""; schedulePaint(reply); }
      const tok = j.response != null ? j.response : (j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content) || j.token || "";
      if (typeof tok === "string" && tok) { reply.text += tok; reply.streaming = true; reply.status = ""; schedulePaint(reply); }
      return false;
    };
    while (!done) {
      const r = await reader.read(); if (r.done) break;
      alive();
      buf += dec.decode(r.value, { stream: true });
      let i;
      while (!done && (i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); done = handle(line); }
    }
    if (!done && buf) done = handle(buf);
    if (!done) throw new Error("The connection ended before the reply was complete.");
  }
  async function refineTitle(chat) {
    const u = chat.messages.find((m) => m.role === "user"), a = chat.messages.find((m) => m.role === "assistant" && !m.error && m.text);
    if (!u || !a || !settings.apiBase) return;
    try {
      const r = await fetch(api("/title"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message: u.text.slice(0, 400), reply: a.text.slice(0, 400), language: settings.language }) });
      if (!r.ok) return;
      const d = await r.json(), t = String(d.title || "").replace(/["\n\r]/g, "").trim().slice(0, 60);
      if (t && chat.autoTitle) { chat.title = t; persist(); renderHistory(); updateTitleBar(); }
    } catch (_) {}
  }

  /* ---------- images ---------- */
  async function readImage(res) {
    const ct = res.headers.get("content-type") || "";
    if (ct.includes("application/json")) {
      const d = await res.json(), b = d.image || d.base64 || (d.result && d.result.image);
      if (typeof b === "string" && b) return b.startsWith("data:") ? b : "data:image/png;base64," + b;
      if (typeof d.url === "string" && d.url) return d.url;
      throw new Error(d.error || "The server did not return an image.");
    }
    if (ct.startsWith("image/")) {
      const blob = await res.blob();
      return new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
    }
    throw new Error("Unexpected response from the image service.");
  }
  /* generated pictures are kept in this browser so they are still there after a reload */
  function keepImage(msg, url) { if (url.startsWith("data:")) FILES.store.put({ id: "img_" + msg.id, kind: "image", name: "ai-hub.jpg", data: url }); }
  async function restoreImage(msg) {
    const r = await FILES.store.get("img_" + msg.id); if (r && r.data) { imgCache.set(msg.id, r.data); msg.state = "ready"; }
    replaceRow(msg);
  }
  async function saveImage(url, prompt) {
    try {
      const blob = await (await fetch(url)).blob();
      const ext = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" }[blob.type] || "png";
      ZIP.save(blob, "ai-hub-" + slug(prompt) + "." + ext); toast("Download started", { type: "success" });
    } catch (_) { window.open(url, "_blank", "noopener"); toast("Press and hold the image to save it."); }
  }
  async function makeImage(chat, prompt, existing) {
    if (busy) return;
    let msg;
    if (existing) { msg = existing; msg.state = "loading"; msg.errorText = ""; replaceRow(msg); }
    else {
      addMsg(chat, { role: "user", text: prompt });
      msg = addMsg(chat, { role: "assistant", type: "image", prompt, text: prompt, style: imageStyle, state: "loading" });
    }
    stick = true; scrollDown(true); setBusy(true); busyChatId = chat.id; controller = new AbortController();
    const started = Date.now(), ticker = setInterval(() => { const r = rowOf(msg.id), ph = r && r.querySelector(".imgframe.loading .ph"); if (ph) ph.textContent = "Painting your idea… " + Math.round((Date.now() - started) / 1000) + "s"; }, 1000);
    try {
      if (!settings.apiBase) throw new Error("AI HUB could not find its server. Please try again later.");
      const res = await fetch(api("/image"), { method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal, body: JSON.stringify({ prompt, style: msg.style || "auto" }) });
      if (!res.ok) {
        let em = "Image request failed (" + res.status + ")";
        if ((res.headers.get("content-type") || "").includes("json")) { const d = await res.json().catch(() => ({})); em = d.error || d.message || em; }
        throw new Error(em);
      }
      const made = await readImage(res);
      imgCache.set(msg.id, made); msg.state = "ready"; keepImage(msg, made);
    } catch (err) {
      msg.state = "error"; msg.errorText = err && err.name === "AbortError" ? "Image creation was stopped." : friendly(err);
    } finally {
      clearInterval(ticker); controller = null; setBusy(false); replaceRow(msg); persist(); scrollDown(true);
    }
  }

  /* ---------- message actions ---------- */
  function plain(md) {
    return md.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/```[\s\S]*?```/g, " code block ").replace(/[`*_#>~|]/g, "");
  }
  function speak(msg, btn) {
    const synth = window.speechSynthesis;
    if (!synth) { toast("Read aloud isn't supported in this browser."); return; }
    const wasOn = btn.classList.contains("on");
    if (synth.speaking || synth.pending) synth.cancel();
    $$(".act.on[data-act=speak]").forEach((b) => b.classList.remove("on"));
    if (wasOn) return;
    const text = plain(msg.text), sc = scriptOf(text), u = new SpeechSynthesisUtterance(text);
    u.lang = sc === "ur" ? "ur-PK" : sc === "ar" ? "ar-SA" : sc === "hi" ? "hi-IN" : settings.language === "roman" ? "en-IN" : "en-US";
    const v = synth.getVoices().find((x) => x.lang && x.lang.toLowerCase().indexOf(u.lang.slice(0, 2)) === 0);
    if (v) u.voice = v;
    btn.classList.add("on"); u.onend = u.onerror = () => btn.classList.remove("on");
    synth.speak(u);
  }
  function regenerate() {
    const chat = activeChat(); if (!chat || busy) return;
    const last = chat.messages[chat.messages.length - 1];
    if (!last || last.role !== "assistant") return;
    if (last.type === "image") { makeImage(chat, last.prompt, last); return; }
    chat.messages.pop(); zips.delete(last.id);
    const row = rowOf(last.id); if (row) row.remove();
    const reply = addMsg(chat, { role: "assistant", text: "", pending: true });
    stick = true; scrollDown(true); runReply(chat, reply);
  }
  function codeClick(e) {
    const block = e.target.closest(".codeblock"); if (!block) return false;
    const code = () => $("code", block).textContent;
    const b = e.target.closest("button"); if (!b) return false;
    if (b.hasAttribute("data-copy-code")) copyText(code(), b);
    else if (b.hasAttribute("data-wrap-code")) { const on = block.classList.toggle("wrap"); b.setAttribute("aria-pressed", String(on)); }
    else if (b.hasAttribute("data-toggle-code")) {
      const open = block.classList.contains("collapsed");
      setCollapsed(block, !open);
      const row = block.closest(".msg"), chat = activeChat(), msg = chat && row && chat.messages.find((m) => m.id === row.dataset.id);
      if (msg) { msg.openFiles = msg.openFiles || new Set(); msg.openFiles[open ? "add" : "delete"](block.dataset.name); }
    } else if (b.hasAttribute("data-dl-code")) {
      const lang = b.dataset.lang || "", name = block.dataset.name ? block.dataset.name.split("/").pop() : "ai-hub-code." + (CODE_EXT[lang] || "txt");
      download(name, code() + "\n", "text/plain;charset=utf-8"); toast("Downloading " + name, { type: "success" });
    } else if (b.hasAttribute("data-preview-code")) {
      const row = block.closest(".msg"), chat = activeChat(), msg = chat && row && chat.messages.find((m) => m.id === row.dataset.id);
      if (block.dataset.name && msg && projectOf(chat, msg)) previewProject(chat, msg, block.dataset.name);
      else openPreview(code());
    } else return false;
    return true;
  }
  messagesEl.addEventListener("click", (e) => {
    if (codeClick(e)) return;
    const att = e.target.closest("[data-att]");
    if (att) { openAttachment(att.dataset.att); return; }
    const pj = e.target.closest("[data-pj]"), b = pj || e.target.closest("[data-act]"); if (!b) return;
    const row = b.closest(".msg"), chat = activeChat();
    const msg = chat && row && chat.messages.find((m) => m.id === row.dataset.id); if (!msg) return;
    if (pj) { projectAction(chat, msg, pj); return; }
    switch (b.dataset.act) {
      case "copy": copyText(msg.text, b); break;
      case "speak": speak(msg, b); break;
      case "regen": regenerate(); break;
      case "continue": continueReply(chat, msg); break;
      case "edit": startEdit(chat, msg, row); break;
      case "img-copy": copyText(msg.prompt, b); break;
      case "img-again": if (!busy) makeImage(chat, msg.prompt, msg); break;
      case "img-view": openViewer(msg.prompt, imgCache.get(msg.id), true); break;
      case "img-dl": { const url = imgCache.get(msg.id); if (url) saveImage(url, msg.prompt); break; }
    }
  });
  messagesEl.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target.matches('img[data-act="img-view"]')) { e.preventDefault(); e.target.click(); } });

  /* ---------- viewer: pictures, attachments and website files ---------- */
  const viewDlg = $("#viewerDialog"), viewBody = $("#viewerBody");
  let viewing = null;
  function openViewer(name, content, isImage) {
    if (!content) return;
    viewing = { name, content, isImage: !!isImage };
    $("#viewerTitle").textContent = name;
    if (isImage) viewBody.replaceChildren(h("img", { src: content, alt: name }));
    else {
      const ext = name.split(".").pop().toLowerCase(), fence = "`".repeat(Math.max(3, ...(content.match(/`+/g) || [""]).map((x) => x.length + 1)));
      viewBody.innerHTML = MD.render(fence + (CODE_EXT[ext] ? ext : "") + "\n" + content.replace(/\n$/, "") + "\n" + fence);
      $(".code-head", viewBody).remove();
    }
    $("#viewerCopy").hidden = !!isImage;
    if (!viewDlg.open) viewDlg.showModal();
  }
  async function openAttachment(id) {
    const r = await FILES.store.get(id);
    if (!r) { toast("This file is no longer stored on this device."); return; }
    if (r.kind === "image") openViewer(r.name, r.data, true);
    else openViewer(r.name, String(r.text || "").slice(0, 60000), false);
  }
  $("#viewerCopy").addEventListener("click", () => viewing && copyText(viewing.content, $("#viewerCopy")));
  $("#viewerSave").addEventListener("click", () => {
    if (!viewing) return;
    if (viewing.isImage) saveImage(viewing.content, viewing.name.replace(/\.\w+$/, ""));
    else download(viewing.name.split("/").pop(), viewing.content, "text/plain;charset=utf-8");
  });
  $$("[data-close]", viewDlg).forEach((b) => b.addEventListener("click", () => viewDlg.close()));
  viewDlg.addEventListener("click", (e) => { if (e.target === viewDlg) viewDlg.close(); });

  /* ---------- edit a sent message ---------- */
  function startEdit(chat, msg, row) {
    if (busy) { toast("Wait for the reply to finish, or press stop."); return; }
    const body = row.querySelector(".body"), box = h("textarea", { class: "edit-box", dir: "auto", "aria-label": "Edit message" });
    box.value = msg.text;
    const done = (save) => {
      if (!save) { replaceRow(msg); return; }
      const t = box.value.trim(); if (!t) return;
      const idx = chat.messages.indexOf(msg); if (idx < 0) return;
      const atts = msg.atts || [];
      chat.messages.slice(idx).forEach((m) => { const r = rowOf(m.id); if (r) r.remove(); });
      chat.messages.length = idx;
      if (idx === 0 && chat.autoTitle) chat.title = "";
      persist(); renderHistory(); markLast();
      if (!chat.messages.length) welcomeEl.hidden = false;
      send(t, atts);
    };
    box.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); done(true); } else if (e.key === "Escape") done(false); });
    body.replaceChildren(box, h("div", { class: "edit-row" }, h("button", { class: "btn", type: "button", text: "Cancel", onclick: () => done(false) }), h("button", { class: "btn primary", type: "button", text: "Save and resend", onclick: () => done(true) })));
    box.focus(); box.setSelectionRange(box.value.length, box.value.length);
  }

  /* ---------- code preview (sandboxed, cannot touch your chats) ---------- */
  const CODE_EXT = { js: "js", javascript: "js", jsx: "jsx", ts: "ts", typescript: "ts", tsx: "tsx", py: "py", python: "py", html: "html", htm: "html", css: "css", json: "json", bash: "sh", sh: "sh", shell: "sh", java: "java", c: "c", cpp: "cpp", cs: "cs", go: "go", rs: "rs", rust: "rs", php: "php", sql: "sql", yaml: "yml", yml: "yml", md: "md", markdown: "md", svg: "svg", xml: "xml", kotlin: "kt", swift: "swift", ruby: "rb" };
  const pvDlg = $("#previewDialog"), pvFrame = $("#previewFrame"); let pvHtml = "", pvProject = null;
  function showPage(page) {
    pvHtml = BUILDER.previewHtml(pvProject.info.entries, page); pvProject.page = page;
    $("#previewTitle").textContent = "Preview · " + page; pvFrame.srcdoc = pvHtml;
  }
  async function previewProject(chat, msg, page) {
    try {
      const info = await resolveProject(chat, msg);
      const pages = info.entries.map((e) => e.path).filter((p) => /\.(html?|svg)$/i.test(p));
      const start = pages.includes(page) ? page : pages.find((p) => p.toLowerCase() === "index.html") || pages[0];
      if (!start) throw new Error("There is no page to preview.");
      if (/\.svg$/i.test(start)) { openPreview(String(info.entries.find((e) => e.path === start).data)); return; }
      pvProject = { chat, msg, info }; showPage(start); pvDlg.showModal();
    } catch (err) { toast("Couldn't open the preview: " + err.message, { type: "error" }); }
  }
  window.addEventListener("message", (e) => {
    if (e.source !== pvFrame.contentWindow || !pvProject || !e.data || typeof e.data.aiHubPage !== "string") return;
    const target = BUILDER.pageFor(pvProject.page, e.data.aiHubPage);
    if (pvProject.info.entries.some((x) => x.path === target && /\.html?$/i.test(target))) showPage(target);
    else toast("That page isn't part of this website yet.");
  });
  function openPreview(code) {
    pvProject = null; $("#previewTitle").textContent = "Preview";
    pvHtml = /^\s*<svg[\s>]/i.test(code) ? '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#fff">' + code : code;
    if (!/<meta[^>]+viewport/i.test(pvHtml)) pvHtml = '<meta name="viewport" content="width=device-width,initial-scale=1">' + pvHtml;
    pvFrame.srcdoc = pvHtml; pvDlg.showModal();
  }
  $("#pvSave").addEventListener("click", () => {
    if (pvProject) buildZip(pvProject.chat, pvProject.msg, true);
    else { download("ai-hub-preview.html", pvHtml, "text/html"); toast("Download started", { type: "success" }); }
  });
  $$("[data-close]", pvDlg).forEach((b) => b.addEventListener("click", () => pvDlg.close()));
  pvDlg.addEventListener("click", (e) => { if (e.target === pvDlg) pvDlg.close(); });
  pvDlg.addEventListener("close", () => { pvFrame.srcdoc = ""; pvProject = null; });

  /* ---------- welcome cards ---------- */
  $$(".card").forEach((card) => {
    card.addEventListener("click", () => {
      if (card.dataset.action === "image") { ensureChat(); setImageMode(true); return; }
      ensureChat();
      if (card.dataset.mode) setMode(card.dataset.mode);
      send(card.dataset.prompt);
    });
    card.addEventListener("pointermove", (e) => {
      if (!settings.motion || e.pointerType === "touch") return;
      const r = card.getBoundingClientRect(), x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
      card.style.setProperty("--ry", (x * 7).toFixed(2) + "deg"); card.style.setProperty("--rx", (-y * 7).toFixed(2) + "deg");
    });
    card.addEventListener("pointerleave", () => { card.style.removeProperty("--rx"); card.style.removeProperty("--ry"); });
  });

  /* ---------- sidebar / topbar ---------- */
  function syncSidebar() {
    const mobile = isMobile(), shown = mobile ? app.classList.contains("open") : !settings.collapsed;
    $("#sidebar").inert = !shown; $("#main").inert = mobile && shown;
    $("#openSidebar").setAttribute("aria-expanded", String(shown));
  }
  function closeMobileSidebar() { const was = app.classList.contains("open"); app.classList.remove("open"); syncSidebar(); if (was) $("#openSidebar").focus(); }
  $("#openSidebar").addEventListener("click", () => {
    if (isMobile()) { app.classList.add("open"); syncSidebar(); $("#closeSidebar").focus(); }
    else { patch({ collapsed: !settings.collapsed }); syncSidebar(); }
  });
  matchMedia("(max-width: 860px)").addEventListener("change", () => { app.classList.remove("open"); app.classList.toggle("collapsed", !!settings.collapsed && !isMobile()); syncSidebar(); });
  /* swipe the sidebar closed on touch screens */
  let swipeX = null;
  $("#sidebar").addEventListener("touchstart", (e) => { swipeX = e.touches[0].clientX; }, { passive: true });
  $("#sidebar").addEventListener("touchend", (e) => { if (swipeX !== null && e.changedTouches[0].clientX - swipeX < -70) closeMobileSidebar(); swipeX = null; }, { passive: true });
  /* rename from the title bar */
  $("#chatTitle").addEventListener("click", () => {
    const c = activeChat(); if (!c || !c.messages.length) return;
    const el = $("#chatTitle"), box = h("input", { class: "chat-rename title-edit", value: titleOf(c), maxlength: "80", "aria-label": "Rename chat" });
    el.hidden = true; el.after(box); box.focus(); box.select();
    let done = false;
    const finish = (ok) => {
      if (done) return; done = true;
      const v = box.value.trim(); if (ok && v) { c.title = v; c.autoTitle = false; persist(); }
      box.remove(); el.hidden = false; updateTitleBar(); renderHistory();
    };
    box.addEventListener("keydown", (e) => { if (e.key === "Enter") finish(true); else if (e.key === "Escape") { e.stopPropagation(); finish(false); } });
    box.addEventListener("blur", () => finish(true));
  });
  $("#chatTitle").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); e.target.click(); } });
  $("#closeSidebar").addEventListener("click", closeMobileSidebar);
  $("#scrim").addEventListener("click", closeMobileSidebar);
  $("#newChat").addEventListener("click", newChat);
  $("#themeToggle").addEventListener("click", toggleTheme);
  $("#openPalette").addEventListener("click", openPalette);
  $("#openSettings").addEventListener("click", openSettings);
  langSel?.addEventListener("change", () => { patch({ language: langSel.value }); toast("Reply language: " + (LANGS.find((l) => l[0] === langSel.value) || [])[1]); });

  /* ---------- connection ---------- */
  function setConn(state, text) { $("#connDot").className = "dot " + state; $("#connText").textContent = text; $("#connPill").title = text; }
  async function checkHealth() {
    if (!navigator.onLine) { setConn("bad", "Offline"); return { ok: false, msg: "You're offline." }; }
    if (!settings.apiBase) { setConn("bad", "No API address"); return { ok: false, msg: "Enter an API address first." }; }
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 8000);
    try {
      const r = await fetch(api("/health"), { signal: ctl.signal, cache: "no-store" }); clearTimeout(t);
      let info = {}; try { info = await r.json(); } catch (_) {}
      setConn(r.ok ? "ok" : "bad", r.ok ? "Connected" : "Server not ready");
      const short = info.model ? String(info.model).split("/").pop() : "";
      const live = info.search ? " · live data on" + (info.search === "basic" ? " (basic search: add TAVILY_API_KEY for reliable results)" : " (" + info.search + " search)") : "";
      if (r.status === 503) return { ok: false, msg: "The server is running but GEMINI_API_KEY is not set." };
      return { ok: r.ok, msg: r.ok ? "Connected" + (short ? " · " + short : "") + live : "The server answered with HTTP " + r.status + ". Check the address and ALLOWED_ORIGINS." };
    } catch (_) {
      clearTimeout(t); setConn("bad", "Server unreachable");
      return { ok: false, msg: "Could not reach the server. Check the address, that the Worker is deployed, and that it allows this website's origin." };
    }
  }
  window.addEventListener("online", () => { $("#offlineBar").hidden = true; checkHealth(); });
  window.addEventListener("offline", () => { $("#offlineBar").hidden = false; setConn("bad", "Offline"); });

  /* ---------- settings dialog ---------- */
  function syncSettingsUI() {
    $$(".seg[data-setting]").forEach((seg) => $$("button", seg).forEach((b) => b.setAttribute("aria-pressed", String(settings[seg.dataset.setting] === b.dataset.v))));
    $$("#swatches .sw").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === settings.accent)));
    $("#setMotion").checked = settings.motion; $("#setEnter").checked = settings.enterSend; $("#setStream").checked = settings.stream;
    $("#setApi").value = settings.apiBase; $("#setName").value = settings.name || ""; $("#setAbout").value = settings.about || ""; $("#verText").textContent = "v" + (CFG.version || "2");
  }
  function openSettings() { syncSettingsUI(); $("#apiStatus").textContent = ""; $("#apiStatus").className = "status"; settingsDlg.showModal(); }
  Object.keys(ACCENTS).forEach((k) => {
    $("#swatches").append(h("button", { class: "sw", type: "button", "data-v": k, "aria-label": ACCENT_NAMES[k], title: ACCENT_NAMES[k], style: "--sw:" + ACCENTS[k], onclick: () => patch({ accent: k }) }));
  });
  $$(".seg[data-setting]").forEach((seg) => seg.addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (b) patch({ [seg.dataset.setting]: b.dataset.v });
  }));
  $("#setMotion").addEventListener("change", (e) => patch({ motion: e.target.checked }));
  $("#setEnter").addEventListener("change", (e) => patch({ enterSend: e.target.checked }));
  $("#setStream").addEventListener("change", (e) => patch({ stream: e.target.checked }));
  function saveApi() {
    const v = $("#setApi").value.trim().replace(/\/+$/, "");
    if (v) { try { const u = new URL(v); if (!/^https?:$/.test(u.protocol)) throw 0; } catch (_) { toast("Enter a full address starting with https://"); return false; } }
    if (v !== settings.apiBase) patch({ apiBase: v });
    return true;
  }
  $("#setApi").addEventListener("change", saveApi);
  $("#setName").addEventListener("change", (e) => patch({ name: e.target.value.trim().slice(0, 60) }));
  $("#setAbout").addEventListener("change", (e) => { patch({ about: e.target.value.trim().slice(0, 1200) }); toast("Custom instructions saved"); });
  $("#testApi").addEventListener("click", async () => {
    if (!saveApi()) return;
    const s = $("#apiStatus"); s.className = "status"; s.textContent = "Testing…";
    const r = await checkHealth(); s.textContent = r.msg; s.className = "status " + (r.ok ? "ok" : "bad");
  });
  [settingsDlg, palDlg].forEach((d) => d.addEventListener("click", (e) => { if (e.target === d) d.close(); }));
  $$("[data-close]", settingsDlg).forEach((b) => b.addEventListener("click", () => settingsDlg.close()));

  /* ---------- export / import ---------- */
  function chatToMarkdown(c) {
    return "# " + titleOf(c) + "\n\n" + c.messages.map((m) => m.type === "image" ? "**AI HUB:** [Image] " + m.prompt
      : "**" + (m.role === "user" ? "You" : "AI HUB") + ":**\n\n" + (m.atts && m.atts.length ? "_Attached: " + m.atts.map((a) => a.name).join(", ") + "_\n\n" : "") + m.text +
        (m.sources && m.sources.length ? "\n\nSources:\n" + m.sources.map((x) => "- [" + x.n + "] " + x.title + " — " + x.url).join("\n") : "")).join("\n\n---\n\n") + "\n";
  }
  function exportChat(c) {
    if (!c || !c.messages.length) { toast("This chat is empty."); return; }
    download(slug(titleOf(c)) + ".md", chatToMarkdown(c), "text/markdown"); toast("Chat exported");
  }
  $("#clearAll").addEventListener("click", () => {
    if (!confirm("Delete all saved chats from this browser? This cannot be undone.")) return;
    if (busy) stopGeneration();
    chats = []; activeId = null; zips.clear(); imgCache.clear(); persist(true); FILES.store.prune(new Set()); newChat(); settingsDlg.close(); toast("All chats deleted");
  });

  $("#exportAll").addEventListener("click", () => {
    const data = chats.filter((c) => c.messages.length).map(serialize);
    if (!data.length) { toast("There are no chats to export yet."); return; }
    download("ai-hub-chats-" + new Date().toISOString().slice(0, 10) + ".json", JSON.stringify({ app: "AI HUB", chats: data }, null, 2), "application/json");
    toast("Chats exported", { type: "success" });
  });
  $("#importChats").addEventListener("click", () => $("#importFile").click());
  $("#importFile").addEventListener("change", async (e) => {
    const f = e.target.files[0]; e.target.value = ""; if (!f) return;
    try {
      if (f.size > 10e6) throw new Error("The file is larger than 10 MB.");
      const d = JSON.parse(await f.text()), incoming = normalizeChats(Array.isArray(d) ? d : d.chats).filter((c) => c.messages.length);
      if (!incoming.length) throw new Error("No chats were found in this file.");
      if (busy) throw new Error("Wait for the current reply to finish, then import again.");
      const have = new Set(chats.map((c) => c.id)), added = incoming.filter((c) => !have.has(c.id));
      chats = chats.concat(added); persist(true); renderHistory();
      toast(added.length ? "Imported " + added.length + " chat(s)" : "Those chats are already here.", { type: "success" });
    } catch (err) { toast("Import failed: " + (err instanceof SyntaxError ? "this is not a chat export file." : err.message), { type: "error" }); }
  });
  /* keep two open tabs from overwriting each other's history */
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY_CHATS || busy) return;
    const cur = activeChat(), before = cur && JSON.stringify(serialize(cur));
    chats = normalizeChats(store.read(KEY_CHATS, []));
    if (cur && !cur.messages.length) chats.unshift(cur);
    else if (!activeChat()) { activeId = null; newChat(); return; }
    renderHistory();
    if (cur && cur.messages.length && JSON.stringify(serialize(activeChat())) !== before) renderChat();
  });

  /* ---------- command palette ---------- */
  let palItems = [], palIndex = 0;
  function commands() {
    const list = [
      { g: "Chat", ic: "plus", label: "New chat", run: newChat },
      { g: "Chat", ic: "clip", label: "Attach files or images", run: () => $("#fileInput").click() },
      { g: "Chat", ic: "image", label: imageMode ? "Turn off image mode" : "Create an image", run: () => setImageMode(!imageMode) },
      { g: "Tools", ic: "brain", label: settings.think ? "Turn off deep thinking" : "Turn on deep thinking", run: () => patch({ think: !settings.think }) },
      { g: "Chat", ic: "download", label: "Export this chat (Markdown)", run: () => exportChat(activeChat()) },
      { g: "Chat", ic: "trash", label: "Delete this chat", run: () => { const c = activeChat(); if (c && c.messages.length) deleteChat(c.id); else toast("Nothing to delete yet."); } },
      { g: "Appearance", ic: "sun", label: "Switch theme", run: toggleTheme }
    ];
    const chat = activeChat(), site = chat && chat.messages.slice().reverse().find((m) => projectOf(chat, m));
    if (site) list.unshift({ g: "Website", ic: "download", label: "Download website ZIP", run: () => buildZip(chat, site, true) }, { g: "Website", ic: "play", label: "Preview website", run: () => previewProject(chat, site) });
    Object.keys(ACCENTS).forEach((k) => list.push({ g: "Appearance", ic: "sparkles", label: "Accent: " + ACCENT_NAMES[k], run: () => patch({ accent: k }) }));
    MODES.forEach((m) => list.push({ g: "Mode", ic: m.icon, label: "Mode: " + m.name, run: () => setMode(m.id) }));
    list.push({ g: "App", ic: "sliders", label: "Open settings", run: openSettings });
    if (installPrompt) list.push({ g: "App", ic: "download", label: "Install app", run: install });
    return list;
  }
  function selectPal(i, scroll) {
    palIndex = i;
    $$("li.opt", palList).forEach((li) => { const on = +li.dataset.i === i; li.setAttribute("aria-selected", String(on)); if (on && scroll) li.scrollIntoView({ block: "nearest" }); });
  }
  function runPal(i) { const it = palItems[i]; if (!it) return; palDlg.close(); it.run(); }
  function renderPalette() {
    const q = palInput.value.trim().toLowerCase();
    let items = commands().filter((c) => !q || c.label.toLowerCase().includes(q));
    if (q) {
      const hits = chats.filter((c) => c.messages.length && (titleOf(c).toLowerCase().includes(q) || c.messages.some((m) => (m.text || "").toLowerCase().includes(q)))).slice(0, 6)
        .map((c) => ({ g: "Chats", ic: "chat", label: titleOf(c), hint: "Open", run: () => openChat(c.id) }));
      items = hits.concat(items);
    }
    palItems = items; palIndex = 0; palList.replaceChildren();
    if (!items.length) { palList.append(h("li", { class: "none", text: "No matches" })); return; }
    let g = "";
    items.forEach((it, i) => {
      if (it.g !== g) { g = it.g; palList.append(h("li", { class: "gl", role: "presentation", text: g })); }
      palList.append(h("li", { class: "opt", role: "option", "aria-selected": String(i === 0), "data-i": i, onclick: () => runPal(i), onmousemove: () => { if (palIndex !== i) selectPal(i, false); } },
        icon(it.ic), h("span", { text: it.label }), it.hint ? h("small", { text: it.hint }) : null));
    });
  }
  function openPalette() { if (palDlg.open) return; palInput.value = ""; renderPalette(); palDlg.showModal(); palInput.focus(); }
  palInput.addEventListener("input", renderPalette);
  palInput.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); selectPal(Math.min(palIndex + 1, palItems.length - 1), true); }
    else if (e.key === "ArrowUp") { e.preventDefault(); selectPal(Math.max(palIndex - 1, 0), true); }
    else if (e.key === "Enter") { e.preventDefault(); runPal(palIndex); }
  });

  /* ---------- shortcuts ---------- */
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); if (palDlg.open) palDlg.close(); else openPalette(); return; }
    if (e.key === "Escape") { closeMenu(); closeMobileSidebar(); }
    if (e.key === "/" && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && !$("dialog[open]")) { e.preventDefault(); input.focus(); }
  });

  /* ---------- install + service worker ---------- */
  let installPrompt = null;
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  function showInstall(on) { $("#installBtn").hidden = !on; $("#installBtn2").hidden = !on; }
  async function install() {
    if (installPrompt) {
      installPrompt.prompt(); try { await installPrompt.userChoice; } catch (_) {}
      installPrompt = null; return;
    }
    const ua = navigator.userAgent, ios = /iphone|ipad|ipod/i.test(ua);
    toast(ios
      ? "iPhone/iPad: Safari mein Share button dabayein, phir 'Add to Home Screen' chunein."
      : "Browser menu (\u22EE) kholein, phir 'Install app' ya 'Add to Home screen' chunein.", { duration: 9000 });
  }
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installPrompt = e; });
  window.addEventListener("appinstalled", () => { installPrompt = null; showInstall(false); toast("AI HUB installed"); });
  $("#installBtn").addEventListener("click", install);
  $("#installBtn2").addEventListener("click", install);
  showInstall(!standalone);

  if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol)) {
    const had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener("controllerchange", () => { if (had) toast("AI HUB was updated", { action: "Reload", onAction: () => location.reload(), duration: 10000 }); });
    window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
  }

  /* ---------- start ---------- */
  ORB.init($("#orb"));
  chats = normalizeChats(store.read(KEY_CHATS, []));
  FILES.store.prune(new Set(chats.flatMap((c) => c.messages.flatMap((m) => (m.atts || []).map((a) => a.id).concat(m.type === "image" ? ["img_" + m.id] : [])))));
  applySettings();
  newChat();
  syncSidebar();
  updateSend();
  if (!navigator.onLine) { $("#offlineBar").hidden = false; }
  checkHealth();
})();
