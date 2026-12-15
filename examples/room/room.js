// The room: several avatars in a grid who talk with each other over one shared line.
//
//   each seat    its own face (../voice-to-voice/stage.js), its own player (so its own mouth moves), its own context: a system
//                prompt that makes it somebody (cast.js), and its own view of the room (line.js createView) in which the others
//                are "Name: …" lines
//   the line     line.js: every seat waits until the line is free and then a random moment; the first takes it, the others hold
//   the wires    one text model for all (POST {brain}/v1/chat/completions, streamed) and one speech server for all (POST
//                {lfm3}/v1/audio/speech, PCM, one sentence at a time); whoever has the line is the only one using them
//
// A turn: take the line → the text model writes one or two sentences in that seat's context → each sentence is spoken through
// the seat's player → when the last sample has been heard, what was SAID goes into every seat's view and the line is released.
// "PASS" releases the line without a word. The others turn their heads to whoever speaks.
//
// There is no dummy data here: with no model servers configured the page is simply a connection form, nothing scripted
// plays, and pressing Start says plainly that nothing answered. The connection form is the same one generic
// OpenAI-compatible mechanism used elsewhere in the kit (../voice-to-voice/adapters/brain.js's brainApi/streamChat), with
// three example addresses offered as placeholders, not three code paths (see PRESETS below).
//
// Address options (all optional): seats (2 to 9), quality (tiny|small|full), topic, turns, lfm3 (speech server), brain (text
// model), model, autostart (1: needs a browser that allows audio without a gesture). `window.room` holds the live objects
// for the tests and the console.
import { createStage, QUALITIES } from "../voice-to-voice/stage.js";
import { personaOf } from "../voice-to-voice/personas.js";
import { StreamPlayer, LOOKAHEAD } from "../voice-to-voice/player.js";
import { VISEME_DRIVER } from "../voice-to-voice/visemes.js";
import { createPcmReader } from "../voice-to-voice/pcm.js";
import { tidySpoken, canonTags, createSentences, brainApi, streamChat } from "../voice-to-voice/adapters/brain.js";
import { mixedContentProblem } from "../voice-to-voice/adapters/realtime.js";
import { parseTags } from "../../viewer/openavatar-behaviour.js";
import { createLine, namesIn, isPass, createView } from "./line.js";
import { CAST, MIN_SEATS, MAX_SEATS, seatPrompt, opening } from "./cast.js";

const $ = id => document.getElementById(id), q = new URLSearchParams(location.search);
const isAbort = e => !!e && (e.name === "AbortError" || e.name === "TimeoutError" || e.code === 20);
const aborted = () => Object.assign(new Error("aborted"), { name: "AbortError" });
const trimUrl = url => String(url || "").trim().replace(/\/+$/, "");

export const ROOM = Object.freeze({ seats: 4, maxSentences: 2, maxTokens: 120, temperature: 0.9, outputRate: 24000, yawDeg: 14, pitchDeg: 3, easeS: 0.45, bubbleS: 5, errorsToStop: 3, probeMs: 2500 });

const room = (window.room = { ready: false, error: null, running: false, servers: null, seats: [], line: null, transcript: [], log: [], turns: [], audioContext: null });
const status = (text, kind = "") => { $("status").textContent = text; $("status").dataset.kind = kind; };
const logLine = text => { const line = `${(performance.now() / 1000).toFixed(2).padStart(8)}  ${text}`; room.log.push(line); const el = $("log"); el.textContent += line + "\n"; el.scrollTop = el.scrollHeight; };

