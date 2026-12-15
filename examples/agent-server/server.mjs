#!/usr/bin/env node
// A small local "voice server": it puts the avatar in front of an agent. Node 22, standard library only.
//
//   node examples/agent-server/server.mjs [--port 8766] [--host 127.0.0.1] [--token SECRET]
//        [--tts browser | tone | openai:<base-url> | elevenlabs] [--voice NAME] [--tts-model NAME]
//        [--filler on|off] [--filler-llm <base-url> --filler-model <id>] [--filler-delay 2000] [--filler-still 15000] [--clips-dir DIR]
//
// One process serves the avatar page (and the kit's files it needs) and this API:
//
//   POST /v1/say        {"text", "interrupt"?, "from"?}   -> 202 {"queued": true, "waiting": n, "pieces": n, "after_filler"?: "..."}
//   POST /v1/interrupt                           -> 204
//   POST /v1/state      {"thinking": bool}       -> 200
//   POST /v1/filler     {"on": bool}             -> 200 (GET: the filler's status)
//   GET  /v1/events     server-sent events for the agent: hello, utterance, interrupted, speaking, spoken, filler, session, error
//   GET  /v1/recent     ?since=<seq>: the same events as plain JSON, for agents that poll
//   GET  /v1/status
//
// The page talks to the server over GET /v1/page/events (server-sent events) and POST /v1/page. No WebSocket: Node has no WebSocket server built in.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { makeTts, splitSentences, stripTags } from "./tts.mjs";
import { createFiller, llmClassifier } from "../fillers/filler.mjs";
import { readClips, loadRenderedClips } from "../fillers/clips.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, "../..");
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".css": "text/css; charset=utf-8", ".txt": "text/plain; charset=utf-8", ".md": "text/markdown; charset=utf-8", ".webp": "image/webp", ".png": "image/png", ".svg": "image/svg+xml", ".wav": "audio/wav", ".mp3": "audio/mpeg", ".webm": "video/webm" };
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/** Start the server. Resolves to { url, port, close }. Options are the command-line flags in camelCase. */
export async function startAgentServer(opt = {}) {
  const host = opt.host || "127.0.0.1", token = opt.token || "";
  if (!LOOPBACK.has(host) && !token) throw new Error("--host other than loopback needs --token: anyone who can reach this port can make the avatar speak");
  const voice = opt.voice, tts = makeTts(opt.tts || "browser", { voice, model: opt.ttsModel });
  const boot = crypto.randomBytes(4).toString("hex");            // changes on every start, so a poller knows its sequence number is stale

  // ---- state
  let epoch = 0, nextId = 1, seq = 0, thinking = false, page = null, lastPoll = 0, chain = Promise.resolve();
  const pending = new Map();                                       // id -> piece: queued, being synthesised or playing
  const listeners = new Set(), recent = [];                        // agents on /v1/events; the last events for /v1/recent

  // ---- the two event streams
  const sse = (res, obj, id) => res.write(`${id ? `id: ${id}\n` : ""}data: ${JSON.stringify(obj)}\n\n`);
  function emit(event) {                                           // to the agent
    const e = { ...event, seq: ++seq };
    recent.push(e); if (recent.length > 200) recent.shift();
    for (const l of listeners) if (!l.types || l.types.has(e.type)) sse(l.res, e, e.seq);
  }
  const toPage = msg => { if (page) sse(page, msg); };
  const openStream = res => { res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no" }); res.flushHeaders(); };
  const keepalive = setInterval(() => { for (const l of listeners) l.res.write(": keepalive\n\n"); if (page) page.write(": keepalive\n\n"); }, 15000);

  // ---- the filler (examples/fillers): its clips come rendered from disk, or the page speaks their text itself
  const allClips = readClips(), rendered = tts.name === "browser" ? {} : loadRenderedClips(voice || "af_heart", { clips: allClips, root: opt.clipsDir });
  const fillerClips = tts.name === "browser" || tts.name === "tone" ? allClips : allClips.filter(c => rendered[c.id]);
  const filler = createFiller({
    on: opt.filler === true || opt.filler === "on", clips: fillerClips,
    playAtMs: Number(opt.fillerDelay) || 2000, stillAtMs: Number(opt.fillerStill) || 15000,
    classify: opt.fillerLlm ? llmClassifier({ baseUrl: opt.fillerLlm, model: opt.fillerModel, apiKey: process.env.FILLER_LLM_API_KEY }) : undefined,
    isSilent: () => pending.size === 0 && !!page,
    // Somebody is working on the line: the agent said so (POST /v1/state), or it is at least listening (a stream, or a poll in the last 10 s).
    isBusy: () => thinking || listeners.size > 0 || Date.now() - lastPoll < 10000,
    play(clip, info) {
      const id = "f" + nextId++, r = rendered[clip.id];
      const send = (wav, timings) => toPage({ type: "filler", id, epoch, clip: clip.id, text: clip.text, audio: wav ? wav.toString("base64") : null, timings: timings || null });
      if (r) send(r.wav, r.timings);
      else if (tts.name === "tone") tts.synth(clip.text).then(x => send(x.wav, x.timings), () => {});
      else send(null, null);                                       // --tts browser: the browser's voice says it
      emit({ type: "filler", clip: clip.id, text: clip.text, for: info.for, after_s: +(info.afterMs / 1000).toFixed(2) });
    },
  });

  // ---- speaking
  function interrupt(by) {
    epoch++;                                                       // everything made before this moment is stale: the page drops it too
    const dropped = pending.size;
    pending.clear();
    toPage({ type: "interrupt", epoch });
    if (dropped) emit({ type: "interrupted", by, dropped });
  }
  async function deliver(piece) {                                  // one sentence: synthesise (unless the browser speaks) and hand it to the page
    if (piece.epoch !== epoch) return;
    const msg = { type: "say", id: piece.id, epoch: piece.epoch, text: piece.text, audio: null, timings: null, ...(piece.from ? { from: piece.from } : {}) };
    if (tts.synth) {
      try {
        const { wav, timings } = await tts.synth(stripTags(piece.text));
        if (piece.epoch !== epoch) return;                         // interrupted while the engine worked
        msg.audio = wav.toString("base64"); msg.timings = timings;      // the WAV rides in the message: a sentence is a few hundred kilobytes
      } catch (e) { pending.delete(piece.id); emit({ type: "error", error: "speech failed: " + e.message, text: piece.text }); return; }
    }
    toPage(msg);
  }
  function say(text, doInterrupt, from) {                          // from: who wrote the line when it is not the agent (examples/reflex)
    if (doInterrupt) interrupt("agent");
    const pieces = splitSentences(text), waiting = pending.size;
    for (const t of pieces) {
      const piece = { id: "s" + nextId++, epoch, text: t, ...(from ? { from } : {}) };
      pending.set(piece.id, piece);
      chain = chain.then(() => deliver(piece));                    // in order, one at a time: the first sentence reaches the page first
    }
    const after = filler.agentSaid(stripTags(text));
    return { queued: true, waiting, pieces: pieces.length, ...(after ? { after_filler: after } : {}) };
  }
  function fromPage(m) {                                           // what the page reports
    if (m.type === "utterance" && typeof m.text === "string" && m.text.trim()) {
      const text = m.text.trim().slice(0, 2000);
      // A front end that hears the person first (examples/reflex) says what it did with the line: "handled" (it answered, `said`
      // is its answer) or "escalated" (left to the agent; `said` is the holding line already spoken, `note` its reading of the line).
      const cut = (v, n) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : undefined), said = cut(m.said, 500), note = cut(m.note, 1500);
      const front = m.reflex === "handled" || m.reflex === "escalated" ? { reflex: m.reflex, ...(said ? { said } : {}), ...(note ? { note } : {}) } : null;
      emit({ type: "utterance", text, ...(m.typed ? { typed: true } : {}), ...front });
      if (!front) filler.utterance(text);                           // the front end has spoken already: no filler clip on top of it
      return { listeners: listeners.size + (Date.now() - lastPoll < 10000 ? 1 : 0) };
    }
    if (m.type === "speech_start") { filler.userSpeaking(); if (pending.size) interrupt("user"); }
    const piece = pending.get(m.id);
    const who = piece?.from ? { from: piece.from } : {};
    if (m.type === "playing" && piece) emit({ type: "speaking", id: piece.id, text: stripTags(piece.text), ...who });
    if (m.type === "played" && piece) { pending.delete(m.id); emit({ type: "spoken", id: piece.id, text: stripTags(piece.text), ...who }); }
    return {};
  }
  const status = () => ({ page: !!page, listeners: listeners.size, speaking: pending.size > 0, waiting: pending.size, thinking, epoch, tts: tts.name, filler: filler.status(), seq, boot });

  // ---- HTTP
  const json = (res, code, obj) => { const b = JSON.stringify(obj); res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(b) }); res.end(b); };
  const readJson = req => new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on("data", c => { n += c.length; if (n > 65536) { reject(new Error("the body is too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { const s = Buffer.concat(chunks).toString("utf8").trim(); if (!s) return resolve({}); try { const v = JSON.parse(s); resolve(v && typeof v === "object" ? v : {}); } catch { reject(new Error("the body is not JSON")); } });
    req.on("error", reject);
  });
  // A web page on another site must not be able to drive the avatar: browsers send Origin (and Sec-Fetch-Site) with such requests.
  // On loopback the Host header must also be a loopback name, which stops DNS rebinding.
  function refused(req) {
    const hostHeader = req.headers.host || "", origin = req.headers.origin;
    if (LOOPBACK.has(host) && !LOOPBACK.has(hostHeader.replace(/:\d+$/, ""))) return "unexpected Host header";
    if (origin) { let o; try { o = new URL(origin).host; } catch { o = null; } if (o !== hostHeader) return "cross-site requests are refused"; }
    else if (req.headers["sec-fetch-site"] === "cross-site") return "cross-site requests are refused";
    return null;
  }
  function authorised(req, u) {
    if (!token) return true;
    const given = (req.headers.authorization || "").replace(/^Bearer\s+/i, "") || u.searchParams.get("token") || "";   // ?token= is for EventSource, which cannot set headers
    const a = Buffer.from(given), b = Buffer.from(token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  function serveFile(req, res, u) {
    let rel; try { rel = decodeURIComponent(u.pathname); } catch { return json(res, 404, { error: "not found" }); }
    if (rel === "/") { res.writeHead(302, { Location: "examples/agent-server/" + u.search }); return res.end(); }
    let file = path.resolve(ROOT, "." + rel);
    // only the kit's own files: nothing outside the folder, no dot files (.git), no node_modules
    if (!file.startsWith(ROOT + path.sep) || rel.split("/").some(s => s.startsWith(".") || s === "node_modules")) return json(res, 404, { error: "not found" });
    let st; try { st = fs.statSync(file); if (st.isDirectory()) { if (!rel.endsWith("/")) { res.writeHead(302, { Location: path.basename(rel) + "/" + u.search }); return res.end(); } file = path.join(file, "index.html"); st = fs.statSync(file); } } catch { return json(res, 404, { error: "not found" }); }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file).toLowerCase()] || "application/octet-stream", "Content-Length": st.size, "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(file).on("error", () => res.destroy()).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, "http://x"), p = u.pathname, GET = req.method === "GET", POST = req.method === "POST";
    const why = refused(req); if (why) return json(res, 403, { error: why });
    if (!p.startsWith("/v1/")) return GET || req.method === "HEAD" ? serveFile(req, res, u) : json(res, 405, { error: "method not allowed" });
    if (!authorised(req, u)) return json(res, 401, { error: "this server wants its token: Authorization: Bearer <token>" });
    try {
      if (p === "/v1/say" && POST) {
        const b = await readJson(req);
        if (typeof b.text !== "string" || !/[\p{L}\p{N}]/u.test(stripTags(b.text))) return json(res, 422, { error: '"text" is required: the words to speak' });
        if (!page) return json(res, 503, { queued: false, error: "no avatar page is open: open the page and press Start" });
        return json(res, 202, say(b.text.slice(0, 5000), b.interrupt === true, typeof b.from === "string" ? b.from.trim().slice(0, 40) : ""));
      }
      if (p === "/v1/interrupt" && POST) { interrupt("agent"); res.writeHead(204); return res.end(); }
      if (p === "/v1/state" && POST) {
        const b = await readJson(req);
        if (typeof b.thinking !== "boolean") return json(res, 422, { error: '"thinking" must be true or false' });
        thinking = b.thinking; toPage({ type: "state", thinking }); filler.turn(thinking);
        return json(res, 200, { thinking });
      }
      if (p === "/v1/filler" && GET) return json(res, 200, filler.status());
      if (p === "/v1/filler" && POST) {
        const b = await readJson(req);
        if (typeof b.on !== "boolean") return json(res, 422, { error: '"on" must be true or false' });
        filler.setOn(b.on); toPage({ type: "settings", filler: filler.on });
        return json(res, 200, filler.status());
      }
      if (p === "/v1/status" && GET) return json(res, 200, status());
      if (p === "/v1/recent" && GET) {                               // for agents that poll
        lastPoll = Date.now();
        const since = u.searchParams.get("boot") === boot ? Number(u.searchParams.get("since")) || 0 : 0;
        return json(res, 200, { boot, seq, events: recent.filter(e => e.seq > since) });
      }
      if (p === "/v1/events" && GET) {
        openStream(res);
        const types = u.searchParams.get("types"), l = { res, types: types ? new Set(types.split(",")) : null };
        sse(res, { type: "hello", page: !!page, thinking, tts: tts.name, filler: filler.on, seq, boot });
        // a reconnecting follower says where it was (Last-Event-ID or ?since=, with ?boot=): it gets what it missed
        const since = Number(req.headers["last-event-id"] || u.searchParams.get("since"));
        if (since >= 0 && u.searchParams.get("boot") === boot) for (const e of recent) if (e.seq > since && (!l.types || l.types.has(e.type))) sse(res, e, e.seq);
        listeners.add(l); req.on("close", () => listeners.delete(l));
        return;
      }
      if (p === "/v1/page/events" && GET) {                          // the avatar page; a newer page replaces an older one
        openStream(res);
        if (page) { sse(page, { type: "bye" }); page.end(); }
        page = res;
        sse(res, { type: "hello", epoch, thinking, tts: tts.name, filler: filler.on });
        emit({ type: "session", change: "started" });
        req.on("close", () => { if (page !== res) return; page = null; interrupt("page closed"); filler.stop(); emit({ type: "session", change: "ended" }); });
        return;
      }
      if (p === "/v1/page" && POST) return json(res, 200, fromPage(await readJson(req)));
      return json(res, 404, { error: "no such route" });
    } catch (e) { return json(res, 400, { error: e.message }); }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(opt.port ?? 8766, host, resolve); });
  const port = server.address().port;
  return {
    port, url: `http://${host.includes(":") ? `[${host}]` : host}:${port}/`, status, tts: tts.name,
    close: () => new Promise(r => { clearInterval(keepalive); filler.stop(); server.closeAllConnections(); server.close(() => r()); }),
  };
}

// ---- command line
// Compared as real paths, so that starting the script through a symbolic link still runs it.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const opt = {}, args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--help" || args[i] === "-h") { console.log(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 18).map(l => l.replace(/^\/\/ ?/, "")).join("\n")); process.exit(0); }
    if (!args[i].startsWith("--") || args[i + 1] === undefined) { console.error(`unexpected argument "${args[i]}" (see --help)`); process.exit(2); }
    opt[args[i].slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = args[++i];
  }
  if (opt.port !== undefined) opt.port = Number(opt.port);
  try {
    const s = await startAgentServer(opt);
    console.log(`avatar page: ${s.url}   (speech: ${s.tts}, filler: ${s.status().filler.on ? "on" : "off"})`);
    if (opt.token) console.log("the page needs the token in its address: add ?token=<your token>   (the token itself is never printed)");
    console.log(`listening, pid ${process.pid}`);
    const stop = () => s.close().then(() => process.exit(0));
    process.on("SIGINT", stop); process.on("SIGTERM", stop);
  } catch (e) { console.error(e.message); process.exit(1); }
}
