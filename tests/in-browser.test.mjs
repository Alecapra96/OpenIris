// examples/in-browser WITHOUT the model: no weights are downloaded, the model is not run and no graphics card is used.
// What is covered: the page before the download (headless Chromium, software GL, no WebGPU adapter), the adapter's message
// protocol against a fake Worker (in Node), the real worker's modules loading on a page that is not cross-origin isolated,
// and one spoken turn through the session, the player and the mouth with a stand-in worker (examples/in-browser/test/fake-worker.js).
//
//   node --test tests/in-browser.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { chromium } from "playwright";
import { startServer, REPO_ROOT } from "../scripts/serve.mjs";
import { GL_ARGS } from "./helpers.mjs";
import { createBrowserModel, MODEL_URL, MODEL_BYTES, MODEL_REPO, OUT_RATE } from "../examples/in-browser/adapter.js";

const HERE = path.join(REPO_ROOT, "examples/in-browser");
const SHOTS = process.env.IN_BROWSER_SHOTS || "";                 // a folder: the test then writes screenshots into it
const waitFor = (page, fn, timeout = 90000, arg) => page.waitForFunction(fn, arg, { timeout, polling: 50 });

// ---- Node only: the folder itself

test("the vendored files are the ones the manifest names, and none is over 50 MB", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(HERE, "vendor/manifest.json"), "utf8"));
  const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const onDisk = walk(path.join(HERE, "vendor")).map(f => path.relative(path.join(HERE, "vendor"), f).split(path.sep).join("/")).filter(f => f !== "manifest.json").sort();
  assert.deepEqual(manifest.files.map(f => f.file).sort(), onDisk);
  for (const f of manifest.files) {
    const data = fs.readFileSync(path.join(HERE, "vendor", f.file));
    assert.equal(data.length, f.bytes, f.file);
    assert.equal(crypto.createHash("sha256").update(data).digest("hex"), f.sha256, f.file);
  }
  for (const f of walk(HERE)) assert.ok(fs.statSync(f).size < 50e6, `${f} is under 50 MB`);
  // the license travels with the runner, and the changed file says that it was changed
  assert.match(fs.readFileSync(path.join(HERE, "vendor/lfm25-audio-demo/LICENSE.txt"), "utf8"), /LFM Open License v1\.0/);
  assert.match(fs.readFileSync(path.join(HERE, "vendor/lfm25-audio-demo/audio-model.js"), "utf8").split("\n")[0], /^\/\/ MODIFIED by OpenIris from https:\/\/huggingface\.co\/spaces\/LiquidAI\//);
  // nothing in the page's own code names another host than the model's
  for (const f of ["index.html", "app.js", "adapter.js", "worker.js", "checks.js"]) {
    const hosts = [...fs.readFileSync(path.join(HERE, f), "utf8").matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map(m => m[1]).filter(h => !["huggingface.co", "github.com"].includes(h));
    assert.deepEqual(hosts, [], `${f} names no other host`);
  }
});

/** A Worker that records what it is sent and lets the test answer. */
class FakeWorker extends EventTarget {
  constructor() { super(); this.sent = []; this.terminated = false; }
  postMessage(m, transfer) { this.sent.push({ ...m, transferred: (transfer || []).length }); }
  terminate() { this.terminated = true; }
  say(data) { this.dispatchEvent(Object.assign(new Event("message"), { data })); }
  fail(message) { this.dispatchEvent(Object.assign(new Event("error"), { message })); }
}

