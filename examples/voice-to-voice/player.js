// Playout of a reply that arrives as a PCM stream, through a graph the page owns sample by sample:
//
//   chunks (one BufferSource each, resampled to the context rate) → mix (the viewer and the viseme worklet listen here)
//      → delay (LOOKAHEAD = 0.12 s) → fade (volume, and the interrupt fade) → speakers
//
// The sound is heard LOOKAHEAD + output latency after it plays into the mix: heard() is the mix's time of the sound in the ear
// now, and the mouth, the captions, "first audio" and "the reply is over" all run on it. A reply is ONE open-ended stream: chunks
// are scheduled back to back as they come, a chunk that arrives after the queue ran dry is an underrun (it starts START_BUFFER
// later, a jitter buffer for servers that send in real time), and cancel() silences her in FADE (70 ms) however much is queued.
import { createResampler } from "./resample.js";
import { createVisemeSource, VISEME_DRIVER } from "./visemes.js";

/** Seconds the sound is held back after the mix node: the mouth drivers listen at the mix, so shapes are ready when the sound is heard. */
export const LOOKAHEAD = 0.12;
/** Lead when scheduling after silence (a jitter buffer). */
export const START_BUFFER = 0.16;
/** The interrupt fade. */
export const FADE = 0.07;
/** The output latency of a context (seconds after its clock the sound is heard). */
export const outputLatencyOf = context => context.outputLatency || context.baseLatency || 0;

/** PCM chunks scheduled back to back on the Web Audio clock. */
class Playout {
  constructor(context, output) { this.context = context; this.output = output; this.sources = new Set(); this.end = 0; }
  /** Schedule one chunk (floats at the context's rate). continues: it carries on a reply that is already playing (then a gap before it is an underrun). */
  schedule(pcm, o = {}) {
    const context = this.context, now = context.currentTime;
    const at = this.end >= now + 0.005 ? this.end : now + (o.lead ?? START_BUFFER);   // contiguous audio stays contiguous; buffer only at the start or after an underrun
    const gap = o.continues && this.end > 0 && at > this.end + 1e-6 ? at - this.end : 0;
    const buffer = context.createBuffer(1, pcm.length, context.sampleRate);
    buffer.getChannelData(0).set(pcm);
    const source = context.createBufferSource();
    source.buffer = buffer; source.connect(this.output);
    this.sources.add(source);
    source.onended = () => { this.sources.delete(source); try { source.disconnect(); } catch { /* already gone */ } };
    source.start(at);
    this.end = at + buffer.duration;
    return { at, duration: buffer.duration, gap };
  }
  /** Stop everything scheduled (an interruption, or the end). */
  clear() {
    for (const source of this.sources) { source.onended = null; try { source.stop(); } catch { /* not started */ } try { source.disconnect(); } catch { /* already gone */ } }
    this.sources.clear(); this.end = 0;
  }
}

export class StreamPlayer {
  /**
   * @param {Object} o
   * @param {AudioContext} o.audioContext   48 kHz, the page's one context
   * @param {any} [o.viewer]
   * @param {"audio-visemes"|"loudness"} [o.driver]   the mouth driver (default: audio visemes)
   * @param {(type: string, payload?: any) => void} [o.emit]   "first-audio" { at, heardAtMs }, "ended" { playedS }, "underrun" { gap }, "driver" { driver, fallback }
   * @param {AudioNode} [o.output]
   */
  constructor(o) {
    const context = (this.context = o.audioContext);
    this.viewer = o.viewer || null;
    this.emit = o.emit || (() => {});
    this.driver = o.driver || VISEME_DRIVER;
    this.mix = context.createGain();
    this.delay = context.createDelay(1);
    this.delay.delayTime.value = LOOKAHEAD;
    this.fade = context.createGain();
    this.mix.connect(this.delay); this.delay.connect(this.fade); this.fade.connect(o.output || context.destination);
    this.volume = 1; this.mutedUntil = 0;
    this.playout = new Playout(context, this.mix);
    this.visemes = null;
    this.latency = 0;
    this.reply = null;                                             // { id, rate, resampler, at, receivedS, scheduledS, ended, firstHeardAtMs, done }
    this.timer = null;
    this.underruns = 0;
    /** A source slower than real time (a voice model on a loaded CPU): replies are then played phrase by phrase, see release(). */
    this.slow = false;
  }

  /** Load the viseme worklet (once) and attach the viewer. Safe to call again after the output latency changed. */
  async attach() {
    if (!this.visemes && this.driver === VISEME_DRIVER) {
      try { this.visemes = await createVisemeSource(this.context, this.mix); }
      catch (error) { this.visemes = null; this.emit("driver", { driver: "loudness", fallback: true, error }); }
    }
    this.latency = Math.round(outputLatencyOf(this.context) * 1000) / 1000;
    if (this.viewer) this.viewer.attachAudio(this.mix, { driver: this.driver, lookahead: LOOKAHEAD + this.latency, startTime: 0 });
    this.emit("driver", { driver: this.driver, fallback: this.driver === VISEME_DRIVER && !this.visemes });
  }

