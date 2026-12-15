// The recorded demo: what the room does when no model server answers (the public site has none).
//
// Each of the five avatars has one recorded line in ../../media/samples/: <id>.wav (24 kHz mono, 16-bit) and <id>.json
// ({ text, timings }, one { char, start, end } in seconds for every character). Here a line is cut into its sentences, so a
// seat can say one sentence a turn: the turn-taking is the real line.js, only the words and the voices are recorded.
import { parseTags } from "../../viewer/openavatar-behaviour.js";

const SAMPLES = new URL("../../media/samples/", import.meta.url);
/** The seats that have a recorded line: the five avatars under their own names. */
export const DEMO_SEATS = 5;
/** thinkMs: how long a seat "has the line" before it speaks (a model would be writing). fadeS: each cut fades in and out. */
export const DEMO = Object.freeze({ thinkMs: 450, fadeS: 0.008 });

/** A 16-bit PCM WAV file → { pcm: Float32Array (the first channel), rate }. */
export function decodeWav(buffer) {
  const v = new DataView(buffer), tag = o => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (v.byteLength < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("Not a WAV file.");
  let rate = 0, channels = 1, bits = 16, at = 12;
  while (at + 8 <= v.byteLength) {
    const id = tag(at), size = v.getUint32(at + 4, true), body = at + 8;
    if (id === "fmt ") { channels = v.getUint16(body + 2, true); rate = v.getUint32(body + 4, true); bits = v.getUint16(body + 14, true); }
    if (id === "data") {
      if (bits !== 16 || !rate) throw new Error("Only 16-bit PCM WAV files are read here.");
      const n = Math.floor(Math.min(size, v.byteLength - body) / (2 * channels)), pcm = new Float32Array(n);
      for (let i = 0; i < n; i++) pcm[i] = v.getInt16(body + 2 * channels * i, true) / 32768;
      return { pcm, rate };
    }
    at = body + size + (size & 1);
  }
  throw new Error("The WAV file has no audio.");
}

/**
 * A line cut into sentences. Each cut falls in the middle of the pause between two sentences, and each piece's timings
 * start at 0, so a piece is a small clip of its own.
 * @param {string} text @param {Array<{ char: string, start: number, end: number }>} timings
 * @param {Float32Array} pcm @param {number} rate @param {Array<{ name: string, index: number }>} [tags]   positions in `text`
 * @returns {Array<{ text: string, tags: string[], pcm: Float32Array, rate: number, timings: Array<object>, seconds: number }>}
 */
export function cutSentences(text, timings, pcm, rate, tags = []) {
  const ranges = []; let from = 0;
  for (let i = 0; i < text.length; i++) {
    if (!/[.!?]/.test(text[i]) || (i + 1 < text.length && text[i + 1] !== " ")) continue;
    ranges.push([from, i + 1]); from = i + 2;
  }
  if (from < text.length) ranges.push([from, text.length]);
  const total = pcm.length / rate, fade = Math.round(DEMO.fadeS * rate);
  return ranges.map(([a, b], k) => {
    const startS = k === 0 ? 0 : (timings[ranges[k - 1][1] - 1].end + timings[a].start) / 2;
    const endS = k === ranges.length - 1 ? total : (timings[b - 1].end + timings[ranges[k + 1][0]].start) / 2;
    const piece = pcm.slice(Math.round(startS * rate), Math.round(endS * rate));
    for (let i = 0; i < fade && i < piece.length; i++) { piece[i] *= i / fade; piece[piece.length - 1 - i] *= i / fade; }
    return { text: text.slice(a, b), rate, pcm: piece, seconds: piece.length / rate,
      timings: timings.slice(a, b).map(t => ({ char: t.char, start: Math.max(0, t.start - startS), end: Math.max(0, t.end - startS) })),
      // a tag belongs to the sentence it stands in; one after the very last word, to the last sentence
      tags: tags.filter(t => t.index >= a && (k === ranges.length - 1 || t.index < ranges[k + 1][0])).map(t => t.name) };
  });
}

let tagged = null;
/** The recorded line of one avatar, in sentences. Fetched once. */
const clips = new Map();
export function loadClip(id) {
  if (!clips.has(id)) clips.set(id, (async () => {
    const get = async name => { const r = await fetch(new URL(name, SAMPLES)); if (!r.ok) throw new Error(`The recorded line ${name} could not be loaded (${r.status}).`); return r; };
    tagged ||= get("samples.json").then(r => r.json()).catch(() => ({}));
    const [meta, wav, lines] = await Promise.all([get(`${id}.json`).then(r => r.json()), get(`${id}.wav`).then(r => r.arrayBuffer()), tagged]);
    const { pcm, rate } = decodeWav(wav);
    // The same line as a language model would write it, with expression tags: used when its words are the recorded ones.
    const parsed = parseTags(lines?.lines?.[id] || "");
    return cutSentences(meta.text, meta.timings, pcm, rate, parsed.text === meta.text ? parsed.tags : []);
  })());
  return clips.get(id);
}
