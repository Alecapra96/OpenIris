// The speech-to-speech model, in a worker: LFM2.5-Audio-1.5B (ONNX, 4-bit) on ONNX Runtime Web's WebGPU provider.
// The model code is Liquid AI's own browser runner (vendor/lfm25-audio-demo/audio-model.js, LFM Open License v1.0; two imports
// and one option changed, see NOTICES.md). What this file adds: byte-level download progress, a turn protocol with cancellation,
// and STREAMED audio: the runner's own decodeAudioCodes turns a finished reply into a waveform; here the codes are decoded in
// small chunks while the model is still generating, so that the avatar starts to speak after a few frames, not after the whole reply.
//
// in   { type: "load", modelUrl, quantization, session? }
//      { type: "turn", id, pcm: Float32Array (16 kHz mono), system }        the user's whole turn (the model is turn-based)
//      { type: "cancel" }                                                    stop the turn being generated
//      { type: "reset" }                                                     forget the conversation
//      { type: "probe", onnx? }                                              what this worker has (nothing is downloaded from the model's host)
// out  { type: "progress", file, loaded, total, stage }                      bytes over all files
//      { type: "ready", loadMs, adapter, ort, downloaded }      { type: "error", message, fatal }
//      { type: "text", id, delta }                  { type: "audio", id, pcm: Float32Array (24 kHz) }
//      { type: "done", id, status, text, stats }
//      { type: "probe", ort, isolated, webgpu, threads, wasm? }
//
// One WebAssembly thread (numThreads = 1): the graphics card does the work. So the page needs no SharedArrayBuffer and no
// cross-origin isolation, and can be served by a host that cannot send COOP/COEP headers (GitHub Pages).
import * as ort from "./vendor/onnxruntime-web/index.js";
import { ORT_WASM, ORT_BUILD, ORT_VERSION } from "./vendor/onnxruntime-web/index.js";
import { env as tfEnv } from "./vendor/transformers/index.js";
import { AudioModel } from "./vendor/lfm25-audio-demo/audio-model.js";

// Both halves of ONNX Runtime come from this folder (vendor/onnxruntime-web/index.js says which build): nothing from a CDN.
ort.env.wasm.wasmPaths = { ...ORT_WASM };
ort.env.wasm.numThreads = 1;
ort.env.logLevel = "error";
// The runner builds its tokenizer by answering Transformers.js's requests itself through a temporary globalThis.fetch.
tfEnv.fetch = (input, init) => globalThis.fetch(input, init);

export const OUT_RATE = 24000, FRAME_SAMPLES = 1920;              // one audio frame of the model = 80 ms
/** The bytes of the 4-bit set (LiquidAI/LFM2.5-Audio-1.5B-ONNX at the pinned revision), for the progress bar. */
const TOTAL = 2277166298;

// ---- download progress: count the bytes of every response from the model's host as they are read
const realFetch = globalThis.fetch.bind(globalThis);
let loaded = 0, lastPost = 0, loading = false;
const postProgress = (file, force) => { const now = performance.now(); if (!force && now - lastPost < 120) return; lastPost = now; postMessage({ type: "progress", file, loaded, total: Math.max(TOTAL, loaded) }); };
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input.url;
  const response = await realFetch(input, init);
  if (!loading || !/^https:\/\/huggingface\.co\//.test(url) || !response.ok || !response.body) return response;
  const file = url.split("/").pop();
  const counted = response.body.pipeThrough(new TransformStream({ transform(chunk, controller) { loaded += chunk.byteLength; postProgress(file); controller.enqueue(chunk); } }));
  return new Response(counted, { status: response.status, statusText: response.statusText, headers: response.headers });
};
// The runner's own log lines are many (one per step group): keep the console for errors.
console.log = () => {};