// ---------------------------------------------------------------- the connection form
// Three example addresses for the text model, offered as placeholders over the one connection mechanism (a Base URL, an
// optional bearer token, a model name): this page's own server (started with --proxy pointed at a gateway of your
// own), the Hugging Face router, and a server of the person's own. None of these is a separate code path: every
// preset ends up in the same Base URL / key / model fields that liveWires() reads.
const PRESETS = {
  ucsb: { brain: `${location.origin}/brain`, brainHint: "This page's own server, started with --proxy pointed at the gateway: https://<stage>.execute-api.us-west-2.amazonaws.com/v1", model: "claude-v5.5-sonnet", modelHint: "The gateway's own default is used when this is left as a local model's name.", keyHint: "Not needed through the proxy; the gateway's own key otherwise." },
  hf: { brain: "https://router.huggingface.co/v1", brainHint: "Hugging Face's OpenAI-compatible router.", model: "<provider>/<model>", modelHint: "For example meta-llama/Llama-3.1-8B-Instruct.", keyHint: "A Hugging Face access token, sent as Authorization: Bearer." },
  own: { brain: "https://your-box.example/v1", brainHint: "Any OpenAI-compatible https:// server you run yourself, for example over Tailscale.", model: "", modelHint: "Whatever name your server answers to, if any.", keyHint: "Whatever token your server expects, if any." },
};
function applyPreset(name) {
  const p = PRESETS[name]; if (!p) return;
  $("brain").placeholder = p.brain; $("brain-hint").textContent = p.brainHint;
  $("model").placeholder = p.model; $("model-hint").textContent = p.modelHint;
  $("key-hint").textContent = p.keyHint;
  // the gateway's model is fixed, not a choice the person makes: fill it in rather than just hint at it, unless
  // something (the address bar, typing) already put a value there
  if (name === "ucsb" && !$("model").value) $("model").value = p.model;
}
$("preset").addEventListener("change", () => applyPreset($("preset").value));

// ---------------------------------------------------------------- the page's fields
// The proxied servers are at the root of this page's own server, wherever under it the page itself lives.
$("lfm3").value = q.get("lfm3") || `${location.origin}/lfm3`;
$("brain").value = q.get("brain") || `${location.origin}/brain`;
if (q.get("model")) $("model").value = q.get("model");
if (q.get("topic")) $("topic").value = q.get("topic");
if (q.get("turns")) $("turns").value = String(Math.max(1, Math.round(+q.get("turns")) || 30));
for (let n = MIN_SEATS; n <= MAX_SEATS; n++) $("seats").add(new Option(String(n), String(n)));
$("seats").value = String(Math.min(MAX_SEATS, Math.max(MIN_SEATS, Math.round(+q.get("seats")) || ROOM.seats)));
const LIVE_FIELDS = ["topic", "lfm3", "brain", "model", "key", "speechKey", "preset"];

// ---------------------------------------------------------------- the seats
const colsFor = n => (n <= 4 ? 2 : 3);
/** Several models at once: the small one (about 28 MB each) for up to four seats on a desktop, the tiny one (about 4 MB) otherwise. */
const qualityFor = n => (QUALITIES.includes(q.get("quality")) ? q.get("quality") : n <= 4 && matchMedia("(pointer: fine)").matches ? "small" : "tiny");
let building = 0;
async function buildSeats(n) {
  const mine = ++building;
  for (const seat of room.seats) { try { seat.player?.destroy(); seat.stage?.destroy(); } catch { /* gone */ } }
  room.seats = []; room.ready = false;
  const grid = $("grid"), cols = colsFor(n), quality = qualityFor(n);
  grid.textContent = ""; grid.dataset.cols = String(cols);
  for (let i = 0; i < n; i++) {
    const who = CAST[i], cell = document.createElement("div"), stageEl = document.createElement("div"), tag = document.createElement("div"), state = document.createElement("i"), bubble = document.createElement("p"), wait = document.createElement("div"), poster = document.createElement("img");
    cell.className = "cell"; cell.dataset.seat = who.name; cell.dataset.seatState = "holding";
    stageEl.className = "stage"; tag.className = "tag"; tag.textContent = who.name; state.textContent = "waiting"; tag.append(state);
    poster.className = "poster"; poster.alt = ""; poster.src = new URL(`../../avatars/${who.avatar}/poster.webp`, import.meta.url).href;
    bubble.className = "say-bubble"; wait.className = "wait";
    stageEl.append(poster); cell.append(stageEl, tag, bubble, wait); grid.append(cell);
    room.seats.push({ id: who.name, ...who, index: i, row: Math.floor(i / cols), col: i % cols, cell, stageEl, stateEl: state, bubble, waitEl: wait, stage: null, player: null, view: createView(), system: "", spoke: 0, passed: 0, fade: null });
  }
  const seats = room.seats;
  for (const seat of seats) {                                      // one after the other: each model is a download and a GPU upload
    status(`Loading ${seat.name}…`);
    // A face that sits in two seats gets another seed, so that the two do not blink and glance as one.
    const persona = personaOf(seat.avatar), stage = await createStage(seat.stageEl, { persona: { ...persona, seed: persona.seed + 10 * Math.floor(seat.index / 5) }, quality, onProgress: f => { seat.stateEl.textContent = `${Math.round(f * 100)} %`; } });
    if (mine !== building) { stage.destroy(); return false; }      // the number of seats was changed meanwhile
    seat.stage = stage; seat.stageEl.querySelector(".poster")?.remove(); seat.stateEl.textContent = "";
  }
  const names = seats.map(s => s.name);
  for (const seat of seats) seat.system = seatPrompt(seat, names.filter(x => x !== seat.name));
  room.ready = true;
  return true;
}
const setSeat = (seat, state, label = state) => { seat.cell.dataset.seatState = state; seat.stateEl.textContent = label; };
const showBubble = (seat, text) => {
  seat.bubble.textContent = text; clearTimeout(seat.fade);
  if (text) seat.bubble.dataset.show = ""; else delete seat.bubble.dataset.show;
};
const fadeBubble = seat => { clearTimeout(seat.fade); seat.fade = setTimeout(() => { delete seat.bubble.dataset.show; }, ROOM.bubbleS * 1000); };

