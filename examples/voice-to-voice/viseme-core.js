// Lip sync from audio alone, the parts with no DOM and no Web Audio in them (they run in the AudioWorklet, on the page and in Node tests).
//
// Two halves:
//
//   VisemeAnalyser   sound → one frame every 16 ms: { t, db, active, p[15] }. The signal path is HeadAudio's, verbatim
//                    (vendor/headaudio, MIT, Mika Suominen): pre-emphasis, polyphase resampling to 16 kHz, 32 ms Hamming windows every
//                    16 ms, 40 mel bands → 12 liftered MFCCs → tanh, an energy gate, and Mahalanobis distances to ~39 Gaussian phoneme
//                    prototypes. What differs is the read-out: HeadAudio takes the nearest prototype and a majority vote over the last
//                    six frames (causal: an onset shows 50-100 ms late). Here every frame keeps a SOFT share for each of the 15 Oculus
//                    visemes, with its timestamp, and the smoothing is done later, centred, by the mixer: the playout delay (0.12 s)
//                    is lookahead that a causal vote throws away.
//   VisemeMixer      frames → the viewer's speech controls at a given heard time: a centred window over the frames, the Oculus
//                    visemes mapped onto the viewer's own viseme shapes (VISEME_WEIGHTS: the same table the timed driver uses), lips
//                    pressed for p/b/m, everything faded by how much speech there is.
//
// Times: the analyser counts seconds from its first input sample (`t` is the centre of the frame's window); the worklet adds the
// context time of that first sample, so frames carry context time and the mixer is read at context (heard) time.
import { Processor } from "./vendor/headaudio/modules/processor.mjs";
import * as P from "./vendor/headaudio/modules/parameters.mjs";

/** HeadAudio's viseme ids (its README's table), by index. */
export const OCULUS = Object.freeze(["aa", "E", "I", "O", "U", "PP", "SS", "TH", "DD", "FF", "kk", "nn", "RR", "CH", "sil"]);
export const N_VISEMES = P.MODEL_VISEMES_N, SIL = P.MODEL_VISEME_SIL, PP = 5;
/** Oculus viseme → the viewer's viseme name (viewer/openavatar-viewer.js VISEME_WEIGHTS). */
export const TO_VIEWER = Object.freeze({ aa: "aa", E: "eh", I: "ih", O: "oh", U: "uw", PP: "pbm", SS: "sz", TH: "th", DD: "td", FF: "fv", kk: "kg", nn: "n", RR: "r", CH: "sh", sil: "sil" });
/** Seconds: the analysis window and its hop (512 and 256 samples at 16 kHz). */
export const WINDOW_S = P.MFCC_SAMPLES_N / P.AUDIO_SAMPLE_RATE, HOP_S = P.MFCC_SAMPLES_HOP / P.AUDIO_SAMPLE_RATE;
const DIM = P.MFCC_COEFF_N_WITH_DELTAS;

/**
 * HeadAudio's binary model (dist/model-en-mixed.bin): records of 2 header words, the mean (12 floats) and the lower triangle of the
 * inverse covariance (78 floats). Same layout as its training.mjs decodeBinaryRecord (not vendored: it needs fetch and the DOM).
 * @param {ArrayBuffer} buffer @returns {Array<{ phoneme: string, group: number, viseme: number, mu: Float32Array, sigmaInvLower: Float32Array }>}
 */
export function parseModel(buffer) {
  const out = [], view = new DataView(buffer);
  for (let pos = 0; pos + P.RECORD_OFFSET <= buffer.byteLength; pos += P.RECORD_OFFSET) {
    const packed = view.getUint32(pos + P.RECORD_HEADER_OFFSET), a = packed >>> 16, b = packed & 0xffff;
    const viseme = view.getUint8(pos + P.RECORD_HEADER_OFFSET + 7);
    if (viseme >= N_VISEMES) throw new RangeError(`viseme model: record ${out.length} names viseme ${viseme}`);
    out.push({ phoneme: b === 0 ? String.fromCodePoint(a) : String.fromCodePoint(a, b), group: view.getUint8(pos + P.RECORD_HEADER_OFFSET + 5), viseme,
      mu: new Float32Array(buffer.slice(pos + P.RECORD_MU_OFFSET, pos + P.RECORD_MU_OFFSET + P.RECORD_MU_LEN * 4)),
      sigmaInvLower: new Float32Array(buffer.slice(pos + P.RECORD_SIGMAINVLOWER_OFFSET, pos + P.RECORD_OFFSET)) });
  }
  if (!out.length) throw new RangeError("viseme model: no records");
  return out;
}