// Session options for every ONNX session the runner creates (it builds its own): { all: {…}, vocoder: {…}, … } by a word in the
// model's input/output names is not available here, so the override is by creation order: decoder, audio_encoder, audio_detokenizer, vocoder.
const SESSION_ORDER = ["decoder", "audioEncoder", "audioDetokenizer", "vocoder"];
let sessionOverrides = null, sessionCount = 0;
const createSession = ort.InferenceSession.create.bind(ort.InferenceSession);
ort.InferenceSession.create = (model_, options = {}, ...rest) => {
  const name = SESSION_ORDER[sessionCount++] || "other", o = sessionOverrides || {};
  const merged = { ...options, ...(o.all || {}), ...(o[name] || {}) };
  for (const k of Object.keys(merged)) if (merged[k] === null) delete merged[k];
  return createSession(model_, merged, ...rest);
};

// The runner keeps its key/value caches on the GPU (preferredOutputLocation "gpu-buffer") and replaces them at every step without
// releasing the old ones. With this ONNX Runtime nothing else releases them either: measured, graphics memory grew by about
// 0.25 GB per second of generated speech (2 GB after loading, 25 GB after three replies). These wrappers dispose every GPU tensor
// the moment the runner has replaced it; the vendored file is not changed for it.
function plugLeaks(m) {
  const gpu = t => !!t && t.location === "gpu-buffer", drop = t => { try { t.dispose(); } catch { /* already released */ } };
  const update = m.updateCache;
  m.updateCache = function (cache, outputs) {
    const old = Object.values(cache);
    update.call(this, cache, outputs);
    const kept = new Set(Object.values(cache));
    for (const t of old) if (gpu(t) && !kept.has(t)) drop(t);
    for (const t of Object.values(outputs)) if (gpu(t) && !kept.has(t)) drop(t);
  };
  const reset = m.reset;
  m.reset = function () { if (this.cache) for (const t of Object.values(this.cache)) if (gpu(t)) drop(t); return reset.call(this); };
  const session = m.vocoderSession, run = session.run.bind(session);
  let pending = [];                                                // the last step's GPU outputs, not yet fed back
  session.run = async feeds => {
    const fed = [feeds.past_keys, feeds.past_values, feeds.depth_slices_in];
    for (const t of pending) if (gpu(t) && !fed.includes(t)) drop(t);        // a new frame began: the last frame's final outputs are dead
    const out = await run(feeds);
    for (const t of fed) if (gpu(t)) drop(t);
    pending = [out.new_keys, out.new_values, out.depth_slices];
    return out;
  };
}

let model = null, turn = null, queue = Promise.resolve();
const fail = (error, fatal = false) => postMessage({ type: "error", message: String(error?.message || error), fatal });

async function load(m) {
  const t0 = performance.now();
  let adapterInfo = null;
  try {
    if (!navigator.gpu) throw new Error("This browser has no WebGPU: the in-browser model needs it.");
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) throw new Error("WebGPU is present but no graphics adapter was offered.");
    const info = adapter.info || {};
    adapterInfo = { vendor: info.vendor || "", architecture: info.architecture || "", device: info.device || "", description: info.description || "", maxBufferSize: adapter.limits.maxBufferSize, maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize, f16: adapter.features.has("shader-f16") };
    loading = true; loaded = 0; sessionOverrides = m.session || null; sessionCount = 0;
    model = new AudioModel();
    await model.load(m.modelUrl, { device: "webgpu", quantization: m.quantization || "q4",
      // Files that come from the browser's cache do not pass through fetch: the runner's own coarse percentage covers those.
      progressCallback: p => postMessage({ type: "progress", file: p.file || "", loaded, total: Math.max(TOTAL, loaded), stage: p.progress }) });
    loading = false;
    if (!model.audioDetokenizerSession || !model.vocoderSession) throw new Error("The model's audio decoder did not load: no speech output is possible.");
    plugLeaks(model);
    postMessage({ type: "ready", loadMs: Math.round(performance.now() - t0), adapter: adapterInfo, ort: `${ORT_VERSION} (${ORT_BUILD})`, downloaded: loaded });
  } catch (error) { loading = false; model = null; postMessage({ type: "error", message: String(error?.message || error), fatal: true, adapter: adapterInfo }); }
}

