// The page: one recorded line, three copies of one avatar, each mouth moved by a different driver, and the numbers that
// compare them. Everything is computed here by sim.js (the same code as `node compare.mjs` and the tests): no server.
//
// Address options (all optional):
//   avatar=iris|sofia|marcus|nova|nami     the face (three copies of it)
//   clip=iris|sofia|marcus|nova|nami       the recorded line (default: the avatar's own, ../../media/samples/<id>.wav + .json)
//   quality=small|tiny|full                the model size (default small: there are three on the page)
//
// `window.mouthDrivers` holds what the page worked out (stats, accuracy, duration) and show(t), pick(), opennessAt(t) for the
// tests and for the console.
import { OpenAvatarViewer } from "../../viewer/openavatar-viewer.js";
import { createStage, QUALITIES } from "../voice-to-voice/stage.js";
import { PERSONAS, personaOf } from "../voice-to-voice/personas.js";
import { resample } from "../voice-to-voice/resample.js";
import { parseModel } from "../voice-to-voice/viseme-core.js";
import { MODEL_URL } from "../voice-to-voice/visemes.js";
import { simulateDrivers, compareTracks, decodeWav, openness, frameAccuracy } from "./sim.js";

const $ = id => document.getElementById(id), q = new URLSearchParams(location.search);
const api = (window.mouthDrivers = { ready: false, error: null, playing: false, time: 0, clip: null, stats: null, accuracy: null, duration: 0, stages: {}, context: null, output: null });
const NAMES = ["timed", "visemes", "loudness"], LABELS = { timed: "timed", visemes: "shapes from audio", loudness: "loudness" };
/** Closer than the viewer's default framing (below 1 is closer): the mouth is what there is to see. */
const ZOOM = 0.72;
const RATE = 48000;                                                 // the audio context's rate; the drivers are simulated at it
const css = getComputedStyle(document.documentElement), COLOURS = Object.fromEntries(NAMES.map(n => [n, css.getPropertyValue("--" + n).trim() || "#fff"]));
const status = (text, kind = "") => { $("status").textContent = text; $("status").dataset.kind = kind; };

const persona = personaOf(q.get("avatar"));
const quality = QUALITIES.includes(q.get("quality")) ? q.get("quality") : "small";
for (const p of PERSONAS) { $("avatar").add(new Option(p.name, p.id)); $("clip").add(new Option(`${p.name}'s line`, p.id)); }
$("avatar").value = persona.id;
$("clip").value = PERSONAS.some(p => p.id === q.get("clip")) ? q.get("clip") : persona.id;
// Another face is three new models: a fresh page, with that avatar's own line.
$("avatar").addEventListener("change", () => { const u = new URL(location.href); u.searchParams.set("avatar", $("avatar").value); u.searchParams.delete("clip"); location.href = u.href; });

// ---- what is on show: the clip, its three simulated tracks, and where in it we are
let sim = null, open = null, pcm = null, now = 0;
const frameAt = t => Math.min(sim.times.length - 1, Math.max(0, Math.round(t * sim.fps)));

const plot = $("plot"), g = plot.getContext("2d");
function draw() {
  // The canvas is sized to its box in device pixels, so the lines stay sharp on any screen.
  const dpr = Math.min(2, devicePixelRatio || 1), W = Math.max(200, Math.round(plot.clientWidth * dpr)), H = Math.max(80, Math.round(plot.clientHeight * dpr));
  if (plot.width !== W || plot.height !== H) { plot.width = W; plot.height = H; }
  g.clearRect(0, 0, W, H);
  if (!sim) return;
  // The top band is kept for the three names, so that no line runs under them.
  const pad = 8 * dpr, top = 28 * dpr, x = t => (t / sim.duration) * W, y = v => H - pad - v * (H - pad - top);
  g.strokeStyle = "rgba(236, 236, 242, .12)"; g.lineWidth = dpr;                                    // shut and wide open
  for (const v of [0, 1]) { g.beginPath(); g.moveTo(0, y(v)); g.lineTo(W, y(v)); g.stroke(); }
  for (const n of ["loudness", "visemes", "timed"]) {                                               // the reference is drawn last, on top
    g.beginPath(); g.strokeStyle = COLOURS[n]; g.lineWidth = (n === "timed" ? 1.8 : 1.4) * dpr; g.lineJoin = "round";
    open[n].forEach((v, i) => { const px = x(sim.times[i]); if (i) g.lineTo(px, y(v)); else g.moveTo(px, y(v)); });
    g.stroke();
  }
  g.fillStyle = "#8fb0ff"; g.fillRect(x(now) - dpr, 0, 2 * dpr, H);
  g.font = `${12 * dpr}px ui-monospace, monospace`; g.textBaseline = "top";
  let lx = pad; for (const n of NAMES) { g.fillStyle = COLOURS[n]; g.fillText(LABELS[n], lx, pad); lx += g.measureText(LABELS[n]).width + 16 * dpr; }
}

