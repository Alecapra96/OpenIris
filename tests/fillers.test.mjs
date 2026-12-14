// The filler method: the decision and the timer (examples/fillers/filler.mjs) on their own, the clip library, then
// end to end in the agent-server with the avatar page, and the stand-alone demo page. No speech service and no
// language model is called: the tone engine, the rule-based classifier and local stand-ins are used.
import { test, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { chromium } from "playwright";
import { GL_ARGS, openPage } from "./helpers.mjs";
import { startServer } from "../scripts/serve.mjs";
import { startServerProcess, followEvents, api, run, sleep, openAvatarPage, REPO } from "./agent-helpers.mjs";
import { classify, createFiller, letterOf, llmClassifier, DEFAULT_CLIPS } from "../examples/fillers/filler.mjs";
import { readClips, clipHash, loadRenderedClips } from "../examples/fillers/clips.mjs";
import { renderClips, trim } from "../examples/fillers/make-clips.mjs";
import { makeTts, pcmFromWav } from "../examples/agent-server/tts.mjs";

test("the rule-based classifier: plain, soft or no clip", () => {
  const cases = {
    A: ["Can you check why the build failed?", "What time is it in Lisbon?", "Please summarise the last meeting.", "Show me the logs", "I need a list of open tickets", "how does the aligner work"],
    S: ["My dog died yesterday. What should I do?", "I got fired today.", "My flight got cancelled and I'm worried. What now?", "We lost my grandmother last night, can you help me write something?"],
    N: ["", "Hi", "Hello there", "Hey Iris", "Thanks!", "Thank you so much", "Okay", "go on", "Mm-hm", "Stop", "Wait, stop.", "Never mind", "No, I meant the other one", "Can you check the", "So I was thinking that", "Hmm", "It is sunny today.", "Great"],
  };
  for (const [letter, lines] of Object.entries(cases)) for (const line of lines) assert.equal(classify(line), letter, JSON.stringify(line));
  assert.equal(letterOf(" **A**"), "A"); assert.equal(letterOf("s"), "S"); assert.equal(letterOf("Maybe"), "N"); assert.equal(letterOf("B"), "N"); assert.equal(letterOf(""), "N");
});

test("the timer: when a clip plays, which one, and everything that cancels it", async t => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.after(() => mock.timers.reset());
  const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };   // let the classifier's promise finish
  const tick = async ms => { await settle(); mock.timers.tick(ms); await settle(); };
  const played = []; let silent = true, busy = true;
  let f = null;
  const make = (extra = {}) => { f?.stop(); played.length = 0; silent = true; busy = true; return createFiller({ play: (c, info) => played.push({ ...c, ...info }), isSilent: () => silent, isBusy: () => busy, ...extra }); };
  const ids = () => played.map(p => p.id);

  f = make();
  f.utterance("Can you check the build?"); await tick(1999); assert.deepEqual(ids(), []);
  await tick(1); assert.deepEqual(ids(), ["ack1"]); assert.equal(played[0].text, "Sure, one moment."); assert.equal(played[0].afterMs, 2000); assert.equal(played[0].for, "Can you check the build?");
  await tick(14999); assert.deepEqual(ids(), ["ack1"]);
  await tick(1); assert.deepEqual(ids(), ["ack1", "still"]);       // "Still on it." 15 s after the filler
  await tick(60000); assert.deepEqual(ids(), ["ack1", "still"]);   // once
  assert.equal(f.agentSaid("Done."), "Sure, one moment.");         // the agent's next say is told
  assert.equal(f.agentSaid("More."), null);                        // once

  f.utterance("What is next?"); await tick(2000); assert.deepEqual(ids(), ["ack1", "still", "ack2"]);   // the two plain clips alternate
  f.agentSaid("x"); f.utterance("And then what?"); await tick(2000); assert.equal(ids().at(-1), "ack1");

  f = make(); f.utterance("My dog died. What do I do?"); await tick(2000); assert.deepEqual(ids(), ["soft"]);
  f = make(); f.utterance("Thanks!"); await tick(30000); assert.deepEqual(ids(), []);

  f = make(); f.utterance("Can you check?"); await tick(1500); assert.equal(f.agentSaid("Yes."), null); await tick(30000); assert.deepEqual(ids(), [], "the agent spoke first");
  f = make(); f.utterance("Can you check?"); await tick(1000); f.userSpeaking(); await tick(30000); assert.deepEqual(ids(), [], "the person talked again");
  f = make(); f.utterance("Can you check?"); await tick(1000); f.utterance("Hmm"); await tick(30000); assert.deepEqual(ids(), [], "a new line replaced it");
  f = make(); f.utterance("Can you check?"); await tick(500); f.turn(true); await tick(500); f.turn(false); await tick(30000); assert.deepEqual(ids(), [], "a turn ended in silence");
  f = make(); f.turn(true); f.utterance("Can you check?"); await tick(500); f.turn(false); await tick(1500); assert.deepEqual(ids(), ["ack1"], "the turn that ended had started before the line");
  f = make(); f.utterance("Can you check?"); await tick(2000); f.turn(true); f.turn(false); await tick(30000); assert.deepEqual(ids(), ["ack1"], "no 'still' after a silent turn");
  f = make(); f.utterance("Can you check?"); await tick(1000); silent = false; await tick(30000); assert.deepEqual(ids(), [], "she is already speaking");
  f = make(); busy = false; f.utterance("Can you check?"); await tick(30000); assert.deepEqual(ids(), [], "nobody is working on it");
  f = make(); f.utterance("Can you check?"); await tick(2000); busy = false; await tick(15000); assert.deepEqual(ids(), ["ack1"], "no 'still' when the agent is done");
  f = make({ on: false }); f.utterance("Can you check?"); await tick(30000); assert.deepEqual(ids(), []);
  f.setOn(true); f.utterance("Can you check?"); await tick(1000); f.setOn(false); await tick(30000); assert.deepEqual(ids(), [], "switched off");
  f = make({ clips: DEFAULT_CLIPS.filter(c => c.id !== "soft") }); f.utterance("My dog died. What do I do?"); await tick(30000); assert.deepEqual(ids(), [], "a clip that is not there is not played");
  f = make({ playAtMs: 500, stillAtMs: 1000 }); f.utterance("Can you check?"); await tick(500); await tick(1000); assert.deepEqual(ids(), ["ack1", "still"]);

  // a classifier that answers after the mark is a miss: nothing plays, not even late
  let answer; f = make({ classify: () => new Promise(r => { answer = r; }) });
  f.utterance("Can you check?"); await tick(2000); answer("A"); await tick(30000);
  assert.deepEqual(ids(), []); assert.equal(f.status().misses, 1);
  f = make({ classify: async () => { throw new Error("down"); } }); f.utterance("Can you check?"); await tick(30000); assert.deepEqual(ids(), []); assert.equal(f.status().errors, 1);
  f = make({ classify: async () => "S" }); f.utterance("anything"); await tick(2000); assert.deepEqual(ids(), ["soft"]);
});