/** Everybody but the speaker turns to the speaker's cell; with nobody speaking, everybody faces front. */
function turnHeads(speaker) {
  const rad = Math.PI / 180;
  for (const seat of room.seats) {
    let yaw = 0, pitch = 0;
    if (speaker && seat !== speaker) {
      const dx = speaker.col - seat.col, dy = speaker.row - seat.row;
      yaw = -Math.sign(dx) * Math.min(1, Math.abs(dx) * 0.75) * ROOM.yawDeg * rad;   // + yaw turns the face to the picture's left
      pitch = -Math.sign(dy) * ROOM.pitchDeg * rad;                                   // + pitch lifts the chin: up to a speaker in a row above
    }
    try { seat.stage.viewer.setPose({ yaw, pitch }, { easeS: ROOM.easeS }); seat.stage.behaviour.pauseDirector?.(1.5); } catch { /* between viewers */ }
  }
}

// ---------------------------------------------------------------- the transcript
function addTranscript(speaker, text, kind = "") {
  const entry = { at: performance.now(), speaker, text, kind }, li = document.createElement("li"), list = $("transcript");
  if (kind) li.className = kind;
  if (kind !== "note") { const b = document.createElement("b"); b.textContent = speaker; li.append(b); }
  const span = document.createElement("span"); span.textContent = text; li.append(span);
  list.append(li); list.scrollTop = list.scrollHeight;
  room.transcript.push(entry);
  return { entry, set(t) { entry.text = t; span.textContent = t; list.scrollTop = list.scrollHeight; } };
}

// ---------------------------------------------------------------- the wires
let current = null, errors = 0, maxTurns = 30, waitTimer = null;
const pending = [];                                                // what the person typed, waiting for the line

/** The addresses in the fields. Throws, in words, when one cannot be used. */
function addresses() {
  const speech = trimUrl($("lfm3").value), brain = $("brain").value.trim();
  let api; try { new URL(speech); api = brainApi(brain); } catch (error) { throw new Error(/must start/.test(error?.message) ? error.message : "The server addresses must be full http:// or https:// addresses."); }
  for (const url of [speech, api]) { const problem = mixedContentProblem(url); if (problem) throw new Error(problem); }
  return { speech, api };
}

/**
 * Does anything answer at the two addresses? { speech, brain } as booleans, and `detail` naming which failed and why, in
 * case it looks like the far end simply did not send CORS headers for this page's origin (nothing is thrown).
 */
async function probe() {
  let a; try { a = addresses(); } catch (error) { return { speech: false, brain: false, detail: { speech: error.message, brain: error.message } }; }
  const brainKey = $("key").value, speechKey = $("speechKey").value, detail = {};
  const answers = async (url, what, headers = {}) => {
    try { const r = await fetch(url, { headers, signal: AbortSignal.timeout(ROOM.probeMs) }); if (!r.ok) { detail[what] = `answered with status ${r.status}`; return false; } await r.json(); return true; }
    catch (error) {
      if (isAbort(error)) { detail[what] = "did not answer in time"; return false; }
      // fetch gives the same opaque "Failed to fetch" for a server that is down and for one that is up but did not send
      // Access-Control-Allow-Origin for this page's origin: a browser hides the real response from the page either way.
      const cross = (() => { try { return new URL(url).origin !== location.origin; } catch { return false; } })();
      detail[what] = cross ? `did not answer. If it is running, check that it sends CORS headers (Access-Control-Allow-Origin) allowing this page's origin (${location.origin}); a browser hides the response otherwise even when the server answered` : "did not answer. Is it running?";
      return false;
    }
  };
  const [speech, brain] = await Promise.all([answers(a.speech + "/props", "speech"), answers(a.api + "/models", "brain", brainKey ? { Authorization: `Bearer ${brainKey}` } : {})]);
  return { speech, brain, detail };
}

