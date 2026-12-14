#!/usr/bin/env node
// Tiny static server for development and tests. No dependencies.
//
//   node scripts/serve.mjs [--port 8787] [--base /OpenIris/] [--host 127.0.0.1] [--isolate] [--root <dir>] [--proxy /prefix=http://host:port]...
//
// --base     serve the repository under a sub-path, as GitHub Pages does (https://<user>.github.io/OpenIris/).
//            Requests outside the base get 404, so absolute "/vendor/..." paths fail here as they would on Pages.
// --isolate  add COOP/COEP headers (crossOriginIsolated === true, WASM threads). Pages cannot do this; off by default.
// --proxy    pass requests under a path on to another server, so a page can reach it as its own origin (no CORS, no mixed
//            content, no second port to open): `--proxy /brain=http://127.0.0.1:8080` sends /brain/v1/chat/completions to
//            http://127.0.0.1:8080/v1/chat/completions. Repeatable. GET, HEAD and POST are passed on, and responses are streamed
//            as they come (SSE works). Off unless asked for: it makes that server reachable by everyone who can reach this one.
//            Everything outside the prefixes is served as before (GET and HEAD of files only).
//
// Also importable: `const s = await startServer({ port: 0, base: "/OpenIris/" }); s.url; await s.close();`
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const MIME = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".cjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".map": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".wasm": "application/wasm", ".bin": "application/octet-stream", ".onnx": "application/octet-stream",
  ".data": "application/octet-stream", ".safetensors": "application/octet-stream", ".gz": "application/gzip",
  ".txt": "text/plain; charset=utf-8", ".md": "text/markdown; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
  ".ico": "image/x-icon", ".gif": "image/gif",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".flac": "audio/flac", ".webm": "video/webm", ".mp4": "video/mp4",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf",
};
export const mimeFor = file => MIME[path.extname(file).toLowerCase()] || "application/octet-stream";

/** Normalise a base path to "/" or "/x/y/". */
export function normaliseBase(base) {
  let b = String(base || "/").trim();
  if (!b.startsWith("/")) b = "/" + b;
  if (!b.endsWith("/")) b += "/";
  return b.replace(/\/{2,}/g, "/");
}

/** Parse a Range header for a file of `size` bytes. Returns null (no/invalid syntax: serve whole), "unsatisfiable", or { start, end } (inclusive). */
export function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  let start, end;
  if (m[1] === "") { const n = Number(m[2]); if (n === 0) return "unsatisfiable"; start = Math.max(0, size - n); end = size - 1; }
  else { start = Number(m[1]); end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1); }
  if (start >= size || start > end) return "unsatisfiable";
  return { start, end };
}

/** Map a request path to a file under root, or null when it is outside the base or escapes the root. */
export function resolvePath(root, base, urlPath) {
  let p;
  try { p = decodeURIComponent(urlPath); } catch { return null; }
  if (p.includes("\0")) return null;
  if (p + "/" === base) return { redirect: base };
  if (!p.startsWith(base)) return null;
  const rel = p.slice(base.length);
  const file = path.resolve(root, "./" + rel);
  if (file !== root && !file.startsWith(root + path.sep)) return null;
  return { file };
}

