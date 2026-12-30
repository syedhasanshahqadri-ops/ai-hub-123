/* AI HUB — website builder. Turns the files in a conversation into a working project:
   merges follow-up edits, repairs relative paths, adds referenced assets and builds previews. */
(function () {
  "use strict";
  var MD = window.AIHubMD, ZIP = window.AIHubZip;

  var VERB = /\b(build|make|create|design|develop|generate|code|bana\w*|bna\w*)\b|بنا|बना/i;
  var SITE = /\b(web ?sites?|web ?pages?|web ?apps?|apps?|landing page|portfolio|home ?page|dashboard|game|online store|e-?commerce|blog|site|page)\b|ویب ?سائٹ|वेबसाइट/i;
  var isBuild = function (t) { t = String(t || ""); return VERB.test(t) && SITE.test(t); };
  var startsNewSite = function (t) {
    return isBuild(t) && /\b(a|an|another|new|ek|aik|nayi|naya)\b/i.test(t) && !/\b(add|fix|update|change|continue|modify|this|same)\b/i.test(t);
  };

  /** Files of the newest website in the chat, as of message `uptoId` (or the end). */
  function project(messages, uptoId) {
    var files = new Map(), prompt = "", touched = null;
    for (var i = 0; i < messages.length; i++) {
      var m = messages[i];
      if (m.role === "user") { prompt = m.text || ""; }
      else if (m.type !== "image" && m.text && m.text.indexOf("```") >= 0) {
        var named = MD.blocks(m.text, { build: isBuild(prompt) }).list.filter(function (b) { return b.file && ZIP.safePath(b.file); });
        if (named.length) {
          if (startsNewSite(prompt) && named.some(function (b) { return /\.html?$/i.test(b.file); })) files.clear();
          named.forEach(function (b) {
            var path = ZIP.safePath(b.file), key = path.toLowerCase(), old = files.get(key);
            if (old && !old.incomplete && b.open) return; // never replace a complete file with a cut-off one
            files.set(key, { path: path, code: b.code.replace(/\n*$/, "\n"), incomplete: !!b.open });
          });
          touched = m.id;
        }
      }
      if (uptoId && m.id === uptoId) break;
    }
    var list = Array.from(files.values());
    list.sort(function (a, b) { return rank(a.path) - rank(b.path) || a.path.localeCompare(b.path); });
    return { files: list, lastId: touched };
  }
  function rank(p) { return p.toLowerCase() === "index.html" ? 0 : /\.html?$/i.test(p) ? 1 : /\.css$/i.test(p) ? 2 : /\.m?js$/i.test(p) ? 3 : 4; }

  /* ---------- paths ---------- */
  var REMOTE = /^\s*(?:[a-z][a-z0-9+.-]*:|\/\/|#|\?)/i;
  var IMAGE = /\.(png|jpe?g|webp|gif|svg|avif|ico)$/i;
  var FONT = /\.(woff2?|ttf|otf)$/i;
  var dirOf = function (p) { return p.indexOf("/") < 0 ? "" : p.slice(0, p.lastIndexOf("/") + 1); };
  var baseOf = function (p) { return p.slice(p.lastIndexOf("/") + 1); };
  function join(dir, ref) {
    var out = [];
    (ref.charAt(0) === "/" ? ref.slice(1) : dir + ref).split("/").forEach(function (s) {
      if (s === "..") out.pop(); else if (s && s !== ".") out.push(s);
    });
    return out.join("/");
  }
  function relative(fromDir, to) {
    var a = fromDir.split("/").filter(Boolean), b = to.split("/");
    while (a.length && b.length > 1 && a[0] === b[0]) { a.shift(); b.shift(); }
    return "../".repeat(a.length) + b.join("/");
  }
  function splitRef(ref) {
    var cut = ref.search(/[?#]/);
    var path = cut < 0 ? ref : ref.slice(0, cut), tail = cut < 0 ? "" : ref.slice(cut);
    try { path = decodeURIComponent(path); } catch (_) {}
    return { path: path, tail: tail };
  }
  var local = function (ref) { return !!ref && !REMOTE.test(ref) && ref.indexOf("${") < 0 && ref.indexOf("{{") < 0; };

  /* every place HTML or CSS can point at another file; fn(ref) returns the replacement */
  function mapCss(css, fn) {
    return css.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi, function (m, q, r) { return "url(" + q + fn(r.trim()) + q + ")"; })
      .replace(/(@import\s+)(["'])([^"']+)\2/gi, function (m, a, q, r) { return a + q + fn(r) + q; });
  }
  function mapHtml(html, fn) {
    // scripts are left untouched, only their own src attribute is mapped
    return html.split(/(<script\b[^>]*>[\s\S]*?<\/script\s*>)/gi).map(function (part, i) {
      if (i % 2) return part.replace(/^<script\b[^>]*>/i, function (tag) { return mapAttrs(tag, fn); });
      return part.replace(/<[a-zA-Z][^>]*>/g, function (tag) { return mapAttrs(tag, fn); })
        .replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi, function (m, a, css, z) { return a + mapCss(css, fn) + z; });
    }).join("");
  }
  function mapAttrs(tag, fn) {
    var isA = /^<a\b|^<area\b|^<form\b/i.test(tag);
    return tag.replace(/(\s(?:src|href|poster|data-src|action)\s*=\s*)(["'])([^"']*)\2/gi, function (m, a, q, r) {
      if (isA && !/\.[a-z0-9]{1,8}([?#]|$)/i.test(r)) return m;
      return a + q + fn(r) + q;
    }).replace(/(\ssrcset\s*=\s*)(["'])([^"']*)\2/gi, function (m, a, q, set) {
      return a + q + set.split(",").map(function (item) { var p = item.trim().split(/\s+/); p[0] = fn(p[0]); return p.join(" "); }).join(", ") + q;
    }).replace(/(\sstyle\s*=\s*)(["'])([\s\S]*?)\2/gi, function (m, a, q, css) { return a + q + mapCss(css, fn) + q; });
  }

  /* ---------- assets ---------- */
  var APP_FONTS = { "jameelnoorinastaleeq.woff2": "fonts/JameelNooriNastaleeq.woff2", "arabquranislamic.woff2": "fonts/ArabQuranIslamic.woff2" };
  var MIME = { html: "text/html", htm: "text/html", css: "text/css", js: "text/javascript", mjs: "text/javascript", json: "application/json", svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif", ico: "image/x-icon", woff: "font/woff", woff2: "font/woff2", ttf: "font/ttf", otf: "font/otf", txt: "text/plain", xml: "application/xml", webmanifest: "application/manifest+json" };
  var mimeOf = function (p) { return MIME[p.split(".").pop().toLowerCase()] || "application/octet-stream"; };

  function canvasBytes(canvas, mime) {
    return new Promise(function (res, rej) {
      canvas.toBlob(function (b) { if (!b) return rej(new Error("Couldn't create an image.")); b.arrayBuffer().then(function (a) { res(new Uint8Array(a)); }); }, mime, 0.9);
    });
  }
  /* re-encode a stored picture so its bytes match the file extension the website asks for */
  function imageBytes(dataUrl, path) {
    var want = mimeOf(path);
    if (dataUrl.indexOf("data:" + want) === 0 || !/^image\/(png|jpeg|webp)$/.test(want)) return fetch(dataUrl).then(function (r) { return r.arrayBuffer(); }).then(function (a) { return new Uint8Array(a); });
    return new Promise(function (res, rej) {
      var img = new Image();
      img.onload = function () {
        var c = document.createElement("canvas"); c.width = img.naturalWidth; c.height = img.naturalHeight;
        c.getContext("2d").drawImage(img, 0, 0);
        canvasBytes(c, want).then(res, rej);
      };
      img.onerror = function () { rej(new Error("Couldn't read an image.")); };
      img.src = dataUrl;
    });
  }
  function placeholder(path) {
    var label = baseOf(path).replace(/[<>&"]/g, "");
    if (/\.svg$/i.test(path)) return Promise.resolve('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 500"><rect width="800" height="500" fill="#dfe5ee"/><text x="400" y="255" font-family="sans-serif" font-size="30" text-anchor="middle" fill="#4f5f7c">' + label + "</text></svg>\n");
    if (!/\.(png|jpe?g|webp)$/i.test(path)) return Promise.resolve(null);
    var c = document.createElement("canvas"); c.width = 800; c.height = 500;
    var x = c.getContext("2d");
    x.fillStyle = "#dfe5ee"; x.fillRect(0, 0, 800, 500);
    x.fillStyle = "#4f5f7c"; x.font = "30px sans-serif"; x.textAlign = "center"; x.fillText(label, 400, 255);
    return canvasBytes(c, mimeOf(path));
  }

  /**
   * proj: result of project(). assets: [{ name, data: dataURL }] pictures from the chat.
   * -> { entries: [{path, data}], placeholders, missing, incomplete, fixed, remote }
   */
  async function resolve(proj, assets) {
    var texts = new Map(proj.files.map(function (f) { return [f.path, f.code]; }));
    var lower = new Map(), byBase = new Map(), wanted = new Map(), missing = new Set(), fixed = 0, remote = new Set();
    texts.forEach(function (_, p) {
      lower.set(p.toLowerCase(), p);
      var b = baseOf(p).toLowerCase(); byBase.set(b, byBase.has(b) ? null : p);
    });

    function fix(from, ref) {
      if (/^(https?:)?\/\//i.test(ref)) { if (IMAGE.test(ref.split(/[?#]/)[0]) || FONT.test(ref.split(/[?#]/)[0]) || /\.(css|js)([?#]|$)/i.test(ref)) remote.add(ref); return ref; }
      if (!local(ref)) return ref;
      var r = splitRef(ref.trim()), dir = dirOf(from), target = join(dir, r.path);
      if (!target) return ref;
      var absolute = r.path.charAt(0) === "/";
      var found = texts.has(target) ? target : lower.get(target.toLowerCase()) || byBase.get(baseOf(target).toLowerCase());
      if (found) {
        if (!absolute && found === target) return ref;
        fixed++;
        return relative(dir, found) + r.tail;
      }
      if (/\/$/.test(r.path) || !/\.[a-z0-9]{1,8}$/i.test(target)) return ref;
      wanted.set(target, true);
      if (absolute) { fixed++; return relative(dir, target) + r.tail; }
      return ref;
    }

    var out = new Map();
    texts.forEach(function (code, path) {
      if (/\.html?$/i.test(path)) code = mapHtml(code, function (r) { return fix(path, r); });
      else if (/\.css$/i.test(path)) code = mapCss(code, function (r) { return fix(path, r); });
      else if (/\.m?js$/i.test(path)) {
        // pictures and data referred to by name inside scripts are resolved from the site root
        (code.match(/(["'`])(?:\.\/)?[\w\-./]+\.(?:png|jpe?g|webp|gif|svg)\1/gi) || []).forEach(function (s) {
          var t = join("", s.slice(1, -1));
          if (t && !texts.has(t)) wanted.set(t, true);
        });
      }
      out.set(path, code);
    });

    var placeholders = [];
    for (var target of wanted.keys()) {
      var base = baseOf(target).toLowerCase();
      var asset = (assets || []).find(function (a) { return a.name.toLowerCase() === base; });
      try {
        if (asset && IMAGE.test(target)) { out.set(target, await imageBytes(asset.data, target)); continue; }
        if (APP_FONTS[base]) {
          var res = await fetch(APP_FONTS[base]);
          if (res.ok) { out.set(target, new Uint8Array(await res.arrayBuffer())); continue; }
        }
        var ph = IMAGE.test(target) ? await placeholder(target) : null;
        if (ph) { out.set(target, ph); placeholders.push(target); continue; }
      } catch (_) {}
      missing.add(target);
    }
    return {
      entries: Array.from(out, function (e) { return { path: e[0], data: e[1] }; }),
      placeholders: placeholders, missing: Array.from(missing), fixed: fixed, remote: remote.size,
      incomplete: proj.files.filter(function (f) { return f.incomplete; }).map(function (f) { return f.path; })
    };
  }

  function zipName(entries, fallback) {
    var page = entries.find(function (e) { return e.path.toLowerCase() === "index.html"; }) || entries.find(function (e) { return /\.html?$/i.test(e.path); });
    var title = page && (String(page.data).match(/<title[^>]*>([^<]{2,80})<\/title>/i) || [])[1];
    var slug = String(title || fallback || "website").toLowerCase().replace(/&[a-z]+;/g, " ").replace(/[^a-z0-9\u0600-\u06ff\u0900-\u097f]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50).replace(/-+$/, "") || "website";
    return slug + (/(^|-)(website|site|app|game)$/.test(slug) ? "" : "-website") + ".zip";
  }

  /* ---------- preview (runs inside a sandboxed iframe without access to AI HUB) ---------- */
  function dataUrl(path, data) {
    var mime = mimeOf(path);
    if (typeof data === "string") return "data:" + mime + ";charset=utf-8," + encodeURIComponent(data);
    var bin = "";
    for (var i = 0; i < data.length; i += 0x8000) bin += String.fromCharCode.apply(null, data.subarray(i, i + 0x8000));
    return "data:" + mime + ";base64," + btoa(bin);
  }
  function previewHtml(entries, page) {
    var map = new Map(entries.map(function (e) { return [e.path, e.data]; }));
    var cache = new Map();
    var url = function (p) { if (!cache.has(p)) cache.set(p, dataUrl(p, map.get(p))); return cache.get(p); };
    var find = function (from, ref) {
      if (!local(ref)) return null;
      var t = join(dirOf(from), splitRef(ref).path);
      return map.has(t) ? t : null;
    };
    var cssText = function (path, css, depth) {
      return mapCss(css, function (ref) {
        var t = find(path, ref);
        if (!t) return ref;
        if (/\.css$/i.test(t) && depth < 3) return "data:text/css;charset=utf-8," + encodeURIComponent(cssText(t, String(map.get(t)), depth + 1));
        return url(t);
      });
    };
    var safeScript = function (s) { return String(s).replace(/<\/script/gi, "<\\/script"); };
    var moduleText = function (path, code) {
      return code.replace(/(\bfrom\s*|\bimport\s*\(?\s*)(["'])(\.{1,2}\/[^"']+|\/[^"']+)\2/g, function (m, a, q, ref) {
        var t = find(path, ref); return t ? a + q + "proj:" + t + q : m;
      });
    };
    var html = String(map.get(page) || "");
    var imports = {};
    if (/type\s*=\s*["']module["']/i.test(html)) {
      entries.forEach(function (e) { if (/\.m?js$/i.test(e.path)) imports["proj:" + e.path] = "data:text/javascript;charset=utf-8," + encodeURIComponent(moduleText(e.path, String(e.data))); });
    }
    html = html.replace(/<link\b[^>]*>/gi, function (tag) {
      var href = (tag.match(/\shref\s*=\s*["']([^"']+)["']/i) || [])[1], t = find(page, href);
      if (t && /stylesheet/i.test(tag)) return "<style>\n" + cssText(t, String(map.get(t)), 0).replace(/<\/style/gi, "<\\/style") + "\n</style>";
      return tag;
    });
    var deferred = [];
    html = html.replace(/(<script\b[^>]*)\ssrc\s*=\s*["']([^"']+)["']([^>]*>)\s*<\/script\s*>/gi, function (m, a, src, z) {
      var t = find(page, src);
      if (!t) return m;
      var attrs = (a + z).slice(0, -1), isModule = /type\s*=\s*["']module["']/i.test(attrs);
      if (isModule) return attrs + ">import " + JSON.stringify("proj:" + t) + ";</script>";
      var tag = attrs.replace(/\s(defer|async)\b(\s*=\s*["'][^"']*["'])?/gi, "") + ">\n" + safeScript(map.get(t)) + "\n</script>";
      if (/\sdefer\b/i.test(attrs)) { deferred.push(tag); return ""; }
      return tag;
    });
    html = mapHtml(html, function (ref) {
      var t = find(page, ref);
      return t && !/\.html?$/i.test(t) ? url(t) : ref;
    });
    html = html.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi, function (m, a, css, z) { return a + cssText(page, css, 0) + z; });
    if (deferred.length) {
      var tail = deferred.join("\n");
      html = /<\/body>/i.test(html) ? html.replace(/<\/body>(?![\s\S]*<\/body>)/i, function () { return tail + "</body>"; }) : html + tail;
    }

    var files = {};
    entries.forEach(function (e) { if (IMAGE.test(e.path) || /\.(json|txt|csv|xml|md)$/i.test(e.path)) files[e.path] = url(e.path); });
    var shim = "<script>(function(F,P){" +
      "try{window.localStorage.length}catch(e){['localStorage','sessionStorage'].forEach(function(n){var d={};Object.defineProperty(window,n,{value:{getItem:function(k){return k in d?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d={}},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}})})}" +
      "var k=function(u){return String(u).replace(/^(\\.\\/|\\/)+/,'').split(/[?#]/)[0]};" +
      "var f=window.fetch;window.fetch=function(u,o){return f.call(window,typeof u==='string'&&F[k(u)]?F[k(u)]:u,o)};" +
      "new MutationObserver(function(){document.querySelectorAll('img[src]').forEach(function(i){var v=F[k(i.getAttribute('src'))];if(v)i.src=v})}).observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:['src']});" +
      "window.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('a[href]');if(!a||e.defaultPrevented)return;var h=a.getAttribute('href');" +
      "if(h.charAt(0)==='#'){e.preventDefault();var el=h.length>1&&document.getElementById(h.slice(1));if(el)el.scrollIntoView({behavior:'smooth'});else window.scrollTo(0,0)}" +
      "else if(!/^([a-z]+:|\\/\\/)/i.test(h)){e.preventDefault();parent.postMessage({aiHubPage:h,from:P},'*')}});" +
      "})(" + JSON.stringify(files).replace(/</g, "\\u003c") + "," + JSON.stringify(page).replace(/</g, "\\u003c") + ");</script>";
    if (Object.keys(imports).length) shim += '<script type="importmap">' + JSON.stringify({ imports: imports }) + "</script>";
    var head = '<meta charset="utf-8">' + (/<meta[^>]+viewport/i.test(html) ? "" : '<meta name="viewport" content="width=device-width,initial-scale=1">') + shim;
    return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, function (m) { return m + head; }) : html.replace(/^(\s*<!doctype[^>]*>)?/i, function (m) { return m + head; });
  }

  window.AIHubBuilder = {
    isBuild: isBuild, project: project, resolve: resolve, zipName: zipName,
    previewHtml: previewHtml, pageFor: function (from, href) { return join(dirOf(from), splitRef(href).path); }
  };
})();