test("the model classifier: one letter from a streaming OpenAI-style endpoint, and a deadline (local stand-in)", async () => {
  let delay = 0, asked = null;
  const stub = http.createServer((req, res) => {
    let b = ""; req.on("data", d => { b += d; });
    req.on("end", () => setTimeout(() => {
      asked = { url: req.url, auth: req.headers.authorization, body: JSON.parse(b) };
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write('data: {"choices":[{"delta":{"role":"assistant"}}]}\n\n'); res.write('data: {"choices":[{"delta":{"content":"S"}}]}\n\n');
      setTimeout(() => res.end("data: [DONE]\n\n"), 5000).unref();   // the rest of the stream is slow: the first token is enough
    }, delay));
  });
  await new Promise(r => stub.listen(0, "127.0.0.1", r));
  try {
    const base = `http://127.0.0.1:${stub.address().port}`;
    const ask = llmClassifier({ baseUrl: base, model: "small-model", apiKey: "k", deadlineMs: 1500 });
    const t0 = Date.now();
    assert.equal(await ask("My cat is sick, what do I do?", { recent: ["Hello"], lastSaid: "Hi there." }), "S");
    assert.ok(Date.now() - t0 < 1000, "it did not wait for the end of the stream");
    assert.equal(asked.url, "/v1/chat/completions"); assert.equal(asked.auth, "Bearer k");
    assert.equal(asked.body.model, "small-model"); assert.equal(asked.body.stream, true); assert.equal(asked.body.max_tokens, 8);
    assert.match(asked.body.messages[1].content, /Assistant last said: Hi there\.\nPerson: Hello\nNew line: My cat is sick, what do I do\?\nLetter:$/);
    // the agent-server's --filler-llm and --filler-model reach the same endpoint (a line posted as the page would post it)
    const { startAgentServer } = await import("../examples/agent-server/server.mjs");
    const s = await startAgentServer({ port: 0, tts: "tone", filler: "on", fillerLlm: base, fillerModel: "picked-model" });
    try { asked = null; await api(s.url, "v1/page", { type: "utterance", text: "Can you check the build?" }); for (let i = 0; i < 50 && !asked; i++) await sleep(50); assert.equal(asked.body.model, "picked-model"); assert.equal((await api(s.url, "v1/filler")).body.lines, 1); }
    finally { await s.close(); }
    delay = 800;                                                   // a slow model: the deadline passes and the call is given up
    await assert.rejects(llmClassifier({ baseUrl: base + "/v1", model: "m", deadlineMs: 300 })("Can you check?"));
  } finally { stub.closeAllConnections(); await new Promise(r => stub.close(r)); }
});