/** "/brain=http://127.0.0.1:8080" → { prefix: "/brain", target: URL }. Throws a plain Error that says what is wrong. */
export function parseProxy(spec) {
  const s = String(spec || ""), i = s.indexOf("=");
  if (i < 1) throw new Error(`--proxy wants /prefix=http://host:port, got "${s}"`);
  const prefix = s.slice(0, i).replace(/\/+$/, "");
  if (!/^\/[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*$/.test(prefix) || /(^|\/)\.{1,2}(\/|$)/.test(prefix)) throw new Error(`--proxy: the prefix must be a plain path such as /brain, got "${s.slice(0, i)}"`);
  let target; try { target = new URL(s.slice(i + 1)); } catch { throw new Error(`--proxy: "${s.slice(i + 1)}" is not an address`); }
  if (target.protocol !== "http:" && target.protocol !== "https:") throw new Error("--proxy: the target must be http:// or https://");
  return { prefix, target };
}
/** The proxy a request path belongs to (the prefix itself or anything under it), with the path to ask the target for; or null. */
export function matchProxy(proxies, pathname, search = "") {
  for (const p of proxies || []) {
    if (pathname !== p.prefix && !pathname.startsWith(p.prefix + "/")) continue;
    return { proxy: p, path: p.target.pathname.replace(/\/+$/, "") + (pathname.slice(p.prefix.length) || "/") + search };
  }
  return null;
}
const HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "host", "origin", "referer"]);
function forward(req, res, { proxy, path: targetPath }) {
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k)) headers[k] = v;
  const t = proxy.target, lib = t.protocol === "https:" ? https : http;
  const up = lib.request({ protocol: t.protocol, hostname: t.hostname, port: t.port || (t.protocol === "https:" ? 443 : 80), method: req.method, path: targetPath, headers: { ...headers, host: t.host } }, r => {
    const out = {};
    for (const [k, v] of Object.entries(r.headers)) if (!HOP.has(k) && v !== undefined) out[k] = v;
    res.writeHead(r.statusCode || 502, out);
    res.flushHeaders?.();
    r.on("data", chunk => res.write(chunk)); r.on("end", () => res.end()); r.on("error", () => res.destroy());
  });
  up.on("error", () => { if (res.headersSent) res.destroy(); else { res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" }); res.end(`the server behind ${proxy.prefix} did not answer`); } });
  res.on("close", () => { if (!res.writableEnded) up.destroy(); });   // the page gave up (an aborted fetch): so does the request behind it
  req.pipe(up);
}

/**
 * @param {{ root?: string, base?: string, port?: number, host?: string, isolate?: boolean, quiet?: boolean, headers?: object, proxies?: Array<string|{ prefix: string, target: URL }> }} [o]
 */
export function startServer({ root = REPO_ROOT, base = "/", port = 8787, host = "127.0.0.1", isolate = false, quiet = true, headers = {}, proxies = [] } = {}) {
  root = path.resolve(root); base = normaliseBase(base);
  proxies = proxies.map(p => (typeof p === "string" ? parseProxy(p) : p));
  const server = http.createServer((req, res) => {
    const send = (code, body, h = {}) => { res.writeHead(code, { "Content-Type": "text/plain; charset=utf-8", ...h }); res.end(req.method === "HEAD" ? undefined : body); };
    if (!quiet) res.on("finish", () => console.log(`${res.statusCode} ${req.method} ${req.url}`));
    if (proxies.length) {
      let m = null; try { const pu = new URL(req.url, "http://x"); m = matchProxy(proxies, pu.pathname, pu.search); } catch { /* not a URL: the static path answers */ }
      if (m) { if (!["GET", "HEAD", "POST"].includes(req.method)) return send(405, "method not allowed", { Allow: "GET, HEAD, POST" }); return forward(req, res, m); }
    }
    if (req.method !== "GET" && req.method !== "HEAD") return send(405, "method not allowed", { Allow: "GET, HEAD" });
    const u = new URL(req.url, "http://x");
    const r = resolvePath(root, base, u.pathname);
    if (!r) return send(404, "not found");
    if (r.redirect) return send(302, "", { Location: r.redirect + u.search });
    let file = r.file, st;
    try { st = fs.statSync(file); if (st.isDirectory()) { if (!u.pathname.endsWith("/")) return send(302, "", { Location: u.pathname + "/" + u.search }); file = path.join(file, "index.html"); st = fs.statSync(file); } }
    catch { return send(404, "not found"); }
    const common = {
      "Content-Type": mimeFor(file), "Accept-Ranges": "bytes", "Cache-Control": "no-cache",
      "Last-Modified": st.mtime.toUTCString(), "Access-Control-Allow-Origin": "*", "X-Content-Type-Options": "nosniff",
      ...(isolate ? { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "credentialless", "Cross-Origin-Resource-Policy": "cross-origin" } : {}),
      ...headers,
    };
    const range = parseRange(req.headers.range, st.size);
    if (range === "unsatisfiable") { res.writeHead(416, { ...common, "Content-Range": `bytes */${st.size}` }); return res.end(); }
    const start = range ? range.start : 0, end = range ? range.end : st.size - 1, len = st.size === 0 ? 0 : end - start + 1;
    res.writeHead(range ? 206 : 200, { ...common, "Content-Length": len, ...(range ? { "Content-Range": `bytes ${start}-${end}/${st.size}` } : {}) });
    if (req.method === "HEAD" || len === 0) return res.end();
    const s = fs.createReadStream(file, { start, end });
    s.on("error", () => res.destroy()); s.pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      const p = server.address().port;
      resolve({ server, port: p, base, origin: `http://${host}:${p}`, url: `http://${host}:${p}${base}`,
        close: () => new Promise(r => { server.closeAllConnections?.(); server.close(() => r()); }) });
    });
  });
}

// Compared as real paths, so that starting the script through a symbolic link still runs it.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const a = process.argv.slice(2), opt = (n, d) => { const i = a.indexOf("--" + n); return i >= 0 && a[i + 1] ? a[i + 1] : d; };
  let proxies; try { proxies = a.flatMap((x, i) => (x === "--proxy" && a[i + 1] ? [parseProxy(a[i + 1])] : [])); } catch (error) { console.error(error.message); process.exit(2); }
  const s = await startServer({ port: Number(opt("port", process.env.PORT || 8787)), base: opt("base", "/"), host: opt("host", "127.0.0.1"),
    root: opt("root", REPO_ROOT), isolate: a.includes("--isolate"), quiet: a.includes("--quiet"), proxies });
  console.log(`OpenIris: serving ${path.resolve(opt("root", REPO_ROOT))} at ${s.url}${a.includes("--isolate") ? "  (cross-origin isolated)" : ""}`);
  for (const p of proxies) console.log(`  ${p.prefix}/… is passed on to ${p.target.origin}${p.target.pathname.replace(/\/+$/, "")}: whoever can reach this server can reach that one`);
}
