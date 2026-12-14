// The viseme worklet: the reply audio (tapped at the mix node, BEFORE the playout delay) → viseme frames for the page, stamped with
// context time. A file, loaded with audioWorklet.addModule(new URL("./viseme-worklet.js", import.meta.url)): no Blob URL (a strict
// Content-Security-Policy allows none). All the signal processing is in viseme-core.js / vendor/headaudio.
//
// processorOptions: { temperature?, silSensitivity?, speakerMeanHz?, activeDb?, inactiveDb? }
// port ← page:  { type: "model", buffer: ArrayBuffer }   HeadAudio's model file (the worklet cannot fetch)
//               { type: "flush" }                         send what is pending now
// port → page:  { type: "frames", frames: [{ t, db, active, p: Float32Array(15)|null }], sent }   t: context time of the frame's centre;
//               sent: context time of the block that completed the newest frame (for the latency read-out)
//
// One message per render quantum that completed a frame (a frame every 16 ms, a quantum every 2.7 ms at 48 kHz), so the page gets
// each frame within one quantum of its window ending.
import { VisemeAnalyser, parseModel } from "./viseme-core.js";

class VisemeProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.analyser = new VisemeAnalyser({ sampleRate, ...((options && options.processorOptions) || {}) });
    this.t0 = null;                                                 // context time of the analyser's first input sample
    this.silence = new Float32Array(128);
    this.mono = new Float32Array(128);
    this.out = [];
    this.port.onmessage = e => {
      const m = e.data || {};
      if (m.type === "model") { try { this.analyser.setModel(parseModel(m.buffer)); this.port.postMessage({ type: "ready" }); } catch (error) { this.port.postMessage({ type: "error", message: String(error && error.message || error) }); } }
    };
  }

  process(inputs) {
    const input = inputs[0];
    // No connection, or nothing playing into the node: silence is fed all the same, so that the analyser's clock stays the context's
    // and the energy gate sees the pause.
    let block = input && input.length && input[0] && input[0].length ? input[0] : this.silence;
    if (input && input.length > 1 && block !== this.silence) {
      const n = block.length; if (this.mono.length !== n) this.mono = new Float32Array(n);
      const mono = this.mono; mono.fill(0);
      for (let c = 0; c < input.length; c++) { const ch = input[c]; for (let i = 0; i < n; i++) mono[i] += ch[i]; }
      for (let i = 0; i < n; i++) mono[i] /= input.length;
      block = mono;
    }
    if (this.t0 === null) this.t0 = currentFrame / sampleRate;
    const out = this.out; out.length = 0;
    this.analyser.process(block, out);
    if (out.length) {
      for (const f of out) f.t += this.t0;
      this.port.postMessage({ type: "frames", frames: out.slice(), sent: (currentFrame + block.length) / sampleRate });
    }
    return true;
  }
}

registerProcessor("voice-visemes", VisemeProcessor);
