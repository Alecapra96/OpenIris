// The page: the controls, the avatar, and one conversation (session.js) through one of the two main adapters, or
// (duplex-session.js) through one of the full-duplex ones in adapters/index.js.
//
// Address options (all optional):
//   mode=brain|realtime      brain (default): audio model for ears and voice, text model for answers. realtime: the audio model alone
//   avatar=iris|sofia|marcus|nova|nami        quality=full|small|tiny
//   lfm3=<http address>      the audio model's server for brain mode (default: /lfm3 on this page's own server, see --proxy)
//   brain=<http address>     the text model's server (default: /brain on this page's own server)      model=<name>      think=1
//   realtime=<ws address>    the audio model's WebSocket for realtime mode (default: ws://127.0.0.1:8900/v1/realtime)
//   mode=dialogue-sophon|dialogue-haru|realtime-duplex     a server that takes the turns itself (SERVERS.md)
//   server=<ws address>      that server's WebSocket (default: the one SERVERS.md starts it on)
//   voice=female|male        silence=<ms>      bargein=0|1      mouth=visemes|loudness      vad=silero|energy
//   autostart=1              press Start once the page is ready (needs a browser that allows audio without a gesture)
//
// `window.voice` holds the live objects (stage, player, session, mic, adapter) and what happened (states, captions, heard,
// metrics, log) for the tests and for the console.
import { createStage, QUALITIES, defaultQuality } from "./stage.js";
import { PERSONAS, personaOf, systemPrompt } from "./personas.js";
import { StreamPlayer, LOOKAHEAD } from "./player.js";
import { createMic, MIC_RATE } from "./mic.js";
import { createSession } from "./session.js";
import { VISEME_DRIVER } from "./visemes.js";
import { createBrainAdapter } from "./adapters/brain.js";
import { createRealtimeAdapter, realtimeUrl, mixedContentProblem, INTERLEAVED } from "./adapters/realtime.js";
import { EXTRA_ADAPTERS } from "./adapters/index.js";
import { createDuplexSession } from "./duplex-session.js";

const $ = id => document.getElementById(id);
const q = new URLSearchParams(location.search);
const app = (window.voice = { ready: false, error: null, stage: null, player: null, session: null, mic: null, adapter: null, audioContext: null, log: [], metrics: [], states: [], captions: [], heard: [], cues: [] });

const MODES = {
  brain: "You speak, the audio model writes down what you said, the text model answers, and the audio model says the answer one sentence at a time. Your words are shown above the avatar's.",
  realtime: "The audio model hears your voice and answers in its own, with no text model. It is fastest; its answers are those of a small model. There is no transcript of you.",
};
// The full-duplex servers: each says in the menu what its code has really met.
for (const [id, a] of Object.entries(EXTRA_ADAPTERS)) { MODES[id] = `${a.note} This mode's code was ${a.tested}; this page has only met the mock.`; $("mode").add(new Option(`${a.label} (${a.tested})`, id)); }
const status = (text, kind = "") => { const el = $("status"); el.textContent = text; el.dataset.kind = kind; };
const logLine = text => { const line = `${(performance.now() / 1000).toFixed(2).padStart(8)}  ${text}`; app.log.push(line); const el = $("log"); el.textContent += line + "\n"; el.scrollTop = el.scrollHeight; };
const setState = s => { document.body.dataset.state = s; $("state").textContent = s; app.states.push({ at: performance.now(), state: s }); };

