// Lip sync from the reply audio alone, for voices that give no text timings (speech-to-speech models).
//
//   import { createVisemeSource, VISEME_DRIVER } from "./visemes.js";
//   const visemes = await createVisemeSource(audioContext, mix);          // mix: the node the reply audio plays into, BEFORE the delay
//   viewer.attachAudio(mix, { driver: VISEME_DRIVER, lookahead: LOOKAHEAD + outputLatency, startTime: 0 });
//   visemes.cut();                                                        // an interruption: the mouth lets go now
//
// How it reaches the viewer. The viewer takes mouth input three ways: character timings / phones / a viseme track for its "timed"
// driver (setTrack: replaces the whole track and restarts the mouth's release each call, so it is no good for a 60 Hz feed),
// setControls (manual values: they override everything, expressions included, and are not eased), and a registered DRIVER
// (OpenAvatarViewer.registerDriver(name, factory)): update(dt, out) writes the speech weights each picture frame, and the viewer
// applies its own release, clamps and expression layers on top. This module registers such a driver, "audio-visemes".
//
// The analysis runs in an AudioWorklet (viseme-worklet.js, a file) on the signal before the playout delay; its frames carry context
// time; the driver reads them at the time the viewer says is being HEARD (source.mediaTime(), which already subtracts the delay
// line and the output latency), through a centred window (viseme-core.js: createVisemeMixer). A frame is on the page about 20-40 ms
// after the middle of its window; the playout delay is 120 ms; so the read-out has 60 ms or more of look-ahead to smooth with.
// If the worklet cannot start, the driver falls back to the viewer's own loudness driver: she still moves her mouth.
import { OpenAvatarViewer } from "../../viewer/openavatar-viewer.js";
import { createVisemeMixer, OCULUS, N_VISEMES, SIL, TO_VIEWER, topViseme } from "./viseme-core.js";

export const VISEME_DRIVER = "audio-visemes";
export const WORKLET_URL = new URL("./viseme-worklet.js", import.meta.url).href;
export const WORKLET_NAME = "voice-visemes";
export const MODEL_URL = new URL("./vendor/headaudio/dist/model-en-mixed.bin", import.meta.url).href;
export { OCULUS, topViseme };

/** node → the frame hub of the viseme source listening to it. The driver finds its frames through the node it is attached to. */
const hubs = new WeakMap();
const withWorklet = new WeakSet();

/**
 * Start the analysis of `node`'s signal.
 * @param {AudioContext} audioContext
 * @param {AudioNode} node    the mix node (before the delay line)
 * @param {{ modelUrl?: string, workletUrl?: string, processorOptions?: object, fetch?: typeof fetch }} [o]
 * @returns {Promise<VisemeSource>}
 */
export async function createVisemeSource(audioContext, node, o = {}) {
  const hub = { frames: [], cutAt: -Infinity, prior: null, stats: { frames: 0, messages: 0, delaySumS: 0, delayMaxS: 0, lastDelayS: 0, speech: 0 }, listeners: new Set(), last: null };
  if (!withWorklet.has(audioContext)) { await audioContext.audioWorklet.addModule(o.workletUrl || WORKLET_URL); withWorklet.add(audioContext); }
  const worklet = new AudioWorkletNode(audioContext, WORKLET_NAME, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: "explicit", channelInterpretation: "speakers", processorOptions: o.processorOptions || {} });
  const ready = new Promise((resolve, reject) => {
    worklet.port.onmessage = e => {
      const m = e.data;
      if (m.type === "ready") resolve();
      else if (m.type === "error") reject(new Error(m.message));
      else if (m.type === "frames") {
        // How late the newest frame is: the context's clock now against the middle of the frame's window.
        const newest = m.frames[m.frames.length - 1], delay = audioContext.currentTime - newest.t, s = hub.stats;
        s.messages++; s.frames += m.frames.length; s.delaySumS += delay; s.lastDelayS = delay; if (delay > s.delayMaxS) s.delayMaxS = delay;
        for (const f of m.frames) { if (f.t <= hub.cutAt) continue; if (f.active && f.p) s.speech++; hub.frames.push(f); hub.last = f; }
        const drop = audioContext.currentTime - 1.5; while (hub.frames.length && hub.frames[0].t < drop) hub.frames.shift();
        for (const fn of hub.listeners) { try { fn(m.frames); } catch (error) { console.error("[voice-to-voice] a viseme listener threw", error); } }
      }
    };
  });
  const response = await (o.fetch || fetch)(o.modelUrl || MODEL_URL);
  if (!response.ok) throw new Error(`The viseme model could not be loaded (HTTP ${response.status}).`);
  const buffer = await response.arrayBuffer();
  worklet.port.postMessage({ type: "model", buffer }, [buffer]);
  await ready;
  node.connect(worklet);
  // The worklet writes no output; a muted connection to the destination keeps it pulled in every browser (as the capture worklet).
  const sink = audioContext.createGain(); sink.gain.value = 0; worklet.connect(sink); sink.connect(audioContext.destination);
  hubs.set(node, hub);
  /** @typedef {Object} VisemeSource */
  return {
    node: worklet, hub,
    /** Frames still held (the last 1.5 s). */
    get frames() { return hub.frames; },
    /** { frames, messages, meanDelayMs, maxDelayMs, lastDelayMs }: delay = page time behind the middle of a frame's window. */
    get stats() { const s = hub.stats; return { frames: s.frames, speechFrames: s.speech, messages: s.messages, meanDelayMs: s.messages ? 1000 * s.delaySumS / s.messages : null, maxDelayMs: 1000 * s.delayMaxS, lastDelayMs: 1000 * s.lastDelayS }; },
    resetStats() { Object.assign(hub.stats, { frames: 0, messages: 0, delaySumS: 0, delayMaxS: 0, lastDelayS: 0, speech: 0 }); },
    /** The newest frame's nearest viseme (debug read-out). */
    get current() { return hub.last ? topViseme(hub.last) : "sil"; },
    /** An interruption: every frame up to now is dropped and the mouth goes to rest (the viewer eases it). */
    cut(at = audioContext.currentTime) { hub.cutAt = at; hub.frames.length = 0; hub.last = null; },
    /** A prior over the 15 visemes from the reply's text (see createTextHint), or null. A hint only: it re-weights, it cannot time. */
    setPrior(prior) { hub.prior = prior || null; },
    on(fn) { hub.listeners.add(fn); return () => hub.listeners.delete(fn); },
    destroy() { try { node.disconnect(worklet); } catch { /* gone */ } try { worklet.disconnect(); sink.disconnect(); } catch { /* gone */ } worklet.port.onmessage = null; if (hubs.get(node) === hub) hubs.delete(node); hub.listeners.clear(); },
  };
}

