// What can be known about this browser BEFORE anything is downloaded: is there WebGPU and a graphics adapter, how much memory
// does the device report, how much storage does the browser offer this site, and is the model already in its cache.
// A page cannot ask how much graphics memory is free: that one stays a statement of what the lab measured.
import { MODEL_URL, MODEL_BYTES, CACHE_NAME, IDB_NAME } from "./adapter.js";

/** What the lab's run used (README: Measured). */
export const NEEDS = Object.freeze({ gpuLoadedGB: 2.0, gpuPeakGB: 2.83, ramGB: 5, deviceMemoryGB: 8 });
export const gb = n => (n / 1e9).toFixed(2);

/** @returns {Promise<{ state: "ok"|"software"|"no-adapter"|"missing"|"insecure", adapter: object|null }>} */
export async function checkWebGpu() {
  if (!globalThis.isSecureContext) return { state: "insecure", adapter: null };
  if (!navigator.gpu) return { state: "missing", adapter: null };
  try {
    const a = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!a) return { state: "no-adapter", adapter: null };
    const i = a.info || {}, software = i.isFallbackAdapter === true || a.isFallbackAdapter === true || /swiftshader|llvmpipe|software/i.test(`${i.description || ""} ${i.device || ""} ${i.architecture || ""}`);
    return { state: software ? "software" : "ok", adapter: { vendor: i.vendor || "", architecture: i.architecture || "", device: i.device || "", description: i.description || "", maxBufferSize: a.limits.maxBufferSize } };
  } catch { return { state: "no-adapter", adapter: null }; }
}

/** How many of the model's files are in the browser's cache (the runner's Cache Storage), and whether the largest one is. */
export async function cachedModel() {
  try {
    if (typeof caches === "undefined" || !(await caches.has(CACHE_NAME))) return { files: 0, complete: false };
    const keys = (await (await caches.open(CACHE_NAME)).keys()).map(r => r.url).filter(u => u.startsWith(MODEL_URL + "/"));
    return { files: keys.length, complete: keys.some(u => u.endsWith("/decoder_q4.onnx_data")) };
  } catch { return { files: 0, complete: false }; }
}

/** Remove the downloaded model from this browser (both places the runner may have put it). */
export async function deleteCachedModel() {
  let removed = false;
  try { if (typeof caches !== "undefined") removed = await caches.delete(CACHE_NAME); } catch { /* no Cache Storage here */ }
  try { await new Promise(resolve => { const r = indexedDB.deleteDatabase(IDB_NAME); r.onsuccess = r.onerror = r.onblocked = () => resolve(); }); } catch { /* no IndexedDB here */ }
  return removed;
}

/**
 * Everything at once. `lines` is what the page shows: { kind: "ok"|"warn"|"bad", text }.
 * `canRun` is false only when the model certainly cannot run (no WebGPU); doubts are warnings and the visitor decides.
 */
export async function checkBrowser() {
  const gpu = await checkWebGpu(), cache = await cachedModel(), lines = [];
  const memoryGB = typeof navigator.deviceMemory === "number" ? navigator.deviceMemory : null;
  let storage = null;
  try { const e = await navigator.storage?.estimate?.(); if (e && e.quota) storage = { quota: e.quota, usage: e.usage || 0, free: e.quota - (e.usage || 0) }; } catch { /* not offered */ }

  const measured = `A page cannot see how much graphics memory is free. In the lab's run the model used ${NEEDS.gpuLoadedGB.toFixed(1)} GB of it once loaded and ${NEEDS.gpuPeakGB.toFixed(1)} GB at its peak.`;
  if (gpu.state === "ok") lines.push({ kind: "ok", text: `WebGPU: found (${[gpu.adapter.vendor, gpu.adapter.architecture, gpu.adapter.description].filter(Boolean).join(", ") || "adapter not named"}). ${measured}` });
  else if (gpu.state === "software") lines.push({ kind: "warn", text: `WebGPU here is a software renderer (${gpu.adapter.description || gpu.adapter.architecture || "no graphics card is used"}). The model would run far below the speed of speech. You can still try.` });
  else if (gpu.state === "no-adapter") lines.push({ kind: "bad", text: "WebGPU: this browser has it, but it offered no graphics adapter (graphics acceleration may be off, or the driver blocked). The model cannot run here. Nothing was downloaded." });
  else if (gpu.state === "insecure") lines.push({ kind: "bad", text: "WebGPU: not available, because this page was not opened over https or from localhost. The model cannot run here. Nothing was downloaded." });
  else lines.push({ kind: "bad", text: "WebGPU: not available in this browser. The model cannot run here. Use a current desktop Chrome or Edge on a computer with a graphics card. Nothing was downloaded." });

  if (memoryGB !== null && memoryGB < NEEDS.deviceMemoryGB) lines.push({ kind: "warn", text: `Memory: this device reports ${memoryGB} GB. The lab's browser used about ${NEEDS.ramGB} GB with the model loaded, so it may not fit here.` });
  else if (memoryGB !== null) lines.push({ kind: "ok", text: `Memory: this device reports ${memoryGB} GB (a rounded figure). The lab's browser used about ${NEEDS.ramGB} GB with the model loaded.` });

  if (cache.complete) lines.push({ kind: "ok", text: `Download: not needed. The model is already in this browser's cache (${cache.files} files).` });
  else if (storage && storage.free < MODEL_BYTES) lines.push({ kind: "warn", text: `Storage: the browser offers this site ${gb(storage.free)} GB, less than the model's ${gb(MODEL_BYTES)} GB. It can still be downloaded, but it may not be kept for the next visit.` });
  else if (storage) lines.push({ kind: "ok", text: `Storage: the browser offers this site ${gb(storage.free)} GB; the model takes ${gb(MODEL_BYTES)} GB of it.` });

  return { gpu, cache, memoryGB, storage, isolated: globalThis.crossOriginIsolated === true, canRun: gpu.state === "ok" || gpu.state === "software", lines };
}