test("the adapter and the worker's messages: load, progress, one turn, a cancelled turn, a new conversation, a failed load", async () => {
  let w = null;
  const model = createBrowserModel({ createWorker: () => (w = new FakeWorker()) });
  const seen = [];
  for (const type of ["progress", "response", "text", "audio", "done", "stats", "error"]) model.on(type, e => seen.push({ type, ...e }));
  assert.equal(model.connected, false);
  assert.equal(model.commit(), false, "nothing is sent before the model is loaded");

  // load: one message, the pinned address; progress is passed on; "ready" resolves connect()
  const ready = model.connect({ instructions: "You are Iris." });
  assert.equal(model.connect({ instructions: "You are Iris." }), ready, "a second connect() does not start a second worker");
  assert.deepEqual(w.sent, [{ type: "load", modelUrl: MODEL_URL, quantization: "q4", session: null, transferred: 0 }]);
  assert.match(MODEL_URL, /^https:\/\/huggingface\.co\/LiquidAI\/LFM2\.5-Audio-1\.5B-ONNX\/resolve\/[0-9a-f]{40}$/);
  w.say({ type: "progress", file: "decoder_q4.onnx_data", loaded: 1000, total: MODEL_BYTES });
  w.say({ type: "ready", loadMs: 12, adapter: { vendor: "test" }, ort: "x", downloaded: 1000 });
  const info = await ready;
  assert.equal(info.inputRate, 16000); assert.equal(info.outputRate, 24000); assert.equal(info.loadMs, 12);
  assert.equal(model.connected, true);
  assert.deepEqual(seen.shift(), { type: "progress", file: "decoder_q4.onnx_data", loaded: 1000, total: MODEL_BYTES });

  // a turn: the microphone's frames are handed over whole, as one transferred buffer, with the instructions
  assert.equal(model.commit(), false, "an empty turn is not sent");
  model.append(new Float32Array(512).fill(0.25)); model.append(new Float32Array(512).fill(-0.5));
  assert.equal(model.commit(), true);
  const turn = w.sent.at(-1);
  assert.equal(turn.type, "turn"); assert.equal(turn.id, "b1"); assert.equal(turn.system, "You are Iris."); assert.equal(turn.transferred, 1);
  assert.equal(turn.pcm.length, 1024); assert.equal(turn.pcm[0], 0.25); assert.equal(turn.pcm[1023], -0.5);
  assert.equal(model.responding, true);
  w.say({ type: "text", id: "b1", delta: "Hello" });
  w.say({ type: "audio", id: "b1", pcm: new Float32Array(OUT_RATE / 2) });
  w.say({ type: "text", id: "b0", delta: "from an older turn" });      // not this reply's: dropped
  w.say({ type: "done", id: "b1", status: "completed", text: "Hello", stats: { audioS: 0.5 } });
  assert.deepEqual(seen.map(e => e.type), ["response", "text", "audio", "stats", "done"]);
  assert.equal(seen[2].sampleRate, 24000);
  assert.deepEqual(seen.at(-1), { type: "done", id: "b1", status: "completed", audioS: 0.5, text: "Hello" });
  assert.equal(model.responding, false); assert.deepEqual(model.lastStats, { audioS: 0.5 });

  // a burst that was not speech is forgotten
  model.append(new Float32Array(512)); model.discard();
  assert.equal(model.commit(), false);

  // an interruption: "cancel" goes to the worker, and what it still sends for that reply is not passed on
  seen.length = 0;
  model.append(new Float32Array(512)); model.commit();
  w.say({ type: "audio", id: "b2", pcm: new Float32Array(2400) });
  assert.equal(model.cancel(), true); assert.equal(model.cancel(), false);
  assert.equal(w.sent.at(-1).type, "cancel");
  w.say({ type: "audio", id: "b2", pcm: new Float32Array(2400) });
  w.say({ type: "text", id: "b2", delta: "never heard" });
  w.say({ type: "done", id: "b2", status: "completed", text: "x", stats: {} });
  assert.deepEqual(seen.map(e => e.type), ["response", "audio", "stats", "done"]);
  assert.equal(seen.at(-1).status, "cancelled"); assert.equal(seen.at(-1).audioS, 0.1);

  // a turn's own error is reported and is not fatal
  w.say({ type: "error", message: "one turn failed", fatal: false });
  assert.deepEqual(seen.at(-1), { type: "error", message: "one turn failed", fatal: false });

  // Start again: the same worker, and the model is told to forget the last conversation
  const before = w;
  await model.connect({ instructions: "You are Marcus." });
  assert.equal(w, before); assert.equal(w.sent.at(-1).type, "reset");
  model.append(new Float32Array(512)); model.commit();
  assert.equal(w.sent.at(-1).system, "You are Marcus.");
  model.close();
  assert.equal(w.sent.at(-1).type, "cancel"); assert.equal(model.connected, true, "close() keeps the model");
  model.destroy();
  assert.equal(w.terminated, true); assert.equal(model.connected, false);

  // a load that fails rejects with the worker's message, and the next connect() tries again with a new worker
  const other = createBrowserModel({ createWorker: () => (w = new FakeWorker()) });
  const failing = other.connect({});
  const first = w;
  first.say({ type: "error", message: "This browser has no WebGPU: the in-browser model needs it.", fatal: true });
  await assert.rejects(failing, /no WebGPU/);
  assert.equal(first.terminated, true);
  const again = other.connect({});
  assert.notEqual(w, first);
  w.say({ type: "ready", loadMs: 1 });
  await again;
});