/** Where a turn's words and voice come from: the two model servers. */
function liveWires() {
  const { speech, api } = addresses(), brainKey = $("key").value, speechKey = $("speechKey").value, model = $("model").value.trim();
  return {
    speech, api, model,
    /** The seat's next line, in sentences as they are written. */
    async *write(seat, signal) {
      const sentences = createSentences();
      const messages = [{ role: "system", content: seat.system }, ...seat.view.messages()];
      for await (const delta of streamChat((...a) => fetch(...a), api, { messages, signal, maxTokens: ROOM.maxTokens, temperature: ROOM.temperature, model, key: brainKey, thinking: false })) yield* sentences.push(delta);
      yield* sentences.flush();
    },
    /** One sentence from the speech server as PCM chunks. */
    async speak(sentence, seat, signal, onChunk) {
      const headers = { "Content-Type": "application/json", ...(speechKey ? { Authorization: `Bearer ${speechKey}` } : {}) };
      const r = await fetch(speech + "/v1/audio/speech", { method: "POST", headers, body: JSON.stringify({ input: sentence.text, voice: seat.voice, response_format: "pcm", stream: true }), signal });
      if (!r.ok) throw new Error(`The speech server refused the voice request (${r.status}).`);
      const rate = Number(/rate=(\d+)/.exec(r.headers.get("content-type") || "")?.[1]) || ROOM.outputRate, reader = createPcmReader(), body = r.body.getReader();
      for (;;) {
        const { done, value } = await body.read();
        if (done) break;
        if (signal.aborted) { try { await body.cancel(); } catch { /* gone */ } throw aborted(); }
        const pcm = reader.push(value);
        if (pcm.length) onChunk(pcm, rate);
      }
    },
  };
}
let wires = null;

/**
 * A recorded sentence has character timings: the seat's mouth follows them instead of the sound. The viewer is given the
 * time at which the sentence starts in the player's mix, and how long after the mix the sound is heard.
 */
function timedMouth(seat, sentence) {
  const player = seat.player, at = player.reply?.at;
  if (at === null || at === undefined) return;                     // nothing scheduled yet: the loudness driver stays
  try {
    seat.stage.viewer.attachAudio(player.mix, { driver: "timed", lookahead: LOOKAHEAD + player.latency, startTime: at });
    seat.stage.viewer.setDriver("timed", { timings: sentence.timings }); seat.stage.viewer.setTrack({ timings: sentence.timings });
  } catch (error) { console.warn("[room] the timed mouth could not be set up; the mouth follows the sound", error); }
}