// ---- streamed decoding of audio codes
// The detokenizer turns codes [1, 8, T] into STFT frames [1, 6T, 1282] (80 ms of audio per code frame); the runner inverts them
// with an ISTFT. Decoding a chunk on its own would click at its edges, so each chunk is decoded with the frames before it (LEFT)
// and one frame after it (RIGHT, which costs 80 ms of latency on every chunk but the last), and only its own samples are kept.
// No per-chunk normalisation (the runner normalises a whole reply to its peak): a fixed gain and a hard limit.
// GAIN: the detokenizer's waveform peaks near 0.25 (measured on the replies of the real runs); the runner scales each finished
// reply to a 0.9 peak, which a stream cannot do.
const LEFT = 8, RIGHT = 1, FIRST_CHUNK = 3, CHUNK = 6, GAIN = 2.5;
async function decodeRange(codes, from, to, last) {
  const a2 = Math.max(0, from - LEFT), b = Math.min(codes.length, to + (last ? 0 : RIGHT)), T2 = b - a2;
  if (T2 < 2) return null;                                         // the detokenizer needs two frames: a one-frame reply is dropped
  const flat = new BigInt64Array(8 * T2);
  for (let t = 0; t < T2; t++) for (let cb = 0; cb < 8; cb++) flat[cb * T2 + t] = BigInt(Math.min(codes[a2 + t][cb], 2047));
  const out = await model.audioDetokenizerSession.run({ audio_codes: new ort.Tensor("int64", flat, [1, 8, T2]) });
  const stft = out.stft_features, data = stft.data, frames = stft.dims[1], bins = 641;
  const complex = new Array(bins);
  for (let f = 0; f < bins; f++) { const row = (complex[f] = new Array(frames)); for (let t = 0; t < frames; t++) { const mag = Math.exp(data[t * 1282 + f]), ang = data[t * 1282 + bins + f]; row[t] = [mag * Math.cos(ang), mag * Math.sin(ang)]; } }
  const wave = model.istftSamePadding(complex, 1280, 320, 1280, frames);
  const per = Math.round(wave.length / T2), start = (from - a2) * per, end = Math.min(wave.length, (to - a2) * per);
  const pcm = new Float32Array(Math.max(0, end - start));
  for (let i = 0; i < pcm.length; i++) { const v = wave[start + i] * GAIN; pcm[i] = v > 1 ? 1 : v < -1 ? -1 : Number.isFinite(v) ? v : 0; }
  return pcm;
}

