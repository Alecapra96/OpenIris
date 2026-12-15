// The page: the avatar, the notice and the checks that come before the download, and one conversation with the model in the
// worker. The session, the player, the microphone and the mouth are the voice-to-voice example's own modules.
//
// Address options (all optional):
//   avatar=iris|sofia|marcus|nova|nami        quality=full|small|tiny
//   silence=<ms>      bargein=0|1      mouth=visemes|loudness      vad=silero|energy      hint=0
//   verify=1          after each reply, compare the streamed audio with the runner's own whole-reply decode (in the turn's stats)
//   ort=<json>        ONNX session options for experiments, e.g. {"vocoder":{"preferredOutputLocation":null}}
//   worker=fake       a stand-in worker with no model (test/fake-worker.js): for the tests
//
// `window.inBrowser` holds the live objects (stage, model, player, session, mic) and what happened (checks, states, captions,
// metrics, speed, progress, log) for the tests and for the console.
import { createStage, QUALITIES, defaultQuality } from "../voice-to-voice/stage.js";
import { PERSONAS, personaOf, systemPrompt } from "../voice-to-voice/personas.js";
import { StreamPlayer, LOOKAHEAD } from "../voice-to-voice/player.js";
import { createMic } from "../voice-to-voice/mic.js";
import { createSession } from "../voice-to-voice/session.js";
import { VISEME_DRIVER } from "../voice-to-voice/visemes.js";
import { createBrowserModel, MODEL_REPO, MODEL_REVISION, MODEL_HOST, MODEL_BYTES, CACHE_NAME, START_BUFFER_S } from "./adapter.js";
import { checkBrowser, cachedModel, deleteCachedModel, gb } from "./checks.js";

const $ = id => document.getElementById(id);
const q = new URLSearchParams(location.search);
const FAKE = q.get("worker") === "fake";
const app = (window.inBrowser = { ready: false, error: null, fake: FAKE, stage: null, model: null, player: null, session: null, mic: null, audioContext: null, checks: null, modelInfo: null,
  log: [], metrics: [], states: [], captions: [], speed: [], progress: [] });

/** The model is told its mode in the last line of its instructions. */
const MODE_LINE = "Respond with interleaved text and audio.";
const status = (text, kind = "") => { const el = $("status"); el.textContent = text; el.dataset.kind = kind; };
const logLine = text => { const line = `${(performance.now() / 1000).toFixed(2).padStart(8)}  ${text}`; app.log.push(line); const el = $("log"); el.textContent += line + "\n"; el.scrollTop = el.scrollHeight; };
const setState = s => { document.body.dataset.state = s; $("state").textContent = s; app.states.push({ at: performance.now(), state: s }); };

/** The player, holding the first sound a little longer than its default: this source only just keeps up with speech. */
class ModelPlayer extends StreamPlayer {
  begin(id, sampleRate, o = {}) { return super.begin(id, sampleRate, { startBufferS: START_BUFFER_S, ...o }); }
}

// ---- the notice: what would be downloaded, written from the adapter's own constants
$("repo").textContent = MODEL_REPO; $("repo-link").href = `${MODEL_HOST}/${MODEL_REPO}`;
$("revision").textContent = MODEL_REVISION.slice(0, 12);
$("bytes").textContent = MODEL_BYTES.toLocaleString("en-US"); $("gigabytes").textContent = gb(MODEL_BYTES);
$("cache-name").textContent = CACHE_NAME;

// ---- controls, filled from the address
let persona = personaOf(q.get("avatar"));
for (const p of PERSONAS) $("avatar").add(new Option(p.name, p.id));
$("avatar").value = persona.id;
if (q.get("silence")) $("silence").value = String(Math.max(200, Math.min(2000, +q.get("silence") || 600)));
if (q.get("bargein")) $("bargein").checked = q.get("bargein") !== "0";
if (q.get("hint")) $("hint").checked = q.get("hint") !== "0";
if (q.get("mouth") === "loudness") $("mouth").value = "loudness";
const driverOf = () => ($("mouth").value === "loudness" ? "loudness" : VISEME_DRIVER);
const instructionsFor = p => `${systemPrompt(p)}\n\n${MODE_LINE}`;
let edited = false;
$("instructions").addEventListener("input", () => { edited = true; });
$("instructions").value = instructionsFor(persona);
const quality = QUALITIES.includes(q.get("quality")) ? q.get("quality") : defaultQuality();

// ---- the model: one per page, it survives Stop / Start
let sessionOptions = null; try { sessionOptions = JSON.parse(q.get("ort") || "null"); } catch { /* not JSON: ignored */ }
const model = (app.model = createBrowserModel({ session: sessionOptions, verify: q.get("verify") === "1",
  createWorker: FAKE ? () => new Worker(new URL("./test/fake-worker.js", import.meta.url), { type: "module" }) : undefined }));