/** Put every face at time t of the line (seconds): each viewer's speech controls are set by hand from its driver's track. */
function show(t) {
  if (!sim) return;
  now = Math.max(0, Math.min(sim.duration, t)); api.time = now;
  const i = frameAt(now);
  for (const n of NAMES) {
    const row = sim.tracks[n][i], viewer = api.stages[n]?.viewer;
    if (viewer) viewer.setControls(Object.fromEntries(sim.controls.map((c, j) => [c, row[j]])), { ignoreUnknown: true });
  }
  $("time").textContent = now.toFixed(2) + " s"; $("seek").value = String(now / sim.duration);
  draw();
}

// ---- the numbers
const ms = v => (v === null || v === undefined ? "–" : String(Math.round(v * 1000)));
const ROWS = [
  ["How well the opening follows it", "correlation: 1 is the same movement, 0 is unrelated", s => s.opennessR.toFixed(2)],
  ["Best lag, ms", "the shift at which they agree most; negative is early", s => (s.bestLagS ? `${ms(s.bestLagS)} (${s.bestLagR.toFixed(2)} there)` : "0")],
  ["Average difference in opening", "on a scale where 0 is shut and 1 is wide open", s => s.meanAbsDiff.toFixed(2)],
  ["Phrase starts matched", "the mouth opens after a pause within 0.2 s of the timed one", s => `${s.onsets.matched} of ${s.onsets.reference}`],
  ["Lag of those starts, ms", "median (10th to 90th percentile)", s => (s.onsets.matched ? `${ms(s.onsets.medianS)} (${ms(s.onsets.p10S)} to ${ms(s.onsets.p90S)})` : "–")],
  ["How well the jaw drop follows it", "correlation", s => s.jawR.toFixed(2)],
  ["Lips closing for p, b, m", "correlation of the lip-press shape", s => s.perControl.press.toFixed(2)],
  ["Right sound, frame by frame", "share of speech frames whose nearest shape is the one the text gives", (s, n, acc) => (n === "visemes" ? `${Math.round(acc.exact * 100)} %` : "names no sounds")],
];
function fillTable(stats, acc) {
  const body = $("numbers").tBodies[0]; body.textContent = "";
  for (const [label, hint, value] of ROWS) {
    const row = body.insertRow(-1), first = row.insertCell(-1), small = document.createElement("small");
    small.textContent = hint; first.append(label, small);
    for (const n of ["visemes", "loudness"]) row.insertCell(-1).textContent = value(stats[n], n, acc);
  }
}

/** Moments worth a look: the widest timed opening, a timed lip closure inside speech, and where each driver is furthest from the reference. */
function pick() {
  const iPress = sim.controls.indexOf("press"), inSpeech = i => sim.times[i] > 0.3 && sim.times[i] < sim.duration - 0.3;
  const best = f => { let bi = 0, bv = -Infinity; for (let i = 0; i < sim.times.length; i++) { if (!inSpeech(i)) continue; const v = f(i); if (v > bv) { bv = v; bi = i; } } return +sim.times[bi].toFixed(3); };
  return [
    { label: "widest timed opening", t: best(i => open.timed[i]) },
    { label: "timed lip closure (p, b, m)", t: best(i => sim.tracks.timed[i][iPress]) },
    { label: "shapes from audio furthest from timed", t: best(i => Math.abs(open.visemes[i] - open.timed[i])) },
    { label: "loudness furthest from timed", t: best(i => Math.abs(open.loudness[i] - open.timed[i])) },
  ];
}

// ---- playing the line: the faces follow the audio clock less the output latency, which is what is in the ear
let source = null, raf = 0;
function stop() {
  const was = source; source = null;
  if (was) { was.onended = null; try { was.stop(); } catch { /* ended */ } }
  cancelAnimationFrame(raf); api.playing = false; $("play").textContent = "Play";
}
async function play() {
  if (source) return stop();
  const ctx = api.context || (api.context = new AudioContext({ sampleRate: RATE }));
  if (!api.output) { api.output = ctx.createGain(); api.output.connect(ctx.destination); }
  await ctx.resume();
  const buffer = ctx.createBuffer(1, pcm.length, RATE); buffer.copyToChannel(pcm, 0);
  const mine = (source = ctx.createBufferSource()); mine.buffer = buffer; mine.connect(api.output);
  // From where the slider stands, unless it stands at the end.
  const from = now < sim.duration - 0.25 ? now : 0, t0 = ctx.currentTime + 0.1;
  mine.start(t0, from); mine.onended = () => { if (source === mine) { stop(); show(sim.duration); } };
  api.playing = true; $("play").textContent = "Stop";
  const tick = () => { if (source !== mine) return; show(Math.max(from, from + ctx.currentTime - t0 - (ctx.outputLatency || ctx.baseLatency || 0))); raf = requestAnimationFrame(tick); };
  tick();
}

