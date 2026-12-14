// The microphone and turn detection: getUserMedia → the capture worklet (mono 512-sample frames at 16 kHz, whatever rate the
// context runs at) → the voice-activity detector (vad.js) → the utterance detector (segmenter.js).
//
//   const mic = createMic({ audioContext, silenceS: 0.6 });
//   mic.on("speechstart" | "pause" | "resume" | "speechend" | "misfire" | "level" | "error", …);
//   mic.onFrame = frame => …;        // every frame as it comes (a view that is only valid during the call)
//   await mic.start();
//
// Events: `speechstart`, `pause` (0.2 s of silence inside a turn: it is probably over, an adapter may start work), `resume`
// (it was not), `speechend { durationS, speechS, reason }` (reason "silence" | "max"), `misfire { durationS, reason }` (a burst
// with under 0.25 s of speech, or a turn thrown away by pause()), `level { level }` once per frame for the meter, `error`.
//
// preRoll() returns the last 0.3 s before now, for the start of a turn (the detector fires on the first syllable, not before
// it); preRoll(sinceMs, maxS) leaves out frames captured before `sinceMs` (performance.now), so that a turn never starts with
// the avatar's own voice.
import { createVad } from "./vad.js";
import { UtteranceDetector, CAPTURE_SAMPLE_RATE, VAD_FRAME_SAMPLES } from "./segmenter.js";
import { createEmitter } from "./pcm.js";

export const MIC_RATE = CAPTURE_SAMPLE_RATE, FRAME = VAD_FRAME_SAMPLES, PRE_ROLL_S = 0.3, RING_S = 1.6, PAUSE_S = 0.2;
const WORKLET_URL = new URL("./capture-worklet.js", import.meta.url).href, WORKLET_NAME = "voice-capture";
/** Frames waiting for the detector beyond this are dropped (a tab that was suspended and woke up): 8 seconds. */
const MAX_BACKLOG_FRAMES = 250;
const withWorklet = new WeakSet();                                    // contexts that already have the capture module

/** A getUserMedia failure in words a person can act on. */
function micError(e, what = "") {
  const name = e && e.name;
  if (name === "NotAllowedError" || name === "SecurityError") return new Error("The microphone is blocked for this page. Allow it in the browser's site settings, then try again.");
  if (name === "NotFoundError" || name === "OverconstrainedError") return new Error("No microphone was found. Plug one in or pick another input device.");
  if (name === "NotReadableError" || name === "AbortError") return new Error("The microphone could not be opened. Another app may be using it.");
  if (what === "no-api") return new Error(globalThis.isSecureContext === false ? "The microphone only works on a secure page (https or localhost)." : "This browser has no microphone access.");
  if (what === "lost") return new Error("The microphone went away. Check that it is still connected.");
  return new Error("The microphone could not be started" + (e?.message ? `: ${e.message}` : "."));
}

/**
 * @param {Object} o
 * @param {AudioContext} o.audioContext
 * @param {number} [o.silenceS]      silence that ends a turn (default 0.6 s)
 * @param {"silero"|"energy"} [o.vad]
 * @param {MediaTrackConstraints} [o.constraints]   merged over echoCancellation, noiseSuppression, autoGainControl: true
 */
