// The phone example: a call with an OpenIris avatar as a voice assistant, with no server of this page's own. The
// browser's own speech recognition and speech synthesis are the ears and the voice (as agent-server/browser-voice.js
// already does, reused here through the agent-server stage); the "brain" is a text model called directly from the
// page, on any OpenAI-compatible address: the UCSB AI Commons gateway, Hugging Face's router, or your own server
// (gateway.js). A base URL and a key are required before a call can start; nothing is played or guessed without them.
import { createStage, AVATARS } from "../agent-server/stage.js";
import { resolveVoiceFor, resolveVoices } from "../agent-server/browser-voice.js";
import { askGateway, streamReply, systemPrompt, IRIS_PERSONA, DEFAULT_MODEL, PRESETS, forAvatar, forTranscript } from "./gateway.js";
import { capHistory } from "../voice-to-voice/adapters/brain.js";
import { speakWithElevenLabs, listElevenLabsVoices } from "./elevenlabs.js";

const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
const name = id => id[0].toUpperCase() + id.slice(1);

// Marcus is the one male character in this kit; every other avatar here is written and voiced as female.
const GENDER = { iris: "female", sofia: "female", marcus: "male", nova: "female", nami: "female" };

// ---- avatar and persona, filled in before the call
for (const sel of [$("avatar"), $("avatar-live")]) for (const id of AVATARS) sel.add(new Option(name(id), id));
let avatar = AVATARS.includes(query.get("avatar")) ? query.get("avatar") : "iris";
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

// ---- her voice (the browser's own): a guess by gender/language, picked from this browser's real, installed
// voices rather than left as a guess, by listing them for a person to choose from directly.
let voiceOverride = query.get("voice") || "";
resolveVoices().then(voices => {
  for (const v of voices) $("voice-select").add(new Option(v.name + (v.network ? " (network)" : ""), v.name));
  if (voiceOverride && [...$("voice-select").options].some(o => o.value === voiceOverride)) $("voice-select").value = voiceOverride;
});
$("voice-select").onchange = () => { voiceOverride = $("voice-select").value; loadAvatar(avatar); };

// ---- the avatar loads while the sheet is up, so it is ready to show the moment the call starts
let stage = null, entries = new Map(), speakingId = null, messages = [], n = 0, avatarReady = false, loadingAvatar = false, firstLoad = true;
const setupStatus = (text, kind = "") => { $("setup-status").textContent = text; $("setup-status").className = "status" + (kind ? " " + kind : ""); };

/** The call can start only once the avatar has loaded and a base URL and a key have both been typed in. The
 * splash's own button ("Start a call", opening the sign-in sheet) only needs the avatar, not credentials yet. */
