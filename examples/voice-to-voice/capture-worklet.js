// The capture worklet: microphone audio at whatever rate the AudioContext runs, out as mono 512-sample frames at 16 kHz for the
// voice-activity detector and the model. A file, loaded with audioWorklet.addModule(new URL("./capture-worklet.js", import.meta.url)).
//
// processorOptions: { targetRate = 16000, frameSamples = 512 }
// port → page:  Float32Array(frameSamples), transferred, one message per frame
// port ← page:  { type: "reset" }  drop a half-filled frame and the resampler's history (after a pause)
import { Resampler, createFramer } from "./resample.js";

class CaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    const target = o.targetRate || 16000;
    this.resampler = sampleRate === target ? null : new Resampler(sampleRate, target);     // sampleRate: the AudioWorkletGlobalScope's
    this.framer = createFramer(o.frameSamples || 512, frame => this.port.postMessage(frame, [frame.buffer]));
    this.mono = new Float32Array(128);
    this.port.onmessage = e => { if (e.data && e.data.type === "reset") { this.framer.reset(); if (this.resampler) this.resampler.reset(); } };
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input.length || !input[0]) return true;            // nothing connected yet
    let block = input[0];
    if (input.length > 1) {                                           // mix down: a stereo device must not lose half its signal
      const n = block.length; if (this.mono.length !== n) this.mono = new Float32Array(n);
      const mono = this.mono; mono.fill(0);
      for (let c = 0; c < input.length; c++) { const ch = input[c]; for (let i = 0; i < n; i++) mono[i] += ch[i]; }
      for (let i = 0; i < n; i++) mono[i] /= input.length;
      block = mono;
    }
    this.framer.push(this.resampler ? this.resampler.push(block) : block);
    return true;
  }
}

registerProcessor("voice-capture", CaptureProcessor);