// ---- the page

/** The fake microphone's file: silence, the first two sentences of the sample line, then a long silence. 48 kHz mono 16-bit. */
function micWav(file, leadS = 4, tailS = 110) {
  const src = fs.readFileSync(path.join(REPO_ROOT, "media/samples/iris.wav"));
  const meta = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "media/samples/iris.json"), "utf8"));
  const data = src.indexOf("data") + 8, rate = src.readUInt32LE(24);
  assert.equal(rate, 24000);
  const endS = meta.timings[meta.text.indexOf(".", 20)].end + 0.12, n = Math.round(endS * rate), out = 48000;
  const speech = new Int16Array(n * 2);
  for (let i = 0; i < n; i++) {
    const a = src.readInt16LE(data + 2 * i), b = i + 1 < n ? src.readInt16LE(data + 2 * (i + 1)) : 0, fade = Math.min(1, (n - i) / 480);
    speech[2 * i] = Math.round(a * fade); speech[2 * i + 1] = Math.round((a + b) / 2 * fade);
  }
  const total = Math.round((leadS + tailS) * out) + speech.length, wav = Buffer.alloc(44 + total * 2);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + total * 2, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(out, 24); wav.writeUInt32LE(out * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(total * 2, 40);
  Buffer.from(speech.buffer).copy(wav, 44 + Math.round(leadS * out) * 2);
  fs.writeFileSync(file, wav);
  return endS;
}