function refreshCallBtn() {
  const ready = avatarReady && $("base-url").value.trim() && $("api-key").value.trim();
  $("callbtn").disabled = !ready;
  if (avatarReady) $("callbtn").textContent = "Start call";
  $("opensetup").disabled = !avatarReady;
  $("opensetup").textContent = avatarReady ? "Start a call" : "Loading the avatar…";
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

/** A brand-new <canvas>, replacing whichever one currently holds id="canvas". A WebGL2 context, once a canvas has
 * one, is never released by destroy()'s WEBGL_lose_context call - that only simulates losing *that* context (for a
 * later restore), it does not free the canvas to host a different one. A fresh element is the only way to get a
 * clean context for the next avatar, so every avatar switch gets its own canvas rather than reusing the old one. */
function freshCanvas() {
  const next = document.createElement("canvas"); next.id = "canvas";
  const old = $("canvas"); if (old) old.replaceWith(next); else $("stage").prepend(next);
  return next;
}

/**
 * (Re)loads the avatar for `id`, in place: used at startup, and whenever either avatar picker (the one on the
 * sign-in sheet, or the one on the call screen itself) is changed. Nothing else on the page - typed credentials,
 * the transcript, the conversation so far - is disturbed; a switch mid-call interrupts whatever she was saying
 * first, then keeps talking as the new face once it has loaded. The old one is torn down and its canvas replaced
 * before the new one is created, not after: there is a brief gap with no avatar on screen rather than two fighting
 * over the same canvas (see freshCanvas()). If the new one fails to load, `stage` is left null and every call site
 * that touches it already allows for that (see the null checks below).
 */
async function loadAvatar(id, { soft = false } = {}) {
  if (!AVATARS.includes(id) || loadingAvatar) return;
  loadingAvatar = true;
  // soft: she asked to switch her own face mid-reply (see applyActions() below). The turn that asked for it keeps
  // going - any sentence still to come in this same reply speaks as the new face once it has loaded - rather than
  // being cut off the way a person picking a different avatar from the menu correctly does interrupt her.
  if (live) { if (!soft) interrupt(); addNote(`${soft ? "Switching to" : "Loading"} ${name(id)}…`); }
  avatar = id;
  $("avatar").value = id; $("avatar-live").value = id;
  $("title").textContent = "Call " + name(id);
  $("text").placeholder = "Type to " + name(id) + "…"; $("text").setAttribute("aria-label", "Type to " + name(id));
  stage?.destroy(); stage = null;
  avatarReady = false; refreshCallBtn();
  try {
    const voiceName = voiceOverride || await resolveVoiceFor(GENDER[id] || "female", navigator.language);
    stage = await createStage({
      canvas: freshCanvas(), audio: $("voice"), avatar: id, quality: query.get("quality") || "small", voiceName,
      pose: { zoom: 1.15, pitch: -0.3 },   // the default close talking-head shot crops her hairline against the top of the canvas; pulled back and tilted down a little so her whole head shows, with room above it
      onProgress: f => setupStatus(`Loading ${Math.round(f * 100)}%…`),
      onCaption: () => {},   // a turn can hold several queued sentences sharing one transcript line (see speak()); each one's own text is already shown the moment it is queued, so nothing more to add as it plays
      onStart: item => { speakingId = item.id; updateState(); setEars(); $("stop").disabled = false; },
      onEnd: () => { speakingId = null; },
      onIdle: () => { $("stop").disabled = true; setEars(); updateState(); },
    });
    if (live) stage.unlock();   // this avatar's own audio wiring; the page's first click already happened
    setupStatus(""); avatarReady = true; refreshCallBtn();
  } catch (error) {
    const message = error?.code === "webgl2" ? "This browser has no WebGL 2, which the avatar needs." : "Could not load the avatar: " + (error?.message || error);
    setupStatus(message, "error");
    if (live) addNote(message);
    avatarReady = false; refreshCallBtn();
    if (firstLoad) { $("setup").hidden = false; loadingAvatar = false; throw error; }   // the splash has nothing to show if the avatar itself never loaded: fall back to the sheet, where the error lives
  }
  firstLoad = false;
  loadingAvatar = false;
}
$("avatar").onchange = () => loadAvatar($("avatar").value);
$("avatar-live").onchange = () => loadAvatar($("avatar-live").value);

await loadAvatar(avatar);
window.phone = { get stage() { return stage; }, get messages() { return messages; } };   // for the console and the tests

// ---- the text model, for one turn of the person's
let turnAbort = null, elevenLabsBroken = false;   // elevenLabsBroken resets each call: see $("callbtn").onclick below
const elevenLabsConfigured = () => $("el-key").value.trim() && $("el-voice").value.trim();

/** Lists this ElevenLabs account's own voices, so a voice can be picked by name rather than by already knowing its
 * raw ID: offered as suggestions on the voice-ID field (a <datalist>), which still takes a pasted-in ID directly. */
$("el-fetch-voices").onclick = async () => {
  const apiKey = $("el-key").value.trim();
  const status = $("el-voice-status");
  if (!apiKey) { status.textContent = "Type an API key first."; status.className = "status error"; return; }
  status.textContent = "Looking up your voices…"; status.className = "status";
  try {
    const voices = await listElevenLabsVoices({ apiKey });
    $("el-voice-list").replaceChildren(...voices.map(v => { const o = document.createElement("option"); o.value = v.id; o.label = v.label; return o; }));
    status.textContent = voices.length ? `${voices.length} voice${voices.length === 1 ? "" : "s"} found - pick one from the voice-ID field.` : "That account has no voices.";
    status.className = "status";
  } catch (error) {
    status.textContent = error.message; status.className = "status error";
  }
};

/** Queues one sentence of a reply to be spoken. The first sentence of a turn opens a new transcript line ("…" until
 * it arrives); every later sentence in the same turn is appended to that same line, so one line holds the whole
 * reply even though it was spoken, and is shown, one piece at a time as the model writes it. If ElevenLabs is
 * configured, her real voice is fetched before the line is queued (there is no way to start that before the text
 * exists); a failure there falls back to the browser's own voice for the rest of the call, once, with a note,
 * rather than trying ElevenLabs again every sentence. */
async function speak(text, bubbleId, signal) {
  const id = "a" + n++;
  const clean = forTranscript(text);
  const el = bubbleId ? entries.get(bubbleId) : addTurn("iris", "…");
  el.textContent = (el.textContent === "…" ? "" : el.textContent + " ") + clean;
  entries.set(id, el);
  let audio = null;
  if (elevenLabsConfigured() && !elevenLabsBroken) {
    try {
      audio = await speakWithElevenLabs(clean, { apiKey: $("el-key").value.trim(), voiceId: $("el-voice").value.trim(), signal });
    } catch (error) {
      if (signal?.aborted) throw error;   // the turn was interrupted mid-fetch: say nothing more about it
      elevenLabsBroken = true;
      addNote("ElevenLabs: " + error.message + " Using the browser's voice for the rest of this call.");
    }
  }
  stage?.enqueue({ id, text: forAvatar(text), wav: audio?.wav ?? null, timings: audio?.timings ?? null });
  return id;
}

// The two abilities she has beyond speaking, both given the same way her [smile]/[nod] expressions already are: a
// tag in the reply's own text, taught in gateway.js's FACE_HINT, never spoken. A head turn is immediate (an eased
// camera move); a switch awaits loadAvatar() itself, so any sentence still to come in the same reply is queued on
// the new face once it has loaded, not lost.
const LOOK_YAW = { left: 0.35, right: -0.35, center: 0 };   // radians; sign checked against the viewer directly - "left" is the viewer's left, as on a video call
/** Strips [look:left|right|center] and [switch:<avatarid>] out of `text` and performs them.
 * @returns {Promise<{ text: string, acted: boolean }>} the text with every such tag removed (and extra spaces
 * collapsed), and whether any tag was found - a reply that was nothing *but* tags still counts as a real turn. */
async function applyActions(text) {
  const found = [];
  const clean = String(text).replace(/\[(look|switch):([a-z]+)\]/gi, (_, kind, value) => { found.push({ kind: kind.toLowerCase(), value: value.toLowerCase() }); return " "; }).replace(/\s+/g, " ").trim();
  for (const a of found) {
    if (a.kind === "look" && a.value in LOOK_YAW) stage?.viewer.setPose({ yaw: LOOK_YAW[a.value] }, { easeS: 0.6 });
    else if (a.kind === "switch" && AVATARS.includes(a.value) && a.value !== avatar) await loadAvatar(a.value, { soft: true });
  }
  return { text: clean, acted: found.length > 0 };
}

function interrupt() {
  turnAbort?.abort();
  const was = speakingId && stage?.drop();   // drop() also empties the queue, so any sentence spoken but not yet heard is dropped too
  if (was) { const el = entries.get(speakingId); if (el && el.textContent && !/[.!?]$/.test(el.textContent.trim())) el.textContent = el.textContent.trim().replace(/[\s,;:—-]+$/, "") + " —"; }
  speakingId = null; setThinking(false); updateState();
}

async function converse(text) {
  if (!stage) { addNote("No avatar is loaded right now."); return; }   // a mid-call avatar switch failed and left none
  if (stage.speaking || thinking) interrupt();
  addTurn("you", text);
  messages.push({ role: "user", content: text });
  setThinking(true);
  const ac = new AbortController(); turnAbort = ac;
  const common = { baseUrl: $("base-url").value, apiKey: $("api-key").value, model: $("model").value, messages: [{ role: "system", content: systemPrompt($("persona").value) }, ...capHistory(messages)], signal: ac.signal };
  let bubbleId = null, acted = false;
  try {
    for await (const sentence of streamReply(common)) {
      if (ac.signal.aborted) return;
      const { text: spoken, acted: didAct } = await applyActions(sentence);
      if (didAct) acted = true;
      if (bubbleId === null && (spoken || didAct)) { setThinking(false); $("corsnote").hidden = true; }   // she starts speaking the moment the first sentence is ready, long before the rest has arrived
      if (spoken) bubbleId = await speak(spoken, bubbleId, ac.signal);
      // Each sentence joins her memory of the conversation the moment it is queued to speak, so an interruption
      // partway through a reply leaves exactly what she actually got to say, not the rest she never started - tags
      // and all, so she remembers having turned her head or switched her own face, not just the words around it.
      const tail = messages[messages.length - 1];
      if (tail?.role === "assistant") tail.content += " " + sentence; else messages.push({ role: "assistant", content: sentence });
    }
    if (bubbleId === null && !acted) throw new Error("The text model gave an empty reply.");
  } catch (error) {
    if (ac.signal.aborted) return;
    if (bubbleId !== null || acted) { setThinking(false); addNote(error.message); return; }   // she had already started speaking or acting: report it plainly, don't start over
    if (error.cors) { setThinking(false); addNote(error.message); $("corsnote").hidden = false; return; }
    // Nothing was ever spoken, and this did not look like a CORS refusal: the far end may simply not support
    // `stream: true`. One plain, non-streamed request is tried before giving up.
    try {
      const reply = await askGateway(common);
      if (ac.signal.aborted) return;
      setThinking(false); $("corsnote").hidden = true;
      const { text: spoken } = await applyActions(reply);
      if (spoken) await speak(spoken, null, ac.signal);
      messages.push({ role: "assistant", content: reply });
    } catch (error2) {
      if (ac.signal.aborted) return;
      setThinking(false); addNote(error2.message); $("corsnote").hidden = !error2.cors;
    }
  }
}

// ---- the splash before the first call: the avatar, then a tap to open the sign-in sheet
$("opensetup").onclick = () => {
  if ($("opensetup").disabled) return;
  $("intro").hidden = true;   // a one-time splash: once dismissed, "End call" below reopens the sheet directly
  $("setup").hidden = false;
};

// ---- starting and ending the call
$("callbtn").onclick = () => {
  if ($("callbtn").disabled) return;
  stage.unlock();                                            // inside the click: audio may start from now on
  $("setup").hidden = true; $("chrome").hidden = false;
  live = true; elevenLabsBroken = false; updateState();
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
  $("chrome").hidden = true; $("setup").hidden = false;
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
const earsOpen = () => live && micOn && (!stage?.speaking || $("headphones").checked);
function setEars() {
  if (!Recognition) return;
  if (earsOpen() && !rec) {
    rec = new Recognition(); rec.continuous = true; rec.interimResults = true; rec.lang = navigator.language || "en-US";
    rec.onspeechstart = () => { if (stage?.speaking) interrupt(); };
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
$("stage").addEventListener("click", () => { if (live && stage?.speaking) interrupt(); });
addEventListener("keydown", e => { if (e.key === "Escape" && live) interrupt(); });
addEventListener("pagehide", () => { rec?.abort(); stage?.destroy(); });