/** The seat has the line: think, speak, let go. */
async function takeTurn(seat, turnNo) {
  const ac = new AbortController(), signal = ac.signal, id = `turn-${turnNo}-${seat.name}`, t0 = performance.now(), player = seat.player, b = seat.stage.behaviour;
  const turn = (current = { seat, ac, id, said: [], firstAudioMs: null, brainMs: null, fromMs: null, toMs: null });
  const names = room.seats.map(s => s.name), others = names.filter(n => n !== seat.name);
  setSeat(seat, "thinking", "has the line");
  try { b.think(); } catch { /* an older module */ }
  const labels = new RegExp(`^\\s*(?:\\*\\*)?(${[...names, "You", "Host"].join("|")})(?:\\*\\*)?\\s*[:：]\\s*`, "i");
  const queue = []; let wake = null, ended = false, stopped = false, taken = 0, begun = false, heardSentences = 0, entry = null, poll = null;
  const ear = new Promise(resolve => { turn.ended = resolve; });
  // a sentence of the text model's → clean text and its expression tags; a line written for somebody else ends the turn there
  const take = raw => {
    if (stopped) return;
    let s = raw; const m = labels.exec(s);
    if (m) { if (m[1].toLowerCase() !== seat.name.toLowerCase()) { stopped = true; return; } s = s.slice(m[0].length); }
    const parsed = parseTags(canonTags(s)), text = tidySpoken(parsed.text);
    if (!text || isPass(text)) return;
    queue.push({ text, tags: parsed.tags.map(t => t.name) }); wake?.();
    if (++taken >= ROOM.maxSentences) stopped = true;              // a turn is short: the line is for everybody
  };
  const reveal = () => {                                           // the sentences whose audio has begun to be heard: bubble, transcript, face
    const played = player.reply && player.reply.id === id ? player.playedS : 0;
    while (heardSentences < turn.said.length && turn.said[heardSentences].startS <= played + 0.05) {
      const s = turn.said[heardSentences++], soFar = turn.said.slice(0, heardSentences).map(x => x.text).join(" ");
      showBubble(seat, soFar);
      if (!entry) entry = addTranscript(seat.name, soFar); else entry.set(soFar);
      for (const tag of s.tags.slice(0, 2)) { try { b.cue(tag); } catch { /* an unknown tag */ } }
    }
  };
  const voiceLoop = (async () => {
    for (;;) {
      if (!queue.length) { if (ended) return; await new Promise(resolve => { wake = resolve; }); wake = null; continue; }
      const s = queue.shift(); let first = true;
      await wires.speak(s, seat, signal, (pcm, rate) => {
        if (!begun) { begun = true; player.begin(id, rate); poll = setInterval(reveal, 50); }
        if (first) { turn.said.push({ text: s.text, tags: s.tags, startS: player.reply.receivedS }); if (turn.firstAudioMs === null) turn.firstAudioMs = Math.round(performance.now() - t0); }
        player.push(id, pcm, { boundary: first });
        if (first && s.timings) timedMouth(seat, s);
        first = false;
      });
    }
  })();
  voiceLoop.catch(() => {});
  let failed = null;
  // The text model's request has a signal of its own: a turn that has its two sentences stops the model there.
  const writing = new AbortController(), stopWriting = () => writing.abort();
  signal.addEventListener("abort", stopWriting, { once: true });
  try {
    try {
      for await (const sentence of wires.write(seat, writing.signal)) {
        if (turn.brainMs === null) turn.brainMs = Math.round(performance.now() - t0);
        take(sentence);
        if (stopped) break;
      }
    } finally { ended = true; wake?.(); stopWriting(); signal.removeEventListener("abort", stopWriting); }
    await voiceLoop;
    if (begun) { player.end(id); await ear; }
  } catch (error) { failed = error; }
  clearInterval(poll);
  if (current !== turn) return;                                    // stopped while it spoke: stop() has tidied up
  current = null;
  if (failed && !isAbort(failed)) {
    errors++; console.warn("[room] a turn failed", failed);
    logLine(`${seat.name}: the turn failed: ${failed.message || failed}`); status(String(failed.message || failed), "error");
    try { player.cancel(); } catch { /* nothing playing */ }
  } else if (!failed) errors = 0;
  reveal();
  const heard = turn.said.slice(0, heardSentences), text = heard.map(s => s.text).join(" ");
  try { b.endReply(); } catch { /* an older module */ }
  setSeat(seat, "holding", ""); fadeBubble(seat);
  if (!text) {
    seat.passed++;
    logLine(`${seat.name} passed${failed ? " (after an error)" : ""} (${Math.round(performance.now() - t0)} ms)`);
    room.turns.push({ seat: seat.name, passed: true, ms: Math.round(performance.now() - t0) });
    if (errors >= ROOM.errorsToStop) { stop("Stopped: the servers failed three times running.", "error"); return; }
    room.line.release(seat.id, { passed: true });
    return;
  }
  // what was said enters every context: the speaker's as its own words, the others' as a line of the room
  for (const s of room.seats) s.view.add(seat.name, text, s === seat);
  seat.spoke++;
  const addressed = namesIn(text, others);
  room.turns.push({ seat: seat.name, text, brainMs: turn.brainMs, firstAudioMs: turn.firstAudioMs, ms: Math.round(performance.now() - t0), waitedMs: turn.waitedMs ?? null, addressed, fromMs: turn.fromMs, toMs: turn.toMs });
  logLine(`${seat.name} spoke for ${(player.reply?.scheduledS || 0).toFixed(1)} s: first sentence written ${turn.brainMs} ms, first audio ${turn.firstAudioMs} ms after taking the line${addressed.length ? `; called on ${addressed.join(", ")}` : ""}`);
  if (room.line.turns >= maxTurns) { stop(`Stopped after ${maxTurns} turns.`, "ok"); return; }
  room.line.release(seat.id, { addressed });
}

