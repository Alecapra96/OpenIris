// examples/voice-to-voice against mock model servers (examples/voice-to-voice/test/mock-servers.mjs): no model, no GPU.
// The microphone is Chromium's fake capture device playing a recorded line (media/samples/iris.wav, its first two sentences).
//
//   node --test tests/voice-to-voice.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { startServer, REPO_ROOT } from "../scripts/serve.mjs";
import { GL_ARGS, openPage } from "./helpers.mjs";
import { startMock, TRANSCRIPT } from "../examples/voice-to-voice/test/mock-servers.mjs";
import { heardOf, capHistory, recordTurn, canonTags, tidySpoken, brainApi, createSentences } from "../examples/voice-to-voice/adapters/brain.js";
import { cutOffNote, realtimeUrl, httpBase, INTERLEAVED } from "../examples/voice-to-voice/adapters/realtime.js";

/**
 * The fake microphone's file: `leadS` of silence, the first two sentences of the sample line, then a long silence (Chromium
 * plays the file in a loop: the silence keeps a second turn from starting during the test). 48 kHz mono 16-bit, made here
 * from the 24 kHz sample by linear interpolation.
 */
function micWav(file, leadS = 4, tailS = 110) {
  const src = fs.readFileSync(path.join(REPO_ROOT, "media/samples/iris.wav"));
  const meta = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "media/samples/iris.json"), "utf8"));
  const data = src.indexOf("data") + 8, rate = src.readUInt32LE(24);
  assert.equal(rate, 24000); assert.equal(src.readUInt16LE(22), 1); assert.equal(src.readUInt16LE(34), 16);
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

