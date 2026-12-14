// The avatar page of the agent-server. It listens to the server (server-sent events) and tells it what the user
// said and what has been played (POSTs). All the avatar work is in stage.js.
import { createStage, AVATARS } from "./stage.js";

const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
const API = "../../v1/", token = query.get("token");             // relative: works under a sub-path and through a proxy
const withToken = url => (token ? url + (url.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(token) : url);
const post = (body) => fetch(withToken(API + "page"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(r => r.json()).catch(() => ({}));
const status = (text, busy = false) => { $("status").textContent = text; $("status").classList.toggle("busy", busy); };

// ---- the avatar picker: ?avatar=sofia&quality=tiny. Picking another one reloads the page (one viewer per canvas).
for (const id of AVATARS) $("avatar").add(new Option(id[0].toUpperCase() + id.slice(1), id));
const avatar = AVATARS.includes(query.get("avatar")) ? query.get("avatar") : "iris";
$("avatar").value = avatar;
$("avatar").onchange = () => { query.set("avatar", $("avatar").value); location.search = query.toString(); };

let thinkTimer = 0, epoch = 0, live = false;
const stage = await createStage({
  canvas: $("canvas"), audio: $("voice"), avatar, quality: query.get("quality") || "small", voiceName: query.get("voice") || undefined,
  onProgress: f => status(`Loading ${Math.round(f * 100)}%`),
  onCaption: (text, item) => { $("caption").textContent = text; $("caption").style.opacity = item.filler ? 0.6 : 1; },
  onStart: item => { clearTimeout(thinkTimer); post({ type: "playing", id: item.id }); $("stop").disabled = false; setEars(); },
  onEnd: item => post({ type: "played", id: item.id }),
  onIdle: () => { $("stop").disabled = true; setEars(); if (live) status("Ready"); },
}).catch(e => { status(e.code === "webgl2" ? "This browser has no WebGL 2." : "Could not load the avatar: " + e.message); throw e; });
window.avatar = stage;                                             // for the console and the tests
status("Press Start"); $("start").disabled = false;

// ---- thinking: the agent's harness reports it (POST /v1/state). Without such a report she thinks for a while after
// a line somebody is listening for, so the wait reads as thought.
function think(on) {
  clearTimeout(thinkTimer);
  if (on) { stage.behaviour.think(); status("Thinking…", true); }
  else if (!stage.speaking) { stage.behaviour.setState("idle"); status("Ready"); }
}
async function utterance(text, typed) {
  $("heard").textContent = text;
  const r = await post({ type: "utterance", text, ...(typed ? { typed: true } : {}) });
  if (r.listeners > 0 && !stage.speaking) { think(true); thinkTimer = setTimeout(() => think(false), 30000); }
  else if (r.listeners === 0) status("No agent is listening");
}

// ---- from the server
const wav = base64 => (base64 ? Uint8Array.from(atob(base64), c => c.charCodeAt(0)).buffer : null);   // the audio of a line comes inside its message
const handlers = {
  hello(m) { epoch = m.epoch; live = true; status("Ready"); if (m.thinking) think(true); },
  say(m) { if (m.epoch === epoch) stage.enqueue({ id: m.id, text: m.text, wav: wav(m.audio), timings: m.timings }); },
  filler(m) { if (m.epoch === epoch) stage.enqueue({ id: m.id, text: m.text, wav: wav(m.audio), timings: m.timings, filler: true }); },
  interrupt(m) { epoch = m.epoch; stage.drop(); },                 // lines made before this moment are dropped, here and on the server
  state(m) { think(m.thinking); },
  bye() { live = false; events.close(); stage.drop({ yielding: false }); status("Another page took over"); },
};
let events;
function connect() {
  events = new EventSource(withToken(API + "page/events"));
  events.onmessage = e => { const m = JSON.parse(e.data); handlers[m.type]?.(m); };
  // EventSource reconnects by itself. Never connected at all: the page was opened without its server (a static copy, for example).
  events.onerror = () => status(live ? "Lost the server, trying again…" : "No voice server here. Run: node examples/agent-server/server.mjs");
}

$("start").onclick = () => {
  stage.unlock();                                                  // inside the click: audio may start from now on
  $("start").hidden = true;
  for (const id of ["text", "send", "mic"]) $(id).disabled = false;
  if (!Recognition) { $("mic").disabled = true; $("mic").title = "This browser has no speech recognition"; }
  connect();
};
$("type").onsubmit = e => {
  e.preventDefault();
  const text = $("text").value.trim(); if (!text) return;
  $("text").value = "";
  if (stage.speaking) post({ type: "speech_start" });              // typing over her is an interruption too
  utterance(text, true);
};
$("stop").onclick = () => post({ type: "speech_start" });

// ---- the microphone: the browser's own speech recognition, where there is one.
// While she speaks the ears are closed, or the recogniser would hear her voice from the speakers and answer it.
// On headphones that cannot happen, so then speech over her voice interrupts her (barge-in).
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, micOn = false, retryMs = 300;
const earsOpen = () => micOn && (!stage.speaking || $("headphones").checked);
function setEars() {
  if (!Recognition) return;
  if (earsOpen() && !rec) {
    rec = new Recognition(); rec.continuous = true; rec.interimResults = true; rec.lang = navigator.language || "en-US";
    rec.onspeechstart = () => { if (stage.speaking) post({ type: "speech_start" }); else stage.behaviour.setState("listening"); };
    rec.onresult = e => { for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i]; if (r.isFinal) utterance(r[0].transcript.trim(), false); else $("heard").textContent = r[0].transcript; } };
    rec.onresult = (inner => e => { retryMs = 300; inner(e); })(rec.onresult);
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

addEventListener("pagehide", () => { events?.close(); stage.destroy(); });
