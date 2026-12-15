// examples/voice-to-voice, the three full-duplex protocols (adapters/index.js), each against the mock
// (examples/voice-to-voice/test/mock-servers.mjs): no model, no GPU. One spoken turn per protocol, in headless Chromium.
// The microphone is Chromium's fake capture device playing a recorded line, as in voice-to-voice.test.mjs.
//
//   node --test tests/voice-to-voice-protocols.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { startServer, REPO_ROOT } from "../scripts/serve.mjs";
import { GL_ARGS, openPage } from "./helpers.mjs";
import { startMock } from "../examples/voice-to-voice/test/mock-servers.mjs";
import { EXTRA_ADAPTERS, TESTED } from "../examples/voice-to-voice/adapters/index.js";
import { dialogueUrl, characterCard } from "../examples/voice-to-voice/adapters/dialogue.js";
import { INTERLEAVED } from "../examples/voice-to-voice/adapters/realtime.js";

const ANSWER = "The capital of France is Paris. It is famous for the Eiffel Tower.";

/** The fake microphone's file: 4 s of silence, the first two sentences of Iris's line (4.9 s), then a long silence. 48 kHz mono. */
function micWav(file, leadS = 4, tailS = 110) {
  const src = fs.readFileSync(path.join(REPO_ROOT, "media/samples/iris.wav")), meta = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "media/samples/iris.json"), "utf8"));
  const data = src.indexOf("data") + 8, rate = src.readUInt32LE(24), n = Math.round((meta.timings[meta.text.indexOf(".", 20)].end + 0.12) * rate), out = 48000;
  assert.equal(rate, 24000);
  const speech = new Int16Array(n * 2);
  for (let i = 0; i < n; i++) { const a = src.readInt16LE(data + 2 * i), b = i + 1 < n ? src.readInt16LE(data + 2 * (i + 1)) : 0, fade = Math.min(1, (n - i) / 480); speech[2 * i] = Math.round(a * fade); speech[2 * i + 1] = Math.round((a + b) / 2 * fade); }
  const total = Math.round((leadS + tailS) * out) + speech.length, wav = Buffer.alloc(44 + total * 2);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + total * 2, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(out, 24); wav.writeUInt32LE(out * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(total * 2, 40);
  Buffer.from(speech.buffer).copy(wav, 44 + Math.round(leadS * out) * 2);
  fs.writeFileSync(file, wav);
}