  /** Change the mouth driver ("audio-visemes" or "loudness"). */
  async setDriver(name) { this.driver = name; await this.attach(); }

  /** The mix's time of the sound heard now. */
  heard() { return this.context.currentTime - LOOKAHEAD - this.latency; }
  /** Wall-clock milliseconds (performance.now) at which a sample scheduled at context time `at` is heard. */
  heardAtMs(at) { return performance.now() + (at + LOOKAHEAD + this.latency - this.context.currentTime) * 1000; }

  /** A new reply. Anything of the last one still playing is cut. o.startBufferS: hold the first chunk this long (a slow source). */
  begin(id, sampleRate, o = {}) {
    if (this.reply && !this.reply.done) this.cancel();
    this.reply = { id, rate: sampleRate, lead: Math.max(START_BUFFER, o.startBufferS || 0), resampler: createResampler(sampleRate, this.context.sampleRate), at: null, end: 0, receivedS: 0, scheduledS: 0, gapS: 0, ended: false, done: false, firstHeardAtMs: null, firstAnnounced: false,
      held: [], heldS: 0, underruns: 0, beganMs: performance.now(), playedMax: 0 };
    this.wake();
    return this.reply;
  }

  /**
   * A chunk of the reply (mono floats at the reply's rate). False when it belongs to no live reply.
   * o.boundary: the chunk opens a new sentence of a reply that is made sentence by sentence (a voice behind a text model): a wait
   * before it falls between sentences, where speech pauses anyway, and is not counted as an underrun.
   */
  push(id, pcm, o = {}) {
    const r = this.reply;
    if (!r || r.id !== id || r.done || r.ended || !pcm || !pcm.length) return false;
    r.receivedS += pcm.length / r.rate;
    const out = r.resampler.push(pcm);
    if (out.length) { const chunk = out === pcm ? out.slice() : out; if (this.slow) { r.held.push(chunk); r.heldS += chunk.length / this.context.sampleRate; this.release(r); } else this.schedule(r, chunk, o.boundary === true); }
    return true;
  }

  // ---- a slow source. When the model makes less than a second of speech a second, playing each chunk as it comes breaks every word
  // (measured with a model at 0.58x real time: a 0.3-0.6 s hole every 0.8 s). The reply cannot be made to arrive sooner,
  // but the waiting can be moved to where speech pauses anyway: chunks are held, and when the queue has nearly played out the held
  // audio is released up to its last pause (a stretch of near silence), so words stay whole and the gaps fall between phrases.
  /** Samples of `pcm` (context rate) up to and including the last pause that leaves at least MIN_PHRASE before it; 0 when there is none. */
  lastPause(pcm) {
    const sr = this.context.sampleRate, win = Math.round(0.03 * sr), need = 3, minAt = Math.round(StreamPlayer.MIN_PHRASE * sr);
    let peak = 0; for (let i = 0; i < pcm.length; i += 7) { const v = Math.abs(pcm[i]); if (v > peak) peak = v; }
    const quiet = Math.max(0.0015, peak * 0.035); let run = 0;
    for (let end = pcm.length; end - win >= minAt; end -= win) {
      let sq = 0; for (let i = end - win; i < end; i++) sq += pcm[i] * pcm[i];
      if (Math.sqrt(sq / win) < quiet) { run++; if (run >= need) return Math.min(pcm.length, end - win + Math.round(need * win / 2)); } else run = 0;   // the middle of a 120 ms quiet stretch
    }
    return 0;
  }
  release(r, all = false) {
    if (!r.held.length || r.done) return;
    const sr = this.context.sampleRate, ahead = r.at === null ? 0 : r.end - this.context.currentTime;
    if (!all && !r.ended && ahead > 0.3) return;                     // still speaking what was released: keep collecting
    let n = 0; for (const c of r.held) n += c.length;
    const pcm = new Float32Array(n); let o = 0; for (const c of r.held) { pcm.set(c, o); o += c.length; }
    let cut = pcm.length;
    if (!all && !r.ended) { cut = this.lastPause(pcm); if (!cut) { if (r.heldS < StreamPlayer.MAX_HOLD) return; cut = pcm.length; } }
    this.schedule(r, pcm.subarray(0, cut), true);
    r.held = cut < pcm.length ? [pcm.slice(cut)] : []; r.heldS = (pcm.length - cut) / sr;
  }

  schedule(r, pcm, phrase = false) {
    const s = this.playout.schedule(pcm, { continues: r.at !== null, lead: r.at === null ? r.lead : START_BUFFER });
    if (r.at === null) { r.at = s.at; r.firstHeardAtMs = this.heardAtMs(s.at); }
    if (s.gap > 0) {
      r.gapS += s.gap;
      if (phrase) this.emit("pause", { gap: s.gap });                // a wait placed between phrases on purpose
      else { this.underruns++; r.underruns++; this.emit("underrun", { gap: s.gap });
        if (r.underruns >= 2 && !this.slow) { this.slow = true; this.emit("slow", { slow: true, rate: r.receivedS / Math.max(0.001, (performance.now() - r.beganMs) / 1000) }); } }
    }
    r.scheduledS += s.duration; r.end = s.at + s.duration;
  }

