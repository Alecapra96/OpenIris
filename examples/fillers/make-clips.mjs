#!/usr/bin/env node
// Render the filler clips (clips/clips.json) in your avatar's own voice, once.
//
//   node examples/fillers/make-clips.mjs --tts openai:http://127.0.0.1:8880 [--voice af_heart] [--tts-model kokoro]
//   node examples/fillers/make-clips.mjs --check [--voice af_heart]        only report which clips are rendered and current
//
// --tts takes what the agent-server's --tts takes (openai:<base-url>, elevenlabs, tone). Each clip is cut to 60 ms of
// quiet at both ends and given 250 ms of silence in front, so a sound device that wakes up late does not swallow the
// first syllable. Written to clips/rendered/<voice>/: <id>.wav and manifest.json with a hash of each clip's text and
// voice (a clip whose text or voice changed is not played until it is rendered again) and its character timings when
// the engine gives them (the OpenAI-style route does not: the page then aligns the text to the audio itself).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeTts, pcmFromWav, wavFromPcm } from "../agent-server/tts.mjs";
import { readClips, clipHash, renderedDir, loadRenderedClips } from "./clips.mjs";

const LEAD_IN_S = 0.25, MARGIN_S = 0.06, QUIET = 300;             // QUIET: a 16-bit sample level below which sound counts as silence

/** Cut the quiet from both ends (keeping `margin`) and put `leadIn` of silence in front. Returns { samples, shift }:
 *  shift is how many seconds later (or, negative, earlier) everything now is: add it to the timings. */
export function trim(samples, rate, { margin = MARGIN_S, leadIn = LEAD_IN_S, quiet = QUIET } = {}) {
  let first = 0, last = samples.length - 1;
  while (first <= last && Math.abs(samples[first]) < quiet) first++;
  while (last >= first && Math.abs(samples[last]) < quiet) last--;
  const lead = Math.round(leadIn * rate);
  if (first > last) return { samples: new Int16Array(lead), shift: 0 };   // all quiet: the lead-in alone
  const keep = Math.round(margin * rate), a = Math.max(0, first - keep), b = Math.min(samples.length, last + 1 + keep);
  const out = new Int16Array(lead + (b - a)); out.set(samples.subarray(a, b), lead);
  return { samples: out, shift: (lead - a) / rate };
}

/** Render every clip (or those in `only`) with `synth` into `root`. Returns the manifest. */
export async function renderClips({ synth, voice, clips = readClips(), root, only = null, log = () => {} }) {
  const dir = renderedDir(voice, root); fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "manifest.json");
  let manifest = {}; try { manifest = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* first render */ }
  for (const c of clips) {
    if (only && !only.includes(c.id)) continue;
    const { wav, timings } = await synth(c.text), { samples, rate } = pcmFromWav(wav), t = trim(samples, rate);
    fs.writeFileSync(path.join(dir, c.id + ".wav"), wavFromPcm(t.samples, rate));
    manifest[c.id] = {
      hash: clipHash(c.text, voice), text: c.text, voice, seconds: +(t.samples.length / rate).toFixed(3),
      timings: timings ? timings.map(x => ({ char: x.char, start: +Math.max(0, x.start + t.shift).toFixed(3), end: +Math.max(0, x.end + t.shift).toFixed(3) })) : null,
    };
    log(`${c.id}: ${manifest[c.id].seconds} s  "${c.text}"`);
  }
  fs.writeFileSync(file, JSON.stringify(manifest, null, 1) + "\n");
  return manifest;
}

// Compared as real paths, so that starting the script through a symbolic link still runs it.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2), opt = name => { const i = args.indexOf("--" + name); return i >= 0 ? args[i + 1] : undefined; };
  const voice = opt("voice") || "af_heart", root = opt("out"), clips = readClips();
  if (args.includes("--check")) {
    const have = loadRenderedClips(voice, { clips, root });
    for (const c of clips) console.log(`${c.id}: ${have[c.id] ? "rendered" : "missing or stale"}  "${c.text}"`);
    process.exit(clips.every(c => have[c.id]) ? 0 : 1);
  }
  try {
    if (!opt("tts")) throw new Error("say which speech engine: --tts openai:<base-url>   (or --check)");
    const tts = makeTts(opt("tts"), { voice, model: opt("tts-model") });
    if (!tts.synth) throw new Error("--tts browser renders nothing: the browser speaks the clips' text itself");
    await renderClips({ synth: tts.synth, voice, clips, root, only: opt("only")?.split(","), log: console.log });
    console.log(`written to ${path.relative(process.cwd(), renderedDir(voice, root))}`);
  } catch (e) { console.error(e.message); process.exit(1); }
}