/** The person's line: into the transcript and into every context, and whoever is named answers first. */
function youSpeak() {
  const text = pending.shift();
  if (text) {
    addTranscript("You", text, "you");
    for (const s of room.seats) s.view.add("You", text, false);
    logLine(`you took the line: “${text}”`);
  }
  room.line.release("you", { addressed: namesIn(text || "", room.seats.map(s => s.name)) });
}

// ---------------------------------------------------------------- the line on the page
function showLine(state, text) { const el = $("line"); el.dataset.line = state; el.textContent = text; document.body.dataset.state = state === "busy" ? "speaking" : state === "idle" ? "listening" : "off"; }
function watchWaits() {
  clearInterval(waitTimer);
  const total = new Map();
  waitTimer = setInterval(() => {
    const waits = room.line?.waits() || {};
    for (const seat of room.seats) {
      const w = waits[seat.id];
      if (w === null || w === undefined || !room.running) { total.delete(seat.id); seat.waitEl.style.width = "0"; continue; }
      if (!total.has(seat.id) || w > total.get(seat.id)) total.set(seat.id, Math.max(w, 1));
      seat.waitEl.style.width = `${Math.round(100 * (1 - w / total.get(seat.id)))}%`;
      if (seat.cell.dataset.seatState === "holding") seat.stateEl.textContent = `${(w / 1000).toFixed(1)} s`;
    }
  }, 60);
}

// ---------------------------------------------------------------- the connection notice
function notice(text) { $("notice").hidden = !text; $("notice-text").textContent = text || ""; }
const unanswered = s => [!s.brain && `the text model at ${$("brain").value.trim()} (${s.detail?.brain || "no answer"})`, !s.speech && `the speech model at ${trimUrl($("lfm3").value)} (${s.detail?.speech || "no answer"})`].filter(Boolean).join(" and ");

