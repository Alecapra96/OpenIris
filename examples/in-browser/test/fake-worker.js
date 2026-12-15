// A stand-in for worker.js with NO model: it speaks the same messages, so the adapter, the session, the player and the mouth
// can be tested without the weights or a graphics card. The page uses it only when its address says `worker=fake`.
// The "reply" is a fixed sentence and a tone that rises and falls like syllables.
const OUT_RATE = 24000, FRAME = 1920, CHUNK_FRAMES = 6, TOTAL = 2277166298;
const TEXT = "The capital of France is Paris. It is famous for the Eiffel Tower, for the Louvre and its paintings, and for its long history.";
const REPLY_S = 7.2;
const sleep = ms => new Promise(r => setTimeout(r, ms));
let cancelled = false, busy = Promise.resolve(), turns = 0, resets = 0;

function tone(from, n) {
  const pcm = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = (from + i) / OUT_RATE, syllable = Math.max(0, Math.sin(2 * Math.PI * 4 * t)) ** 0.7;
    pcm[i] = 0.28 * syllable * (Math.sin(2 * Math.PI * 140 * t) + 0.5 * Math.sin(2 * Math.PI * 280 * t) + 0.3 * Math.sin(2 * Math.PI * 700 * t));
  }
  return pcm;
}

async function load(m) {
  const t0 = performance.now();
  for (let i = 1; i <= 5; i++) { await sleep(60); postMessage({ type: "progress", file: "decoder_q4.onnx_data", loaded: Math.round(TOTAL * i / 5), total: TOTAL, stage: i * 20 }); }
  postMessage({ type: "ready", loadMs: Math.round(performance.now() - t0), adapter: { vendor: "none", architecture: "stand-in", description: "test worker, no model" }, ort: "none", downloaded: 0, fake: true, modelUrl: m.modelUrl, quantization: m.quantization });
}

async function turn(m) {
  const t0 = performance.now(), id = m.id, words = TEXT.split(/(?<= )/), frames = Math.round(REPLY_S / 0.08);
  cancelled = false; turns++;
  const stats = { inputS: m.pcm.length / 16000, inputPeak: m.pcm.reduce((a, v) => Math.max(a, Math.abs(v)), 0), system: m.system, firstTextMs: null, firstFrameMs: null, firstAudioMs: null, frames: 0, chunks: 0, turnNo: turns, resets };
  await sleep(120);
  let w = 0;
  for (let f = 0; f < frames && !cancelled; f += CHUNK_FRAMES) {
    // text runs ahead of the audio, as the model's does
    for (let k = 0; k < 4 && w < words.length; k++) { if (stats.firstTextMs === null) stats.firstTextMs = Math.round(performance.now() - t0); postMessage({ type: "text", id, delta: words[w++] }); }
    const n = Math.min(CHUNK_FRAMES, frames - f), pcm = tone(f * FRAME, n * FRAME);
    if (stats.firstAudioMs === null) stats.firstAudioMs = stats.firstFrameMs = Math.round(performance.now() - t0);
    stats.frames += n; stats.chunks++;
    postMessage({ type: "audio", id, pcm }, [pcm.buffer]);
    await sleep(n * 80 / 1.5);                                       // 1.5 times real time
  }
  while (w < words.length && !cancelled) postMessage({ type: "text", id, delta: words[w++] });
  stats.genMs = stats.totalMs = Math.round(performance.now() - t0); stats.audioS = stats.frames * 0.08; stats.decodeMs = 0;
  stats.realTimeFactor = +(stats.audioS / (stats.genMs / 1000)).toFixed(2); stats.contextTokens = 0;
  postMessage({ type: "done", id, status: cancelled ? "cancelled" : "completed", text: words.slice(0, w).join(""), stats });
}

self.onmessage = e => {
  const m = e.data || {};
  if (m.type === "cancel") { cancelled = true; return; }             // not queued: it overtakes the turn
  busy = busy.then(() => m.type === "load" ? load(m) : m.type === "turn" ? turn(m) : m.type === "reset" ? void resets++ : null);
};
