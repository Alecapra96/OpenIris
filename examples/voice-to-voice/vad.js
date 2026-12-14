// Voice activity detection: a speech probability for every 512-sample frame at 16 kHz.
//
//   const vad = createVad();                 // starts loading at once; process() may be called straight away
//   const p = await vad.process(frame);      // 0..1; frames are answered in the order they were given
//   vad.reset(); vad.destroy();
//
// Two ways to run; `vad.kind` (after `await vad.ready`) says which:
//   "silero"   Silero VAD v5 in a worker (vad-worker.js, vendor/silero-vad, vendor/onnxruntime-web)
//   "energy"   loudness against a tracked noise floor: the model could not load, or the page asked for it (?vad=energy).
//              Far cruder (a door slam is "speech"), but turn-taking still works in a quiet room.
// process() never rejects because of a load failure: it degrades to the energy detector and calls onFallback(error).

export const SILERO_URL = new URL("./vendor/silero-vad/silero_vad_v5.onnx", import.meta.url).href;

/** @param {{ minDb?: number, lowSnrDb?: number, highSnrDb?: number }} [o]  decibels above the noise floor that map to probability 0..1 */
export function createEnergyVad(o = {}) {
  const minDb = o.minDb ?? -50, low = o.lowSnrDb ?? 6, high = o.highSnrDb ?? 20;
  const rise = 1.5 * 0.032;                                            // the floor creeps up slowly (speech must not raise it) and drops at once
  let noise = null;
  return {
    process(frame) {
      let sum = 0; for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
      const db = 10 * Math.log10(sum / Math.max(1, frame.length) + 1e-12);
      if (noise === null) noise = Math.max(-90, Math.min(db, -35));    // the first frame may already be speech: never start above -35 dBFS
      else if (db < noise) noise = Math.max(-90, noise + (db - noise) * 0.5);
      else noise = Math.min(noise + rise, db);
      if (db < minDb) return 0;
      return Math.max(0, Math.min(1, (db - noise - low) / (high - low)));
    },
    reset() { noise = null; },
  };
}

/**
 * @param {{ energy?: boolean, modelUrl?: string, onFallback?: (error: Error) => void }} [o]
 * @returns {{ process(frame: Float32Array): Promise<number>, reset(): void, destroy(): void, ready: Promise<string>, kind: string }}
 */
export function createVad(o = {}) {
  let kind = "loading", impl = null, destroyed = false, worker = null, nextId = 1;
  const waiting = new Map();                                           // frame id → { resolve, frame }

  const useEnergy = error => {
    const e = createEnergyVad(); kind = "energy";
    impl = { process: async f => e.process(f), reset: () => e.reset(), destroy() {} };
    if (error) { try { o.onFallback?.(error instanceof Error ? error : new Error(String(error))); } catch { /* the caller's problem */ } }
    return kind;
  };
  const useWorker = () => new Promise(resolve => {
    let settled = false;
    const lost = error => {                                            // the worker died: answer what is waiting, then degrade
      try { worker?.terminate(); } catch { /* gone */ }
      worker = null;
      const e = createEnergyVad(), pending = [...waiting.values()]; waiting.clear();
      for (const w of pending) w.resolve(e.process(w.frame));
      const was = settled; settled = true;
      if (!destroyed) useEnergy(error);
      if (!was) resolve(kind);
    };
    try { worker = new Worker(new URL("./vad-worker.js", import.meta.url), { type: "module" }); }
    catch (e) { settled = true; return resolve(useEnergy(e)); }
    worker.onmessage = ({ data }) => {
      if (data.type === "ready") {
        kind = "silero"; settled = true;
        impl = {
          process: frame => new Promise(res => { const id = nextId++; waiting.set(id, { resolve: res, frame }); worker.postMessage({ type: "frame", id, frame }); }),
          reset: () => worker?.postMessage({ type: "reset" }),
          destroy: () => { try { worker?.terminate(); } catch { /* gone */ } worker = null; for (const w of waiting.values()) w.resolve(0); waiting.clear(); },
        };
        resolve(kind);
      } else if (data.type === "failed") lost(new Error(data.error));
      else if (data.type === "prob") { const w = waiting.get(data.id); if (w) { waiting.delete(data.id); w.resolve(data.p); } }
    };
    worker.onerror = ev => { ev?.preventDefault?.(); lost(new Error(ev?.message || "the VAD worker failed")); };
    worker.postMessage({ type: "load", modelUrl: o.modelUrl || SILERO_URL });
  });

  const ready = (async () => { try { return o.energy || typeof Worker === "undefined" ? useEnergy(null) : await useWorker(); } catch (e) { return useEnergy(e); } })();
  return {
    ready,
    get kind() { return kind; },
    process(frame) { return ready.then(() => (destroyed ? 0 : impl.process(frame))); },
    reset() { ready.then(() => { if (!destroyed) impl.reset(); }); },
    destroy() { if (destroyed) return; destroyed = true; ready.then(() => impl?.destroy()); },
  };
}
