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
// With no model servers the page plays a recorded demo (demo.js): the same line and the same turns, with each avatar's
// recorded line, a sentence a turn, instead of a model's words.
//
// Address options (all optional): seats (2 to 9), quality (tiny|small|full), topic, turns, lfm3 (speech server), brain (text
// model), model, demo (1: the recorded demo, no servers asked), autostart (1: needs a browser that allows audio without a
// gesture). `window.room` holds the live objects for the tests and the console.
import { createStage, QUALITIES } from "../voice-to-voice/stage.js";
import { personaOf } from "../voice-to-voice/personas.js";
import { StreamPlayer, LOOKAHEAD } from "../voice-to-voice/player.js";
import { VISEME_DRIVER } from "../voice-to-voice/visemes.js";
import { createPcmReader } from "../voice-to-voice/pcm.js";
import { tidySpoken, canonTags, createSentences, brainApi, streamChat } from "../voice-to-voice/adapters/brain.js";
import { parseTags } from "../../viewer/openavatar-behaviour.js";
import { createLine, namesIn, isPass, createView } from "./line.js";
import { CAST, MIN_SEATS, MAX_SEATS, seatPrompt, opening } from "./cast.js";
import { loadClip, DEMO, DEMO_SEATS } from "./demo.js";

const $ = id => document.getElementById(id), q = new URLSearchParams(location.search);
const isAbort = e => !!e && (e.name === "AbortError" || e.name === "TimeoutError" || e.code === 20);
const aborted = () => Object.assign(new Error("aborted"), { name: "AbortError" });
/** A pause that ends early, with an AbortError, when the signal fires. */
const pause = (ms, signal) => new Promise((resolve, reject) => {
  if (signal.aborted) return reject(aborted());
  const id = setTimeout(resolve, ms);
  signal.addEventListener("abort", () => { clearTimeout(id); reject(aborted()); }, { once: true });
});
const trimUrl = url => String(url || "").trim().replace(/\/+$/, "");

export const ROOM = Object.freeze({ seats: 4, maxSentences: 2, maxTokens: 120, temperature: 0.9, outputRate: 24000, yawDeg: 14, pitchDeg: 3, easeS: 0.45, bubbleS: 5, errorsToStop: 3, probeMs: 2500 });

const room = (window.room = { ready: false, error: null, running: false, mode: "live", servers: null, seats: [], line: null, transcript: [], log: [], turns: [], audioContext: null });
const status = (text, kind = "") => { $("status").textContent = text; $("status").dataset.kind = kind; };
const logLine = text => { const line = `${(performance.now() / 1000).toFixed(2).padStart(8)}  ${text}`; room.log.push(line); const el = $("log"); el.textContent += line + "\n"; el.scrollTop = el.scrollHeight; };

// ---------------------------------------------------------------- the page's fields
// The proxied servers are at the root of this page's own server, wherever under it the page itself lives.
$("lfm3").value = q.get("lfm3") || `${location.origin}/lfm3`;
$("brain").value = q.get("brain") || `${location.origin}/brain`;
if (q.get("model")) $("model").value = q.get("model");
if (q.get("topic")) $("topic").value = q.get("topic");
if (q.get("turns")) $("turns").value = String(Math.max(1, Math.round(+q.get("turns")) || 30));
for (let n = MIN_SEATS; n <= MAX_SEATS; n++) $("seats").add(new Option(String(n), String(n)));
$("seats").value = String(Math.min(MAX_SEATS, Math.max(MIN_SEATS, Math.round(+q.get("seats")) || ROOM.seats)));
const LIVE_FIELDS = ["topic", "lfm3", "brain", "model", "key"];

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
    room.seats.push({ id: who.name, ...who, index: i, row: Math.floor(i / cols), col: i % cols, cell, stageEl, stateEl: state, bubble, waitEl: wait, stage: null, player: null, view: createView(), system: "", script: [], clip: null, spoke: 0, passed: 0, fade: null });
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
  for (const url of [speech, api]) {
    const u = new URL(url);
    if (location.protocol === "https:" && u.protocol === "http:" && !/^(127\.0\.0\.1|localhost|\[::1\])$/.test(u.hostname)) throw new Error("This page is served over https, and browsers refuse a plain http:// request from it to another machine. Use an https:// address, or open the page on the machine that runs the servers.");
  }
  return { speech, api };
}