// ---- controls, filled from the address
const persona = personaOf(q.get("avatar"));
for (const p of PERSONAS) $("avatar").add(new Option(p.name, p.id));
$("avatar").value = persona.id;
$("avatar").addEventListener("change", () => { const u = new URL(location.href); u.searchParams.set("avatar", $("avatar").value); location.href = u.href; });   // another face: a fresh page
$("mode").value = q.get("mode") === "realtime" || EXTRA_ADAPTERS[q.get("mode")] ? q.get("mode") : "brain";
$("voice").value = q.get("voice") === "male" || q.get("voice") === "female" ? q.get("voice") : persona.voice;
// The proxied servers are at the root of this page's own server, wherever under it the page itself lives.
$("lfm3").value = q.get("lfm3") || `${location.origin}/lfm3`;
$("brain").value = q.get("brain") || `${location.origin}/brain`;
$("realtime").value = q.get("realtime") || "ws://127.0.0.1:8900/v1/realtime";
// The full-duplex modes share one address field: it follows the mode's default until an address is given or typed.
let serverTyped = !!q.get("server");
if (serverTyped) $("server").value = q.get("server");
$("server").addEventListener("input", () => { serverTyped = true; });
if (q.get("model")) $("model").value = q.get("model");
if (q.get("think")) $("think").checked = q.get("think") !== "0";
if (q.get("silence")) $("silence").value = String(Math.max(200, Math.min(2000, +q.get("silence") || 600)));
if (q.get("bargein")) $("bargein").checked = q.get("bargein") !== "0";
if (q.get("mouth") === "loudness") $("mouth").value = "loudness";
const driverOf = () => ($("mouth").value === "loudness" ? "loudness" : VISEME_DRIVER);
// The persona box holds what the model is sent. LFM3 alone needs its mode line last; the text model is taught the rest by the adapter.
const instructionsFor = mode => (mode === "realtime" ? `${systemPrompt(persona)}\n\n${INTERLEAVED}` : systemPrompt(persona));
let edited = false;
$("instructions").addEventListener("input", () => { edited = true; });
const showMode = () => {
  const mode = $("mode").value;
  $("mode-note").textContent = MODES[mode];
  for (const el of document.querySelectorAll("[data-for]")) el.hidden = el.dataset.for !== mode;
  const extra = EXTRA_ADAPTERS[mode];
  $("server-field").hidden = !extra;
  if (extra && !serverTyped) $("server").value = extra.defaultUrl;
  if (!edited) $("instructions").value = instructionsFor(mode);
};
$("mode").addEventListener("change", showMode); showMode();

// ---- the transcript bubbles: shown while their text changes, gone a few seconds after a reply ended
const BUBBLE = { afterS: 8, idleS: 20 }, fades = new WeakMap();
const bubble = (el, text, seconds) => {
  el.textContent = text; clearTimeout(fades.get(el));
  if (!text) { delete el.dataset.show; return; }
  el.dataset.show = "";
  fades.set(el, setTimeout(() => { delete el.dataset.show; }, seconds * 1000));
};

const showMetrics = m => {
  if (m.interrupted) return;
  app.metrics.push(m);
  const el = $("latency"); el.textContent = "";
  const b = document.createElement("b"); b.textContent = `${m.speechEndToFirstAudioMs} ms`;
  // (a server that takes the turns itself gives one figure: there is no turn decision of the page's to split off)
  el.append("end of your speech → first sound: ", b, m.reason === "model" ? "  (the model decided when to speak)" : `  (turn decision ${m.turnDecisionMs} + model ${m.commitToFirstDeltaMs ?? "?"} + playout ${m.playoutMs ?? "?"})`);
  const row = $("turns").tBodies[0].insertRow(-1);
  for (const v of [m.turn, m.speechEndToFirstAudioMs, m.turnDecisionMs ?? "–", m.commitToFirstDeltaMs ?? "–", m.playoutMs ?? "–"]) row.insertCell(-1).textContent = String(v);
};

// ---- one conversation
let running = false;
const lock = on => { for (const id of ["mode", "avatar", "voice", "lfm3", "brain", "realtime", "server", "model", "key", "think", "instructions"]) $(id).disabled = on; };
function stop() {
  if (!running) return;
  running = false;
  try { app.session?.stop(); app.adapter?.close(); app.mic?.destroy(); app.player?.destroy(); } catch (error) { console.error(error); }
  app.session = app.adapter = app.mic = app.player = null;
  setState("off"); $("start").textContent = "Start"; $("interrupt").disabled = true; lock(false);
  $("user").dataset.speaking = "false"; $("user-text").textContent = "microphone closed"; $("level").style.width = "0";
}

async function connect(adapter, mode) {
  const instructions = $("instructions").value.trim(), voice = $("voice").value;
  const extra = EXTRA_ADAPTERS[mode];
  if (extra) {
    const url = adapter.resolveUrl($("server").value);
    const problem = mixedContentProblem(url);
    if (problem) throw new Error(problem);
    status(`Connecting to ${url} …`);
    // `name` is for Haru's character card. The voice menu holds LFM3's two voices: the dialogue servers choose theirs at start-up.
    return adapter.connect({ url, instructions, inputRate: MIC_RATE, name: persona.name, voice: extra.voice ? voice : undefined });
  }
  if (mode === "realtime") {
    const url = realtimeUrl($("realtime").value);
    const problem = mixedContentProblem(url);
    if (problem) throw new Error(problem);
    status(`Connecting to ${url} …`);
    return adapter.connect({ url, instructions, inputRate: MIC_RATE, voice });
  }
  status("Connecting to the audio model and the text model…");
  return adapter.connect({ url: $("lfm3").value.trim(), brainUrl: $("brain").value.trim(), brainKey: $("key").value, brainModel: $("model").value.trim(), brainThinking: $("think").checked, instructions, inputRate: MIC_RATE, voice });
}

