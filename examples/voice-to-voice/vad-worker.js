// The voice-activity worker: Silero VAD v5 on ONNX Runtime Web (WASM, one thread), away from the page's own thread.
// A module worker: new Worker(new URL("./vad-worker.js", import.meta.url), { type: "module" }).
//
// The model takes 512 samples at 16 kHz with the last 64 samples of the frame before as context (input [1, 576]); its recurrent
// state [2, 1, 128] is carried from frame to frame.
//
// to the worker:   { type: "load", modelUrl }      { type: "frame", id, frame: Float32Array(512) }      { type: "reset" }
// from the worker: { type: "ready" } | { type: "failed", error }      { type: "prob", id, p }
import * as ort from "./vendor/onnxruntime-web/ort.wasm.min.mjs";

const here = new URL("./vendor/onnxruntime-web/", import.meta.url).href;
ort.env.wasm.wasmPaths = { mjs: here + "ort-wasm-simd-threaded.mjs", wasm: here + "ort-wasm-simd-threaded.wasm" };
ort.env.wasm.numThreads = 1;                                          // threads need a cross-origin isolated page; one is plenty here

const FRAME = 512, CONTEXT = 64, RATE = 16000;
let session = null, state = null, sr = null, tail = Promise.resolve();
const buf = new Float32Array(CONTEXT + FRAME);
const zeroState = () => new ort.Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]);

async function run(frame) {
  buf.copyWithin(0, FRAME, FRAME + CONTEXT); buf.set(frame, CONTEXT);
  const out = await session.run({ input: new ort.Tensor("float32", buf.slice(), [1, CONTEXT + FRAME]), sr, state });
  state = out.stateN;
  return out.output.data[0];
}
// One frame at a time, in order: the state of frame n feeds frame n + 1. A reset takes its place in the same queue.
const queue = fn => { const p = tail.then(fn); tail = p.catch(() => {}); return p; };

self.onmessage = async ({ data }) => {
  if (data.type === "load") {
    try {
      session = await ort.InferenceSession.create(data.modelUrl, { executionProviders: ["wasm"] });
      sr = new ort.Tensor("int64", BigInt64Array.from([BigInt(RATE)]), []); state = zeroState();
      self.postMessage({ type: "ready" });
    } catch (e) { self.postMessage({ type: "failed", error: String(e && e.message || e) }); }
  } else if (data.type === "frame") {
    if (!session || data.frame.length !== FRAME) return self.postMessage({ type: "prob", id: data.id, p: 0 });
    queue(() => run(data.frame)).then(p => self.postMessage({ type: "prob", id: data.id, p }), () => self.postMessage({ type: "prob", id: data.id, p: 0 }));
  } else if (data.type === "reset") queue(() => { state = zeroState(); buf.fill(0); });
};