/** Squared Mahalanobis distance; the lower triangle is stored row by row (i, then j <= i), as HeadAudio's classifier reads it. */
export function mahalanobis(v, mu, s, diff) {
  let d = 0, k = 0;
  for (let i = 0; i < DIM; i++) diff[i] = v[i] - mu[i];
  for (let i = 0; i < DIM; i++) {
    const di = diff[i]; let sum = 0;
    for (let j = 0; j < i; j++) sum += 2 * s[k++] * di * diff[j];
    d += sum + s[k++] * di * di;
  }
  return d;
}

export class VisemeAnalyser {
  /**
   * @param {Object} o
   * @param {number} o.sampleRate          of the blocks given to process()
   * @param {number} [o.temperature]       softness of the shares: p ∝ exp(−(d − dmin) / temperature) over each viseme's nearest prototype
   * @param {number} [o.silSensitivity]    HeadAudio's: distances to silence prototypes are divided by it (1.2)
   * @param {number} [o.speakerMeanHz]     HeadAudio's mel-scale warp for the speaker's pitch (150)
   * @param {number} [o.activeDb] @param {number} [o.inactiveDb]   the energy gate (HeadAudio: −40 / −50)
   */
  constructor(o) {
    this.sampleRate = o.sampleRate;
    this.temperature = o.temperature ?? 15;
    this.silSensitivity = o.silSensitivity ?? 1.2;
    this.protos = [];
    this.diff = new Float32Array(DIM); this.best = new Float32Array(N_VISEMES);
    /** @type {Array<{ t: number, db: number, active: boolean, p: Float32Array|null }>|null} */ this.sink = null;
    this.last = null;
    const port = { onmessage: null, postMessage: m => this.onEvent(m) };
    this.processor = new Processor({ sampleRate: o.sampleRate, ...(o.speakerMeanHz ? { speakerMeanHz: o.speakerMeanHz } : {}),
      processorOptions: { vadEventsEnabled: true, featureEventsEnabled: true },
      parameterData: { vadMode: 1, vadGateActiveDb: o.activeDb ?? -40, vadGateInactiveDb: o.inactiveDb ?? -50, vadGateActiveMs: 10, vadGateInactiveMs: 10, silMode: 0 } }, { port });
  }

  /** @param {ReturnType<typeof parseModel>} protos */
  setModel(protos) { this.protos = protos || []; }

  // The vendored processor reports through a port: `vad` for every frame (t = the window's end), then `feature` when the gate is open.
  onEvent(m) {
    if (!this.sink) return;
    if (m.event === "vad") { this.last = { t: m.t - WINDOW_S / 2, db: m.db, active: !m.inactive, p: null }; this.sink.push(this.last); }
    else if (m.event === "feature" && this.last) this.last.p = this.classify(m.vector);
  }

  /** The soft shares of one MFCC vector over the 15 visemes (they sum to 1); all silence without a model. */
  classify(v) {
    const p = new Float32Array(N_VISEMES), best = this.best.fill(Infinity);
    if (!this.protos.length) { p[SIL] = 1; return p; }
    let min = Infinity;
    for (const proto of this.protos) {
      let d = mahalanobis(v, proto.mu, proto.sigmaInvLower, this.diff);
      if (proto.viseme === SIL) d /= this.silSensitivity;
      if (d < best[proto.viseme]) best[proto.viseme] = d;
      if (d < min) min = d;
    }
    let sum = 0;
    for (let i = 0; i < N_VISEMES; i++) { const e = best[i] === Infinity ? 0 : Math.exp(-(best[i] - min) / this.temperature); p[i] = e; sum += e; }
    for (let i = 0; i < N_VISEMES; i++) p[i] /= sum;
    return p;
  }

  /** One block of mono samples. Frames completed inside it are appended to `out`. */
  process(block, out) { this.sink = out; this.processor.process(block); this.sink = null; }

  /** Seconds of input processed so far. */
  get time() { return this.processor.sampleCount / P.AUDIO_SAMPLE_RATE; }
}

// ------------------------------------------------------------------ frames → controls