async function start() {
  if (running) return stop();
  running = true; $("start").disabled = true; lock(true);
  try {
    // One 48 kHz context for the microphone and the reply. Created in the click, so it starts unlocked.
    const context = app.audioContext || (app.audioContext = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" }));
    if (context.state === "suspended") await context.resume();
    const mode = $("mode").value;
    const adapter = (app.adapter = EXTRA_ADAPTERS[mode] ? EXTRA_ADAPTERS[mode].make() : mode === "realtime" ? createRealtimeAdapter() : createBrainAdapter());
    await connect(adapter, mode);
    if (!running) { adapter.close(); return; }
    let session = null;
    const player = (app.player = new StreamPlayer({ audioContext: context, viewer: app.stage.viewer, driver: driverOf(), emit: (type, payload) => {
      if (type === "driver") { logLine(`mouth: ${payload.driver}${payload.fallback ? " (the viseme worklet could not start: loudness is used)" : ""}`); return; }
      session?.playerEvent(type, payload);
    } }));
    const mic = (app.mic = createMic({ audioContext: context, silenceS: +$("silence").value / 1000, vad: q.get("vad") === "energy" ? "energy" : "silero" }));
    // An adapter whose server takes the turns has its own kind of conversation: every frame is sent and nothing is committed.
    const duplex = adapter.turnDetection === "model";
    session = app.session = (duplex ? createDuplexSession : createSession)({ stage: app.stage, adapter, player, mic, options: { bargeIn: $("bargein").checked, textHint: q.get("hint") !== "0" } });
    session.on("state", e => setState(e.state));
    session.on("log", e => logLine(e.text));
    session.on("metrics", showMetrics);
    session.on("cue", e => app.cues.push({ at: performance.now(), name: e.name }));
    session.on("user", e => { $("user").dataset.speaking = String(e.speaking); $("user-text").textContent = e.speaking ? "you are speaking" : "microphone open"; });
    session.on("level", e => { $("level").style.width = Math.round(Math.min(1, e.level) * 100) + "%"; });
    session.on("heard", e => { delete $("cap-her").dataset.show; bubble($("cap-you"), e.text, BUBBLE.idleS); app.heard.push({ at: performance.now(), text: e.text }); });
    session.on("caption", e => {
      bubble($("cap-her"), e.text, e.final ? BUBBLE.afterS : BUBBLE.idleS);
      if (e.final && $("cap-you").textContent) bubble($("cap-you"), $("cap-you").textContent, BUBBLE.afterS);
      app.captions.push({ at: performance.now(), ...e });
    });
    session.on("error", e => { status(e.message, "error"); if (e.fatal) stop(); });
    status("Opening the microphone…");
    await session.start();
    if (!running) return;
    status(duplex ? "Listening. Speak; the model decides when to answer. Esc or a tap on the avatar silences it." : "Listening. Speak; Esc or a tap on the avatar stops it speaking.", "ok");
    $("user-text").textContent = "microphone open";
    logLine(`graph: reply → mix → ${LOOKAHEAD * 1000} ms delay → fade → speakers; output latency ${Math.round(player.latency * 1000)} ms; context ${context.sampleRate} Hz`);
    $("start").textContent = "Stop"; $("interrupt").disabled = false;
  } catch (error) {
    console.warn(error);
    stop();
    status(String(error?.message || error), "error");
  } finally { $("start").disabled = false; }
}

$("start").addEventListener("click", start);
const interrupt = () => app.session?.interrupt("user");
$("interrupt").addEventListener("click", interrupt);
$("stage").addEventListener("click", interrupt);
addEventListener("keydown", e => { if (e.key === "Escape") interrupt(); });
$("mouth").addEventListener("change", () => app.player?.setDriver(driverOf()));
$("silence").addEventListener("change", () => app.mic?.setSilence(+$("silence").value / 1000));
$("bargein").addEventListener("change", () => app.session?.setOption("bargeIn", $("bargein").checked));
addEventListener("pagehide", stop);
app.start = start; app.stop = stop;

// ---- the face
try {
  const quality = QUALITIES.includes(q.get("quality")) ? q.get("quality") : defaultQuality();
  app.stage = await createStage($("stage"), { persona, quality, onProgress: f => status(`Loading ${persona.name}… ${Math.round(f * 100)} %`) });
  status("Press Start, allow the microphone, and speak.");
  $("start").disabled = false;
  app.ready = true;
  if (q.get("autostart") === "1") start();
} catch (error) {
  app.error = String(error?.message || error);
  status(error?.code === "webgl2" ? "This browser has no WebGL 2, which the avatar needs." : `The avatar could not be loaded: ${app.error}`, "error");
}
