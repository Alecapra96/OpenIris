#!/usr/bin/env node
// The same comparison as the page, on the command line. Node's standard library only: no browser, no GPU, no npm packages.
// It runs the viewer's own "timed" and "loudness" drivers and the audio-viseme analyser over a clip that has true timings,
// and prints how the two audio drivers agree with the timed one.
//
//   node examples/mouth-drivers/compare.mjs                     all five recorded lines (media/samples/<id>.wav + .json)
//   node examples/mouth-drivers/compare.mjs --clip nova         one of them
//   node examples/mouth-drivers/compare.mjs --clip path/to/clip a clip of your own: path/to/clip.wav (16-bit PCM) and
//                                                               path/to/clip.json { text, timings: [{ char, start, end }] }
//   --json out.json    also write everything, the per-frame tracks included
//   --delay 0.02       seconds a viseme frame takes to reach the page (default 0.02)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { OpenAvatarViewer } from "../../viewer/openavatar-viewer.js";
import { resample } from "../voice-to-voice/resample.js";
import { parseModel } from "../voice-to-voice/viseme-core.js";
import { simulateDrivers, compareTracks, decodeWav, openness, frameAccuracy } from "./sim.js";

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, "../..");
export const MODEL_FILE = path.join(HERE, "../voice-to-voice/vendor/headaudio/dist/model-en-mixed.bin");
export const SAMPLES = ["iris", "sofia", "marcus", "nova", "nami"];
/** The rate the page's audio context runs at: the clip is resampled to it, as the page does. */
export const RATE = 48000;

/** "nova" → media/samples/nova; anything else is the path of a clip without its extension. */
export const clipBase = name => (SAMPLES.includes(name) ? path.join(ROOT, "media/samples", name) : path.resolve(String(name).replace(/\.(wav|json)$/, "")));

export function loadClip(base) {
  const wav = fs.readFileSync(base + ".wav"), meta = JSON.parse(fs.readFileSync(base + ".json", "utf8"));
  const { pcm, sampleRate } = decodeWav(wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength));
  return { pcm: sampleRate === RATE ? pcm : resample(pcm, sampleRate, RATE), sampleRate: RATE, timings: meta.timings, text: meta.text };
}
export function loadModel() { const b = fs.readFileSync(MODEL_FILE); return parseModel(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); }
/** The pronouncing dictionary, so that the timed track is the one a page shows (spelling rules alone give other phones). */
export function useLexicon() { return OpenAvatarViewer.setLexicon(fs.readFileSync(path.join(ROOT, "viewer/lexicon/cmudict.txt"), "utf8"), "cmudict"); }

/** @param {{ clip?: string, delay?: number }} [o] */
export function runComparison(o = {}) {
  useLexicon();
  const clip = loadClip(clipBase(o.clip || "iris")), model = loadModel();
  const sim = simulateDrivers({ ...clip, viewer: OpenAvatarViewer, model, messageDelayS: o.delay });
  return { clip, sim, visemes: compareTracks(sim, "timed", "visemes"), loudness: compareTracks(sim, "timed", "loudness"), accuracy: frameAccuracy(sim.frames, clip.timings, OpenAvatarViewer) };
}

const f = (x, d = 2) => (x === null || x === undefined ? "–" : (+x).toFixed(d)), ms = x => (x === null || x === undefined ? "–" : Math.round(x * 1000) + " ms");
export function report(r) {
  const lines = [`clip: "${r.clip.text}" (${f(r.sim.duration)} s), ${r.sim.frames.length} analysis frames, ${r.sim.times.length} picture frames at ${r.sim.fps} a second`];
  lines.push("against the timed driver (true timings):        visemes from audio   loudness");
  const row = (label, k, fmt = f) => lines.push(`  ${label.padEnd(44)} ${String(fmt(k(r.visemes))).padEnd(20)} ${fmt(k(r.loudness))}`);
  row("correlation of mouth opening", x => x.opennessR); row("correlation of jaw drop", x => x.jawR);
  row("best lag (+ = later than timed)", x => x.bestLagS, ms); row("correlation at best lag", x => x.bestLagR);
  row("mean |difference| of opening (0..1)", x => x.meanAbsDiff);
  row("phrase onsets matched / in the reference", x => `${x.onsets.matched}/${x.onsets.reference}`, x => x);
  row("onset lag, median", x => x.onsets.medianS, ms); row("onset lag, p10 .. p90", x => `${ms(x.onsets.p10S)} .. ${ms(x.onsets.p90S)}`, x => x);
  for (const c of r.sim.controls) row(`correlation of "${c}"`, x => x.perControl[c]);
  const a = r.accuracy;
  lines.push(`viseme frames against the phones of the timings (${a.frames} frames): nearest viseme right ${f(a.exact * 100, 0)} %, in the top three ${f(a.top3 * 100, 0)} %, vowel or consonant right ${f(a.vowelOrConsonant * 100, 0)} %, taken for silence ${f(a.gatedAsSilence * 100, 0)} %`);
  return lines.join("\n");
}

// Compared as real paths, so that starting the script through a symbolic link still runs it.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const arg = n => { const i = process.argv.indexOf("--" + n); return i >= 0 ? process.argv[i + 1] : undefined; };
  const clips = arg("clip") ? [arg("clip")] : SAMPLES, results = [];
  for (const clip of clips) { const r = runComparison({ clip, delay: arg("delay") ? +arg("delay") : undefined }); results.push(r); console.log(report(r) + "\n"); }
  if (results.length > 1) {
    const mean = k => results.reduce((s, r) => s + k(r), 0) / results.length, share = k => { const m = results.reduce((s, r) => s + r[k].onsets.matched, 0), n = results.reduce((s, r) => s + r[k].onsets.reference, 0); return `${m}/${n}`; };
    console.log(`over ${results.length} clips: opening correlation ${f(mean(r => r.visemes.opennessR))} (visemes) against ${f(mean(r => r.loudness.opennessR))} (loudness); mean |difference| ${f(mean(r => r.visemes.meanAbsDiff))} against ${f(mean(r => r.loudness.meanAbsDiff))}; onsets matched ${share("visemes")} against ${share("loudness")}; nearest viseme right ${f(mean(r => r.accuracy.exact) * 100, 0)} %`);
  }
  if (arg("json")) {
    const round = rows => rows.map(row => Array.from(row, v => Math.round(v * 1000) / 1000));
    fs.writeFileSync(arg("json"), JSON.stringify(results.map(r => ({ text: r.clip.text, fps: r.sim.fps, controls: r.sim.controls, times: Array.from(r.sim.times, t => Math.round(t * 1000) / 1000),
      tracks: Object.fromEntries(Object.entries(r.sim.tracks).map(([k, v]) => [k, round(v)])), opening: Object.fromEntries(Object.entries(r.sim.tracks).map(([k, v]) => [k, v.map(x => Math.round(openness(x, r.sim.controls) * 1000) / 1000)])),
      visemes: r.visemes, loudness: r.loudness, accuracy: r.accuracy }))));
    console.log("wrote " + arg("json"));
  }
}
