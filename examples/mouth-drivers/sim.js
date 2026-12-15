// The three mouth drivers on one clip, off line: what each would put on the speech controls at every picture frame, were the clip
// played through a page's audio graph (mix → 0.12 s delay → speakers). No viewer on screen and no Web Audio: the viewer's own
// drivers are run through OpenAvatarViewer.makeDriver against a stand-in source that serves the clip's samples as an analyser
// would, and the audio-viseme path is the same analyser and mixer that ../voice-to-voice runs in its worklet and page.
// Used by the page (page.js), by the command line (compare.mjs) and by the tests. Pure: it runs in a browser and under Node.
//
//   timed      the true per-character timings (the reference: what a text-to-speech voice that reports timings gives you)
//   loudness   the viewer's audio-only driver (what the viewer does when it has sound and nothing else)
//   visemes    ../voice-to-voice/viseme-core.js: HeadAudio features and prototypes, soft shares, centred read-out
//
// Time base: `times[i]` is the HEARD time of picture frame i (seconds of the clip). Each driver is asked for the mouth it shows at the
// moment that sample of the clip is in the listener's ear, with only the sound it could have seen by then.
import { VisemeAnalyser, createVisemeMixer, HOP_S, OCULUS, topViseme } from "../voice-to-voice/viseme-core.js";

/** The speech controls of the shipped avatars, in rig order (avatars/<id>/<quality>.bin header: rig.controls[0 .. Ks)). */
export const SPEECH_CONTROLS = Object.freeze(["ah", "wide", "oo", "ee", "mid", "smile", "press"]);
/** The five opening shapes (the viewer's OPEN_CTL). */
export const OPEN_CONTROLS = Object.freeze(["wide", "ah", "ee", "oo", "mid"]);

/**
 * @param {Object} o
 * @param {Float32Array} o.pcm           mono, at o.sampleRate (the rate the "context" runs at; resample the clip first)
 * @param {number} o.sampleRate
 * @param {Array<{ char: string, start: number, end: number }>} [o.timings]
 * @param {any} o.viewer                 the OpenAvatarViewer export (makeDriver, VISEME_WEIGHTS)
 * @param {ReturnType<import("../voice-to-voice/viseme-core.js").parseModel>} o.model
 * @param {number} [o.fps]               picture frames per second (60)
 * @param {number} [o.lookahead]         the playout delay (0.12)
 * @param {number} [o.messageDelayS]     worklet → page delivery of a viseme frame (0.02: a picture frame, pessimistic)
 * @param {readonly string[]} [o.controls]
 * @param {object} [o.analyser]          VisemeAnalyser options  @param {object} [o.mixer]  mixer settings
 * @param {string[]} [o.drivers]         default all three
 */
export function simulateDrivers(o) {
  const fps = o.fps ?? 60, lookahead = o.lookahead ?? 0.12, delay = o.messageDelayS ?? 0.02, sr = o.sampleRate, pcm = o.pcm;
  const controls = o.controls || SPEECH_CONTROLS, Ks = controls.length, index = n => controls.indexOf(n);
  const preset = JSON.parse(JSON.stringify(o.viewer.DEFAULT_PRESET.driver));
  const env = { controls: [...controls], Ks, index, settings: () => preset };
  const duration = pcm.length / sr, n = Math.ceil((duration + 0.5) * fps), dt = 1 / fps;
  const want = o.drivers || ["timed", "loudness", "visemes"], tracks = {}, times = new Float32Array(n);
  for (let i = 0; i < n; i++) times[i] = i * dt;                    // heard time

  // The viewer's source object (makeSource in the viewer): an analyser on the signal BEFORE the delay, the context's clock, and how
  // long after the analyser's newest sample the sound is heard.
  const makeSource = () => {
    const src = { now: 0, sr, buf: new Float32Array(2048), hasClock: true, fixedLookahead: true, lead: () => lookahead, playing: () => true,
      mediaTime: () => src.now - lookahead,
      analyser: { getFloatTimeDomainData(buf) { const end = Math.round(src.now * sr), start = end - buf.length; for (let i = 0; i < buf.length; i++) { const k = start + i; buf[i] = k >= 0 && k < pcm.length ? pcm[k] : 0; } } } };
    return src;
  };
  const run = (name, data) => {
    const driver = o.viewer.makeDriver(name, env), src = makeSource(), out = new Float32Array(Ks), rows = [];
    if (driver.setData) driver.setData(data || null);
    driver.attach(src);
    // The context clock starts one lookahead before the first heard frame, so that a driver's queue is warm when the clip starts.
    for (let k = -Math.round(lookahead * fps) - 30; k < n; k++) { src.now = k * dt + lookahead; out.fill(0); driver.update(dt, out); if (k >= 0) rows.push(Float32Array.from(out, v => Math.min(1, Math.max(0, v)))); }
    return rows;
  };
  if (want.includes("timed")) tracks.timed = run("timed", { timings: o.timings || [] });
  if (want.includes("loudness")) tracks.loudness = run("loudness", null);

  let frames = [];
  if (want.includes("visemes")) {
    const analyser = new VisemeAnalyser({ sampleRate: sr, ...(o.analyser || {}) });
    analyser.setModel(o.model);
    for (let p = 0; p < pcm.length + sr * 0.3; p += 128) { const block = new Float32Array(128); if (p < pcm.length) block.set(pcm.subarray(p, Math.min(pcm.length, p + 128))); analyser.process(block, frames); }
    // A frame reaches the page when its window has ended (centre + half a window) plus the delivery delay.
    const ready = frames.map(f => f.t + HOP_S + delay), mixer = createVisemeMixer({ index, Ks, visemeWeights: o.viewer.VISEME_WEIGHTS, settings: o.mixer }), rows = [];
    let next = 0; const out = new Float32Array(Ks);
    for (let i = 0; i < n; i++) {
      const now = times[i] + lookahead;                              // the context time at which heard time times[i] is drawn
      const batch = []; while (next < frames.length && ready[next] <= now) batch.push(frames[next++]);
      mixer.push(batch); mixer.read(times[i], out); rows.push(Float32Array.from(out));
    }
    tracks.visemes = rows;
  }
  return { times, fps, controls: [...controls], tracks, frames, duration };
}

