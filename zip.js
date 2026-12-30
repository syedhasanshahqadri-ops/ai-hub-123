/* AI HUB — ZIP writer (no libraries).
   Compresses with the browser's own deflate where available, reports progress and
   yields between files so large websites do not freeze the page. */
(function () {
  "use strict";
  var TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();
  var rest = function () { return new Promise(function (r) { setTimeout(r, 0); }); };

  async function crc32(bytes) {
    var c = 0xffffffff;
    for (var i = 0; i < bytes.length; ) {
      var end = Math.min(bytes.length, i + 1048576);
      for (; i < end; i++) c = TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
      if (i < bytes.length) await rest();
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  async function deflate(bytes) {
    if (typeof CompressionStream !== "function" || bytes.length < 128) return null;
    try {
      var stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
      var out = new Uint8Array(await new Response(stream).arrayBuffer());
      return out.length < bytes.length ? out : null;
    } catch (_) { return null; } // older browsers: store without compression
  }

  function record(fields) {
    var out = [];
    fields.forEach(function (f) { for (var i = 0; i < f[1]; i++) out.push((f[0] >>> (8 * i)) & 255); });
    return new Uint8Array(out);
  }

  /** Make a path safe for every operating system. Returns "" if nothing usable is left. */
  function safePath(name) {
    return String(name || "").replace(/\\/g, "/").split("/")
      .map(function (part) { return part.replace(/[\u0000-\u001f<>:"|?*]/g, "").replace(/[. ]+$/, "").trim().slice(0, 100); })
      .filter(function (part) { return part && part !== "." && part !== ".."; })
      .join("/");
  }

  /** files: [{ path, data: string | Uint8Array | ArrayBuffer }] -> Promise<Blob> */
  async function build(files, onProgress) {
    var enc = new TextEncoder(), body = [], dir = [], offset = 0, seen = new Set();
    var list = [];
    files.forEach(function (f) {
      var path = safePath(f.path);
      if (!path) return;
      var dot = path.lastIndexOf("."), stem = dot > path.lastIndexOf("/") ? path.slice(0, dot) : path, ext = path.slice(stem.length);
      for (var n = 2; seen.has(path.toLowerCase()); n++) path = stem + "-" + n + ext;
      seen.add(path.toLowerCase());
      list.push({ path: path, data: f.data });
    });
    if (!list.length) throw new Error("There are no files to put in the ZIP.");
    if (list.length > 65000) throw new Error("Too many files for one ZIP.");

    var now = new Date();
    var time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    var date = (Math.max(0, now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();

    for (var i = 0; i < list.length; i++) {
      var name = enc.encode(list[i].path);
      var data = typeof list[i].data === "string" ? enc.encode(list[i].data) : new Uint8Array(list[i].data);
      var crc = await crc32(data);
      var packed = await deflate(data);
      var stored = packed || data;
      var common = [[20, 2], [0x0800, 2], [packed ? 8 : 0, 2], [time, 2], [date, 2], [crc, 4], [stored.length, 4], [data.length, 4], [name.length, 2], [0, 2]];
      body.push(record([[0x04034b50, 4]].concat(common)), name, stored);
      dir.push(record([[0x02014b50, 4], [20, 2]].concat(common, [[0, 2], [0, 2], [0, 2], [0, 4], [offset, 4]])), name);
      offset += 30 + name.length + stored.length;
      if (onProgress) onProgress(Math.round(((i + 1) / list.length) * 100), list[i].path);
      await rest();
    }
    var dirSize = dir.reduce(function (s, p) { return s + p.length; }, 0);
    var end = record([[0x06054b50, 4], [0, 4], [list.length, 2], [list.length, 2], [dirSize, 4], [offset, 4], [0, 2]]);
    return new Blob(body.concat(dir, [end]), { type: "application/zip" });
  }

  /** Start a download. The link stays alive long enough for slow mobile download managers. */
  function save(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url; a.download = name; a.rel = "noopener"; a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  }

  window.AIHubZip = { build: build, save: save, safePath: safePath };
})();