// The driver. One instance per viewer; it finds the hub of the node the viewer was attached to.
OpenAvatarViewer.registerDriver(VISEME_DRIVER, env => {
  let src = null, hub = null, fallback = null, seen = -Infinity;
  const mixer = createVisemeMixer({ index: env.index, Ks: env.Ks, visemeWeights: OpenAvatarViewer.VISEME_WEIGHTS });
  const loud = () => { if (!fallback) { fallback = OpenAvatarViewer.makeDriver("loudness", env); if (src) fallback.attach(src); } return fallback; };
  const weighted = new Float32Array(N_VISEMES), shape = new Float32Array(env.Ks);
  let cut = false, gate = 1;
  // The mouth is the viewer's loudness driver (it opens and shuts crisply with each syllable, which is what reads as speech), and the
  // audio visemes only colour it: rounded lips on o/u sounds, spread lips on e/i, lips pressed shut on p/b/m. The earlier design let the
  // visemes set the whole pose; the classifier is too unsure for that and the mouth hung half open between syllables (measured live:
  // median jaw 0.26 against 0.07 for loudness), which looked like mumbling.
  const iOO = env.index("oo"), iEE = env.index("ee"), iPress = env.index("press"), iWide = env.index("wide"), iAh = env.index("ah"), iMid = env.index("mid");
  const TINT = { oo: 0.55, ee: 0.4, press: 1, pressFrom: 0.5 };
  return {
    name: VISEME_DRIVER,
    attach(s) { src = s; hub = hubs.get(s.node) || null; mixer.clear(); seen = -Infinity; if (fallback) fallback.attach(s); },
    detach() { src = null; hub = null; mixer.clear(); if (fallback) fallback.detach(); },
    get speaking() { return fallback ? fallback.speaking : false; },
    get level() { return fallback ? fallback.level : 0; },
    get beat() { return fallback ? fallback.beat || 0 : 0; }, get settle() { return fallback ? fallback.settle || 0 : 0; },
    get usingFallback() { return !hub; },
    update(dt, out) {
      if (src && !hub) hub = hubs.get(src.node) || null;             // the source may be created after the viewer was attached
      if (!src || !hub || !src.hasClock) { loud().update(dt, out); return; }
      const lead = env.settings().lead; if (typeof lead === "number") mixer.settings.lead = lead;
      if (hub.cutAt > seen) { mixer.clear(); seen = hub.cutAt; cut = true; gate = 0; }
      const frames = hub.frames, newest = mixer.newest;
      if (frames.length && frames[frames.length - 1].t > newest) {
        let i = frames.length - 1; while (i > 0 && frames[i - 1].t > newest) i--;
        const fresh = frames.slice(i);
        if (hub.prior) for (const f of fresh) { if (!f.p || f.hinted) continue; let sum = 0; for (let v = 0; v < N_VISEMES; v++) { weighted[v] = f.p[v] * hub.prior[v]; sum += weighted[v]; } if (sum > 0) { for (let v = 0; v < N_VISEMES; v++) f.p[v] = weighted[v] / sum; f.hinted = true; } }
        mixer.push(fresh);
      }
      loud().update(dt, out);                                         // the base: jaw and opening from loudness
      // An interruption: the loudness driver only notices as its own smoothing decays (measured: the mouth took 292 ms to shut). So the
      // mouth is shut at the cut and released by the first speech frame of the audio that comes after it.
      if (cut) { const f = hub.last; if (f && f.active && f.t > hub.cutAt + 0.03) cut = false; }
      gate += ((cut ? 0 : 1) - gate) * Math.min(1, dt / 0.04);
      if (gate < 0.999) for (let i = 0; i < out.length; i++) out[i] *= gate;
      if (!src.playing() || cut) return;
      mixer.read(src.mediaTime(), shape);
      // how open the loudness driver has the mouth right now (0..1): the tint follows it, so the lips rest when the mouth does
      const open = Math.min(1, ((iWide >= 0 ? out[iWide] : 0) + 0.8 * (iAh >= 0 ? out[iAh] : 0) + 0.5 * (iMid >= 0 ? out[iMid] : 0)) / 0.45);
      if (iOO >= 0) out[iOO] = Math.min(1, out[iOO] + TINT.oo * shape[iOO] * open);
      if (iEE >= 0) out[iEE] = Math.min(1, out[iEE] + TINT.ee * shape[iEE] * open);
      if (iPress >= 0 && shape[iPress] > TINT.pressFrom) {             // a confident p/b/m: shut the lips over whatever the loudness says
        const shut = Math.min(1, (shape[iPress] - TINT.pressFrom) / (1 - TINT.pressFrom)) * TINT.press;
        for (let i = 0; i < out.length; i++) if (i !== iPress) out[i] *= 1 - shut;
        out[iPress] = Math.max(out[iPress], shut);
      }
    },
    debug: () => ({ frames: mixer.frames.length, newest: mixer.newest, fallback: !hub }),
  };
});

