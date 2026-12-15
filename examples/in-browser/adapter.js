// The in-browser model as an adapter: the same interface as ../voice-to-voice/adapters/realtime.js, so the session, the player,
// the captions and the mouth of that example are used unchanged. The model lives in a worker (worker.js).
//
// It is turn-based: the user's audio is collected here while they speak and handed to the model whole at commit() (this model's
// encoder takes a finished clip). Reply text and audio stream back as they are generated.
//
//   connect({ instructions })       load the model (once a page) → Promise<{ inputRate, outputRate, loadMs, adapter, ort, downloaded }>
//   append(pcm: Float32Array)       microphone audio, 16 kHz mono
//   discard()                       that audio was not speech: forget it
//   commit()                        the user's turn is over: answer
//   cancel()                        stop the reply being generated
//   close()                         between conversations: stop anything running, keep the model
//   destroy()                       free the model
//   on(type, fn)                    "progress" { file, loaded, total, stage }        while loading
//                                   "response" { id }      "text" { id, delta }      "audio" { id, pcm, sampleRate }
//                                   "done" { id, status, audioS, text }              "stats" { … the worker's figures for the turn }
//                                   "error" { message, fatal }
export const MODEL_REPO = "LiquidAI/LFM2.5-Audio-1.5B-ONNX", MODEL_REVISION = "62318d95ddf42a65e742cdd6fd33df91874a801d";
export const MODEL_HOST = "https://huggingface.co";
export const MODEL_URL = `${MODEL_HOST}/${MODEL_REPO}/resolve/${MODEL_REVISION}`;
/** The bytes of the 4-bit set at that revision, as counted by the page that downloaded it. */
export const MODEL_BYTES = 2277166298;
export const IN_RATE = 16000, OUT_RATE = 24000;
/** Where Liquid AI's runner keeps the files: Cache Storage under this name, or this IndexedDB database where there is no Cache Storage. */
export const CACHE_NAME = "onnx-models-v1", IDB_NAME = "onnx-model-cache";
/**
 * Seconds of reply audio to hold before it starts: the model generates at about real time, with a pause at every group of text
 * tokens. With the player's default (0.16 s) one turn in the lab's runs had a gap; with 0.4 s none of nine had.
 */
export const START_BUFFER_S = 0.4;

const emitter = () => {
  const map = new Map();
  return {
    on(type, fn) { if (!map.has(type)) map.set(type, new Set()); map.get(type).add(fn); return () => map.get(type)?.delete(fn); },
    emit(type, payload) { for (const fn of [...(map.get(type) || [])]) { try { fn(payload); } catch (error) { console.error(`[in-browser] a "${type}" handler threw`, error); } } },
  };
};

/**
 * One per page: the worker and the 2.3 GB in it outlive a Stop / Start.
 * @param {{ modelUrl?: string, quantization?: string, session?: object|null, verify?: boolean, createWorker?: () => Worker }} [o]
 *   createWorker: a stand-in for the model's worker (the tests use one that speaks the same messages and has no model).
 */
export function createBrowserModel(o = {}) {
  const events = emitter();
  const createWorker = o.createWorker || (() => new Worker(new URL("./worker.js", import.meta.url), { type: "module", name: "openiris-in-browser-model" }));
  let worker = null, ready = null, info = null, frames = [], samples = 0, response = null, seq = 0, instructions = "", turns = 0;
  const post = (m, transfer) => worker?.postMessage(m, transfer || []);
  const onMessage = e => {
    const m = e.data || {};
    if (m.type === "progress") events.emit("progress", m);
    else if (m.type === "text") { if (response && response.id === m.id && !response.cancelled) { response.text += m.delta; events.emit("text", { id: m.id, delta: m.delta }); } }
    else if (m.type === "audio") { if (response && response.id === m.id && !response.cancelled) { response.audioS += m.pcm.length / OUT_RATE; events.emit("audio", { id: m.id, pcm: m.pcm, sampleRate: OUT_RATE }); } }
    else if (m.type === "done") {
      adapter.lastStats = m.stats; events.emit("stats", m.stats);
      if (response && response.id === m.id) { const r = response; response = null; events.emit("done", { id: m.id, status: r.cancelled ? "cancelled" : m.status, audioS: r.audioS, text: r.text }); }
    } else if (m.type === "error" && !m.fatal) events.emit("error", { message: m.message, fatal: false });
  };
  const adapter = {
    id: "in-browser-lfm25", lastStats: null,
    get info() { return info; },
    get connected() { return !!info; },
    get responding() { return !!response && !response.cancelled; },
    get inputRate() { return IN_RATE; }, get outputRate() { return OUT_RATE; },
    on: events.on,
    /** Load the model (once). A later call returns the same promise and starts a new conversation: the model forgets the last one. */
    connect(c = {}) {
      instructions = c.instructions || "";
      if (turns) { post({ type: "reset" }); turns = 0; }
      if (ready) return ready;
      ready = new Promise((resolve, reject) => {
        try { worker = createWorker(); } catch (error) { ready = null; reject(error); return; }
        const first = e => {
          const m = e.data || {};
          if (m.type === "ready") { info = { inputRate: IN_RATE, outputRate: OUT_RATE, ...m }; worker.removeEventListener("message", first); resolve(info); }
          else if (m.type === "error" && m.fatal) { worker.terminate(); worker = null; ready = null; reject(Object.assign(new Error(m.message), { adapter: m.adapter })); }
        };
        worker.addEventListener("message", first); worker.addEventListener("message", onMessage);
        worker.addEventListener("error", e => {
          const error = new Error("The model's worker failed: " + (e.message || "unknown error"));
          const loading = !info; ready = loading ? null : ready;
          if (loading) reject(error);
          events.emit("error", { message: error.message, fatal: true });
        });
        post({ type: "load", modelUrl: o.modelUrl || MODEL_URL, quantization: o.quantization || "q4", session: o.session || null });
      });
      return ready;
    },
    append(pcm) { if (!pcm || !pcm.length) return false; frames.push(pcm.slice()); samples += pcm.length; return true; },
    discard() { frames = []; samples = 0; },
    commit() {
      if (!info || !samples) return false;
      const pcm = new Float32Array(samples); let p = 0; for (const f of frames) { pcm.set(f, p); p += f.length; }
      frames = []; samples = 0;
      if (response) adapter.cancel();
      response = { id: `b${++seq}`, audioS: 0, text: "", cancelled: false }; turns++;
      events.emit("response", { id: response.id });
      post({ type: "turn", id: response.id, pcm, system: instructions, verify: !!o.verify }, [pcm.buffer]);
      return true;
    },
    /** The worker stops generating at once, so the model's own context ends near what was heard. */
    cancel() { if (!response || response.cancelled) return false; response.cancelled = true; post({ type: "cancel" }); return true; },
    close() {
      if (response) { adapter.cancel(); const r = response; response = null; events.emit("done", { id: r.id, status: "cancelled", audioS: r.audioS, text: r.text }); }
      frames = []; samples = 0;
    },
    destroy() { adapter.close(); worker?.terminate(); worker = null; ready = null; info = null; },
  };
  return adapter;
}