export function createMic(o) {
  const events = createEmitter(), ctx = o.audioContext;
  const seg = new UtteranceDetector({ sampleRate: MIC_RATE, frameSamples: FRAME, silenceS: o.silenceS ?? 0.6, pauseS: PAUSE_S });
  const ring = [], keep = Math.ceil(RING_S * MIC_RATE / FRAME);      // { at, frame }
  let vad = null, stream = null, source = null, node = null, started = false, paused = false, destroyed = false;
  let gen = 0, inflight = 0, chain = Promise.resolve(), level = 0, frames = 0;

  const handle = ev => {
    if (!ev) return;
    if (ev.type === "speechstart") events.emit("speechstart", {});
    else if (ev.type === "pause") events.emit("pause", { silenceS: ev.silenceS });
    else if (ev.type === "resume") events.emit("resume", {});
    else if (ev.type === "utterance") events.emit("speechend", { durationS: ev.seconds, speechS: ev.speechS, reason: ev.reason });
    else if (ev.type === "discarded") events.emit("misfire", { durationS: ev.seconds, reason: "short" });
  };
  /** Throw away a turn in progress and everything still on its way through the detector. */
  const discard = reason => {
    gen++;
    const was = seg.isSpeaking, s = seg.reset();
    vad?.reset();
    try { node?.port.postMessage({ type: "reset" }); } catch { /* closed */ }
    if (was) events.emit("misfire", { durationS: s, reason });
  };
  const onFrame = frame => {
    frames++;
    ring.push({ at: performance.now(), frame: frame.slice() }); if (ring.length > keep) ring.shift();
    let sum = 0; for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
    const target = Math.min(1, Math.sqrt(sum / frame.length) * 4);
    level += (target - level) * (target > level ? 0.6 : 0.2);          // fast up, slow down: a meter that follows speech without flicker
    events.emit("level", { level });
    try { mic.onFrame?.(frame); } catch (error) { console.error("[voice-to-voice] onFrame threw", error); }
    if (paused || !started) return;
    if (inflight >= MAX_BACKLOG_FRAMES) return;
    // Handed to the detector now, in order; answered through the chain, in order.
    const g = gen, p = vad.process(frame).catch(() => 0);
    inflight++;
    chain = chain.then(async () => { const prob = await p; inflight--; if (g === gen) handle(seg.push(frame, prob)); }).catch(e => console.error("[voice-to-voice] a microphone frame failed", e));
  };
  const close = () => {
    if (node) { try { node.port.onmessage = null; node.disconnect(); } catch { /* closed */ } node = null; }
    if (source) { try { source.disconnect(); } catch { /* closed */ } source = null; }
    if (stream) { for (const t of stream.getTracks()) { t.onended = null; try { t.stop(); } catch { /* gone */ } } stream = null; }
  };

  const mic = {
    on: events.on,
    /** Set by the session: called with every frame. */
    onFrame: null,
    /** Open the microphone and load the detector. */
    async start() {
      if (destroyed || started) return;
      const devices = globalThis.navigator?.mediaDevices;
      if (!devices?.getUserMedia) throw micError(null, "no-api");
      vad = vad || createVad({ energy: o.vad === "energy", onFallback: () => events.emit("error", { message: "The speech detector could not load, so a simpler loudness-based one is in use.", fatal: false }) });
      try { stream = await devices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true, ...(o.constraints || {}) } }); }
      catch (e) { throw micError(e); }
      try {
        if (!withWorklet.has(ctx)) { await ctx.audioWorklet.addModule(WORKLET_URL); withWorklet.add(ctx); }
        node = new AudioWorkletNode(ctx, WORKLET_NAME, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: "explicit", channelInterpretation: "speakers",
          processorOptions: { targetRate: MIC_RATE, frameSamples: FRAME } });
        source = ctx.createMediaStreamSource(stream);
        source.connect(node);
        node.connect(ctx.destination);                                // keeps the node pulled in every browser; the worklet writes no output, so this is silence
      } catch (e) { close(); throw micError(e); }
      node.port.onmessage = ev => { if (ev.data instanceof Float32Array) onFrame(ev.data); };
      for (const t of stream.getAudioTracks()) t.onended = () => { mic.stop(); events.emit("error", { message: micError(null, "lost").message, fatal: true }); };
      await vad.ready;                                                 // never rejects: it degrades to the energy detector
      if (destroyed) { close(); return; }
      started = true;
    },
    /** Release the microphone. A turn in progress is thrown away. */
    stop() { if (started) discard("stopped"); started = false; level = 0; close(); },
    /** Frames are dropped while paused; a turn in progress is discarded. */
    pause() { if (paused) return; paused = true; discard("paused"); },
    resume() { paused = false; },
    setSilence(s) { seg.setThresholds({ silenceS: s }); },
    get silenceS() { return seg.thresholds.silenceS; },
    get vadKind() { return vad?.kind || "loading"; },
    /** Frames captured since the microphone opened. */
    get frames() { return frames; },
    /** The last `maxS` seconds (0.3 by default, at most 1.6), oldest first (copies), without the frames captured before `sinceMs`. */
    preRoll(sinceMs = 0, maxS = PRE_ROLL_S) { const n = Math.ceil(Math.min(RING_S, maxS) * MIC_RATE / FRAME); return ring.slice(-n).filter(e => e.at >= sinceMs).map(e => e.frame.slice()); },
    destroy() { if (destroyed) return; mic.stop(); destroyed = true; vad?.destroy(); vad = null; events.clear(); },
  };
  return mic;
}