// ------------------------------------------------------------------ the text as a hint

/** ARPAbet phone → Oculus viseme ids (HeadAudio's grouping). */
const PHONE_TO_OCULUS = (() => {
  const t = { AA: "aa", AE: "aa", AH: "E", AO: "O", AW: "aa U", AY: "aa I", EH: "E", ER: "E RR", EY: "E I", IH: "I", IY: "I", OW: "O U", OY: "O I", UH: "U", UW: "U", P: "PP", B: "PP", M: "PP", F: "FF", V: "FF", TH: "TH", DH: "TH",
    T: "DD", D: "DD", K: "kk", G: "kk", N: "nn", NG: "nn", S: "SS", Z: "SS", SH: "SS CH", ZH: "SS CH", HH: "SS", CH: "CH SS", JH: "CH SS", R: "RR", L: "RR", Y: "RR I", W: "RR U" };
  return Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v.split(" ").map(n => OCULUS.indexOf(n))]));
})();

/**
 * The reply's text deltas as a prior for the visemes. Speech-to-speech models send their text with no timestamps and well ahead of
 * the audio, so it cannot place a mouth shape in time. What it can say is which sounds are due about now: the words around the
 * estimated position (speech heard so far × a speaking rate) become a bag of visemes; visemes not in the bag are weighted down.
 * @param {{ charsPerSecond?: number, windowChars?: number, absent?: number }} [o]
 */
export function createTextHint(o = {}) {
  const rate = o.charsPerSecond ?? 15, span = o.windowChars ?? 24, absent = o.absent ?? 0.35;
  let text = "";
  return {
    get text() { return text; },
    push(delta) { text += String(delta || ""); },
    reset() { text = ""; },
    /** The prior at `speechS` seconds of speech heard since the reply began, or null when there is no text around that point. */
    prior(speechS) {
      const centre = speechS * rate, from = Math.max(0, Math.floor(centre - span)), to = Math.min(text.length, Math.ceil(centre + span));
      if (to <= from) return null;
      // whole words only
      let a = from; while (a > 0 && /\S/.test(text[a - 1])) a--;
      let b = to; while (b < text.length && /\S/.test(text[b])) b++;
      const words = text.slice(a, b).toLowerCase().match(/[a-z']+/g); if (!words || !words.length) return null;
      const prior = new Float32Array(N_VISEMES).fill(absent); prior[SIL] = 1;
      for (const w of words) for (const ph of OpenAvatarViewer.wordToPhones(w) || []) { const ids = PHONE_TO_OCULUS[String(ph.p ?? ph.phone ?? ph).replace(/[0-9]/g, "")]; if (ids) for (const i of ids) prior[i] = 1; }
      return prior;
    },
  };
}

export { TO_VIEWER };
