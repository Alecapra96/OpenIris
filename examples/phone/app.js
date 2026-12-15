// The phone example: a call with an OpenIris avatar as a voice assistant, with no server of this page's own. The
// browser's own speech recognition and speech synthesis are the ears and the voice (as agent-server/browser-voice.js
// already does, reused here through the agent-server stage); the "brain" is a text model called directly from the
// page, on any OpenAI-compatible address: the UCSB AI Commons gateway, Hugging Face's router, or your own server
// (gateway.js). A base URL and a key are required before a call can start; nothing is played or guessed without them.
import { createStage, AVATARS } from "../agent-server/stage.js";
import { resolveVoiceFor } from "../agent-server/browser-voice.js";
import { askGateway, streamReply, systemPrompt, IRIS_PERSONA, DEFAULT_MODEL, PRESETS, forAvatar, forTranscript } from "./gateway.js";
import { capHistory } from "../voice-to-voice/adapters/brain.js";

const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);

// Marcus is the one male character in this kit; every other avatar here is written and voiced as female.
const GENDER = { iris: "female", sofia: "female", marcus: "male", nova: "female", nami: "female" };

// ---- avatar and persona, filled in before the call
for (const id of AVATARS) $("avatar").add(new Option(id[0].toUpperCase() + id.slice(1), id));
let avatar = AVATARS.includes(query.get("avatar")) ? query.get("avatar") : "iris";
$("avatar").value = avatar;
$("avatar").onchange = () => { query.set("avatar", $("avatar").value); location.search = query.toString(); };   // a fresh page, as on the other avatar pages
$("model").value = query.get("model") || DEFAULT_MODEL;
$("base-url").value = query.get("base") || "";
$("persona").value = IRIS_PERSONA;

function usePreset(preset) {
  $("base-url").value = preset.url;
  $("base-url").focus(); $("base-url").select();
  if (preset.model) {
    $("model").placeholder = preset.model;
    // the UCSB AI Commons gateway's model is fixed, not a choice the person makes: fill it in rather than just
    // hint at it, unless something (typing) already put a value there
    if (preset === PRESETS.aicommons && !$("model").value) $("model").value = preset.model;
  }
  refreshCallBtn();
}
$("preset-aicommons").onclick = () => usePreset(PRESETS.aicommons);
$("preset-hf").onclick = () => usePreset(PRESETS.huggingface);
$("preset-own").onclick = () => usePreset(PRESETS.own);

// ---- the avatar loads while the sheet is up, so it is ready to show the moment the call starts
let stage = null, entries = new Map(), speakingId = null, messages = [], n = 0, avatarReady = false;
const setupStatus = (text, kind = "") => { $("setup-status").textContent = text; $("setup-status").className = "status" + (kind ? " " + kind : ""); };

/** The call can start only once the avatar has loaded and a base URL and a key have both been typed in. */
function refreshCallBtn() {
  const ready = avatarReady && $("base-url").value.trim() && $("api-key").value.trim();
  $("callbtn").disabled = !ready;
  if (avatarReady) $("callbtn").textContent = "Start call";
}
for (const id of ["base-url", "api-key"]) $(id).addEventListener("input", refreshCallBtn);

function addTurn(role, text) {
  const p = document.createElement("p");
  p.className = role; p.textContent = text;
  $("transcript").appendChild(p);
  $("transcript").scrollTop = $("transcript").scrollHeight;
  return p;
}
function addNote(text) { return addTurn("note", text); }

let live = false, thinking = false;
function callState() {
  if (!live) return "off";
  if (stage?.speaking) return "speaking";
  if (thinking) return "thinking";
  return "listening";
}
function updateState() {
  const s = callState();
  document.body.dataset.callState = s;
  $("state-text").textContent = s[0].toUpperCase() + s.slice(1);
}
function setThinking(on) { thinking = on; updateState(); }

try {
  const voiceName = query.get("voice") || await resolveVoiceFor(GENDER[avatar] || "female", navigator.language);
  stage = await createStage({
    canvas: $("canvas"), audio: $("voice"), avatar, quality: query.get("quality") || "small", voiceName,
    onProgress: f => setupStatus(`Loading ${Math.round(f * 100)}%…`),
    onCaption: () => {},   // a turn can hold several queued sentences sharing one transcript line (see speak()); each one's own text is already shown the moment it is queued, so nothing more to add as it plays
    onStart: item => { speakingId = item.id; updateState(); setEars(); $("stop").disabled = false; },
    onEnd: () => { speakingId = null; },
    onIdle: () => { $("stop").disabled = true; setEars(); updateState(); },
  });
  setupStatus(""); avatarReady = true; refreshCallBtn();
} catch (error) {
  setupStatus(error?.code === "webgl2" ? "This browser has no WebGL 2, which the avatar needs." : "Could not load the avatar: " + (error?.message || error), "error");
  throw error;
}
window.phone = { stage, get messages() { return messages; } };   // for the console and the tests

// ---- the text model, for one turn of the person's
let turnAbort = null;

/** Queues one sentence of a reply to be spoken. The first sentence of a turn opens a new transcript line ("…" until
 * it arrives); every later sentence in the same turn is appended to that same line, so one line holds the whole
 * reply even though it was spoken, and is shown, one piece at a time as the model writes it. */
function speak(text, bubbleId) {
  const id = "a" + n++;
  const el = bubbleId ? entries.get(bubbleId) : addTurn("iris", "…");
  el.textContent = (el.textContent === "…" ? "" : el.textContent + " ") + forTranscript(text);
  entries.set(id, el);
  stage.enqueue({ id, text: forAvatar(text) });
  return id;
}

