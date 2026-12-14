// Speaking with the browser's own voice (speechSynthesis): no speech engine to set up, but only approximate lip sync.
// The browser plays that voice itself and gives no audio to analyse. So the mouth runs on timings estimated from the
// text alone, on the clock of a silent sound in the page's <audio> element, and that clock is moved to the right place
// whenever the browser reports a word ("boundary" events; not every browser or voice sends them).
import { textUnits } from "../../viewer/openavatar-align.js";

// Typical length in seconds of one sound, by the aligner's broad classes (vowel, glide, nasal, hiss, ...), and of pauses.
const SOUND_S = { V: 0.1, G: 0.06, N: 0.065, S: 0.09, F: 0.065, H: 0.06, T: 0.065, D: 0.065, A: 0.065 };
const PAUSE_S = 0.28, GAP_S = 0.015, LEAD_S = 0.05;

/** Text -> [{ char, start, end }] for every character, from the text alone: how long it would take at an average pace. */
export function estimateTimings(text, rate = 1) {
  const txt = String(text), { units } = textUnits(txt), span = new Array(txt.length).fill(null);
  let t = LEAD_S;
  for (const u of units) {
    if (u.kind === "pause") { t += u.edge ? 0 : (u.must ? PAUSE_S : GAP_S) / rate; continue; }
    const d = (SOUND_S[u.cls] || 0.065) / rate, [c0, c1] = u.chars, n = c1 - c0;
    for (let c = c0; c < c1; c++) {                               // a sound may cover several letters ("sh"), a letter several sounds ("x")
      const a = t + d * (c - c0) / n, b = t + d * (c - c0 + 1) / n;
      span[c] = span[c] ? [span[c][0], b] : [a, b];
    }
    t += d;
  }
  // characters with no sound of their own (spaces, punctuation, silent letters) fill the gap up to the next sounded one
  const timings = []; let last = 0;
  for (let c = 0; c < txt.length; c++) {
    let s = span[c];
    if (!s) { let next = t; for (let d = c + 1; d < txt.length; d++) if (span[d]) { next = span[d][0]; break; } s = /[\s,.;:!?]/.test(txt[c]) ? [last, Math.max(last, next)] : [last, last]; }
    s = [Math.max(s[0], last), Math.max(s[1], s[0], last)];
    timings.push({ char: txt[c], start: +s[0].toFixed(3), end: +s[1].toFixed(3) }); last = s[1];
  }
  return timings;
}

/** A silent WAV of `seconds` as an object URL: the clock the mouth runs on. Revoke it when done. */
export function silentWavUrl(seconds, rate = 8000) {
  const n = Math.ceil(seconds * rate), buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, n * 2, true);
  return URL.createObjectURL(new Blob([buf], { type: "audio/wav" }));
}

const synth = () => globalThis.speechSynthesis || null;
let neverStarted = false;
export const hasBrowserVoice = () => !!synth() && typeof SpeechSynthesisUtterance === "function";

/** Call inside a click: some browsers only let speechSynthesis start after one. */
export function unlockBrowserVoice() { if (hasBrowserVoice()) { synth().cancel(); synth().speak(new SpeechSynthesisUtterance("")); } }

/**
 * Say `text` with the browser's voice. Resolves when it ends: "ended", "stopped" (cancel() was called), or "silent" when the
 * browser has no voice that starts within `startMs` (a headless browser, or no voices installed): the caller then lets the
 * silent clock run to the end, so the mouth and captions still play.
 * @param {{ voiceName?: string, startMs?: number, onStart?: () => void, onWord?: (charIndex: number) => void }} o
 * @returns {{ done: Promise<"ended" | "stopped" | "silent">, cancel: () => void }}
 */
export function speakWithBrowser(text, o = {}) {
  let finish, timer, state = "waiting";
  const done = new Promise(r => { finish = how => { if (state === "over") return; state = "over"; clearTimeout(timer); r(how); }; });
  // No speech synthesis at all, or one that already failed to start and still lists no voices: do not wait for it again.
  if (!hasBrowserVoice() || (neverStarted && synth().getVoices().length === 0)) { finish("silent"); return { done, cancel() {} }; }
  const u = new SpeechSynthesisUtterance(text);
  const voice = o.voiceName ? synth().getVoices().find(v => v.name.toLowerCase().includes(o.voiceName.toLowerCase())) : null;
  if (voice) u.voice = voice;
  u.onstart = () => { if (state !== "waiting") return; state = "speaking"; neverStarted = false; clearTimeout(timer); o.onStart?.(); };
  u.onboundary = e => { if (state === "speaking" && (e.name === "word" || !e.name)) o.onWord?.(e.charIndex); };
  u.onend = () => finish("ended");
  u.onerror = e => finish(e.error === "canceled" || e.error === "interrupted" ? "stopped" : state === "waiting" ? "silent" : "ended");
  timer = setTimeout(() => { if (state === "waiting") { neverStarted = true; synth().cancel(); finish("silent"); } }, o.startMs ?? 1500);
  synth().speak(u);
  return { done, cancel() { if (state !== "over") { synth().cancel(); finish("stopped"); } } };
}