/** Does anything answer at the two addresses? { speech, brain } as booleans; nothing is thrown. */
async function probe() {
  let a; try { a = addresses(); } catch { return { speech: false, brain: false }; }
  const key = $("key").value;
  const answers = async (url, headers = {}) => { try { const r = await fetch(url, { headers, signal: AbortSignal.timeout(ROOM.probeMs) }); if (!r.ok) return false; await r.json(); return true; } catch { return false; } };
  const [speech, brain] = await Promise.all([answers(a.speech + "/props"), answers(a.api + "/models", key ? { Authorization: `Bearer ${key}` } : {})]);
  return { speech, brain };
}

/** Where a turn's words and voice come from: the two model servers. */
function liveWires() {
  const { speech, api } = addresses(), key = $("key").value, model = $("model").value.trim();
  return {
    kind: "live", speech, api, model,
    /** The seat's next line, in sentences as they are written. */
    async *write(seat, signal) {
      const sentences = createSentences();
      const messages = [{ role: "system", content: seat.system }, ...seat.view.messages()];
      for await (const delta of streamChat((...a) => fetch(...a), api, { messages, signal, maxTokens: ROOM.maxTokens, temperature: ROOM.temperature, model, key, thinking: false })) yield* sentences.push(delta);
      yield* sentences.flush();
    },
    /** One sentence from the speech server as PCM chunks. */
    async speak(sentence, seat, signal, onChunk) {
      const r = await fetch(speech + "/v1/audio/speech", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ input: sentence.text, voice: seat.voice, response_format: "pcm", stream: true }), signal });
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

/** The recorded demo: a seat says the next sentence of its recorded line, and passes when it has said them all. */
const demoWires = () => ({
  kind: "demo",
  async *write(seat, signal) {
    await pause(DEMO.thinkMs, signal);                             // a model would be writing now
    const next = seat.script.shift();
    if (next) yield next;
  },
  async speak(sentence, seat, signal, onChunk) { onChunk(sentence.pcm, sentence.rate); },
});
let wires = null;
const refill = () => { for (const seat of room.seats) seat.script = [...(seat.clip || [])]; };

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
    if (typeof raw !== "string") { queue.push(raw); wake?.(); stopped = true; return; }   // a recorded sentence: one a turn, as it is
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
    // The recorded seats cannot answer. When they have said all their lines, a word from the person starts them again.
    if (room.mode === "demo" && room.seats.every(s => !s.script.length)) refill();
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

// ---------------------------------------------------------------- the two modes
const NO_SERVERS = "That is expected on the public site, which has no model servers. The page plays a recorded demo instead: the same turn-taking on the shared line, with each avatar's recorded line in place of a model's words. To use models, start the two servers as the README says and press “Use the model servers”.";
function notice(text) { $("notice").hidden = !text; $("notice-text").textContent = text || ""; }
function setMode(mode) {
  room.mode = mode;
  const demo = mode === "demo";
  for (const el of document.querySelectorAll('[data-for="live"]')) el.hidden = demo;
  $("mode").hidden = !demo; $("mode").textContent = "recorded demo";
  $("switch").hidden = false; $("switch").textContent = demo ? "Use the model servers" : "Play the recorded demo";
  if (!room.running) $("start").textContent = demo ? "Start the demo" : "Start";
  for (const o of $("seats").options) o.disabled = demo && +o.value > DEMO_SEATS;   // five avatars have a recorded line
}
const readyText = () => (room.mode === "demo" ? "Ready. Press “Start the demo”." : "Ready. Press Start.");
const unanswered = s => [!s.speech && `the speech model at ${trimUrl($("lfm3").value)}`, !s.brain && `the text model at ${$("brain").value.trim()}`].filter(Boolean).join(" and ");

/** Ask the servers, and fall back to the recorded demo when they do not answer. */
async function chooseMode() {
  if (q.get("demo") === "1") { setMode("demo"); return; }
  const s = (room.servers = await probe());
  if (s.speech && s.brain) { setMode("live"); notice(""); return; }
  setMode("demo");
  notice(`No answer from ${unanswered(s)}. ${NO_SERVERS}`);
  logLine(`no answer from ${unanswered(s)}: the recorded demo`);
}