// ---- one line: fetch, decode, simulate the three drivers, compare
let model = null;
async function loadClip(id) {
  stop();
  const base = new URL(`../../media/samples/${id}`, import.meta.url).href;
  const [wav, meta] = await Promise.all([fetch(base + ".wav").then(r => { if (!r.ok) throw new Error(`${id}.wav: ${r.status}`); return r.arrayBuffer(); }), fetch(base + ".json").then(r => { if (!r.ok) throw new Error(`${id}.json: ${r.status}`); return r.json(); })]);
  const clip = decodeWav(wav);
  pcm = clip.sampleRate === RATE ? clip.pcm : resample(clip.pcm, clip.sampleRate, RATE);
  sim = simulateDrivers({ pcm, sampleRate: RATE, timings: meta.timings, viewer: OpenAvatarViewer, model });
  open = Object.fromEntries(NAMES.map(n => [n, sim.tracks[n].map(r => openness(r, sim.controls))]));
  const stats = { visemes: compareTracks(sim, "timed", "visemes"), loudness: compareTracks(sim, "timed", "loudness") };
  const accuracy = frameAccuracy(sim.frames, meta.timings, OpenAvatarViewer);
  Object.assign(api, { clip: id, stats, accuracy, duration: sim.duration });
  fillTable(stats, accuracy);
  $("clip-text").textContent = `“${meta.text}” (${sim.duration.toFixed(1)} s, ${personaOf(id).name}'s voice)`;
  show(pick()[0].t);                                                // start on a moment where the reference mouth is wide open
}

$("clip").addEventListener("change", async () => {
  const id = $("clip").value, u = new URL(location.href);
  u.searchParams.set("clip", id); history.replaceState(null, "", u.href);
  try { await loadClip(id); status(""); } catch (error) { status(`The line could not be loaded: ${error?.message || error}`, "error"); }
});
$("play").addEventListener("click", () => { play().catch(error => { stop(); status(`The line could not be played: ${error?.message || error}`, "error"); }); });
$("seek").addEventListener("input", () => { stop(); show(+$("seek").value * sim.duration); });
// The plot is a second slider: click or drag in it.
const scrub = e => { if (!sim) return; const r = plot.getBoundingClientRect(); stop(); show(((e.clientX - r.left) / r.width) * sim.duration); };
plot.addEventListener("pointerdown", e => { plot.setPointerCapture(e.pointerId); scrub(e); });
plot.addEventListener("pointermove", e => { if (plot.hasPointerCapture(e.pointerId)) scrub(e); });
addEventListener("resize", draw);
addEventListener("pagehide", stop);

try {
  status("Loading the line…");
  // The pronouncing dictionary first: with it the timed mouth is the one a page with a lexicon shows (spelling rules give other sounds).
  const [bin] = await Promise.all([fetch(MODEL_URL).then(r => { if (!r.ok) throw new Error(`the viseme model: ${r.status}`); return r.arrayBuffer(); }), OpenAvatarViewer.loadLexicon()]);
  model = parseModel(bin);
  await loadClip($("clip").value);
  // One viewer per driver, loaded one after another (the second and third come from the browser's cache). The behaviour module
  // is taken off: a head that breathes and glances about would hide what the mouths do differently.
  for (const [k, n] of NAMES.entries()) {
    const stage = (api.stages[n] = await createStage($("stage-" + n), { persona, quality, onProgress: f => status(`Loading ${persona.name}, ${k + 1} of 3… ${Math.round(f * 100)} %`) }));
    try { stage.behaviour.destroy(); } catch { /* none */ }
    // The viewer's own idle motion (sway, glances, blinks) goes too, so that the three pictures differ in the mouth and nowhere else.
    try { stage.viewer.setPreset({ idle: { enabled: false } }); stage.viewer.setPose({ zoom: ZOOM }); } catch { /* an older viewer */ }
    stage.canvas.setAttribute("aria-label", `${persona.name}, mouth driven by ${LABELS[n]}`);
    show(now);
  }
  $("play").disabled = false; $("seek").disabled = false;
  Object.assign(api, { ready: true, show, pick, play, stop, opennessAt: t => { const i = frameAt(t); return Object.fromEntries(NAMES.map(n => [n, +open[n][i].toFixed(3)])); } });
  status("");
} catch (error) {
  console.error(error);
  api.error = String(error?.message || error);
  status(error?.code === "webgl2" ? "This browser has no WebGL 2, which the avatar needs." : `The comparison could not be built: ${api.error}`, "error");
}
