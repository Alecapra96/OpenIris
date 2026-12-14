// Sample-rate conversion: a streaming windowed-sinc (polyphase) resampler. Pure, no dependencies: it runs in the page, in a worker,
// inside the capture AudioWorklet and under Node.
//
//   import { resample, createResampler, Resampler } from "./resample.js";
//   const pcm16k = resample(pcm48k, 48000, 16000);             // one shot
//   const r = createResampler(24000, 48000);                   // streaming: no click at chunk joins
//   out.push(r.push(chunkA), r.push(chunkB), r.flush());       // concatenated === resample(A ++ B, 24000, 48000), sample for sample
//
// Output sample n sits at input position n * from / to (kept as an exact fraction: no drift over hours). Each output is a Kaiser-windowed
// sinc over the neighbouring input samples; going down in rate the sinc is widened so that everything above the new Nyquist frequency is
// removed first (a plain linear interpolation folds it back into the speech band). The filter is symmetric, so the
// output is not delayed in time: push() simply holds back the last `latency` input samples until their neighbours arrive, flush() ends
// the stream with silence. A stream of N samples gives exactly ceil(N * to / from).
//
// Used for capture (48 → 16 kHz, in the worklet) and for playback (reply rate → context rate, so that chunk joins do not click).

const ZEROS = 16;        // zero crossings of the sinc on each side
const ROLLOFF = 0.945;   // the pass band ends at this fraction of the lower Nyquist frequency
const BETA = 9;          // Kaiser window: about 90 dB of stop-band rejection
const MAX_PHASES = 4096; // more distinct sub-sample positions than this are rounded to the nearest 1/4096 of a sample

const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a; };
/** Modified Bessel function of the first kind, order 0 (for the Kaiser window). */
function bessel0(x) { let sum = 1, term = 1; const q = x * x / 4; for (let k = 1; k < 64; k++) { term *= q / (k * k); sum += term; if (term < 1e-14 * sum) break; } return sum; }

export class Resampler {
  /**
   * @param {number} fromRate  input sample rate (Hz, integer)
   * @param {number} toRate    output sample rate (Hz, integer)
   * @param {{ quality?: "sinc"|"linear" }} [o]  "linear": two-point interpolation with no filter (cheap; only for going UP in rate where
   *                                             quality does not matter). Default "sinc".
   */
  constructor(fromRate, toRate, o = {}) {
    fromRate = Math.round(fromRate); toRate = Math.round(toRate);
    if (!(fromRate > 0) || !(toRate > 0)) throw new RangeError(`Resampler: bad rates ${fromRate} → ${toRate}`);
    this.fromRate = fromRate; this.toRate = toRate;
    const g = gcd(fromRate, toRate);
    this._step = fromRate / g;                 // the input position advances by _step / _den per output sample
    this._den = toRate / g;
    this._identity = fromRate === toRate;
    this._linear = o.quality === "linear";
    this._scale = Math.min(1, toRate / fromRate) * ROLLOFF;            // cutoff as a fraction of the INPUT Nyquist frequency
    this._half = this._linear ? 1 : Math.ceil(ZEROS / Math.min(1, toRate / fromRate));   // input samples on each side
    this._quantised = this._den > MAX_PHASES;
    this._phases = new Map();
    this._i0 = bessel0(BETA);
    this.reset();
  }
  /** Input samples held back by push() until their right-hand neighbours arrive. */
  get latency() { return this._identity ? 0 : this._half + (this._quantised ? 1 : 0); }

  reset() {
    this._buf = new Float32Array(Math.max(1024, this._half * 4));      // input samples base .. base + len - 1
    this._base = -this._half; this._len = this._half;                  // silence before the first sample
    this._buf.fill(0);
    this._count = 0;                                                   // input samples received
    this._ipos = 0; this._num = 0;                                     // next output is at input position ipos + num / den
    this._made = 0;
  }

  /** Filter taps for one sub-sample position; tap j weighs input sample ipos - half + 1 + j. */
  _taps(key, frac) {
    let t = this._phases.get(key);
    if (t) return t;
    const half = this._half; t = new Float32Array(2 * half);
    if (this._linear) { t[0] = 1 - frac; t[1] = frac; }
    else {
      let sum = 0; const s = this._scale;
      for (let j = 0; j < t.length; j++) {
        const d = j - half + 1 - frac, u = d / half;                   // distance from the output position, in input samples
        if (Math.abs(u) >= 1) { t[j] = 0; continue; }
        const x = Math.PI * s * d, sinc = Math.abs(x) < 1e-9 ? 1 : Math.sin(x) / x;
        const v = s * sinc * bessel0(BETA * Math.sqrt(1 - u * u)) / this._i0;
        t[j] = v; sum += v;
      }
      for (let j = 0; j < t.length; j++) t[j] /= sum;                  // unity gain at 0 Hz for every phase: no ripple on steady tones
    }
    this._phases.set(key, t);
    return t;
  }