export const MIXER_DEFAULTS = Object.freeze({
  wideS: 0.045,          // half-width of the centred window for which shape (a Hann window: ±45 ms)
  narrowS: 0.024,        // half-width of the window for how much speech and for the lip closure: short stops survive it
  lead: 0.02,            // the mouth runs this far ahead of the sound, as the viewer's own drivers do
  holdS: 0.15,           // frames older than the newest by more than this are not held over a gap (the stream stalled)
  gain: 1.15,            // all opening shapes (the viewer's own drivers articulate by 1.1)
  pressFrom: 0.35,       // share of p/b/m in the narrow window at which the lips start to press; fully shut at pressFull
  pressFull: 0.7,
  minDb: -42, maxDb: -18, // loudness (dB of the frame) mapped onto 0..1 for the vowel opening
  loudFloor: 0.85,       // quiet speech still opens this share of the shape
  keepS: 0.6,            // frames are dropped this long after their time
  sharpen: 3,            // the shares are raised to this power before they are mixed. The classifier is unsure (its shares are spread over
                         // many visemes, most of them consonants with a nearly closed shape), and the plain average of 14 shapes is one
                         // small, almost constant pose: measured jaw never above 0.2 on any clip, against 0.86 for the loudness driver.
  jaw: 0.72,             // how far the jaw drops at the loudest speech. The jaw follows the LOUDNESS of the sound (which the classifier
                         // cannot get wrong); the visemes decide the lip shape around it (round, spread, shut).
  jawRangeDb: 18,        // loudness below the speaker's recent peak by this much leaves the jaw shut
  jawTopDb: 5,           // … and within this much of the peak drops it fully
  jawCurve: 1,           // exponent on the 0..1 loudness: below 1 opens the mouth sooner on quiet syllables
  peakFallDb: 1.5,       // the tracked peak falls this many dB a second, so a quieter voice is followed
});

/**
 * @param {Object} o
 * @param {(name: string) => number} o.index       the viewer's speech-control index of a control name, or −1 (driver env.index)
 * @param {number} o.Ks                            number of speech controls
 * @param {Record<string, Record<string, number>>} o.visemeWeights   the viewer's VISEME_WEIGHTS
 * @param {Partial<typeof MIXER_DEFAULTS>} [o.settings]
 */