async function setup(t, mockOptions = { answer: ANSWER }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-protocols-")), wav = path.join(dir, "mic.wav");
  micWav(wav);
  const mock = await startMock(mockOptions), server = await startServer({ port: 0, base: "/" });
  const browser = await chromium.launch({ args: [...GL_ARGS, "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${wav}`] });
  t.after(async () => { await browser.close(); await server.close(); await mock.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const open = (mode, address, more = "") => openPage(browser, `${server.url}examples/voice-to-voice/?quality=tiny&mode=${mode}&server=${encodeURIComponent(address)}${more}`, { width: 1000, height: 720 });
  return { mock, open };
}

const waitFor = (page, fn, timeout = 90000, arg) => page.waitForFunction(fn, arg, { timeout, polling: 50 });
const outputRms = (page, ms = 250) => page.evaluate(async ms => {
  const v = window.voice, a = v.probe || (v.probe = v.audioContext.createAnalyser());
  if (v.probed !== v.player) { v.player.fade.connect(a); v.probed = v.player; }
  const buf = new Float32Array(a.fftSize); let peak = 0; const t0 = performance.now();
  while (performance.now() - t0 < ms) { a.getFloatTimeDomainData(buf); let s = 0; for (const x of buf) s += x * x; peak = Math.max(peak, Math.sqrt(s / buf.length)); await new Promise(r => setTimeout(r, 20)); }
  return peak;
}, ms);
const mouth = (page, ms = 800) => page.evaluate(ms => { const since = performance.now() - ms, rows = window.voice.stage.mouth.filter(m => m.at >= since); return { max: Math.max(0, ...rows.map(m => m.open)), min: Math.min(1, ...rows.map(m => m.open)) }; }, ms);

async function startTalking(page, id) {
  await waitFor(page, () => window.voice?.ready || window.voice?.error, 120000);
  assert.equal(await page.evaluate(() => window.voice.error), null, "the avatar loaded");
  assert.equal(await page.inputValue("#mode"), id);
  assert.equal(await page.locator("#server-field").evaluate(el => el.hidden), false, "the full-duplex address field is offered (under Servers)");
  await page.click("#start");
  await waitFor(page, () => document.body.dataset.state === "listening" || document.getElementById("status").dataset.kind === "error", 60000);
  assert.equal(await page.evaluate(() => document.body.dataset.state), "listening", await page.textContent("#status"));
  assert.match(await page.evaluate(() => window.voice.log.join("\n")), new RegExp(`listening \\(${id}; the model takes the turns`));
}

/** One whole turn as the page shows it: she is silent while the user speaks, then answers aloud, and the reply ends by itself. */
async function oneTurn(page) {
  assert.equal(await page.textContent("#cap-her"), "", "nothing is said before the user has spoken");
  await waitFor(page, () => document.body.dataset.state === "speaking");
  assert.ok(await page.evaluate(() => window.voice.states.some(s => s.state === "listening")), "listening came first");
  await waitFor(page, () => /The capital of France is Paris/.test(document.getElementById("cap-her").textContent));
  assert.equal(await page.textContent("#cap-you"), "", "no transcript of the user: the model hears the voice");
  assert.ok((await outputRms(page, 500)) > 0.02, "reply audio reaches the output");
  const speaking = await mouth(page, 1000);
  assert.ok(speaking.max > 0.15 && speaking.max - speaking.min > 0.1, `the mouth moves while she speaks (${JSON.stringify(speaking)})`);
  // the reply ends by itself: back to listening, the whole answer as the final caption, silence, a shut mouth
  await waitFor(page, () => document.body.dataset.state === "listening" && window.voice.captions.some(c => c.final), 30000);
  const last = await page.evaluate(() => window.voice.captions.filter(c => c.final).at(-1));
  assert.equal(last.text, ANSWER); assert.equal(last.interrupted, false);
  await page.waitForTimeout(500);
  assert.ok((await outputRms(page, 300)) < 0.002, "silence after the reply");
  assert.ok((await mouth(page, 200)).max < 0.08, "the mouth is shut after the reply");
  // the latency: one figure, from the end of the user's speech (by the page's detector) to her first sound
  const metrics = await page.evaluate(() => window.voice.metrics);
  assert.equal(metrics.length, 1); assert.equal(metrics[0].reason, "model"); assert.equal(metrics[0].turnDecisionMs, null);
  assert.ok(metrics[0].speechEndToFirstAudioMs > 300 && metrics[0].speechEndToFirstAudioMs < 6000, `latency ${metrics[0].speechEndToFirstAudioMs} ms`);
  assert.match(await page.textContent("#latency"), new RegExp(`${metrics[0].speechEndToFirstAudioMs} ms\\s+\\(the model decided when to speak\\)`));
  assert.equal(await page.locator("#turns tbody tr").count(), 1);
  return metrics[0];
}

test("the menu says what each added protocol has met, and the pure parts", () => {
  assert.deepEqual(Object.keys(EXTRA_ADAPTERS).sort(), ["dialogue-haru", "dialogue-sophon", "realtime-duplex"]);
  assert.equal(EXTRA_ADAPTERS["dialogue-haru"].tested, TESTED.lab); assert.equal(EXTRA_ADAPTERS["dialogue-sophon"].tested, TESTED.lab); assert.equal(EXTRA_ADAPTERS["realtime-duplex"].tested, TESTED.mock);
  assert.equal(TESTED.lab, "run against a real server in the lab"); assert.equal(TESTED.mock, "only ever run against a mock");
  for (const [id, a] of Object.entries(EXTRA_ADAPTERS)) { const made = a.make(); assert.equal(made.id, id); assert.equal(made.turnDetection, "model"); assert.equal(made.commit(), false, "nothing is ever committed"); }
  assert.equal(dialogueUrl("127.0.0.1:8901", "/v1/dialogue"), "ws://127.0.0.1:8901/v1/dialogue");
  assert.equal(dialogueUrl("ws://127.0.0.1:8911/", "/v1/dialogue"), "ws://127.0.0.1:8911/", "the relay takes any path");
  assert.equal(dialogueUrl("https://box.example:8443/", "/v1/dialogue"), "wss://box.example:8443/", "a remote address is left as given");
  assert.equal(dialogueUrl("http://127.0.0.1:8904"), "ws://127.0.0.1:8904/");
  assert.throws(() => dialogueUrl("ftp://x"), /ws:\/\/ or wss:\/\//);
  const card = characterCard("Marcus", "You are Marcus, a fictional character: a calm, steady assistant. You are friendly, you get to the point, and your humour is understated.\n\nSecond paragraph.");
  assert.deepEqual(card, { name: "Marcus", persona: "A calm, steady assistant. They are friendly, they get to the point, and their humour is understated.", situation: "A person asks Marcus questions and Marcus answers them briefly." });
  assert.match(characterCard("", "").persona, /^A friendly, knowledgeable assistant/);
});

test("dialogue-sophon: the bridge's protocol, one turn, and hanging up", { timeout: 240000 }, async t => {
  const { mock, open } = await setup(t);
  const page = await open("dialogue-sophon", mock.sophonUrl);
  assert.match(await page.locator("#mode option:checked").textContent(), /Sophon.*\(run against a real server in the lab\)/);
  assert.match(await page.textContent("#mode-note"), /this page has only met the mock/);
  await startTalking(page, "dialogue-sophon");
  // the first message: the microphone's rate, English, and the persona as a system prompt (without LFM3's mode line)
  const start = mock.requests.find(r => r.kind === "sophon" && r.type === "start").start;
  assert.equal(start.sample_rate, 16000); assert.equal(start.lang, "en");
  assert.ok(start.instructions.startsWith("You are Iris, a fictional character") && !start.instructions.includes(INTERLEAVED));
  await oneTurn(page);
  // the microphone went to the server all along, silence included, as raw PCM16 at 16 kHz
  const audio = mock.requests.find(r => r.kind === "sophon-audio");
  assert.ok(audio.bytes > 16000 * 2 * 8 && audio.frames > 200, `${audio.bytes} bytes in ${audio.frames} binary frames`);
  assert.equal(mock.requests.filter(r => r.kind === "sophon-reply").length, 1);
  assert.equal(mock.requests.filter(r => r.kind === "sophon-stop").length, 0, "the engine was given no reason to stop her");
  await page.click("#start");                                       // Stop
  await waitFor(page, () => document.body.dataset.state === "off");
  await page.waitForTimeout(300);
  assert.ok(mock.requests.some(r => r.kind === "sophon" && r.type === "hang_up"), "the page hung up");
  assert.deepEqual(page.errors, []);
});

test("dialogue-haru: speech.cpp's protocol with a character card, one turn in a stream that never pauses", { timeout: 240000 }, async t => {
  const { mock, open } = await setup(t);
  const page = await open("dialogue-haru", mock.haruUrl, "&avatar=marcus");
  assert.match(await page.locator("#mode option:checked").textContent(), /Haru.*\(run against a real server in the lab\)/);
  await startTalking(page, "dialogue-haru");
  // the first message: 24 kHz, a language (required with a card), and the persona as a card, not as instructions
  const start = mock.requests.find(r => r.kind === "haru" && r.type === "start").start;
  assert.equal(start.sample_rate, 24000); assert.equal(start.language, "en"); assert.equal(start.name, "Marcus");
  assert.match(start.persona, /^A calm, steady assistant with a face and a voice\. They are friendly/); assert.match(start.situation, /Marcus answers them briefly/);
  assert.equal(start.instructions, undefined); assert.equal(start.voice, undefined, "Haru's voice is the server's choice");
  await oneTurn(page);
  // resampled to 24 kHz on the way: more than 8 s of it by now
  const audio = mock.requests.find(r => r.kind === "haru-audio");
  assert.ok(audio.bytes > 24000 * 2 * 8, `${audio.bytes} bytes of PCM`);
  assert.equal(mock.requests.filter(r => r.kind === "haru-reply").length, 1);
  // one response has been open since the start: the stream has not ended, only fallen quiet
  assert.equal(await page.evaluate(() => window.voice.adapter.responding), true);
  assert.deepEqual(page.errors, []);
});

test("realtime-duplex: llama.cpp's full-duplex form, one turn, nothing committed", { timeout: 240000 }, async t => {
  const { mock, open } = await setup(t);
  const page = await open("realtime-duplex", mock.duplexUrl);
  assert.match(await page.locator("#mode option:checked").textContent(), /\/v1\/realtime \(only ever run against a mock\)/);
  assert.match(await page.textContent("#mode-note"), /has never met a real server/);
  await startTalking(page, "realtime-duplex");
  const update = mock.requests.find(r => r.kind === "duplex" && r.type === "session.update").session;
  assert.ok(update.instructions.startsWith("You are Iris") && !update.instructions.includes(INTERLEAVED));
  assert.equal(update.output_modalities, undefined, "output_modalities is a turn setting"); assert.equal(update.audio.input.format.rate, 16000); assert.equal(update.audio.output.voice, "female");
  await oneTurn(page);
  assert.deepEqual([...new Set(mock.requests.filter(r => r.kind === "duplex").map(r => r.type))], ["session.update"], "no commit, no response.create");
  assert.ok(mock.requests.find(r => r.kind === "duplex-audio").bytes > 16000 * 2 * 8);
  assert.equal(mock.requests.filter(r => r.kind === "duplex-reply").length, 1);
  assert.deepEqual(page.errors, []);
});

test("Esc while a full-duplex model speaks: silence at once, and the model is told where it can be", { timeout: 240000 }, async t => {
  const { mock, open } = await setup(t, {});                         // the mock's long answer: about 13 s of speech
  const page = await open("realtime-duplex", mock.duplexUrl);
  await startTalking(page, "realtime-duplex");
  await waitFor(page, () => document.body.dataset.state === "speaking");
  await waitFor(page, () => /The capital of France is Paris/.test(document.getElementById("cap-her").textContent));
  await page.keyboard.press("Escape");
  await page.waitForTimeout(250);
  assert.ok((await outputRms(page, 300)) < 0.002, "silence after Esc");
  assert.equal(await page.evaluate(() => document.body.dataset.state), "listening");
  const last = await page.evaluate(() => window.voice.captions.at(-1));
  assert.equal(last.final, true); assert.equal(last.interrupted, true); assert.match(last.text, /^The capital of France is Paris\..* —$/);
  assert.ok(mock.requests.some(r => r.kind === "duplex" && r.type === "response.cancel"), "response.cancel was sent");
  assert.ok((await mouth(page, 200)).max < 0.08, "the mouth is shut");
  assert.deepEqual(page.errors, []);
});