function interrupt() {
  turnAbort?.abort();
  const was = speakingId && stage.drop();   // drop() also empties the queue, so any sentence spoken but not yet heard is dropped too
  if (was) { const el = entries.get(speakingId); if (el && el.textContent && !/[.!?]$/.test(el.textContent.trim())) el.textContent = el.textContent.trim().replace(/[\s,;:—-]+$/, "") + " —"; }
  speakingId = null; setThinking(false); updateState();
}

async function converse(text) {
  if (stage.speaking || thinking) interrupt();
  addTurn("you", text);
  messages.push({ role: "user", content: text });
  setThinking(true);
  const ac = new AbortController(); turnAbort = ac;
  const common = { baseUrl: $("base-url").value, apiKey: $("api-key").value, model: $("model").value, messages: [{ role: "system", content: systemPrompt($("persona").value) }, ...capHistory(messages)], signal: ac.signal };
  let bubbleId = null;
  try {
    for await (const sentence of streamReply(common)) {
      if (ac.signal.aborted) return;
      if (bubbleId === null) { setThinking(false); $("corsnote").hidden = true; }   // she starts speaking the moment the first sentence is ready, long before the rest has arrived
      bubbleId = speak(sentence, bubbleId);
      // Each sentence joins her memory of the conversation the moment it is queued to speak, so an interruption
      // partway through a reply leaves exactly what she actually got to say, not the rest she never started.
      const tail = messages[messages.length - 1];
      if (tail?.role === "assistant") tail.content += " " + sentence; else messages.push({ role: "assistant", content: sentence });
    }
    if (bubbleId === null) throw new Error("The text model gave an empty reply.");
  } catch (error) {
    if (ac.signal.aborted) return;
    if (bubbleId !== null) { setThinking(false); addNote(error.message); return; }   // she had already started speaking: report it plainly, don't start over
    if (error.cors) { setThinking(false); addNote(error.message); $("corsnote").hidden = false; return; }
    // Nothing was ever spoken, and this did not look like a CORS refusal: the far end may simply not support
    // `stream: true`. One plain, non-streamed request is tried before giving up.
    try {
      const reply = await askGateway(common);
      if (ac.signal.aborted) return;
      setThinking(false); $("corsnote").hidden = true;
      speak(reply); messages.push({ role: "assistant", content: reply });
    } catch (error2) {
      if (ac.signal.aborted) return;
      setThinking(false); addNote(error2.message); $("corsnote").hidden = !error2.cors;
    }
  }
}

// ---- starting and ending the call
$("callbtn").onclick = () => {
  if ($("callbtn").disabled) return;
  stage.unlock();                                            // inside the click: audio may start from now on
  $("setup").hidden = true;
  live = true; updateState();
  for (const id of ["text", "send"]) $(id).disabled = false;
  if (!Recognition) { $("mic").disabled = true; $("mic").title = "This browser has no speech recognition"; } else $("mic").disabled = false;
  setEars();
};
$("endcall").onclick = () => {
  live = false; interrupt();
  for (const id of ["text", "send", "mic", "stop"]) $(id).disabled = true;
  micOn = false; $("mic").setAttribute("aria-pressed", "false"); setEars();
  updateState();
  $("transcript").textContent = ""; entries = new Map(); messages = []; n = 0;
  $("corsnote").hidden = true;
  $("setup").hidden = false;
};
$("type").onsubmit = e => {
  e.preventDefault();
  const text = $("text").value.trim(); if (!text) return;
  $("text").value = "";
  converse(text);
};
$("stop").onclick = () => interrupt();

// ---- the microphone: continuous while the call is live, the way a phone call listens, closed while she talks (or
// the recogniser would hear her voice from the speakers and answer it); on headphones that cannot happen, so then
// speech over her voice interrupts her (barge-in). Tapping the avatar does the same, as on the other avatar pages.
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, micOn = false, retryMs = 300;
const earsOpen = () => live && micOn && (!stage.speaking || $("headphones").checked);
function setEars() {
  if (!Recognition) return;
  if (earsOpen() && !rec) {
    rec = new Recognition(); rec.continuous = true; rec.interimResults = true; rec.lang = navigator.language || "en-US";
    rec.onspeechstart = () => { if (stage.speaking) interrupt(); };
    rec.onresult = e => { for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i]; if (r.isFinal) converse(r[0].transcript.trim()); } };
    rec.onerror = e => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") { micOn = false; $("mic").setAttribute("aria-pressed", "false"); addNote("The microphone was refused."); }
      else if (e.error !== "no-speech" && e.error !== "aborted") retryMs = 3000;
    };
    rec.onend = () => { rec = null; if (live) setTimeout(setEars, retryMs); };
    try { rec.start(); retryMs = 300; } catch { rec = null; }
  } else if (!earsOpen() && rec) rec.abort();
}
$("mic").onclick = () => { micOn = !micOn; $("mic").setAttribute("aria-pressed", String(micOn)); $("micnote").hidden = false; setEars(); };
$("headphones").onchange = setEars;
$("stage").addEventListener("click", () => { if (live && stage.speaking) interrupt(); });
addEventListener("keydown", e => { if (e.key === "Escape" && live) interrupt(); });
addEventListener("pagehide", () => { rec?.abort(); stage?.destroy(); });
