// The reflex page. It is the agent-server's avatar page with one thing added: every line of the person's goes to a small
// text model first (reflex.js). That model's line is spoken through the server like any other (POST /v1/say), and the
// person's line is shown to the agent marked "handled" or "escalated" (POST /v1/page). There is no scripted stand-in: a
// real small model and a real agent-server are what make this page do anything.
import { createStage, AVATARS } from "../agent-server/stage.js";
import { createReflex, createFront } from "./reflex.js";

const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
const API = "../../v1/", token = query.get("token");             // relative: works under a sub-path, from whichever address this page was opened at
const withToken = url => (token ? url + (url.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(token) : url);
const send = (route, body) => fetch(withToken(API + route), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const post = body => send("page", body).then(r => r.json()).catch(() => ({}));
const status = (text, busy = false) => { $("status").textContent = text; $("status").classList.toggle("busy", busy); };
const t0 = performance.now();
const log = line => { $("log").textContent += `${((performance.now() - t0) / 1000).toFixed(1).padStart(5)}s  ${line}\n`; $("log").scrollTop = $("log").scrollHeight; };

// Is there an agent-server behind this page? (Asked while the model loads. A static copy of the kit has none.)
const probe = fetch(withToken(API + "status"), { signal: AbortSignal.timeout(4000) }).then(async r => (r.status === 401 ? "token" : r.ok && typeof (await r.json()).tts === "string" ? "ok" : "none")).catch(() => "none");

for (const id of AVATARS) $("avatar").add(new Option(id[0].toUpperCase() + id.slice(1), id));
const avatar = AVATARS.includes(query.get("avatar")) ? query.get("avatar") : "iris", name = avatar[0].toUpperCase() + avatar.slice(1);
$("avatar").value = avatar;
$("avatar").onchange = () => { query.set("avatar", $("avatar").value); location.search = query.toString(); };

// ---- the reflex model's connection screen: a base URL, an optional key, a model name, and three presets over the same
// one mechanism (createReflex / brainApi). They only fill in placeholders of the shape each service wants: nothing here
// is a real address, and nothing is sent until you press Start.
const PRESETS = {
  own: { url: "https://your-own-server/v1", model: "", key: "API key / token (optional; kept in this tab's memory only)" },
  aicommons: { url: "https://<stage>.execute-api.us-west-2.amazonaws.com/v1", model: "claude-v5.5-sonnet", key: "UCSB AI Commons API key" },
  huggingface: { url: "https://router.huggingface.co/v1", model: "<provider>/<model>", key: "Hugging Face access token" },
};
function applyPreset(id) {
  const p = PRESETS[id] || PRESETS.own;
  $("brain-url").placeholder = p.url; $("brain-model").placeholder = p.model; $("brain-key-label").textContent = p.key;
  // the gateway's model is fixed, not a choice the person makes: fill it in rather than just hint at it, unless
  // something (the address bar, typing) already put a value there
  if (id === "aicommons" && !$("brain-model").value) $("brain-model").value = p.model;
}
$("brain-url").value = query.get("brain") || "";
$("brain-model").value = query.get("brainmodel") || "";
$("brain-preset").value = PRESETS[query.get("preset")] ? query.get("preset") : "own";
applyPreset($("brain-preset").value);
$("brain-preset").onchange = () => applyPreset($("brain-preset").value);
$("instructions").value = `You are ${name}, a friendly voice assistant. You are warm and brief.`;

let epoch = 0, live = false, n = 0, playing = null, lastCaption = "", lineAt = null, agentListening = false, sawThinking = false;
const stage = await createStage({
  canvas: $("canvas"), audio: $("voice"), avatar, quality: query.get("quality") || "small", voiceName: query.get("voice") || undefined,
  onProgress: f => status(`Loading ${Math.round(f * 100)}%`),
  onCaption: (text, item) => { lastCaption = text; $("caption").textContent = text; $("caption").style.opacity = item.filler ? 0.6 : 1; $("caption").dataset.from = item.filler ? "filler" : item.from === "reflex" ? "reflex" : "agent"; },
  onStart: item => {
    playing = item; lastCaption = ""; if (live) status("Ready");
    post({ type: "playing", id: item.id }); $("stop").disabled = false; setEars();
    if (item.from === "reflex") { if (lineAt !== null) { log(`        first sound ${Math.round(performance.now() - lineAt)} ms after your line`); lineAt = null; } }
    else if (!item.filler) { const ms = front.agentAnswered(); if (ms !== null) log(`agent:  first sound ${(ms / 1000).toFixed(1)} s after the hand-off`); }
  },
  // The small model's history holds what was heard of her, whichever part wrote it.
  onEnd: item => { playing = null; post({ type: "played", id: item.id }); if (!item.filler) front.heard(item.text); },
  onIdle: () => { $("stop").disabled = true; setEars(); rest(); },
}).catch(e => { status(e.code === "webgl2" ? "This browser has no WebGL 2." : "Could not load the avatar: " + e.message); throw e; });
window.avatar = stage;                                             // for the console and the tests

// ---- the reflex: a real small model, and the front end that speaks and forwards each line
let reflex = null;
function makeReflex() {
  try { reflex = createReflex({ url: $("brain-url").value, model: $("brain-model").value.trim(), key: $("brain-key").value, instructions: $("instructions").value }); }
  catch (error) { reflex = null; log(`reflex: ${error.message}`); return; }
  const mine = reflex, at = performance.now();
  mine.warm().then(() => { if (mine === reflex) log(`reflex: the model at ${mine.api} is ready (warm-up ${Math.round(performance.now() - at)} ms)`); }, error => { if (mine === reflex) log(`reflex: ${error.message} Lines go to the agent unanswered until it does.`); });
}
const front = createFront({
  log: line => log("reflex: " + line),
  think: (text, ctx) => (reflex ? reflex.think(text, ctx) : Promise.reject(new Error("no reflex model is set: fill in its address under \"The reflex model\" and press Start"))),
  // The reflex's line is spoken the way the agent's lines are: the server queues it, makes its audio and sends it back.
  async say(line) {
    const r = await send("say", { text: line, from: "reflex" });
    if (r.status !== 202) throw new Error((await r.json().catch(() => ({}))).error || `the server answered ${r.status}`);
  },
  forward: u => post({ type: "utterance", ...u }),
});
window.front = front;

/** Nothing is being said: show whether the agent still owes an answer. */
function rest() {
  if (front.waiting && agentListening) { stage.behaviour.think(); status("The agent is working…", true); }
  else if (live) { if (!stage.speaking) stage.behaviour.setState("idle"); status("Ready"); }
}
/** Stop her speech. It never stops work the agent is doing. */
function interrupt() { post({ type: "speech_start" }); }        // the server raises its epoch and tells this page (handlers.interrupt)
function stopped() {
  const was = playing; playing = null;
  if (stage.drop() && was && !was.filler) front.heard(lastCaption, true);   // the history ends where she was cut: "… —"
}
async function hear(text, typed) {
  $("heard").textContent = text;
  if (stage.speaking) interrupt();                                 // a line over her voice is an interruption too
  lineAt = performance.now(); log(`you:    “${text}”`);
  const done = await front.hear(text, typed ? { typed: true } : {});
  if (!done) return;                                               // overtaken by a newer line
  if (done.reflex === "handled") { log(`reflex: answered here (model ${done.ms} ms)`); return; }
  log(done.reflex === "escalated" ? `reflex: passed to the agent (model ${done.ms} ms)${done.line ? ", holding line first" : ""}` : "passed to the agent as it is");
  agentListening = done.answer?.listeners > 0;
  if (!agentListening) { front.agentAnswered(); log("        no agent is listening: run listen.mjs, or connect your agent"); if (!stage.speaking) status("No agent is listening"); return; }
  sawThinking = false;
  if (!stage.speaking) rest();
}

// ---- from the server
const wav = base64 => (base64 ? Uint8Array.from(atob(base64), c => c.charCodeAt(0)).buffer : null);
const handlers = {
  hello(m) { epoch = m.epoch; live = true; status("Ready"); },
  say(m) { if (m.epoch === epoch) stage.enqueue({ id: m.id, text: m.text, wav: wav(m.audio), timings: m.timings, from: m.from }); },   // from: "reflex" on this page's own lines
  filler(m) { if (m.epoch === epoch) stage.enqueue({ id: m.id, text: m.text, wav: wav(m.audio), timings: m.timings, filler: true }); },
  interrupt(m) { epoch = m.epoch; stopped(); },                    // lines made before this moment are dropped, here and on the server
  state(m) {                                                       // the agent's harness reports a turn starting or ending
    if (m.thinking) { sawThinking = true; if (!stage.speaking) { stage.behaviour.think(); status("The agent is working…", true); } return; }
    // A turn that began after the hand-off and ended without a word: the agent chose to say nothing.
    if (sawThinking && !stage.speaking && front.agentAnswered() !== null) log("agent:  ended its turn without speaking");
    sawThinking = false;
    if (!stage.speaking) rest();
  },
  bye() { live = false; events.close(); stage.drop({ yielding: false }); status("Another page took over"); },
};
let events;
function connect() {
  events = new EventSource(withToken(API + "page/events"));
  events.onmessage = e => { const m = JSON.parse(e.data); handlers[m.type]?.(m); };
  events.onerror = () => status(live ? "Lost the server, trying again…" : "No agent-server here");
}

$("start").onclick = () => {
  stage.unlock();                                                  // inside the click: audio may start from now on
  $("start").hidden = true;
  for (const id of ["text", "send"]) $(id).disabled = false;
  $("mic").disabled = !Recognition; if (!Recognition) $("mic").title = "This browser has no speech recognition";
  makeReflex(); connect();
};
for (const id of ["brain-url", "brain-model", "brain-key", "instructions"]) $(id).onchange = () => { if (live) makeReflex(); };
$("type").onsubmit = e => {
  e.preventDefault();
  const text = $("text").value.trim(); if (!text) return;
  $("text").value = ""; hear(text, true);
};
$("stop").onclick = () => { front.stop(); interrupt(); };

// ---- the microphone: the browser's own speech recognition, as on the agent-server page. While she speaks the ears are
// closed, or the recogniser would hear her voice from the speakers; on headphones, speech over her voice interrupts her.
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, micOn = false, retryMs = 300;
const earsOpen = () => micOn && (!stage.speaking || $("headphones").checked);
function setEars() {
  if (!Recognition) return;
  if (earsOpen() && !rec) {
    rec = new Recognition(); rec.continuous = true; rec.interimResults = true; rec.lang = navigator.language || "en-US";
    rec.onspeechstart = () => { if (stage.speaking) interrupt(); else stage.behaviour.setState("listening"); };
    rec.onresult = e => { retryMs = 300; for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i]; if (r.isFinal) hear(r[0].transcript.trim(), false); else $("heard").textContent = r[0].transcript; } };
    rec.onerror = e => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") { micOn = false; $("mic").setAttribute("aria-pressed", "false"); status("The microphone was refused"); }
      else if (e.error !== "no-speech" && e.error !== "aborted") retryMs = 3000;   // e.g. no network: do not hammer the service
    };
    rec.onend = () => { rec = null; setTimeout(setEars, retryMs); };   // it stops by itself after a pause: start again while the mic is on
    try { rec.start(); } catch { rec = null; }
  } else if (!earsOpen() && rec) rec.abort();                      // drop what it had: her own voice, or the mic was turned off
}
$("mic").onclick = () => { micOn = !micOn; $("mic").setAttribute("aria-pressed", String(micOn)); $("micnote").hidden = false; setEars(); };
$("headphones").onchange = setEars;

// ---- ready
const found = await probe;
if (found === "ok") { status("Press Start"); $("start").disabled = false; }
else if (found === "token") status("This server wants its token: add ?token=… to the address");
else { status("No agent-server here"); $("noserver").hidden = false; }
addEventListener("pagehide", () => { events?.close(); stage.destroy(); });