  /** Make every output whose neighbourhood lies inside the first `avail` input samples (at most `limit` outputs in total). */
  _produce(avail, limit) {
    const half = this._half, den = this._den, step = this._step, extra = this._quantised ? 1 : 0;
    const room = Math.max(0, Math.ceil((avail - this._ipos) * den / step) + 2);
    const out = new Float32Array(room); let n = 0;
    while (this._ipos + half + extra < avail && this._made < limit) {
      let ipos = this._ipos, key = this._num, frac = this._num / den;
      if (this._quantised) { key = Math.round(frac * MAX_PHASES); if (key === MAX_PHASES) { key = 0; ipos++; } frac = key / MAX_PHASES; }
      const taps = this._taps(key, frac), buf = this._buf; let o = ipos - half + 1 - this._base, acc = 0;
      for (let j = 0; j < taps.length; j++) acc += taps[j] * buf[o + j];
      out[n++] = acc; this._made++;
      this._num += step; if (this._num >= den) { const k = Math.floor(this._num / den); this._ipos += k; this._num -= k * den; }
    }
    const drop = Math.min(this._len, this._ipos - half + 1 - this._base);           // input no later output can reach
    if (drop > 0) { this._buf.copyWithin(0, drop, this._len); this._len -= drop; this._base += drop; }
    return n === room ? out : out.slice(0, n);
  }
  _append(pcm, zeros = 0) {
    const add = pcm ? pcm.length : zeros;
    if (this._len + add > this._buf.length) { const b = new Float32Array(Math.max(this._buf.length * 2, this._len + add)); b.set(this._buf.subarray(0, this._len)); this._buf = b; }
    if (pcm) this._buf.set(pcm, this._len); else this._buf.fill(0, this._len, this._len + add);
    this._len += add;
  }

  /**
   * Feed input, get the output that is ready (possibly empty; empty for null or empty input). Never returns `pcm` itself or a view of it,
   * also when the rates are equal (then it is a copy).
   * @param {Float32Array} pcm @returns {Float32Array}
   */
  push(pcm) {
    if (!pcm || !pcm.length) return new Float32Array(0);
    if (this._identity) { this._count += pcm.length; return Float32Array.from(pcm); }
    this._append(pcm); this._count += pcm.length;
    return this._produce(this._count, Infinity);
  }
  /** End of the stream: the remaining output. The resampler is reset and can be used again. @returns {Float32Array} */
  flush() {
    if (this._identity) { this.reset(); return new Float32Array(0); }
    const pad = this._half + 1, total = Math.ceil(this._count * this._den / this._step);
    this._append(null, pad);
    const out = this._produce(this._count + pad, total);
    this.reset();
    return out;
  }
}

/**
 * A streaming resampler. @param {number} fromRate @param {number} toRate @param {{ quality?: "sinc"|"linear" }} [o]
 * @returns {{ push(pcm: Float32Array): Float32Array, flush(): Float32Array, reset(): void, latency: number, fromRate: number, toRate: number }}
 */
export function createResampler(fromRate, toRate, o) { return new Resampler(fromRate, toRate, o); }

/**
 * Convert a whole buffer. @param {Float32Array} pcm mono @param {number} fromRate @param {number} toRate
 * @returns {Float32Array} ceil(pcm.length * toRate / fromRate) samples (a copy even when the rates are equal)
 */
export function resample(pcm, fromRate, toRate, o) {
  if (Math.round(fromRate) === Math.round(toRate)) return Float32Array.from(pcm);
  const r = new Resampler(fromRate, toRate, o), a = r.push(pcm), b = r.flush();
  if (!b.length) return a;
  const out = new Float32Array(a.length + b.length); out.set(a); out.set(b, a.length);
  return out;
}

/**
 * Cut a stream of arbitrary blocks into fixed frames (the capture path: 128-sample render quanta → 512-sample VAD frames).
 * @param {number} size @param {(frame: Float32Array) => void} onFrame  called with a fresh array each time
 */
export function createFramer(size, onFrame) {
  let frame = new Float32Array(size), filled = 0;
  return {
    push(pcm) { let i = 0; while (i < pcm.length) { const n = Math.min(size - filled, pcm.length - i); frame.set(pcm.subarray(i, i + n), filled); filled += n; i += n;
      if (filled === size) { const f = frame; frame = new Float32Array(size); filled = 0; onFrame(f); } } },
    reset() { filled = 0; },
    get pending() { return filled; },
  };
}