/** How open the mouth is, from a row of speech controls: the sum of the five opening shapes less the lip press, 0..1. The viewer's own
 * notes reason in this quantity ("a visible opening needs a total of 0.4 or more"). */
export function openness(row, controls = SPEECH_CONTROLS) {
  let s = 0; for (const n of OPEN_CONTROLS) { const i = controls.indexOf(n); if (i >= 0) s += row[i]; }
  const p = controls.indexOf("press"); if (p >= 0) s -= row[p];
  return s < 0 ? 0 : s > 1 ? 1 : s;
}
/** Jaw drop alone: wide + 0.8 ah (the two shapes that lower the chin; at weight 1, ah lowers it about two thirds as far as wide). */
export function jaw(row, controls = SPEECH_CONTROLS) { const w = controls.indexOf("wide"), a = controls.indexOf("ah"); return Math.min(1, (w >= 0 ? row[w] : 0) + 0.8 * (a >= 0 ? row[a] : 0)); }

export function pearson(a, b) {
  const n = Math.min(a.length, b.length); let sa = 0, sb = 0;
  for (let i = 0; i < n; i++) { sa += a[i]; sb += b[i]; }
  const ma = sa / n, mb = sb / n; let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { const x = a[i] - ma, y = b[i] - mb; num += x * y; da += x * x; db += y * y; }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

/** The lag (seconds, positive = `b` is LATER than `a`) at which the two series correlate best, within ±maxS, and that correlation. */
export function bestLag(a, b, fps, maxS = 0.2) {
  const max = Math.round(maxS * fps); let best = { lag: 0, r: -2 };
  for (let k = -max; k <= max; k++) {
    const x = [], y = [];
    for (let i = 0; i < a.length; i++) { const j = i + k; if (j >= 0 && j < b.length) { x.push(a[i]); y.push(b[j]); } }
    const r = pearson(x, y); if (r > best.r) best = { lag: k / fps, r };
  }
  return best;
}

/** Upward crossings of `level` after at least `quietS` below it: the moments the mouth opens for a phrase. Interpolated, in seconds. */
export function onsets(series, fps, level = 0.2, quietS = 0.12) {
  const out = []; let quiet = Infinity;
  for (let i = 1; i < series.length; i++) {
    if (series[i - 1] < level) quiet += 1 / fps; else quiet = 0;
    if (series[i - 1] < level && series[i] >= level && quiet >= quietS) out.push((i - 1 + (level - series[i - 1]) / (series[i] - series[i - 1])) / fps);
  }
  return out;
}

/** For each onset of the reference, the candidate's nearest onset within ±windowS: the lags (seconds, positive = candidate later), and how many had none. */
export function onsetLags(ref, cand, windowS = 0.2) {
  const lags = []; let missed = 0;
  for (const t of ref) { let best = null; for (const u of cand) if (Math.abs(u - t) <= windowS && (best === null || Math.abs(u - t) < Math.abs(best - t))) best = u; if (best === null) missed++; else lags.push(best - t); }
  return { lags, missed };
}

/** Agreement of a candidate track with the reference: correlations of the opening and the jaw, the best lag, onset lags, and the
 * mean absolute difference of the opening. */
export function compareTracks(sim, refName, candName) {
  const ref = sim.tracks[refName], cand = sim.tracks[candName], c = sim.controls;
  const oa = ref.map(r => openness(r, c)), ob = cand.map(r => openness(r, c)), ja = ref.map(r => jaw(r, c)), jb = cand.map(r => jaw(r, c));
  const lag = bestLag(oa, ob, sim.fps), on = onsetLags(onsets(oa, sim.fps), onsets(ob, sim.fps));
  const sorted = on.lags.slice().sort((x, y) => x - y), q = p => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : null);
  let mad = 0; for (let i = 0; i < oa.length; i++) mad += Math.abs(oa[i] - ob[i]);
  // per-control correlation, and how often the lips are pressed together (a closure) where the reference has them pressed
  const per = {}; for (const name of c) { const i = c.indexOf(name); per[name] = pearson(ref.map(r => r[i]), cand.map(r => r[i])); }
  return { opennessR: pearson(oa, ob), jawR: pearson(ja, jb), bestLagS: lag.lag, bestLagR: lag.r, meanAbsDiff: mad / oa.length,
    onsets: { reference: onsets(oa, sim.fps).length, candidate: onsets(ob, sim.fps).length, matched: on.lags.length, missed: on.missed, medianS: q(0.5), p10S: q(0.1), p90S: q(0.9), lags: on.lags },
    perControl: per };
}