let turnNo = 0;
model.on("stats", s => {
  turnNo++; app.speed.push(s);
  const row = $("speed").tBodies[0].insertRow(-1);
  for (const v of [turnNo, s.inputS.toFixed(1), s.firstTextMs ?? "–", s.firstAudioMs ?? "–", s.audioS.toFixed(1), s.realTimeFactor ?? "–"]) row.insertCell(-1).textContent = String(v);
});

// ---- what this browser has, and what the button will do
const startLabel = () => (model.connected ? "Start" : app.checks?.cache.complete ? "Load the model from this browser's cache and start" : `Download the model (${gb(MODEL_BYTES)} GB) and start`);
const showCache = c => { $("cache-state").textContent = c.files ? `${c.files} of the model's files are in this browser's cache${c.complete ? "" : " (not all of them)"}.` : "Nothing of the model is in this browser's cache."; $("forget").disabled = !c.files; };
async function runChecks() {
  const checks = (app.checks = await checkBrowser());
  const list = $("checks"); list.textContent = "";
  if (FAKE) { const li = document.createElement("li"); li.dataset.kind = "warn"; li.textContent = "Test mode (worker=fake): a stand-in answers with a tone. No model is downloaded or run."; list.append(li); }
  for (const line of checks.lines) { const li = document.createElement("li"); li.dataset.kind = line.kind; li.textContent = line.text; list.append(li); }
  showCache(checks.cache);
  return checks;
}
const canStart = () => FAKE || !!app.checks?.canRun;

// ---- the reply bubble: shown while its text changes, gone a few seconds after the reply ended
const BUBBLE = { afterS: 8, idleS: 20 }; let fade = null;
const bubble = (text, seconds) => {
  const el = $("cap-her"); el.textContent = text; clearTimeout(fade);
  if (!text) { delete el.dataset.show; return; }
  el.dataset.show = "";
  fade = setTimeout(() => { delete el.dataset.show; }, seconds * 1000);
};
const showMetrics = m => {
  if (m.interrupted) return;
  app.metrics.push(m);
  const el = $("latency"); el.textContent = "";
  const b = document.createElement("b"); b.textContent = `${m.speechEndToFirstAudioMs} ms`;
  el.append("end of your speech → first sound: ", b, `  (turn decision ${m.turnDecisionMs} + model ${m.commitToFirstDeltaMs ?? "?"} + playout ${m.playoutMs ?? "?"})`);
  const row = $("turns").tBodies[0].insertRow(-1);
  for (const v of [m.turn, m.speechEndToFirstAudioMs, m.turnDecisionMs ?? "–", m.commitToFirstDeltaMs ?? "–", m.playoutMs ?? "–"]) row.insertCell(-1).textContent = String(v);
};

// ---- loading the model: only ever from the click on Start
async function loadModel() {
  if (model.connected) return model.connect({ instructions: $("instructions").value.trim() });
  if (!canStart()) throw new Error(app.checks?.lines.find(l => l.kind === "bad")?.text || "This browser cannot run the model.");
  const bar = $("progress"); bar.hidden = false; bar.value = 0;
  const off = model.on("progress", p => {
    app.progress.push({ file: p.file, loaded: p.loaded, total: p.total });
    const byBytes = p.total ? p.loaded / p.total : 0, byStage = (p.stage || 0) / 100;
    // Files that come from the cache do not pass through the network: then only the runner's coarse percentage moves.
    bar.value = Math.max(byBytes, p.loaded ? 0 : byStage);
    status(p.loaded ? `Downloading the model: ${gb(p.loaded)} of ${gb(p.total)} GB (${p.file})` : `Loading the model from this browser's cache: ${p.file || "…"}`);
  });
  try {
    status("Starting the model's worker…");
    const info = (app.modelInfo = await model.connect({ instructions: $("instructions").value.trim() }));
    const a = info.adapter || {};
    logLine(`model ready in ${(info.loadMs / 1000).toFixed(1)} s; ${gb(info.downloaded || 0)} GB downloaded now; graphics adapter: ${[a.vendor, a.architecture, a.description].filter(Boolean).join(", ") || "not named"}; ONNX Runtime ${info.ort}`);
    $("download").open = false;
    cachedModel().then(showCache);
    return info;
  } finally { off(); bar.hidden = true; }
}

// ---- one conversation
let running = false;
const lock = on => { for (const id of ["avatar", "instructions", "forget"]) $(id).disabled = on; };
function stop() {
  if (!running) return;
  running = false;
  try { app.session?.stop(); model.close(); app.mic?.destroy(); app.player?.destroy(); } catch (error) { console.error(error); }
  app.session = app.mic = app.player = null;
  setState("off"); $("start").textContent = startLabel(); $("interrupt").disabled = true; lock(false);
  cachedModel().then(showCache);
  $("user").dataset.speaking = "false"; $("user-text").textContent = "microphone closed"; $("level").style.width = "0";
}