/** The mocks, the kit's static server with both proxies, and a browser whose microphone is the file. */
async function setup(t, mockOptions = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-to-voice-")), wav = path.join(dir, "mic.wav");
  micWav(wav);
  const mock = await startMock(mockOptions);
  const server = await startServer({ port: 0, base: "/", proxies: [`/lfm3=${mock.url}`, `/brain=${mock.url}`] });
  const browser = await chromium.launch({ args: [...GL_ARGS, "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${wav}`] });
  t.after(async () => { await browser.close(); await server.close(); await mock.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { mock, server, browser, page: `${server.url}examples/voice-to-voice/` };
}

const waitFor = (page, fn, timeout = 90000, arg) => page.waitForFunction(fn, arg, { timeout, polling: 50 });
/** Loudness at the speakers' side of the graph (after the delay and the fade), measured over the next `ms`. */
const outputRms = (page, ms = 250) => page.evaluate(async ms => {
  const v = window.voice, ctx = v.audioContext, a = v.probe || (v.probe = ctx.createAnalyser());
  if (v.probed !== v.player) { v.player.fade.connect(a); v.probed = v.player; }
  const buf = new Float32Array(a.fftSize); let peak = 0;
  const t0 = performance.now();
  while (performance.now() - t0 < ms) { a.getFloatTimeDomainData(buf); let s = 0; for (const x of buf) s += x * x; peak = Math.max(peak, Math.sqrt(s / buf.length)); await new Promise(r => setTimeout(r, 20)); }
  return peak;
}, ms);
/** The widest the mouth opened in the last `ms`, and how many different openings were seen (a mouth that moves, not one that hangs open). */
const mouth = (page, ms = 800) => page.evaluate(ms => {
  const since = performance.now() - ms, rows = window.voice.stage.mouth.filter(m => m.at >= since);
  return { frames: rows.length, max: Math.max(0, ...rows.map(m => m.open)), min: Math.min(1, ...rows.map(m => m.open)) };
}, ms);

async function startTalking(page) {
  await waitFor(page, () => window.voice?.ready || window.voice?.error, 120000);
  assert.equal(await page.evaluate(() => window.voice.error), null, "the avatar loaded");
  await page.click("#start");
  await waitFor(page, () => document.body.dataset.state === "listening" || document.getElementById("status").dataset.kind === "error", 60000);
  assert.equal(await page.evaluate(() => document.body.dataset.state), "listening", await page.textContent("#status"));
}

test("brain mode: one spoken turn, heard, answered aloud, measured and interrupted", { timeout: 240000 }, async t => {
  const { mock, browser, page: url } = await setup(t);
  const page = await openPage(browser, `${url}?quality=tiny`, { width: 1100, height: 760 });
  await startTalking(page);
  assert.match(await page.evaluate(() => window.voice.log.join("\n")), /speech detector: silero/, "Silero VAD is the speech detector");

  // the turn is detected, and what speech recognition heard is shown
  await waitFor(page, () => window.voice.states.some(s => s.state === "thinking"));
  await waitFor(page, () => window.voice.heard.length > 0);
  assert.equal(await page.textContent("#cap-you"), TRANSCRIPT);
  // (the first request may be a speculative one, begun at the short pause after the first sentence and thrown away)
  const asr = mock.requests.filter(r => r.kind === "asr").at(-1);
  assert.equal(asr.system, "Perform ASR in English."); assert.equal(asr.riff, "RIFF");
  assert.ok(asr.wavBytes > 16000 * 2 * 3, `the recogniser got the whole turn (${asr.wavBytes} bytes of WAV)`);

  // she answers aloud: state, caption (the tag is not shown, it is performed), sound at the output, a moving mouth
  await waitFor(page, () => document.body.dataset.state === "speaking");
  await waitFor(page, () => /The capital of France is Paris/.test(document.getElementById("cap-her").textContent));
  assert.doesNotMatch(await page.textContent("#cap-her"), /\[|smile\]/);
  assert.ok((await outputRms(page, 500)) > 0.02, "reply audio reaches the output");
  await page.waitForTimeout(600);
  const speaking = await mouth(page, 1000);
  assert.ok(speaking.max > 0.15 && speaking.max - speaking.min > 0.1, `the mouth moves while she speaks (${JSON.stringify(speaking)})`);
  assert.deepEqual(await page.evaluate(() => window.voice.cues.map(c => c.name)), ["smile"]);
  // the mouth shapes come from the viseme worklet (not from its loudness fallback)
  assert.match(await page.evaluate(() => window.voice.log.join("\n")), /mouth: audio-visemes$/m);
  assert.ok((await page.evaluate(() => window.voice.player.visemes.stats.speechFrames)) > 20, "the viseme worklet classified speech frames");

  // the latency read-out, and its parts add up
  const m = await page.evaluate(() => window.voice.metrics[0]);
  assert.ok(m.speechEndToFirstAudioMs > 600 && m.speechEndToFirstAudioMs < 15000, `latency ${m.speechEndToFirstAudioMs} ms`);
  assert.equal(m.turnDecisionMs, 600);
  assert.ok(Math.abs(m.turnDecisionMs + m.commitToFirstDeltaMs + m.playoutMs - m.speechEndToFirstAudioMs) <= 3, "turn decision + model + playout = the total");
  assert.match(await page.textContent("#latency"), new RegExp(`${m.speechEndToFirstAudioMs} ms`));
  assert.equal(await page.locator("#turns tbody tr").count(), 1);

  // what the text model was asked: the persona, the recogniser's words, thinking off, streamed
  const chat = mock.requests.filter(r => r.kind === "chat").at(-1);
  assert.match(chat.messages[0].content, /^You are Iris, a fictional character/);
  assert.match(chat.messages[0].content, /one to three short spoken sentences/);
  assert.equal(chat.messages.at(-1).content, TRANSCRIPT);
  assert.deepEqual(chat.chat_template_kwargs, { enable_thinking: false }); assert.equal(chat.stream, true);
  // the voice was asked for one sentence at a time, without the tag, as streamed PCM
  const spoken = mock.requests.filter(r => r.kind === "speech").map(r => r.input);
  assert.ok(spoken.includes("The capital of France is Paris."), JSON.stringify(spoken));
  assert.ok(mock.requests.filter(r => r.kind === "speech").every(r => r.response_format === "pcm" && r.stream === true && r.voice === "female"));

  // Esc stops her: silence within the fade, the mouth shuts, the caption and the history keep only what was heard
  assert.equal(await page.evaluate(() => document.body.dataset.state), "speaking", "she is still speaking when the test interrupts");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(250);
  assert.ok((await outputRms(page, 300)) < 0.002, "silence after the interruption");
  assert.equal(await page.evaluate(() => document.body.dataset.state), "listening");
  await page.waitForTimeout(300);
  assert.ok((await mouth(page, 200)).max < 0.08, "the mouth is shut after the interruption");
  const last = await page.evaluate(() => window.voice.captions.at(-1));
  assert.equal(last.final, true); assert.equal(last.interrupted, true); assert.match(last.text, / —$/);
  const history = await page.evaluate(() => window.voice.adapter.history);
  assert.equal(history[0].content, TRANSCRIPT); assert.match(history[1].content, /^The capital of France is Paris\..* —$/);
  assert.ok(history[1].content.length < 150, "the history holds less than the whole answer");
  assert.deepEqual(page.errors, []);
});

test("brain mode: a holding line is spoken when the text model is slow (Marcus, the loudness detector)", { timeout: 240000 }, async t => {
  const { mock, browser, page: url } = await setup(t, { chatDelayMs: 4000 });
  const page = await openPage(browser, `${url}?quality=tiny&avatar=marcus&vad=energy`, { width: 900, height: 700 });
  await startTalking(page);
  assert.match(await page.evaluate(() => window.voice.log.join("\n")), /speech detector: energy/, "this run uses the loudness detector");
  await waitFor(page, () => /holding lines are ready/.test(window.voice.log.join("\n")));
  await waitFor(page, () => window.voice.captions.some(c => /^(Let me think\.|One moment\.|Hmm, let me see\.|Just a second\.)/.test(c.text)));
  // the answer follows the line in the same reply, and only the answer goes into the history
  await waitFor(page, () => /The capital of France is Paris/.test(document.getElementById("cap-her").textContent));
  await page.keyboard.press("Escape");
  const history = await page.evaluate(() => window.voice.adapter.history);
  assert.doesNotMatch(history[1].content, /Let me think|One moment|let me see|Just a second/);
  assert.match(await page.evaluate(() => window.voice.adapter.system), /^You are Marcus/);
  assert.ok(mock.requests.filter(r => r.kind === "speech").every(r => r.voice === "male"), "Marcus speaks with the male voice");
  assert.deepEqual(page.errors, []);
});

test("realtime mode: speech to speech over the WebSocket, and a tap stops her", { timeout: 240000 }, async t => {
  const { mock, browser, page: url } = await setup(t);
  const page = await openPage(browser, `${url}?quality=tiny&mode=realtime&realtime=${encodeURIComponent(mock.wsUrl)}`, { width: 900, height: 700 });
  await startTalking(page);
  const update = mock.requests.find(r => r.type === "session.update").session;
  assert.ok(update.instructions.startsWith("You are Iris") && update.instructions.endsWith(INTERLEAVED));
  assert.deepEqual(update.output_modalities, ["text", "audio"]); assert.equal(update.audio.input.format.rate, 16000); assert.equal(update.audio.output.voice, "female");

  await waitFor(page, () => document.body.dataset.state === "speaking");
  const turn = mock.requests.find(r => r.kind === "ws-turn");
  assert.ok(turn.audioBytes > 16000 * 2 * 3, `the model was sent the whole turn (${turn.audioBytes} bytes of PCM)`);
  await waitFor(page, () => /The capital of France is Paris/.test(document.getElementById("cap-her").textContent));
  assert.equal(await page.textContent("#cap-you"), "", "no transcript of the user in this mode");
  assert.ok((await outputRms(page, 500)) > 0.02, "reply audio reaches the output");
  assert.ok((await mouth(page, 1000)).max > 0.15, "the mouth moves");
  const m = await page.evaluate(() => window.voice.metrics[0]);
  assert.ok(Math.abs(m.turnDecisionMs + m.commitToFirstDeltaMs + m.playoutMs - m.speechEndToFirstAudioMs) <= 3);

  await page.click("#stage");                                       // a tap on her
  await page.waitForTimeout(250);
  assert.ok((await outputRms(page, 300)) < 0.002, "silence after the tap");
  assert.equal(await page.evaluate(() => document.body.dataset.state), "listening");
  // (the reply may have been fully generated by then: the real server is faster than speech too, and then there is nothing to cancel)
  assert.match(await page.evaluate(() => window.voice.captions.at(-1).text), / —$/);
  assert.deepEqual(page.errors, []);
});

test("the pure parts: history, tags, addresses", () => {
  const segments = [{ kind: "filler", text: "One moment.", seconds: 1, complete: true }, { kind: "sentence", text: "Paris is the capital.", seconds: 2, complete: true }, { kind: "sentence", text: "It has many old and famous museums.", seconds: 4, complete: true }];
  assert.equal(heardOf(segments, 99, false).text, "Paris is the capital. It has many old and famous museums.");
  assert.equal(heardOf(segments, 5, true).text, "Paris is the capital. It has many —");
  assert.equal(heardOf(segments, 0.5, true).text, "", "cut during the holding line: nothing of the answer was heard");
  const history = [];
  recordTurn(history, "Hello?", ""); recordTurn(history, "Are you there?", "I am.");
  assert.deepEqual(history, [{ role: "user", content: "Hello? Are you there?" }, { role: "assistant", content: "I am." }]);
  assert.equal(capHistory([{ role: "assistant", content: "x" }, { role: "user", content: "y" }])[0].role, "user");
  assert.equal(canonTags("[big smile] Hi [lifts brows] there [dances]").replace(/\s+/g, " "), "[smile] Hi [brow] there ");
  assert.equal(tidySpoken("**Sure** [smile] , it is *really* `fine` ."), "Sure, it is fine.");
  const s = createSentences();
  assert.deepEqual([...s.push("Dr. Smith is here. He said hello. "), ...s.flush()], ["Dr. Smith is here.", "He said hello."]);
  assert.equal(brainApi("http://127.0.0.1:8787/brain"), "http://127.0.0.1:8787/brain/v1");
  assert.equal(brainApi("http://127.0.0.1:8080/v1/chat/completions"), "http://127.0.0.1:8080/v1");
  assert.equal(realtimeUrl("127.0.0.1:8900"), "ws://127.0.0.1:8900/v1/realtime");
  assert.equal(httpBase("ws://127.0.0.1:8900/v1/realtime"), "http://127.0.0.1:8900");
  assert.match(cutOffNote("Here are three tips —"), /cut off after: “Here are three tips”/);
});