// ---------------------------------------------------------------- start and stop
const LOCKED = ["seats", "turns", ...LIVE_FIELDS];
async function start() {
  if (room.running) return stop("Stopped.");
  $("start").disabled = true; room.error = null;
  try {
    const n = +$("seats").value;
    if (room.seats.length !== n || !room.ready) { if (!(await buildSeats(n))) return; }
    const context = room.audioContext || (room.audioContext = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" }));
    if (context.state === "suspended") await context.resume();
    status("Connecting…");
    const s = (room.servers = await probe());
    if (!s.speech || !s.brain) { notice(`No answer from ${unanswered(s)}. Fill in the connection fields below and press Start again.`); throw new Error(`No answer from ${unanswered(s)}.`); }
    notice("");
    wires = liveWires();
    for (const seat of room.seats) {
      if (!seat.player) seat.player = new StreamPlayer({ audioContext: context, viewer: seat.stage.viewer, driver: "loudness", emit: (type, payload) => seatPlayerEvent(seat, type, payload) });
      await seat.player.setDriver(VISEME_DRIVER);                  // the mouth takes its shapes from the sound
      seat.view = createView(); seat.spoke = 0; seat.passed = 0; showBubble(seat, ""); setSeat(seat, "holding", "");
    }
    $("transcript").textContent = ""; room.transcript.length = 0; room.turns.length = 0; errors = 0; pending.length = 0;
    maxTurns = Math.max(1, Math.round(+$("turns").value) || 30);
    const topic = $("topic").value.trim() || "Whatever comes to mind.";
    addTranscript("", `Topic: ${topic}`, "note");
    for (const seat of room.seats) seat.view.add("Host", opening(topic), false);

    const line = (room.line = createLine());
    for (const seat of room.seats) line.join(seat.id);
    let idleAt = performance.now();
    line.on("idle", () => { idleAt = performance.now(); showLine("idle", "line: free"); turnHeads(null); });
    line.on("collision", e => { showLine("collision", `line: ${e.ids.join(" and ")} spoke at once, both back off`); logLine(`collision: ${e.ids.join(" and ")} back off`); });
    line.on("seize", e => {
      if (e.id === "you") { showLine("busy", "line: You"); youSpeak(); return; }
      const seat = room.seats.find(s => s.id === e.id); if (!seat) return;
      for (const s of room.seats) if (s !== seat) setSeat(s, "holding", "holding");
      showLine("busy", `line: ${seat.name}`); turnHeads(seat);
      const waited = Math.round(performance.now() - idleAt);
      takeTurn(seat, e.turn).catch(error => { console.warn(error); stop(String(error?.message || error), "error"); });
      if (current) current.waitedMs = waited;
    });
    line.on("quiet", () => {
      addTranscript("", "Everybody passed: the room has gone quiet. Say something to wake it.", "note");
      showLine("idle", "line: free, the room is quiet"); logLine("everybody passed: quiet");
    });
    room.running = true; $("start").textContent = "Stop"; $("say").disabled = false; $("say-send").disabled = false;
    for (const id of LOCKED) $(id).disabled = true;
    status(`On the line: ${room.seats.map(s => s.name).join(", ")}. Text model: ${wires.model || "the server's own"}.`, "ok");
    logLine(`started: ${room.seats.length} seats, speech ${wires.speech}, text ${wires.api}, at most ${maxTurns} turns`);
    watchWaits();
    line.start();
  } catch (error) {
    console.warn(error); room.error = String(error?.message || error); status(room.error, "error");
  } finally { $("start").disabled = false; }
}

function seatPlayerEvent(seat, type, payload) {
  const turn = current && current.seat === seat ? current : null;
  if (type === "first-audio" && turn && payload.id === turn.id) {
    turn.fromMs = performance.now();
    setSeat(seat, "speaking", "speaking");
    for (const s of room.seats) if (s !== seat) { clearTimeout(s.fade); delete s.bubble.dataset.show; }   // the one before has been heard
    try { seat.stage.behaviour.speak({ clock: () => seat.player.heard() - payload.at, duration: 30 }); } catch (error) { console.warn(error); }
  } else if (type === "ended" && turn && payload.id === turn.id) { turn.toMs = performance.now(); turn.ended?.(payload); }
}

function stop(message = "Stopped.", kind = "") {
  room.running = false; clearInterval(waitTimer);
  const turn = current; current = null;
  if (turn) { try { turn.ac.abort(); } catch { /* gone */ } try { turn.seat.player.cancel(); } catch { /* nothing playing */ } try { turn.seat.stage.behaviour.endReply(); } catch { /* gone */ } turn.ended?.({ interrupted: true }); }
  try { room.line?.stop(); } catch { /* none */ }
  turnHeads(null); showLine("off", "line: off");
  for (const seat of room.seats) { setSeat(seat, "holding", ""); seat.waitEl.style.width = "0"; fadeBubble(seat); }
  $("start").textContent = "Start"; $("say").disabled = true; $("say-send").disabled = true;
  for (const id of LOCKED) $(id).disabled = false;
  status(message, kind); logLine(message);
}

$("start").addEventListener("click", start);
$("say-form").addEventListener("submit", e => {
  e.preventDefault();
  const text = $("say").value.trim(); if (!text || !room.running) return;
  $("say").value = ""; pending.push(text); room.line.request("you");
  if (room.line.owner !== "you" && room.line.state === "busy") status("You have the line at the next turn.", "ok");
});
$("seats").addEventListener("change", () => { if (!room.running) init(false); });
addEventListener("keydown", e => { if (e.key === "Escape" && room.running) stop("Stopped."); });
addEventListener("pagehide", () => { if (room.running) stop("Stopped."); });
room.start = start; room.stop = stop;

let autostarted = false;
async function init(first = true) {
  $("start").disabled = true; room.error = null;
  try {
    if (!(await buildSeats(+$("seats").value))) return;
    status("Ready. Fill in the connection fields and press Start.");
  } catch (error) {
    console.warn(error); room.error = String(error?.message || error);
    status(error?.code === "webgl2" ? "This browser has no WebGL 2, which the avatars need." : `The avatars could not be shown: ${room.error}`, "error");
    return;
  }
  $("start").disabled = false;
  if (first && !autostarted && q.get("autostart") === "1" && !room.running) { autostarted = true; start(); }
}
init();
