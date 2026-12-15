#!/usr/bin/env node
// Record the samples shown in the README: each avatar says its line from media/samples/samples.json.
//
//   node scripts/make-samples.mjs [<avatar id> …] [--quality full|small|tiny] [--size 480x600] [--zoom 1.0] [--software]
//
// For each avatar (all of them by default) it reads media/samples/<id>.wav and <id>.json (the line in that avatar's voice with
// per-character timings) and writes, in media/samples/:
//   <id>.webm   the avatar saying it: picture and sound, recorded from the canvas while it plays.
//   <id>.webp   the same clip as a silent animated picture, which a README can show in place.
// `iris-360` has no recording of its own: it says Iris's line while the camera makes one lap around it.
//
// The recording is made in real time, so it wants a real GPU (OpenGL through EGL). --software uses software GL instead:
// it works anywhere, at a few frames a second. Animated WebP is written with Python's Pillow (python3 -c "import PIL").
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { startServer, REPO_ROOT } from "./serve.mjs";

const argv = process.argv.slice(2), flag = n => argv.includes("--" + n);
const opt = (n, d) => { const i = argv.indexOf("--" + n); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const VALUE_FLAGS = new Set(["--quality", "--size", "--zoom"]);
const DIR = path.join(REPO_ROOT, "media/samples");
const SOFTWARE = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"];
// OpenGL through EGL. (With ANGLE's Vulkan back end and Chromium's Vulkan compositor together, headless pictures came out scrambled here.)
const GPU = ["--use-gl=angle", "--use-angle=gl-egl", "--ignore-gpu-blocklist"];

/** Animated WebP from single pictures, with Pillow. */
function animate(shots, fps, out) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "openiris-samples-"));
  try {
    shots.forEach((b64, i) => fs.writeFileSync(path.join(tmp, String(i).padStart(4, "0") + ".webp"), Buffer.from(b64, "base64")));
    execFileSync("python3", ["-c", "import sys, glob\nfrom PIL import Image\nd, out, ms = sys.argv[1], sys.argv[2], int(sys.argv[3])\nf = [Image.open(p).convert('RGB') for p in sorted(glob.glob(d + '/*.webp'))]\nf[0].save(out, save_all=True, append_images=f[1:], duration=ms, loop=0, quality=72, method=6)\n", tmp, out, String(Math.round(1000 / fps))]);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

async function main() {
  const samples = JSON.parse(fs.readFileSync(path.join(DIR, "samples.json"), "utf8")), catalogue = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "avatars/catalogue.json"), "utf8"));
  const named = argv.filter((a, i) => !a.startsWith("--") && !VALUE_FLAGS.has(argv[i - 1])), ids = named.length ? named : catalogue.avatars.map(a => a.id);
  const [width, height] = opt("size", "480x600").split("x").map(Number), FPS = 12;
  const jobs = ids.map(id => {
    const entry = catalogue.avatars.find(a => a.id === id); if (!entry) throw new Error(`no avatar "${id}" in avatars/catalogue.json`);
    const clip = entry.orbit ? "iris" : id, tagged = samples.lines[clip]; if (!tagged) throw new Error(`no line for "${clip}" in media/samples/samples.json`);
    const quality = opt("quality", "full");
    if (!fs.existsSync(path.join(DIR, clip + ".wav"))) throw new Error(`media/samples/${clip}.wav is missing`);
    return { id, clip, tagged, orbit: !!entry.orbit, model: entry.files[quality], quality, zoom: Number(opt("zoom", (entry.orbit ? 1.25 : 1.0) * (entry.homeZoom || 1))), webm: path.join(DIR, id + ".webm"), webp: path.join(DIR, id + ".webp") };
  });
  const server = await startServer({ port: 0, base: "/" });
  try {
    const browser = await chromium.launch({ args: [...(flag("software") ? SOFTWARE : GPU), "--autoplay-policy=no-user-gesture-required"] });
    try {
      for (const j of jobs) {
        const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
        const errors = []; page.on("pageerror", e => errors.push(e.message));
        await page.goto(`${server.url}scripts/sample-clip.html?zoom=${j.zoom}${j.orbit ? "&orbit=1" : ""}&model=${encodeURIComponent("../avatars/" + j.model)}&clip=${encodeURIComponent("../media/samples/" + j.clip)}`);
        await page.waitForFunction(() => window.__clip && (window.__clip.ready || window.__clip.error), null, { timeout: 180000 });
        const state = await page.evaluate(() => ({ error: window.__clip.error, gl: window.__clip.gl }));
        if (state.error || errors.length) throw new Error(`${j.id}: ${state.error || errors.join("; ")}`);
        const r = await page.evaluate(o => window.__clip.record(o), { tagged: j.tagged, frames: FPS, frameWidth: 300 });
        fs.writeFileSync(j.webm, Buffer.from(r.webm, "base64"));
        animate(r.shots, FPS, j.webp);
        console.log(`record  ${j.id}: ${r.seconds.toFixed(1)} s, ${j.quality} model, ${r.type}, ${fs.statSync(j.webm).size.toLocaleString()} bytes, picture ${fs.statSync(j.webp).size.toLocaleString()} bytes (${r.shots.length} frames); GL: ${state.gl}`);
        await page.close();
      }
    } finally { await browser.close(); }
  } finally { await server.close(); }
}

main().catch(error => { console.error("make-readme-media: " + (error?.message || error)); process.exit(1); });
