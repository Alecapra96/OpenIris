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

// The Web Speech API gives a voice's name and language, never its gender, so picking one by gender means guessing from
// the name: these are real voice names shipped by the major browsers and operating systems (Windows, macOS/iOS,
// Chrome OS/Android, and Chrome's own "Google ..." voices), in no particular order of preference beyond "try them in
// this order". A voice this misses just falls back to the browser's own default, same as asking for no voice at all.
const FEMALE_VOICE_NAMES = ["zira", "aria", "jenny", "michelle", "ava", "emma", "samantha", "victoria", "karen", "moira", "tessa", "fiona", "susan", "allison", "serena", "kate", "salli", "joanna", "kendra", "kimberly", "ivy", "female", "flo", "shelley", "hortense", "amelie", "helena", "monica", "petra", "anna"];
const MALE_VOICE_NAMES = ["david", "guy", "mark", "ryan", "christopher", "alex", "daniel", "fred", "arthur", "matthew", "justin", "male", "eric", "oliver", "paul", "thomas", "pablo", "jorge", "stefan", "yannick"];

/**
 * The name of an installed voice that sounds like the given gender by its own name, best match first; or null if the
 * browser has no voice list yet (common right after a page loads: call again once `speechSynthesis.onvoiceschanged`
 * fires) or none of these names is installed, in which case the caller gets the browser's own default voice by
 * passing no `voiceName` at all.
 * @param {"female" | "male"} gender
 * @param {string} [lang] a BCP-47 tag ("en-GB"): voices for other languages are not considered when this is given
 */
export function voiceNameFor(gender, lang) {
  if (!hasBrowserVoice()) return null;
  const voices = synth().getVoices();
  const low = String(lang || "").toLowerCase().replace("_", "-"), family = low.slice(0, 2);
  const pool = lang ? voices.filter(v => v.lang?.toLowerCase().replace("_", "-").startsWith(family)) : voices;
  const hints = gender === "male" ? MALE_VOICE_NAMES : FEMALE_VOICE_NAMES;
  const sameRegion = v => !low.includes("-") || v.lang?.toLowerCase().replace("_", "-") === low;
  // Prefer, in order: the exact region, not just the language family (an installed "en-GB" voice answering an
  // "en-US" page would sound British, which is correct for neither this list's intent nor most callers' actual
  // language), and a cloud ("network") voice, since a cloud voice (Chrome's Google voices, Edge's "Online
  // (Natural)" ones) is almost always far more natural than a locally-installed one of the same name match.
  for (const preferRegion of [true, false]) {
    for (const preferNetwork of [true, false]) {
      for (const hint of hints) {
        const v = pool.find(v => v.name.toLowerCase().includes(hint) && (!preferNetwork || v.localService === false) && (!preferRegion || sameRegion(v)));
        if (v) return v.name;
      }
    }
  }
  return null;
}

/** `voiceNameFor`, waiting once for the voice list if the browser has not loaded it yet (most browsers; a few never
 * report it changing, so this also gives up after half a second and returns whatever is there by then, if anything). */
export function resolveVoiceFor(gender, lang) {
  const now = voiceNameFor(gender, lang);
  if (now || !hasBrowserVoice() || synth().getVoices().length) return Promise.resolve(now);
  return new Promise(resolve => {
    let done = false; const finish = () => { if (done) return; done = true; resolve(voiceNameFor(gender, lang)); };
    synth().addEventListener?.("voiceschanged", finish, { once: true });
    setTimeout(finish, 500);
  });
}

/** Every voice this browser actually has installed right now, as { name, lang, network } - for a page to offer its
 * own voice picker instead of (or alongside) the gender/lang guess above, since a name-matching guess can only ever
 * be a proxy for the real thing: this is the real list. `network` is true for a cloud voice (see voiceNameFor's own
 * comment on why that is usually the better-sounding choice). [] if the browser has no voice list yet or none at
 * all - see resolveVoices() below, which waits for it the same way resolveVoiceFor does. */
export function listVoices() {
  return hasBrowserVoice() ? synth().getVoices().map(v => ({ name: v.name, lang: v.lang, network: v.localService === false })) : [];
}

/** listVoices(), waiting once for the voice list if the browser has not loaded it yet. */
export function resolveVoices() {
  const now = listVoices();
  if (now.length || !hasBrowserVoice()) return Promise.resolve(now);
  return new Promise(resolve => {
    let done = false; const finish = () => { if (done) return; done = true; resolve(listVoices()); };
    synth().addEventListener?.("voiceschanged", finish, { once: true });
    setTimeout(finish, 500);
  });
}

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
