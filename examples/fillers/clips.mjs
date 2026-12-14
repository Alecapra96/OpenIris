// The clip library on disk (Node only): clips/clips.json says what each clip says, and
// clips/rendered/<voice>/ holds the audio made by make-clips.mjs: <id>.wav and manifest.json.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

export const CLIPS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "clips");

/** [{ id, letter, text }] from clips.json. */
export function readClips(file = path.join(CLIPS_DIR, "clips.json")) {
  const list = JSON.parse(fs.readFileSync(file, "utf8")).clips;
  return list.filter(c => c && typeof c.id === "string" && /^[a-z0-9_-]+$/i.test(c.id) && typeof c.text === "string");
}

/** What a rendered clip is checked against: change the text or the voice and the old audio no longer counts. */
export const clipHash = (text, voice) => crypto.createHash("sha256").update(`${voice}\n${text}`).digest("hex").slice(0, 16);

export const renderedDir = (voice, root = CLIPS_DIR) => path.join(root, "rendered", String(voice).replace(/[^A-Za-z0-9_.-]/g, "_"));

/** { id: { wav: Buffer, timings | null, text } } for every clip rendered in this voice whose hash still matches its text.
 *  A stale or missing clip is left out, so it is never played. */
export function loadRenderedClips(voice, { clips = readClips(), root = CLIPS_DIR } = {}) {
  const dir = renderedDir(voice, root), found = {};
  let manifest; try { manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")); } catch { return found; }
  for (const c of clips) {
    const m = manifest[c.id];
    if (!m || m.hash !== clipHash(c.text, voice)) continue;
    try { found[c.id] = { wav: fs.readFileSync(path.join(dir, c.id + ".wav")), timings: Array.isArray(m.timings) ? m.timings : null, text: c.text }; } catch { /* no audio: not played */ }
  }
  return found;
}