// ---------------------------------------------------------------- start and stop
const LOCKED = ["seats", "turns", "switch", ...LIVE_FIELDS];
async function start() {
  if (room.running) return stop("Stopped.");
  $("start").disabled = true; room.error = null;
  try {
    const n = +$("seats").value, demo = room.mode === "demo";
    if (room.seats.length !== n || !room.ready) { if (!(await buildSeats(n))) return; }
    const context = room.audioContext || (room.audioContext = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" }));
    if (context.state === "suspended") await context.resume();
    if (demo) {
      status("Loading the recorded lines…");
      for (const seat of room.seats) seat.clip = await loadClip(seat.avatar);
      wires = demoWires(); refill();
    } else {
      wires = liveWires();
      status("Connecting…");
      const s = (room.servers = await probe());
      if (!s.speech || !s.brain) { setMode("live"); notice(`No answer from ${unanswered(s)}. Start the two model servers (the README says how), or press “Play the recorded demo”.`); throw new Error(`No answer from ${unanswered(s)}.`); }
      notice("");
    }
    for (const seat of room.seats) {
      if (!seat.player) seat.player = new StreamPlayer({ audioContext: context, viewer: seat.stage.viewer, driver: "loudness", emit: (type, payload) => seatPlayerEvent(seat, type, payload) });
      // With models the mouth takes its shapes from the sound; a recorded sentence brings its own timings (timedMouth).
      await seat.player.setDriver(demo ? "loudness" : VISEME_DRIVER);
      seat.view = createView(); seat.spoke = 0; seat.passed = 0; showBubble(seat, ""); setSeat(seat, "holding", "");
    }
    $("transcript").textContent = ""; room.transcript.length = 0; room.turns.length = 0; errors = 0; pending.length = 0;
    maxTurns = Math.max(1, Math.round(+$("turns").value) || 30);
    if (demo) addTranscript("", "Recorded demo: each seat says its recorded line, a sentence a turn. No model is running.", "note");
    else {
      const topic = $("topic").value.trim() || "Whatever comes to mind.";
      addTranscript("", `Topic: ${topic}`, "note");
      for (const seat of room.seats) seat.view.add("Host", opening(topic), false);
    }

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
      addTranscript("", demo ? "Everybody has said their recorded line: the room has gone quiet. Say something to start it again." : "Everybody passed: the room has gone quiet. Say something to wake it.", "note");
      showLine("idle", "line: free, the room is quiet"); logLine("everybody passed: quiet");
    });
    room.running = true; $("start").textContent = "Stop"; $("say").disabled = false; $("say-send").disabled = false;
    for (const id of LOCKED) $(id).disabled = true;
    status(demo ? `On the line: ${room.seats.map(s => s.name).join(", ")}. Recorded lines, no model.` : `On the line: ${room.seats.map(s => s.name).join(", ")}. Text model: ${wires.model || "the server's own"}.`, "ok");
    logLine(demo ? `started the recorded demo: ${room.seats.length} seats` : `started: ${room.seats.length} seats, speech ${wires.speech}, text ${wires.api}, at most ${maxTurns} turns`);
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
  $("start").textContent = room.mode === "demo" ? "Start the demo" : "Start"; $("say").disabled = true; $("say-send").disabled = true;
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
$("switch").addEventListener("click", async () => {
  if (room.running) return;
  if (room.mode === "live") { setMode("demo"); notice(""); await seatsForMode(); status(readyText()); return; }
  $("switch").disabled = true; status("Asking the model servers…");
  const s = (room.servers = await probe());
  $("switch").disabled = false;
  if (s.speech && s.brain) { setMode("live"); notice(""); status(readyText()); }
  else { notice(`No answer from ${unanswered(s)}. ${NO_SERVERS}`); status("The model servers did not answer.", "error"); }
});
$("seats").addEventListener("change", () => { if (!room.running) init(false); });
addEventListener("keydown", e => { if (e.key === "Escape" && room.running) stop("Stopped."); });
addEventListener("pagehide", () => { if (room.running) stop("Stopped."); });
room.start = start; room.stop = stop;

/** The demo has five seats at most: fewer seats are built when more were chosen. */
async function seatsForMode() {
  if (room.mode === "demo" && +$("seats").value > DEMO_SEATS) { $("seats").value = String(DEMO_SEATS); await init(false); }
}

let autostarted = false;
async function init(first = true) {
  $("start").disabled = true; room.error = null;
  try {
    // The servers are asked while the first models load.
    const mode = first ? chooseMode() : null;
    if (first && q.get("demo") === "1" && +$("seats").value > DEMO_SEATS) $("seats").value = String(DEMO_SEATS);
    const built = buildSeats(+$("seats").value);
    built.catch(() => {});                                         // (reported below, or of no interest once another build has begun)
    await mode;
    if (room.mode === "demo" && +$("seats").value > DEMO_SEATS) { $("seats").value = String(DEMO_SEATS); return init(false); }
    if (!(await built)) return;
    status(readyText());
  } catch (error) {
    console.warn(error); room.error = String(error?.message || error);
    status(error?.code === "webgl2" ? "This browser has no WebGL 2, which the avatars need." : `The avatars could not be shown: ${room.error}`, "error");
    return;
  }
  $("start").disabled = false;
  if (!autostarted && q.get("autostart") === "1" && !room.running) { autostarted = true; start(); }
}
init();