test("the clip library: render, trim, lead-in, and a changed text is not played until rendered again", async () => {
  const clips = readClips();
  assert.deepEqual(clips.map(c => [c.id, c.letter, c.text]), DEFAULT_CLIPS.map(c => [c.id, c.letter, c.text]), "clips.json and the module's defaults say the same");
  const t = trim(Int16Array.from({ length: 24000 }, (_, i) => (i >= 6000 && i < 12000 ? 5000 : 0)), 24000);
  assert.equal(t.samples.length, 6000 + 1440 + 6000 + 1440); assert.ok(Math.abs(t.shift - 0.06) < 1e-9);
  assert.ok(t.samples.subarray(0, 6000).every(v => v === 0), "250 ms of silence in front"); assert.equal(t.samples[6000 + 1440], 5000);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "openiris-clips-"));
  try {
    assert.deepEqual(loadRenderedClips("test-voice", { root }), {});
    const manifest = await renderClips({ synth: makeTts("tone").synth, voice: "test-voice", root });
    assert.equal(manifest.ack1.hash, clipHash("Sure, one moment.", "test-voice")); assert.equal(manifest.ack1.timings.length, "Sure, one moment.".length);
    assert.ok(Math.abs(manifest.ack1.timings[0].start - 0.25) < 0.002, "the timings moved with the lead-in");
    const have = loadRenderedClips("test-voice", { root });
    assert.deepEqual(Object.keys(have).sort(), ["ack1", "ack2", "soft", "still"]);
    const pcm = pcmFromWav(have.ack1.wav); assert.ok(pcm.samples.subarray(0, Math.round(0.24 * pcm.rate)).every(v => v === 0));
    assert.deepEqual(loadRenderedClips("another-voice", { root }), {}, "another voice has no clips");
    const changed = clips.map(c => (c.id === "ack1" ? { ...c, text: "Sure, just a moment." } : c));
    assert.deepEqual(Object.keys(loadRenderedClips("test-voice", { root, clips: changed })).sort(), ["ack2", "soft", "still"], "the changed clip is left out");
    const check = await run(process.execPath, ["examples/fillers/make-clips.mjs", "--check", "--voice", "test-voice", "--out", root]);
    assert.equal(check.code, 0); assert.match(check.out, /ack1: rendered/);
    assert.equal((await run(process.execPath, ["examples/fillers/make-clips.mjs", "--check", "--voice", "nobody", "--out", root])).code, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- end to end
let server, browser, page, ev;
const MARK = 900, STILL = 2200;
before(async () => {
  server = await startServerProcess(["--tts", "tone", "--filler", "on", "--filler-delay", String(MARK), "--filler-still", String(STILL)]);
  browser = await chromium.launch({ args: GL_ARGS });
  ev = followEvents(server.url);                                   // the test is the listening agent
  page = await openAvatarPage(browser, openPage, server.url);
}, { timeout: 180000 });
after(async () => { ev?.close(); await browser?.close(); await server?.stop(); });
const type = async text => { await page.fill("#text", text); await page.press("#text", "Enter"); };
const quiet = async (from, ms) => { await sleep(ms); return ev.events.slice(from).filter(e => e.type === "filler"); };

test("no reply by the mark: the filler plays, 'Still on it.' follows once, and the next say is told", async () => {
  const from = ev.events.length, t0 = Date.now();
  await type("Can you check why the build failed?");
  const f = await ev.wait(e => e.type === "filler", 10000, from);
  assert.equal(f.clip, "ack1"); assert.equal(f.text, "Sure, one moment."); assert.equal(f.for, "Can you check why the build failed?");
  assert.ok(f.after_s >= MARK / 1000 - 0.05 && f.after_s < MARK / 1000 + 0.6, `at the mark (${f.after_s} s)`);
  assert.ok(Date.now() - t0 >= MARK - 50);
  // the page plays it as a filler: the caption shows it, and she stays in "thinking" (mouth only)
  await page.waitForFunction(() => document.getElementById("caption").textContent.startsWith("Sure"), null, { timeout: 10000 });
  assert.equal(await page.evaluate(() => window.avatar.behaviour.state), "thinking");
  const still = await ev.wait(e => e.type === "filler" && e.clip === "still", 10000, from);
  assert.equal(still.text, "Still on it.");
  assert.equal((await quiet(from, STILL + 800)).length, 2, "'still' plays once");
  assert.equal(ev.events.slice(from).filter(e => e.type === "speaking" || e.type === "spoken").length, 0, "a filler is not a spoken line of the agent");
  const r = await run(process.execPath, ["examples/agent-server/say.mjs", "The build failed on a missing file."], { env: { AVATAR_URL: server.url } });
  assert.equal(JSON.parse(r.out.split("\n")[0]).after_filler, "Sure, one moment.");
  assert.match(r.out, /after a filler: the person already heard "Sure, one moment\."/);
  await ev.wait(e => e.type === "spoken", 20000, from);
  assert.equal((await api(server.url, "v1/say", { text: "And that is all." })).body.after_filler, undefined);
  await ev.wait(e => e.type === "spoken" && e.text === "And that is all.", 20000, from);
});

test("a reply before the mark: no filler", async () => {
  const from = ev.events.length;
  await type("What time is it in Lisbon?");
  await sleep(MARK / 3);
  const r = await api(server.url, "v1/say", { text: "It is ten past four." });
  assert.equal(r.body.after_filler, undefined);
  await ev.wait(e => e.type === "spoken", 20000, from);
  assert.deepEqual(await quiet(from, MARK + STILL), []);
});

test("which clip: the plain ones alternate, bad news gets the soft one, thanks get none; the python tool is told too", async () => {
  let from = ev.events.length;
  await type("Please list the open tickets.");
  assert.equal((await ev.wait(e => e.type === "filler", 10000, from)).clip, "ack2");
  const fillerAt = Date.now();                                     // the reply comes while the clip plays: it must wait for the clip's end
  const py = 'import importlib.util as u\ns = u.spec_from_file_location("say", "examples/agent-py/tools/say.py"); m = u.module_from_spec(s); s.loader.exec_module(m)\nprint(m.fn(text="There are three."))';
  const r = await run("python3", ["-c", py], { env: { AVATAR_URL: server.url } });
  assert.equal(r.out.trim(), 'Queued to speak. A filler clip already played ("Okay, give me a second."): no on-it line needed.');
  await ev.wait(e => e.type === "speaking", 20000, from);
  assert.ok(Date.now() - fillerAt > 1100, `the reply started ${Date.now() - fillerAt} ms after the 1.4 s clip began: never over it`);
  await ev.wait(e => e.type === "spoken", 20000, from);
  from = ev.events.length;
  await type("My flight got cancelled and I'm worried. What now?");
  assert.equal((await ev.wait(e => e.type === "filler", 10000, from)).text, "Oh no. Give me a moment.");
  await api(server.url, "v1/say", { text: "[concern] Let us look for another one." });
  await ev.wait(e => e.type === "spoken", 20000, from);
  from = ev.events.length;
  await type("Thanks!");
  assert.deepEqual(await quiet(from, MARK + 700), []);
});

test("no filler when the person types again, when a turn ends in silence, or when the switch is off", async () => {
  let from = ev.events.length;
  await type("Can you look at the"); await sleep(MARK / 3); await type("never mind");
  assert.deepEqual(await quiet(from, MARK + 700), []);
  from = ev.events.length;
  await type("Can you check the weather?"); await sleep(100);
  await api(server.url, "v1/state", { thinking: true }); await sleep(100); await api(server.url, "v1/state", { thinking: false });   // the agent chose to say nothing
  assert.deepEqual(await quiet(from, MARK + 700), []);
  assert.equal((await api(server.url, "v1/filler", { on: false })).body.on, false);
  from = ev.events.length;
  await type("Can you check the weather again?");
  assert.deepEqual(await quiet(from, MARK + 700), []);
  const st = (await api(server.url, "v1/filler", { on: true })).body;
  assert.equal(st.on, true); assert.deepEqual(st.clips, ["ack1", "ack2", "soft", "still"]); assert.ok(st.played >= 4); assert.equal(st.play_at_s, MARK / 1000);
  assert.equal((await api(server.url, "v1/filler", { on: "yes" })).status, 422);
  assert.deepEqual(page.errors, []);
});

test("rendered clips: make-clips.mjs through an OpenAI-style endpoint (local stand-in), then the server plays them; without them, no filler", async () => {
  const wav = fs.readFileSync(path.join(REPO, "media/samples/sofia.wav"));
  const stub = http.createServer((req, res) => { req.resume(); req.on("end", () => { res.writeHead(200, { "Content-Type": "audio/wav" }); res.end(wav); }); });
  await new Promise(r => stub.listen(0, "127.0.0.1", r));
  const tts = `openai:http://127.0.0.1:${stub.address().port}`, root = fs.mkdtempSync(path.join(os.tmpdir(), "openiris-clips-"));
  let s, e2, p2;
  try {
    // nothing rendered for this voice: the filler has no clips, so nothing can play
    s = await startServerProcess(["--tts", tts, "--voice", "v-test", "--filler", "on", "--clips-dir", root]);
    assert.deepEqual((await api(s.url, "v1/filler")).body.clips, []);
    await s.stop(); s = null;
    const made = await run(process.execPath, ["examples/fillers/make-clips.mjs", "--tts", tts, "--voice", "v-test", "--out", root]);
    assert.equal(made.code, 0, made.err); assert.match(made.out, /ack1: [\d.]+ s/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(root, "rendered/v-test/manifest.json"), "utf8")).ack1.timings, null);   // this route gives no timings
    s = await startServerProcess(["--tts", tts, "--voice", "v-test", "--filler", "on", "--filler-delay", "600", "--clips-dir", root]);
    assert.deepEqual((await api(s.url, "v1/filler")).body.clips, ["ack1", "ack2", "soft", "still"]);
    e2 = followEvents(s.url);
    p2 = await openAvatarPage(browser, openPage, s.url);
    await p2.evaluate(() => { window.sources = []; document.getElementById("voice").addEventListener("play", e => window.sources.push(e.target.src.slice(0, 5))); });
    await p2.fill("#text", "Can you check the build?"); await p2.press("#text", "Enter");
    assert.equal((await e2.wait(e => e.type === "filler", 10000)).clip, "ack1");
    await p2.waitForFunction(() => window.sources.includes("blob:") && window.avatar.speaking, null, { timeout: 30000 });   // the rendered WAV is what plays
    await api(s.url, "v1/interrupt", {});
    assert.deepEqual(p2.errors, []);
  } finally { e2?.close(); await p2?.close(); await s?.stop(); await new Promise(r => stub.close(r)); fs.rmSync(root, { recursive: true, force: true }); }
});

