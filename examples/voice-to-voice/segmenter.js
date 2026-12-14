// Where the speech is: per-frame speech probabilities turned into turns. A turn starts at probability 0.5 and carries on while it
// stays at 0.35 or more (so a soft word mid-sentence is not silence), `silenceS` of silence ends it, 0.3 s of audio from before
// the start is kept (the first syllable), and a burst with under 0.25 s of speech is noise, not words. There is an early "pause"
// after `pauseS` of silence (the page starts the models speculatively) with "resume" when speech comes back, and a length cap.
// Pure: no audio, no timers, no DOM.

export const VAD_FRAME_SAMPLES = 512;
export const CAPTURE_SAMPLE_RATE = 16000;
/** @typedef {{ start: number, keep: number, silenceS: number, pauseS: number, preRollS: number, minSpeechS: number, maxS: number }} Thresholds */
/** @type {Readonly<Thresholds>} */
export const DEFAULT_THRESHOLDS = Object.freeze({
  start: 0.5,        // probability that starts a turn
  keep: 0.35,        // probability that keeps it going
  silenceS: 1.0,     // silence that ends it
  pauseS: 0.3,       // silence that fires the early "pause"
  preRollS: 0.3,     // audio kept from before the start
  minSpeechS: 0.25,  // a turn with less speech than this is dropped
  maxS: 30,          // a turn is cut here
});

/**
 * @typedef {{ type: "speechstart", manual: boolean }
 *   | { type: "pause", audio: Float32Array, silenceS: number }
 *   | { type: "resume" }
 *   | { type: "utterance", audio: Float32Array, seconds: number, speechS: number, reason: "silence"|"manual"|"max"|"flush" }
 *   | { type: "discarded", seconds: number, reason: "silence"|"manual"|"max"|"flush" }} SegmenterEvent
 */

export class UtteranceDetector {
  /** @param {{ sampleRate?: number, frameSamples?: number } & Partial<Thresholds>} [o] */
  constructor(o = {}) {
    this.sampleRate = o.sampleRate || CAPTURE_SAMPLE_RATE;
    this.frameSamples = o.frameSamples || VAD_FRAME_SAMPLES;
    this.frameSeconds = this.frameSamples / this.sampleRate;
    this.thresholds = { ...DEFAULT_THRESHOLDS };
    this._ring = []; this._collected = [];
    this._speaking = false; this._manual = false; this._paused = false;
    this._silenceRun = 0; this._speechFrames = 0; this._ownFrames = 0;
    this.setThresholds(o);
  }
  /** Change thresholds; takes effect from the next frame (a turn in progress keeps its audio). @param {Partial<Thresholds>} t */
  setThresholds(t = {}) {
    for (const k of Object.keys(DEFAULT_THRESHOLDS)) if (typeof t[k] === "number" && Number.isFinite(t[k]) && t[k] >= 0) this.thresholds[k] = t[k];
    const f = this.frameSeconds, th = this.thresholds;
    this._preRollFrames = Math.max(1, Math.ceil(th.preRollS / f));   // the frame that starts the turn is always kept
    this._silenceFrames = Math.max(1, Math.ceil(th.silenceS / f));
    this._pauseFrames = Math.max(1, Math.ceil(th.pauseS / f));
    this._maxFrames = Math.max(1, Math.ceil(th.maxS / f));
  }

  /**
   * One frame and its speech probability (0..1; anything for a manual turn). Frames must arrive in order.
   * @param {Float32Array} frame @param {number} probability @returns {SegmenterEvent|null}
   */
  push(frame, probability) {
    const th = this.thresholds, isSpeech = probability >= (this._speaking ? th.keep : th.start);
    if (!this._speaking) {
      this._ring.push(frame);
      if (this._ring.length > this._preRollFrames) this._ring.shift();
      if (!isSpeech) return null;
      this._begin(false);
      this._speechFrames = 1;
      return { type: "speechstart", manual: false };
    }
    this._collected.push(frame); this._ownFrames++;
    let event = null;
    if (isSpeech) {
      this._speechFrames++; this._silenceRun = 0;
      if (this._paused) { this._paused = false; event = { type: "resume" }; }
    } else this._silenceRun++;
    if (this._collected.length >= this._maxFrames) return this._finish("max");
    if (this._manual) return null;                                   // a held key ends the turn, silence does not
    if (this._silenceRun >= this._silenceFrames) return this._finish("silence");
    if (!this._paused && this._silenceRun >= this._pauseFrames && this._speechFrames * this.frameSeconds >= th.minSpeechS) {
      this._paused = true;
      return { type: "pause", audio: this.audioSoFar(), silenceS: this._silenceRun * this.frameSeconds };
    }
    return event;
  }

  /** Push-to-talk down: a turn starts now (the pre-roll is kept), or a turn the VAD already started becomes manual. @returns {SegmenterEvent|null} */
  open() {
    if (this._speaking) { const resumed = this._paused; this._manual = true; this._paused = false; this._silenceRun = 0; return resumed ? { type: "resume" } : null; }
    this._begin(true);
    return { type: "speechstart", manual: true };
  }
  /** Push-to-talk up: the turn ends now. @returns {SegmenterEvent|null} null when no turn was open */
  close() { return this._speaking ? this._finish("manual") : null; }
  /** End a turn in progress (the microphone is going away). @returns {SegmenterEvent|null} */
  flush() { return this._speaking ? this._finish(this._manual ? "manual" : "flush") : null; }
  /** Forget everything, a turn in progress included. @returns {number} seconds of the turn that was dropped (0 when none) */
  reset() {
    const dropped = this._speaking ? this._collected.length * this.frameSeconds : 0;
    this._ring = []; this._collected = []; this._speaking = false; this._manual = false; this._paused = false;
    this._silenceRun = 0; this._speechFrames = 0; this._ownFrames = 0;
    return dropped;
  }

  get isSpeaking() { return this._speaking; }
  get isManual() { return this._speaking && this._manual; }
  get isPaused() { return this._paused; }
  /** Samples collected so far in the turn under way (pre-roll included); 0 between turns. */
  get collectedSamples() { return this._speaking ? this._collected.length * this.frameSamples : 0; }
  /** A copy of the turn's audio so far between two sample offsets (speculative runs, streaming partials). */
  audioSoFar(from = 0, to = this.collectedSamples) {
    const n = this.frameSamples, start = Math.max(0, Math.floor(from / n)), end = Math.min(this._collected.length, Math.ceil(to / n));
    const audio = new Float32Array(Math.max(0, end - start) * n);
    for (let i = start; i < end; i++) audio.set(this._collected[i], (i - start) * n);
    return audio;
  }

  _begin(manual) {
    this._speaking = true; this._manual = manual; this._paused = false;
    this._collected = this._ring; this._ring = [];
    this._silenceRun = 0; this._speechFrames = 0; this._ownFrames = 0;
  }
  _finish(reason) {
    const frames = this._collected, manual = this._manual;
    const speechS = this._speechFrames * this.frameSeconds, heldS = this._ownFrames * this.frameSeconds;
    this.reset();
    // A manual turn is judged by how long the key was held (there may be no VAD at all), a heard one by its frames of speech.
    const measure = manual ? heldS : speechS;
    if (measure < this.thresholds.minSpeechS) return { type: "discarded", seconds: measure, reason };
    const audio = new Float32Array(frames.length * this.frameSamples);
    for (let i = 0; i < frames.length; i++) audio.set(frames[i], i * this.frameSamples);
    return { type: "utterance", audio, seconds: audio.length / this.sampleRate, speechS, reason };
  }
}