async function runTurn(m) {
  if (!model) return fail("The model is not loaded.");
  const t0 = performance.now(), controller = new AbortController();
  const state = (turn = { id: m.id, controller, codes: [], decoded: 0, text: "", streamed: [], stats: { inputS: m.pcm.length / 16000, firstTextMs: null, firstFrameMs: null, firstAudioMs: null, frames: 0, decodeMs: 0, chunks: 0, peak: 0 } });
  const pump = async last => {
    // Called between the model's own steps (never while one of its sessions runs): decode what is ready.
    for (;;) {
      const have = state.codes.length, want = state.decoded === 0 ? FIRST_CHUNK : CHUNK;
      const to = last ? have : Math.min(have - RIGHT, state.decoded + want);
      if (to <= state.decoded || (!last && to - state.decoded < want)) return;
      const t = performance.now(), pcm = await decodeRange(state.codes, state.decoded, to, last && to === have);
      state.stats.decodeMs += performance.now() - t; state.stats.chunks++;
      state.decoded = to;
      if (pcm && pcm.length && !controller.signal.aborted) {
        for (let i = 0; i < pcm.length; i++) { const v = Math.abs(pcm[i]); if (v > state.stats.peak) state.stats.peak = v; }
        if (state.stats.firstAudioMs === null) state.stats.firstAudioMs = Math.round(performance.now() - t0);
        if (m.verify) state.streamed.push(pcm.slice());
        postMessage({ type: "audio", id: m.id, pcm }, [pcm.buffer]);
      }
      if (last && state.decoded >= have) return;
    }
  };
  // The runner awaits this between steps: the place to decode without two sessions running at once.
  const sample = model.sampleAudioCodes;
  model.sampleAudioCodes = async function (...args) { await pump(false); return sample.apply(this, args); };
  let status = "completed";
  try {
    const result = await model.generateInterleaved(m.pcm, 16000, "", {
      systemPrompt: m.system || undefined, signal: controller.signal, maxNewTokens: m.maxNewTokens || 1024,
      onToken: full => { const delta = full.slice(state.text.length); if (!delta) return; state.text = full; if (state.stats.firstTextMs === null) state.stats.firstTextMs = Math.round(performance.now() - t0); if (!controller.signal.aborted) postMessage({ type: "text", id: m.id, delta }); },
      onAudioFrame: frame => { state.codes.push(frame); state.stats.frames++; if (state.stats.firstFrameMs === null) state.stats.firstFrameMs = Math.round(performance.now() - t0); },
    });
    state.stats.genMs = Math.round(performance.now() - t0);
    if (controller.signal.aborted) status = "cancelled"; else await pump(true);
    if (m.verify && status === "completed" && state.codes.length > 2) {
      // How close is the streamed waveform to the runner's own whole-reply decode? (Both scaled to unit energy first.)
      const whole = await model.decodeAudioCodes(state.codes), n = Math.min(whole.length, state.streamed.reduce((a, c) => a + c.length, 0)), mine = new Float32Array(n);
      let p = 0; for (const c of state.streamed) { if (p >= n) break; mine.set(c.subarray(0, Math.min(c.length, n - p)), p); p += c.length; }
      let ab = 0, aa = 0, bb = 0; for (let i = 0; i < n; i++) { ab += mine[i] * whole[i]; aa += mine[i] * mine[i]; bb += whole[i] * whole[i]; }
      const r = ab / Math.sqrt(aa * bb || 1), g = ab / (bb || 1); let err = 0; for (let i = 0; i < n; i++) { const d = mine[i] - g * whole[i]; err += d * d; }
      state.stats.verify = { correlation: +r.toFixed(4), snrDb: +(10 * Math.log10((g * g * bb) / (err || 1e-12))).toFixed(1), samples: n, wholeSamples: whole.length };
    }
    state.text = result.text || state.text;
  } catch (error) { status = "failed"; fail(error); try { model.reset(); } catch { /* gone */ } }
  finally { model.sampleAudioCodes = sample; }
  const s = state.stats; s.totalMs = Math.round(performance.now() - t0); s.audioS = s.frames * 0.08; s.decodeMs = Math.round(s.decodeMs);
  s.realTimeFactor = s.genMs ? +(s.audioS / (s.genMs / 1000)).toFixed(2) : null; s.contextTokens = model.cacheSeqLen;
  turn = null;
  postMessage({ type: "done", id: m.id, status, text: state.text, stats: s });
}

// What this worker has, without the model: that its modules loaded, whether the page is cross-origin isolated, and (given a small
// ONNX file) that this build of the runtime starts and runs on its WebAssembly provider with one thread.
async function probe(m) {
  const out = { type: "probe", ort: `${ORT_VERSION} (${ORT_BUILD})`, isolated: self.crossOriginIsolated === true, webgpu: !!navigator.gpu, threads: ort.env.wasm.numThreads, runner: typeof AudioModel === "function" };
  if (m.onnx) { const s = await createSession(m.onnx, { executionProviders: ["wasm"] }); out.wasm = { inputs: [...s.inputNames], outputs: [...s.outputNames] }; await s.release?.(); }
  postMessage(out);
}

self.onmessage = e => {
  const m = e.data || {};
  if (m.type === "cancel") { turn?.controller.abort(); return; }                   // not queued: it must overtake the turn
  queue = queue.then(() => m.type === "load" ? load(m) : m.type === "turn" ? runTurn(m) : m.type === "reset" ? model?.reset() : m.type === "probe" ? probe(m) : null).catch(error => fail(error));
};
self.addEventListener("unhandledrejection", e => { fail(e.reason); });