/** A mono 16-bit PCM WAV file → { pcm: Float32Array, sampleRate }. */
export function decodeWav(arrayBuffer) {
  const v = new DataView(arrayBuffer); let p = 12, fmt = null, data = null;
  while (p + 8 <= v.byteLength) {
    const id = String.fromCharCode(v.getUint8(p), v.getUint8(p + 1), v.getUint8(p + 2), v.getUint8(p + 3)), size = v.getUint32(p + 4, true);
    if (id === "fmt ") fmt = { format: v.getUint16(p + 8, true), channels: v.getUint16(p + 10, true), rate: v.getUint32(p + 12, true), bits: v.getUint16(p + 22, true) };
    else if (id === "data") data = { at: p + 8, size: Math.min(size, v.byteLength - p - 8) };
    p += 8 + size + (size & 1);
  }
  if (!fmt || !data || fmt.format !== 1 || fmt.bits !== 16) throw new Error("decodeWav: 16-bit PCM only");
  const n = Math.floor(data.size / 2 / fmt.channels), pcm = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let c = 0; c < fmt.channels; c++) s += v.getInt16(data.at + (i * fmt.channels + c) * 2, true); pcm[i] = s / fmt.channels / 32768; }
  return { pcm, sampleRate: fmt.rate };
}

/** ARPAbet phone → Oculus viseme, by HeadAudio's own grouping. Diphthongs score as either half. */
export const PHONE_VISEMES = {
  AA: ["aa"], AE: ["aa"], AH: ["E"], AO: ["O"], AW: ["aa", "U"], AY: ["aa", "I"], EH: ["E"], ER: ["E", "RR"], EY: ["E", "I"], IH: ["I"], IY: ["I"], OW: ["O", "U"], OY: ["O", "I"], UH: ["U"], UW: ["U"],
  P: ["PP"], B: ["PP"], M: ["PP"], F: ["FF"], V: ["FF"], TH: ["TH"], DH: ["TH"], T: ["DD"], D: ["DD"], K: ["kk"], G: ["kk"], N: ["nn"], NG: ["nn"],
  S: ["SS"], Z: ["SS"], SH: ["SS", "CH"], ZH: ["SS", "CH"], HH: ["SS"], CH: ["CH", "SS"], JH: ["CH", "SS"], R: ["RR"], L: ["RR"], Y: ["RR", "I"], W: ["RR", "U"],
};
const VOWELS = new Set(["aa", "E", "I", "O", "U"]);

/**
 * How the analyser's frames agree with the phones the timings give: the share of speech frames whose nearest viseme is the phone's
 * (exact), whose three nearest include it (top3), that are a vowel where the phone is a vowel and a consonant where it is a
 * consonant (vowelOrConsonant), and that the analyser took for silence (gatedAsSilence).
 * @param {Array<object>} frames   simulateDrivers().frames   @param {Array<{ char: string, start: number, end: number }>} timings
 * @param {any} viewer             the OpenAvatarViewer export (timingsToPhones)
 */
export function frameAccuracy(frames, timings, viewer) {
  const phones = viewer.timingsToPhones(timings).filter(p => p.phone !== "SIL");
  let n = 0, exact = 0, top3 = 0, cls = 0, gated = 0;
  for (const f of frames) {
    const ph = phones.find(p => f.t >= p.start && f.t < p.end); if (!ph) continue;
    const want = PHONE_VISEMES[String(ph.phone).replace(/[0-9]/g, "")]; if (!want) continue;
    n++;
    if (!f.active || !f.p) { gated++; continue; }
    const got = topViseme(f), order = [...f.p.keys()].sort((a, b) => f.p[b] - f.p[a]).slice(0, 3).map(i => OCULUS[i]);
    if (want.includes(got)) exact++;
    if (want.some(w => order.includes(w))) top3++;
    if (got !== "sil" && VOWELS.has(got) === VOWELS.has(want[0])) cls++;
  }
  const share = x => (n ? x / n : 0);
  return { frames: n, exact: share(exact), top3: share(top3), vowelOrConsonant: share(cls), gatedAsSilence: share(gated) };
}