  /** No more audio in this reply: "ended" fires when its last sample has been heard. */
  end(id) {
    const r = this.reply;
    if (!r || r.id !== id || r.ended) return;
    r.ended = true;
    const tail = r.resampler.flush();
    if (this.slow || r.held.length) { if (tail.length) { r.held.push(tail); r.heldS += tail.length / this.context.sampleRate; } this.release(r, true); }
    else if (tail.length) this.schedule(r, tail);
    // fast again (another device, a lighter model)? Then stop holding. Measured over the whole reply, first-token wait included.
    const rate = r.receivedS / Math.max(0.001, (performance.now() - r.beganMs) / 1000);
    if (this.slow && r.receivedS > 2 && rate > 1.25) { this.slow = false; this.emit("slow", { slow: false, rate }); }
    if (r.at === null) this.finish(r);                             // a reply with no audio at all
  }

  /** Seconds of the current reply heard so far (inserted silence excluded as far as it is known). */
  // Never goes back: a gap is only known when the chunk after it is scheduled, and subtracting it then would un-say the last word
  // (the caption's last word flickered on every underrun).
  get playedS() { const r = this.reply; if (!r || r.at === null) return 0; const p = Math.max(0, Math.min(r.scheduledS, this.heard() - r.at - r.gapS)); if (p > r.playedMax) r.playedMax = p; return r.playedMax; }
  /** Seconds of the current reply received and not yet heard. */
  get queuedS() { const r = this.reply; if (!r || r.done) return 0; return Math.max(0, r.scheduledS - this.playedS); }
  get speaking() { const r = this.reply; return !!(r && !r.done && r.at !== null && this.heard() >= r.at); }

  wake() { if (this.timer === null) this.timer = setInterval(() => this.tick(), 10); }
  sleep() { if (this.timer !== null) { clearInterval(this.timer); this.timer = null; } }

  tick() {
    const r = this.reply;
    if (!r || r.done) { this.sleep(); return; }
    const heard = this.heard();
    if (r.held.length) this.release(r);
    if (r.at !== null && !r.firstAnnounced && heard >= r.at) { r.firstAnnounced = true; this.emit("first-audio", { id: r.id, at: r.at, heardAtMs: r.firstHeardAtMs }); }
    if (r.ended && r.at !== null && !r.held.length && heard >= r.end) this.finish(r);
  }

  finish(r) {
    if (r.done) return;
    r.done = true;
    this.emit("ended", { id: r.id, playedS: r.scheduledS, interrupted: false });
    this.sleep();
  }

  /**
   * An interruption: the output fades to silence in FADE, every queued source is stopped, the viseme frames are dropped (the mouth
   * eases shut), and the gain comes back once the delay line has emptied. Returns how many seconds of the reply were heard.
   */
  cancel() {
    const r = this.reply, context = this.context, t = context.currentTime, g = this.fade.gain;
    const playedS = this.playedS;
    g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(0, t + FADE);
    this.mutedUntil = t + LOOKAHEAD + 0.03;                         // sooner, the delay line's last 120 ms would come out as a blip
    g.setValueAtTime(0, this.mutedUntil); g.linearRampToValueAtTime(this.volume, this.mutedUntil + 0.01);
    this.playout.clear();
    // The audio thread runs a few milliseconds ahead of this thread's clock and stops the sources at its next block: the frames of
    // that last sliver would be drawn a quarter of a second from now, when their time is "heard". No reply starts sooner than
    // START_BUFFER (0.16 s) from now, so everything up to 0.1 s ahead is dropped.
    this.visemes?.cut(t + 0.1);
    if (r) { r.held = []; r.heldS = 0; }
    if (r && !r.done) { r.done = true; this.emit("ended", { id: r.id, playedS, interrupted: true }); }
    this.sleep();
    return playedS;
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, +v || 0));
    const t = this.context.currentTime, g = this.fade.gain;
    if (t < this.mutedUntil) { g.cancelScheduledValues(this.mutedUntil); g.setValueAtTime(this.volume, this.mutedUntil); return; }
    g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(this.volume, t + 0.02);
  }

  destroy() { this.sleep(); this.playout.clear(); this.visemes?.destroy(); try { this.viewer?.detachAudio(); } catch { /* gone */ } try { this.mix.disconnect(); this.delay.disconnect(); this.fade.disconnect(); } catch { /* gone */ } }
}

StreamPlayer.MIN_PHRASE = 0.6;   // seconds: a released phrase is at least this long
StreamPlayer.MAX_HOLD = 2.5;     // seconds held with no pause found before it is released anyway