export function createVisemeMixer(o) {
  const S = { ...MIXER_DEFAULTS, ...(o.settings || {}) }, Ks = o.Ks;
  // Per Oculus viseme: the control weights of the viewer's shape for it. p/b/m is a closure, handled apart.
  const shapes = OCULUS.map(name => Object.entries(o.visemeWeights[TO_VIEWER[name]] || {}).map(([k, w]) => [o.index(k), +w]).filter(e => e[0] >= 0));
  const press = o.index("press"), wide = o.index("wide"), ah = o.index("ah"), acc = new Float32Array(N_VISEMES);
  let peakDb = -22, peakT = -Infinity;                                 // the speaker's recent loudest frame (dB), and when it was last updated
  /** @type {Array<{ t: number, db: number, active: boolean, p: Float32Array|null }>} */ let frames = [];
  const hann = u => (u <= -1 || u >= 1 ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * u));
  const smooth = x => { x = x < 0 ? 0 : x > 1 ? 1 : x; return x * x * (3 - 2 * x); };
  const mixer = {
    settings: S, level: 0, speaking: false,
    get frames() { return frames; },
    /** Frames in time order (context time). A frame older than what is held is dropped. */
    push(list) {
      for (const f of list) {
        if (frames.length && f.t <= frames[frames.length - 1].t) continue; frames.push(f);
        if (f.active && Number.isFinite(f.db)) { if (peakT > -Infinity) peakDb -= S.peakFallDb * Math.max(0, Math.min(1, f.t - peakT)); peakT = f.t; if (f.db > peakDb) peakDb = f.db; if (peakDb < -45) peakDb = -45; }
      }
    },
    clear() { frames = []; mixer.level = 0; mixer.speaking = false; },                 // the tracked peak is kept: the same voice goes on
    /** The newest frame's time, or −Infinity. */
    get newest() { return frames.length ? frames[frames.length - 1].t : -Infinity; },
    /**
     * The speech controls for the sound heard at `t` (context time). Writes `out` (length Ks, 0..1).
     * @returns {number} how much speech there is at t (0..1)
     */
    read(t, out) {
      out.fill(0);
      const td = t + S.lead;
      while (frames.length && frames[0].t < td - S.keepS) frames.shift();
      let sw = 0, sn = 0, act = 0, shut = 0, loud = 0, dbSum = 0, dbW = 0; acc.fill(0);
      for (let i = frames.length - 1; i >= 0; i--) {
        const f = frames[i], u = f.t - td;
        if (u < -S.wideS) break;
        const kw = hann(u / S.wideS), kn = hann(u / S.narrowS), speech = f.active && f.p ? 1 - f.p[SIL] : 0;
        if (kw > 0) { sw += kw; if (speech > 0) { for (let v = 0; v < N_VISEMES; v++) if (v !== SIL) acc[v] += kw * Math.pow(f.p[v], S.sharpen); loud += kw * speech * (f.db - S.minDb) / (S.maxDb - S.minDb); } }
        if (kn > 0) { sn += kn; act += kn * speech; if (speech > 0) { shut += kn * f.p[PP]; dbSum += kn * speech * f.db; dbW += kn * speech; } }
      }
      if (sn <= 0) {
        // No frame inside the narrow window: the read-out point is ahead of the analysis (too little lookahead) or the frames stopped.
        // Hold the newest frame when it is close, else rest.
        const f = frames.length ? frames[frames.length - 1] : null;
        if (!f || Math.abs(f.t - td) > S.holdS) { mixer.level = 0; mixer.speaking = false; return 0; }
        const speech = f.active && f.p ? 1 - f.p[SIL] : 0; sn = 1; act = speech; shut = speech > 0 ? f.p[PP] : 0; if (speech > 0) { dbSum = speech * f.db; dbW = speech; }
        if (sw <= 0 && speech > 0) { sw = 1; for (let v = 0; v < N_VISEMES; v++) if (v !== SIL) acc[v] = Math.pow(f.p[v], S.sharpen); loud = speech * (f.db - S.minDb) / (S.maxDb - S.minDb); }
      }
      const a = act / sn; let total = 0;
      for (let v = 0; v < N_VISEMES; v++) if (v !== SIL && v !== PP) total += acc[v];
      const closed = smooth((shut / sn - S.pressFrom * a) / Math.max(1e-6, (S.pressFull - S.pressFrom) * Math.max(a, 1e-6))) * smooth(a / 0.3);
      if (total > 1e-6 && a > 0) {
        const l = sw > 0 ? loud / Math.max(1e-6, total + acc[PP]) : 0, open = S.gain * smooth(a / 0.5) * (S.loudFloor + (1 - S.loudFloor) * Math.min(1, Math.max(0, l))) * (1 - closed);
        for (let v = 0; v < N_VISEMES; v++) { if (v === SIL || v === PP || acc[v] <= 0) continue; const share = open * acc[v] / total; for (const [i, w] of shapes[v]) out[i] += share * w; }
      }
      // The jaw: from the loudness of the sound around t against the speaker's recent peak. Whatever the lip shape came out as, the jaw
      // is brought up to this (never down: an open vowel the classifier did find keeps its own opening).
      if (a > 0 && dbW > 0 && S.jaw > 0 && (wide >= 0 || ah >= 0)) {
        const x = (dbSum / dbW - (peakDb - S.jawRangeDb)) / Math.max(1, S.jawRangeDb - S.jawTopDb), l01 = x <= 0 ? 0 : x >= 1 ? 1 : Math.pow(x, S.jawCurve);
        const want = S.jaw * l01 * smooth(a / 0.4) * (1 - closed), have = (wide >= 0 ? out[wide] : 0) + 0.8 * (ah >= 0 ? out[ah] : 0);
        if (want > have) { const d = want - have; if (wide >= 0) out[wide] += d * 0.72; if (ah >= 0) out[ah] += d * 0.35; }
      }
      for (let i = 0; i < Ks; i++) out[i] = out[i] < 0 ? 0 : out[i] > 1 ? 1 : out[i];
      if (press >= 0 && closed > 0) out[press] = Math.max(out[press], closed);
      mixer.level = Math.max(a * (1 - closed), closed); mixer.speaking = a > 0.15;
      return a;
    },
  };
  return mixer;
}

/** The nearest Oculus viseme of a frame's shares (for tests and the debug read-out); "sil" for a gated frame. */
export function topViseme(frame) {
  if (!frame.active || !frame.p) return "sil";
  let b = 0; for (let i = 1; i < N_VISEMES; i++) if (frame.p[i] > frame.p[b]) b = i;
  return OCULUS[b];
}