test("the demo page (no agent, no server): filler at the mark when the pretend agent is slow, none when it is fast", async () => {
  const stat = await startServer({ port: 0, base: "/" });
  const demo = await openPage(browser, `${stat.url}examples/fillers/?quality=tiny&mark=700`, { width: 480, height: 900 });
  try {
    await demo.waitForFunction(() => !document.getElementById("start").disabled, null, { timeout: 120000 });
    await demo.click("#start");
    const setDelay = s => demo.evaluate(s => { const d = document.getElementById("delay"); d.value = s; d.dispatchEvent(new Event("input")); }, s);
    await setDelay(4); assert.equal(await demo.textContent("#delayout"), "4 s");
    await demo.click("#examples button:nth-child(1)");
    await demo.waitForFunction(() => window.avatar.behaviour.state === "thinking", null, { timeout: 5000 });
    await demo.waitForFunction(() => /Here is my answer/.test(document.getElementById("caption").textContent), null, { timeout: 30000 });
    let log = await demo.textContent("#log");
    assert.match(log, /heard: "Can you check why the build failed\?"\n.*classifier: A, a plain acknowledgement\n\+\s*0\.[78] s {2}filler: "Sure, one moment\."\n\+\s*4\.\d s {2}reply \(the agent is told: a filler already played, "Sure, one moment\."\)/);
    await demo.waitForFunction(() => !window.avatar.speaking, null, { timeout: 30000 });
    await setDelay(0);
    await demo.fill("#text", "What is two plus two?"); await demo.press("#text", "Enter");
    await demo.waitForFunction(() => /after 0 seconds/.test(document.getElementById("caption").textContent) && !window.avatar.speaking, null, { timeout: 30000 });
    await sleep(900);
    log = await demo.textContent("#log");
    assert.ok(!log.includes("filler:"), "a fast reply gets no filler:\n" + log); assert.match(log, /reply\n$/);
    await setDelay(3); await demo.uncheck("#on");
    await demo.click("#examples button:nth-child(2)");
    await demo.waitForFunction(() => /after 3 seconds/.test(document.getElementById("caption").textContent), null, { timeout: 30000 });
    log = await demo.textContent("#log");
    assert.match(log, /the filler is off/); assert.ok(!log.includes("filler: "));
    assert.deepEqual(demo.errors, []);
  } finally { await demo.close(); await stat.close(); }
});