async function start() {
  if (running) return stop();
  running = true; $("start").disabled = true; lock(true);
  try {
    // One 48 kHz context for the microphone and the reply. Created in the click, so it starts unlocked.
    const context = app.audioContext || (app.audioContext = new AudioContext({ sampleRate: 48000, latencyHint: "interactive" }));
    if (context.state === "suspended") await context.resume();
    await loadModel();
    if (!running) { model.close(); return; }
    let session = null;
    const player = (app.player = new ModelPlayer({ audioContext: context, viewer: app.stage.viewer, driver: driverOf(), emit: (type, payload) => {
      if (type === "driver") { logLine(`mouth: ${payload.driver}${payload.fallback ? " (the viseme worklet could not start: loudness is used)" : ""}`); return; }
      session?.playerEvent(type, payload);
    } }));
    const mic = (app.mic = createMic({ audioContext: context, silenceS: +$("silence").value / 1000, vad: q.get("vad") === "energy" ? "energy" : "silero" }));
    session = app.session = createSession({ stage: app.stage, adapter: model, player, mic, options: { bargeIn: $("bargein").checked, textHint: $("hint").checked } });
    session.on("state", e => setState(e.state));
    session.on("log", e => logLine(e.text));
    session.on("metrics", showMetrics);
    session.on("user", e => { $("user").dataset.speaking = String(e.speaking); $("user-text").textContent = e.speaking ? "you are speaking" : "microphone open"; });
    session.on("level", e => { $("level").style.width = Math.round(Math.min(1, e.level) * 100) + "%"; });
    session.on("caption", e => { bubble(e.text, e.final ? BUBBLE.afterS : BUBBLE.idleS); app.captions.push({ at: performance.now(), ...e }); });
    session.on("error", e => { status(e.message, "error"); if (e.fatal) stop(); });
    status("Opening the microphone…");
    await session.start();
    if (!running) return;
    status("Listening. Speak, then wait: it answers after you stop. Esc or a tap on the avatar stops it speaking.", "ok");
    $("user-text").textContent = "microphone open";
    logLine(`graph: reply → mix → ${LOOKAHEAD * 1000} ms delay → fade → speakers; start buffer ${START_BUFFER_S * 1000} ms; output latency ${Math.round(player.latency * 1000)} ms; context ${context.sampleRate} Hz`);
    $("start").textContent = "Stop"; $("interrupt").disabled = false;
  } catch (error) {
    console.warn(error);
    stop();
    status(String(error?.message || error), "error");
  } finally { $("start").disabled = !canStart(); }
}

$("start").addEventListener("click", start);
const interrupt = () => app.session?.interrupt("user");
$("interrupt").addEventListener("click", interrupt);
$("stage").addEventListener("click", interrupt);
addEventListener("keydown", e => { if (e.key === "Escape") interrupt(); });
$("mouth").addEventListener("change", () => app.player?.setDriver(driverOf()));
$("silence").addEventListener("change", () => app.mic?.setSilence(+$("silence").value / 1000));
$("bargein").addEventListener("change", () => app.session?.setOption("bargeIn", $("bargein").checked));
$("hint").addEventListener("change", () => app.session?.setOption("textHint", $("hint").checked));
$("forget").addEventListener("click", async () => {
  if (running) return;
  // The loaded model keeps running from memory; only the stored copy goes.
  await deleteCachedModel();
  await runChecks();
  $("start").textContent = startLabel();
  status(model.connected ? "The stored copy was deleted. The model stays loaded until this tab is closed." : "The stored copy was deleted.");
});
addEventListener("pagehide", stop);
app.start = start; app.stop = stop;

// ---- the face. Another avatar is loaded in place: a reload would throw the loaded model away.
async function showAvatar(p) {
  app.ready = false; $("start").disabled = true; $("avatar").disabled = true;
  try {
    app.stage?.destroy(); app.stage = null;
    app.stage = await createStage($("stage"), { persona: p, quality, onProgress: f => status(`Loading ${p.name}… ${Math.round(f * 100)} %`) });
    persona = p;
    if (!edited) $("instructions").value = instructionsFor(p);
    app.ready = true; app.error = null;
    return true;
  } catch (error) {
    app.error = String(error?.message || error);
    status(error?.code === "webgl2" ? "This browser has no WebGL 2, which the avatar needs." : `The avatar could not be loaded: ${app.error}`, "error");
    return false;
  } finally { $("avatar").disabled = false; }
}
const invite = () => {
  $("start").textContent = startLabel(); $("start").disabled = !canStart();
  if (canStart()) status(model.connected ? "Press Start and speak." : "Nothing has been downloaded. Press the button to fetch the model and start; the browser will then ask for the microphone.");
  else status("The model cannot run in this browser (see above). Nothing was downloaded. The avatar itself works: the other examples do not need WebGPU.", "error");
};
$("avatar").addEventListener("change", async () => {
  if (running) return;
  const u = new URL(location.href); u.searchParams.set("avatar", $("avatar").value); history.replaceState(null, "", u.href);
  if (await showAvatar(personaOf($("avatar").value))) invite();
});

const [shown] = await Promise.all([showAvatar(persona), runChecks()]);
app.checked = true;
if (shown) invite();