/** The kit's static server WITHOUT cross-origin isolation (what GitHub Pages gives) and a browser; every request is recorded. */
async function setup(t, { mic = false, base = "/" } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "in-browser-")), wav = path.join(dir, "mic.wav");
  if (mic) micWav(wav);
  const server = await startServer({ port: 0, base });
  const browser = await chromium.launch({ args: [...GL_ARGS, ...(mic ? ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${wav}`] : [])] });
  t.after(async () => { await browser.close(); await server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const context = await browser.newContext();
  const requests = [];
  context.on("request", r => requests.push(r.url()));
  return { browser: context, url: `${server.url}examples/in-browser/`, requests, origin: new URL(server.url).origin };
}
/** A page of the recorded context at a given size; uncaught errors and console errors are collected in page.errors. */
async function openPage(context, url, viewport) {
  const page = await context.newPage();
  await page.setViewportSize(viewport);
  page.errors = [];
  page.on("pageerror", e => page.errors.push(String(e.message || e)));
  page.on("console", m => { if (m.type() === "error") page.errors.push(m.text()); });
  await page.goto(url);
  return page;
}
const loaded = async page => {
  await waitFor(page, () => window.inBrowser?.checked && (window.inBrowser.ready || window.inBrowser.error), 120000);
  assert.equal(await page.evaluate(() => window.inBrowser.error), null, "the avatar loaded");
};
const shot = async (page, name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name) }); } };

test("before the download: the avatar, the notice, and a browser without WebGPU is told so (served from a sub-path, two sizes)", { timeout: 300000 }, async t => {
  const { browser, url, requests, origin } = await setup(t, { base: "/OpenIris/" });
  for (const [width, height] of [[1280, 800], [390, 844]]) {
    const page = await openPage(browser, `${url}?quality=tiny`, { width, height });
    await loaded(page);
    // the avatar is drawn
    assert.ok(await page.evaluate(() => { const c = document.querySelector("canvas.stage-canvas"); return c && c.width > 0 && c.height > 0 && window.inBrowser.stage.mouth.length > 0; }), "the avatar's canvas is drawing");
    // the notice: what, how much, from where, the license, what it needs
    const notice = (await page.textContent("#download")).replace(/\s+/g, " ");
    assert.ok(await page.locator("#download").evaluate(el => el.open), "the notice is open");
    assert.match(notice, /Nothing is downloaded until you press the button/);
    assert.ok(notice.includes(MODEL_REPO)); assert.match(notice, /2,277,166,298 bytes \(2\.28 GB\)/); assert.match(notice, /huggingface\.co/);
    assert.match(notice, /LFM Open License v1\.0/); assert.match(notice, /not a permissive license/); assert.match(notice, /less than 10 million US dollars of annual revenue/);
    assert.match(notice, /WebGPU/); assert.match(notice, /Cache Storage/); assert.match(notice, /roughly 4 GB of free memory/);
    const license = await page.locator("#download a", { hasText: "LFM Open License" }).evaluate(a => a.href);
    assert.equal((await page.request.get(license)).status(), 200, "the license text is served next to the page");
    assert.equal(await page.locator(".lede a", { hasText: "OpenIris on GitHub" }).getAttribute("href"), "https://github.com/mblakemore/OpenIris");
    // headless Chromium on software GL offers no WebGPU adapter: the page says so, and the button cannot be pressed
    const checks = await page.evaluate(() => ({ state: window.inBrowser.checks.gpu.state, canRun: window.inBrowser.checks.canRun, isolated: window.inBrowser.checks.isolated }));
    assert.ok(["no-adapter", "missing"].includes(checks.state), `no usable WebGPU here (${checks.state})`);
    assert.equal(checks.canRun, false); assert.equal(checks.isolated, false);
    assert.match(await page.textContent("#checks li[data-kind='bad']"), /^WebGPU: .*The model cannot run here\..*Nothing was downloaded\.$/);
    assert.equal(await page.locator("#start").isDisabled(), true);
    assert.match(await page.textContent("#start"), /^Download the model \(2\.28 GB\) and start$/);
    assert.match(await page.textContent("#status"), /The model cannot run in this browser/);
    assert.equal(await page.evaluate(() => window.inBrowser.model.connected), false);
    // the layout holds: nothing wider than the window, the button reachable
    assert.equal(await page.evaluate(() => innerWidth), width);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scrolling");
    await shot(page, `in-browser-${width}x${height}.png`);
    await page.locator("#start").scrollIntoViewIfNeeded();
    await shot(page, `in-browser-${width}x${height}-button.png`);
    assert.deepEqual(page.errors, []);
    await page.close();
  }
  // a browser with no WebGPU at all
  const context = await browser.browser().newContext();
  context.on("request", r => requests.push(r.url()));
  await context.addInitScript(() => { Object.defineProperty(Navigator.prototype, "gpu", { get: () => undefined, configurable: true }); });
  const page = await openPage(context, `${url}?quality=tiny`, { width: 900, height: 700 });
  await loaded(page);
  assert.equal(await page.evaluate(() => window.inBrowser.checks.gpu.state), "missing");
  assert.match(await page.textContent("#checks li[data-kind='bad']"), /^WebGPU: not available in this browser\. The model cannot run here\. Use a current desktop Chrome or Edge/);
  assert.equal(await page.locator("#start").isDisabled(), true);
  // even if the button were pressed by a script, nothing starts
  await page.evaluate(() => window.inBrowser.start());
  await waitFor(page, () => document.getElementById("status").dataset.kind === "error");
  assert.equal(await page.evaluate(() => window.inBrowser.model.connected), false);
  assert.deepEqual(page.errors, []);
  await context.close();
  // nothing left this server: no request to the model's host or to any other
  assert.deepEqual(requests.filter(u => !u.startsWith(origin + "/OpenIris/") && !u.startsWith("blob:")), []);
});

test("the real worker's modules load on a page that is not cross-origin isolated, and its ONNX Runtime runs with one thread", { timeout: 180000 }, async t => {
  const { browser, url, requests, origin } = await setup(t);
  const page = await openPage(browser, `${url}?quality=tiny`, { width: 900, height: 700 });
  await loaded(page);
  // The probe creates a session on the WebAssembly provider from the small voice-activity model of the voice-to-voice example:
  // it shows that this build (the one with the WebGPU provider) starts without SharedArrayBuffer. It does not touch the speech model.
  const probe = await page.evaluate(() => new Promise((resolve, reject) => {
    const w = new Worker(new URL("worker.js", location.href), { type: "module" });
    w.onmessage = e => { if (e.data.type === "probe") { w.terminate(); resolve(e.data); } else if (e.data.type === "error") { w.terminate(); reject(new Error(e.data.message)); } };
    w.onerror = e => reject(new Error("worker: " + e.message));
    w.postMessage({ type: "probe", onnx: new URL("../voice-to-voice/vendor/silero-vad/silero_vad_v5.onnx", location.href).href });
  }));
  assert.equal(probe.isolated, false); assert.equal(probe.threads, 1); assert.equal(probe.runner, true);
  assert.match(probe.ort, /^1\.31\.0-dev\S* \(jsep\)$/);
  assert.ok(probe.wasm.inputs.includes("input") && probe.wasm.outputs.includes("output"), JSON.stringify(probe.wasm));
  assert.equal(await page.evaluate(() => typeof SharedArrayBuffer), "undefined", "the page has no SharedArrayBuffer, as on GitHub Pages");
  assert.ok(requests.some(u => u.endsWith("/vendor/onnxruntime-web/ort-wasm-simd-threaded.jsep.wasm")), "the runtime came from this folder");
  assert.deepEqual(requests.filter(u => !u.startsWith(origin + "/") && !u.startsWith("blob:")), []);
  assert.deepEqual(page.errors, []);
});

test("one spoken turn with a stand-in worker: progress, the session, sound, a moving mouth, the tables, an interruption, Start again", { timeout: 300000 }, async t => {
  const { browser, url, requests, origin } = await setup(t, { mic: true });
  const page = await openPage(browser, `${url}?quality=tiny&worker=fake`, { width: 1100, height: 760 });
  await loaded(page);
  assert.match(await page.textContent("#checks"), /Test mode \(worker=fake\)/);
  assert.equal(await page.locator("#start").isDisabled(), false);
  await page.click("#start");
  await waitFor(page, () => document.body.dataset.state === "listening" || document.getElementById("status").dataset.kind === "error", 60000);
  assert.equal(await page.evaluate(() => document.body.dataset.state), "listening", await page.textContent("#status"));
  // the load: progress was shown, the notice folded away, the button is now Stop
  const progress = await page.evaluate(() => window.inBrowser.progress);
  assert.ok(progress.length >= 5 && progress.at(-1).loaded === MODEL_BYTES, "byte progress reached the page");
  assert.equal(await page.locator("#download").evaluate(el => el.open), false);
  assert.equal(await page.locator("#progress").isHidden(), true);
  assert.equal(await page.textContent("#start"), "Stop");
  assert.match(await page.evaluate(() => window.inBrowser.log.join("\n")), /start buffer 400 ms/);

  // the turn: the microphone's speech is detected and the whole of it goes to the worker with the persona
  await waitFor(page, () => window.inBrowser.states.some(s => s.state === "thinking"));
  await waitFor(page, () => document.body.dataset.state === "speaking");
  await waitFor(page, () => /The capital of France is Paris/.test(document.getElementById("cap-her").textContent));
  const rms = await page.evaluate(async () => {
    const v = window.inBrowser, a = v.audioContext.createAnalyser(); v.player.fade.connect(a);
    const buf = new Float32Array(a.fftSize); let peak = 0; const t0 = performance.now();
    while (performance.now() - t0 < 500) { a.getFloatTimeDomainData(buf); let s = 0; for (const x of buf) s += x * x; peak = Math.max(peak, Math.sqrt(s / buf.length)); await new Promise(r => setTimeout(r, 20)); }
    return peak;
  });
  assert.ok(rms > 0.02, `reply audio reaches the output (${rms})`);
  await page.waitForTimeout(600);
  const mouth = ms => page.evaluate(ms => { const since = performance.now() - ms, rows = window.inBrowser.stage.mouth.filter(m => m.at >= since); return { frames: rows.length, max: Math.max(0, ...rows.map(m => m.open)), min: Math.min(1, ...rows.map(m => m.open)) }; }, ms);
  const speaking = await mouth(1000);
  assert.ok(speaking.max > 0.15 && speaking.max - speaking.min > 0.1, `the mouth moves while the reply is heard (${JSON.stringify(speaking)})`);
  assert.match(await page.evaluate(() => window.inBrowser.log.join("\n")), /mouth: audio-visemes$/m);
  await shot(page, "in-browser-speaking.png");

  // the latency read-out: its parts add up, and the playout holds the longer start buffer
  const m = await page.evaluate(() => window.inBrowser.metrics[0]);
  assert.equal(m.turnDecisionMs, 600);
  assert.ok(Math.abs(m.turnDecisionMs + m.commitToFirstDeltaMs + m.playoutMs - m.speechEndToFirstAudioMs) <= 3, "turn decision + model + playout = the total");
  assert.ok(m.playoutMs >= 500, `playout includes the 0.4 s start buffer and the 0.12 s lip-sync delay (${m.playoutMs} ms)`);
  assert.equal(await page.locator("#turns tbody tr").count(), 1);

  // Esc stops it: the worker is told, silence, a shut mouth, the caption keeps only what was heard
  assert.equal(await page.evaluate(() => document.body.dataset.state), "speaking");
  await page.keyboard.press("Escape");
  await waitFor(page, () => window.inBrowser.speed.length === 1, 10000);
  assert.equal(await page.evaluate(() => document.body.dataset.state), "listening");
  const stats = await page.evaluate(() => window.inBrowser.speed[0]);
  assert.ok(stats.inputS > 3 && stats.inputS < 12, `the worker got the whole turn (${stats.inputS} s at 16 kHz)`);
  assert.ok(stats.inputPeak > 0.05, "and it was the microphone's sound");
  assert.match(stats.system, /^You are Iris, a fictional character/); assert.match(stats.system, /Respond with interleaved text and audio\.$/);
  assert.ok(stats.audioS < 7.2, `generation stopped at the interruption (${stats.audioS} s of 7.2)`);
  assert.equal(await page.locator("#speed tbody tr").count(), 1);
  await page.waitForTimeout(500);
  assert.ok((await mouth(200)).max < 0.08, "the mouth is shut after the interruption");
  const last = await page.evaluate(() => window.inBrowser.captions.at(-1));
  assert.equal(last.final, true); assert.equal(last.interrupted, true); assert.match(last.text, / —$/);

  // Stop, another avatar, Start: the same worker (no second load), a new conversation
  await page.click("#start");
  await waitFor(page, () => document.body.dataset.state === "off");
  assert.equal(await page.textContent("#start"), "Start");
  await page.selectOption("#avatar", "marcus");
  await waitFor(page, () => window.inBrowser.ready && !document.getElementById("start").disabled, 120000);
  assert.match(await page.inputValue("#instructions"), /^You are Marcus/);
  const loads = await page.evaluate(() => window.inBrowser.progress.length);
  await page.click("#start");
  await waitFor(page, () => document.body.dataset.state === "listening", 60000);
  assert.equal(await page.evaluate(() => window.inBrowser.progress.length), loads, "the model was not loaded a second time");
  assert.deepEqual(requests.filter(u => !u.startsWith(origin + "/") && !u.startsWith("blob:")), []);
  assert.deepEqual(page.errors, []);
});
