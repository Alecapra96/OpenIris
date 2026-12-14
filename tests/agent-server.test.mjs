// The agent-server example end to end: the real server process, the avatar page in headless Chromium (tiny model,
// software GL), and the command-line helpers an agent uses. Speech is the "tone" engine: no speech service is called.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { GL_ARGS, openPage } from "./helpers.mjs";
import { startServerProcess, followEvents, api, run, sleep, openAvatarPage, mouthPeak, REPO } from "./agent-helpers.mjs";

let server, browser, page, ev;
before(async () => {
  server = await startServerProcess(["--tts", "tone"]);
  browser = await chromium.launch({ args: GL_ARGS });
  ev = followEvents(server.url);
  page = await openAvatarPage(browser, openPage, server.url);
}, { timeout: 180000 });
after(async () => { ev?.close(); await browser?.close(); await server?.stop(); });

const LONG = "This is the first of several sentences she will say. Here comes a second one that is fairly long too. And a third sentence follows after that one. The fourth sentence is the last of them all.";

test("the event stream starts with hello, and the page's arrival is a session event", async () => {
  assert.equal(ev.events[0].type, "hello");
  await ev.wait(e => e.type === "session" && e.change === "started");
  const s = await api(server.url, "v1/status");
  assert.equal(s.body.page, true); assert.equal(s.body.tts, "tone"); assert.equal(s.body.listeners, 1);
});

test("POST /v1/say: the page plays the line, the mouth moves, speaking and spoken arrive", async () => {
  const from = ev.events.length;
  const r = await api(server.url, "v1/say", { text: "Hello, [smile] this is a line for the test to hear." });
  assert.equal(r.status, 202); assert.equal(r.body.queued, true); assert.equal(r.body.waiting, 0); assert.equal(r.body.after_filler, undefined);
  await ev.wait(e => e.type === "speaking", 20000, from);
  const peak = await mouthPeak(page, 1500);
  assert.ok(peak > 0.1, `the mouth opened (peak ${peak})`);
  const spoken = await ev.wait(e => e.type === "spoken", 30000, from);
  assert.equal(spoken.text, "Hello, this is a line for the test to hear.");   // the tag is not spoken
  assert.match(await page.textContent("#caption"), /this is a line for the test to hear/);
  assert.equal((await api(server.url, "v1/status")).body.waiting, 0);
});

test("POST /v1/state: the page shows her thinking, then idle again", async () => {
  assert.equal((await api(server.url, "v1/state", { thinking: true })).status, 200);
  await page.waitForFunction(() => window.avatar.behaviour.state === "thinking" && document.getElementById("status").textContent === "Thinking…", null, { timeout: 10000 });
  assert.equal((await api(server.url, "v1/status")).body.thinking, true);
  await api(server.url, "v1/state", { thinking: false });
  await page.waitForFunction(() => window.avatar.behaviour.state !== "thinking" && document.getElementById("status").textContent === "Ready", null, { timeout: 10000 });
  assert.equal((await api(server.url, "v1/state", { thinking: "yes" })).status, 422);
});

test("a line typed in the page arrives on /v1/events and through listen.mjs and listen.py (follow and --once)", async () => {
  const { spawn } = await import("node:child_process");
  const env = { ...process.env, AVATAR_URL: server.url };
  const followers = [spawn(process.execPath, ["examples/agent-server/listen.mjs"], { cwd: REPO, env }), spawn("python3", ["examples/agent-server/listen.py"], { cwd: REPO, env }), spawn("python3", ["-u", "examples/agent-py/voice_events.py"], { cwd: REPO, env })];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openiris-test-")), stateFile = name => path.join(dir, name + ".json");   // each poller its own place
  const outs = followers.map(() => ""); followers.forEach((f, i) => f.stdout.on("data", d => { outs[i] += d; }));
  try {
    // the first --once run only marks the place
    for (const [cmd, file] of [[process.execPath, "listen.mjs"], ["python3", "listen.py"]]) assert.equal((await run(cmd, ["examples/agent-server/" + file, "--once", "--state", stateFile(file)], { env })).out, "");
    while ((await api(server.url, "v1/status")).body.listeners < 4) await sleep(100);   // the three followers are connected (plus the test's own stream)
    const from = ev.events.length;
    await page.fill("#text", "What time is it in Lisbon?"); await page.press("#text", "Enter");
    const e = await ev.wait(x => x.type === "utterance", 10000, from);
    assert.equal(e.text, "What time is it in Lisbon?"); assert.equal(e.typed, true);
    assert.equal(await page.textContent("#heard"), "What time is it in Lisbon?");
    for (let i = 0; i < 100 && outs.some(o => !o.includes("\n")); i++) await sleep(100);
    for (const o of outs) { const line = JSON.parse(o.trim().split("\n")[0]); assert.equal(line.type, "utterance"); assert.equal(line.text, "What time is it in Lisbon?"); }
    for (const [cmd, file] of [[process.execPath, "listen.mjs"], ["python3", "listen.py"]]) {
      const r = await run(cmd, ["examples/agent-server/" + file, "--once", "--state", stateFile(file)], { env });
      assert.equal(JSON.parse(r.out.trim()).text, "What time is it in Lisbon?", file + " --once prints the new line");
      assert.equal((await run(cmd, ["examples/agent-server/" + file, "--once", "--state", stateFile(file)], { env })).out, "", file + " --once prints it only once");
    }
    // somebody is listening, so the page shows her thinking until the agent answers or reports idle
    await page.waitForFunction(() => window.avatar.behaviour.state === "thinking", null, { timeout: 5000 });
    await api(server.url, "v1/state", { thinking: false });
  } finally { for (const f of followers) process.kill(f.pid); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("POST /v1/interrupt mid-speech: the page stops and the queue drops", async () => {
  const from = ev.events.length;
  const r = await api(server.url, "v1/say", { text: LONG });
  assert.equal(r.body.pieces, 4);
  await ev.wait(e => e.type === "speaking", 20000, from);
  await sleep(600);
  assert.equal((await api(server.url, "v1/status")).body.speaking, true);
  const res = await fetch(server.url + "v1/interrupt", { method: "POST" });
  assert.equal(res.status, 204);
  const i = await ev.wait(e => e.type === "interrupted", 5000, from);
  assert.equal(i.by, "agent"); assert.ok(i.dropped >= 3, `dropped ${i.dropped} pieces`);
  await page.waitForFunction(() => !window.avatar.speaking && document.getElementById("voice").paused, null, { timeout: 5000 });
  assert.equal((await api(server.url, "v1/status")).body.waiting, 0);
  await sleep(2500);                                               // nothing of the old reply is played afterwards
  assert.equal(ev.events.slice(from).filter(e => e.type === "spoken").length, 0);
  assert.equal(ev.events.slice(from).filter(e => e.type === "speaking").length, 1);
});

test("say with interrupt replaces the reply; the Stop button interrupts as the user", async () => {
  let from = ev.events.length;
  await api(server.url, "v1/say", { text: LONG });
  await ev.wait(e => e.type === "speaking", 20000, from); await sleep(400);
  const r = await api(server.url, "v1/say", { text: "Actually, forget all of that.", interrupt: true });
  assert.equal(r.body.waiting, 0);
  const spoken = await ev.wait(e => e.type === "spoken", 20000, from);
  assert.equal(spoken.text, "Actually, forget all of that.");
  from = ev.events.length;
  await api(server.url, "v1/say", { text: LONG });
  await ev.wait(e => e.type === "speaking", 20000, from); await sleep(400);
  await page.click("#stop");
  assert.equal((await ev.wait(e => e.type === "interrupted", 5000, from)).by, "user");
  await page.waitForFunction(() => !window.avatar.speaking, null, { timeout: 5000 });
});

test("say.mjs, say.py, state.mjs, state.py and the agent-py files against the running server", async () => {
  const env = { AVATAR_URL: server.url };
  let from = ev.events.length;
  let r = await run(process.execPath, ["examples/agent-server/say.mjs", "Said", "with", "the node helper."], { env });
  assert.equal(r.code, 0, r.err); assert.equal(JSON.parse(r.out.trim().split("\n")[0]).queued, true);
  assert.equal((await ev.wait(e => e.type === "spoken", 20000, from)).text, "Said with the node helper.");
  from = ev.events.length;
  r = await run("python3", ["examples/agent-server/say.py"], { env, input: "Said with the python helper, from a pipe.\n" });
  assert.equal(r.code, 0, r.err); assert.equal(JSON.parse(r.out.trim().split("\n")[0]).queued, true);
  assert.equal((await ev.wait(e => e.type === "spoken", 20000, from)).text, "Said with the python helper, from a pipe.");
  assert.equal((await run(process.execPath, ["examples/agent-server/say.mjs"], { env })).code, 2);          // no text
  // the state helpers print nothing and never fail, also when no server is there
  for (const [cmd, file] of [[process.execPath, "examples/agent-server/state.mjs"], ["python3", "examples/agent-server/state.py"], ["python3", "examples/agent-py/agent_state.py"]]) {
    r = await run(cmd, [file, "thinking"], { env }); assert.equal(r.code, 0); assert.equal(r.out + r.err, "");
    assert.equal((await api(server.url, "v1/status")).body.thinking, true, file);
    r = await run(cmd, [file, "idle"], { env }); assert.equal(r.code, 0);
    assert.equal((await api(server.url, "v1/status")).body.thinking, false, file);
    r = await run(cmd, [file, "thinking"], { env: { AVATAR_URL: "http://127.0.0.1:9" } }); assert.equal(r.code, 0, file + " with no server"); assert.equal(r.out + r.err, "");
  }
  // the harness's own phase name wins over the argument
  await run("python3", ["examples/agent-py/agent_state.py", "idle"], { env: { ...env, AGENT_HOOK_PHASE: "start" } });
  assert.equal((await api(server.url, "v1/status")).body.thinking, true);
  await run("python3", ["examples/agent-py/agent_state.py"], { env: { ...env, AGENT_HOOK_PHASE: "end" } });
  assert.equal((await api(server.url, "v1/status")).body.thinking, false);
  // the tool module, loaded the way the harness loads it: by path, then fn(**arguments)
  from = ev.events.length;
  const py = `
import importlib.util, json
spec = importlib.util.spec_from_file_location("extra_tools.say", "examples/agent-py/tools/say.py")
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
d = m.definition
assert d["type"] == "function" and d["function"]["name"] == "say" and d["function"]["parameters"]["required"] == ["text"] and m._tier == "core"
print(json.dumps([m.fn(text="Said with the tool module."), m.fn()]))`;
  r = await run("python3", ["-c", py], { env });
  assert.equal(r.code, 0, r.err);
  const [ok, missing] = JSON.parse(r.out);
  assert.match(ok, /^Queued to speak\./); assert.match(missing, /^Error: 'text' is required/);
  await ev.wait(e => e.type === "spoken" && e.text === "Said with the tool module.", 20000, from);
  r = await run("python3", ["-c", py.replace("Said with the tool module.", "Nobody hears this.")], { env: { AVATAR_URL: "http://127.0.0.1:9" } });
  assert.match(JSON.parse(r.out)[0], /^Error: say failed/);
  await api(server.url, "v1/interrupt", {});
});

test("voice-mcp.mjs: a scripted JSON-RPC client lists the tools, speaks, waits for speech and interrupts", async () => {
  const { spawn } = await import("node:child_process");
  const mcp = spawn(process.execPath, ["examples/claude-code/voice-mcp.mjs"], { cwd: REPO, env: { ...process.env, AVATAR_URL: server.url }, stdio: ["pipe", "pipe", "inherit"] });
  const replies = new Map(); let buf = "";
  mcp.stdout.on("data", d => { buf += d; for (let nl; (nl = buf.indexOf("\n")) >= 0;) { const m = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1); replies.get(m.id)?.(m); } });
  let id = 0; const rpc = (method, params) => new Promise(r => { replies.set(++id, r); mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
  try {
    const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } });
    assert.equal(init.result.protocolVersion, "2025-06-18"); assert.ok(init.result.capabilities.tools); assert.equal(init.result.serverInfo.name, "openiris-voice");
    mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    const list = await rpc("tools/list", {});
    assert.deepEqual(list.result.tools.map(t => t.name), ["say", "interrupt", "wait_for_speech"]);
    for (const t of list.result.tools) assert.equal(t.inputSchema.type, "object");
    await sleep(300);                                              // its first look at the conversation has marked the present
    // nothing said yet: the wait ends empty
    const none = await rpc("tools/call", { name: "wait_for_speech", arguments: { timeout_s: 0.5 } });
    assert.equal(none.result.content[0].text, ""); assert.equal(none.result.isError, false);
    // a long wait is answered as soon as the person types
    const waiting = rpc("tools/call", { name: "wait_for_speech", arguments: { timeout_s: 20 } });
    await sleep(300);
    await page.fill("#text", "Are you there?"); await page.press("#text", "Enter");
    const heard = await waiting;
    assert.equal(JSON.parse(heard.result.content[0].text).text, "Are you there?");
    const from = ev.events.length;
    const said = await rpc("tools/call", { name: "say", arguments: { text: LONG } });
    assert.match(said.result.content[0].text, /^Queued to speak\./);
    await ev.wait(e => e.type === "speaking", 20000, from);
    assert.equal((await rpc("tools/call", { name: "interrupt", arguments: {} })).result.content[0].text, "Stopped.");
    await ev.wait(e => e.type === "interrupted", 5000, from);
    const bad = await rpc("tools/call", { name: "say", arguments: {} });
    assert.equal(bad.result.isError, true);
    assert.equal((await rpc("nonsense/method", {})).error.code, -32601);
  } finally { process.kill(mcp.pid); }
});

test("the server refuses cross-site requests, unknown hosts and files outside the kit", async () => {
  const post = headers => fetch(server.url + "v1/say", { method: "POST", headers, body: '{"text":"Should not be said."}' }).then(r => r.status);
  assert.equal(await post({ Origin: "https://example.com" }), 403);
  assert.equal(await post({ "Sec-Fetch-Site": "cross-site" }), 403);
  assert.equal(await post({ Origin: new URL(server.url).origin }), 202);
  await api(server.url, "v1/interrupt", {});
  for (const p of [".git/HEAD", "node_modules/playwright/package.json", "..%2f..%2fetc/passwd"]) assert.equal((await fetch(server.url + p)).status, 404, p);
  assert.equal((await fetch(server.url, { redirect: "manual" })).status, 302);
  assert.equal((await fetch(server.url + "v1/say", { method: "POST", body: '{"text":"[smile]"}' })).status, 422);
});


test("--token: the API wants the token, and a non-loopback host is refused without one", async () => {
  const s = await startServerProcess(["--tts", "tone", "--token", "s3cret-for-the-test"]);
  try {
    assert.equal((await fetch(s.url + "v1/status")).status, 401);
    assert.equal((await fetch(s.url + "v1/status", { headers: { Authorization: "Bearer wrong" } })).status, 401);
    assert.equal((await fetch(s.url + "v1/status", { headers: { Authorization: "Bearer s3cret-for-the-test" } })).status, 200);
    assert.equal((await fetch(s.url + "v1/status?token=s3cret-for-the-test")).status, 200);
    assert.equal((await fetch(s.url + "examples/agent-server/")).status, 200);   // the page itself is public: it holds no secret
    const r = await run(process.execPath, ["examples/agent-server/say.mjs", "Hello."], { env: { AVATAR_URL: s.url, AVATAR_TOKEN: "s3cret-for-the-test" } });
    assert.match(r.out, /no avatar page is open/);                 // it got past the token, to the 503
    assert.ok(!r.out.includes("s3cret") && !r.err.includes("s3cret"));
  } finally { await s.stop(); }
  const refused = await run(process.execPath, ["examples/agent-server/server.mjs", "--host", "0.0.0.0", "--port", "0"]);
  assert.equal(refused.code, 1); assert.match(refused.err, /needs --token/);
});

test("--tts openai:<url>: audio from an OpenAI-style endpoint is played, and the page's aligner gives the timings", async () => {
  // A stand-in for a speech server: it answers every request with the kit's recorded sample line. No speech service is called.
  const http = await import("node:http"), asked = [];
  const sample = JSON.parse(fs.readFileSync(path.join(REPO, "media/samples/iris.json"), "utf8")), wav = fs.readFileSync(path.join(REPO, "media/samples/iris.wav"));
  const stub = http.createServer((req, res) => { let b = ""; req.on("data", d => { b += d; }); req.on("end", () => { asked.push({ url: req.url, body: JSON.parse(b) }); res.writeHead(200, { "Content-Type": "audio/wav" }); res.end(wav); }); });
  await new Promise(r => stub.listen(0, "127.0.0.1", r));
  const s = await startServerProcess(["--tts", `openai:http://127.0.0.1:${stub.address().port}`, "--voice", "af_heart"]);
  const e2 = followEvents(s.url);
  let p2;
  try {
    p2 = await openAvatarPage(browser, openPage, s.url);
    await p2.evaluate(() => { window.wordsSeen = 0; window.avatar.viewer.on("word", () => { window.wordsSeen++; }); });
    const r = await api(s.url, "v1/say", { text: sample.text.replace("Hello,", "Hello, [smile]") });
    assert.equal(r.status, 202);
    await e2.wait(e => e.type === "speaking", 60000);
    assert.ok(await mouthPeak(p2, 2500) > 0.1, "the mouth opened");
    assert.ok(await p2.evaluate(() => window.wordsSeen) >= 3, "word events: the aligner produced timings");
    await api(s.url, "v1/interrupt", {});
    assert.equal(asked[0].url, "/v1/audio/speech");
    assert.equal(asked[0].body.voice, "af_heart"); assert.equal(asked[0].body.response_format, "wav");
    assert.ok(!asked.some(a => a.body.input.includes("[")), "tags are not sent to the speech engine");
    assert.deepEqual(p2.errors, []);
  } finally { e2.close(); await p2?.close(); await s.stop(); await new Promise(r => stub.close(r)); }
});

test("--tts browser: with no browser voice (headless) the line still plays, silently, on estimated timings", async () => {
  const s = await startServerProcess([]);
  const e2 = followEvents(s.url);
  let p2;
  try {
    p2 = await openAvatarPage(browser, openPage, s.url, "&avatar=sofia");
    assert.equal(await p2.inputValue("#avatar"), "sofia");
    assert.equal((await api(s.url, "v1/status")).body.tts, "browser");
    await api(s.url, "v1/say", { text: "The browser speaks this line, [nod] or nobody does." });
    await e2.wait(e => e.type === "speaking", 30000);
    assert.ok(await mouthPeak(p2, 3000) > 0.1, "the mouth opened");
    assert.equal((await e2.wait(e => e.type === "spoken", 30000)).text, "The browser speaks this line, or nobody does.");
    assert.deepEqual(p2.errors, []);
  } finally { e2.close(); await p2?.close(); await s.stop(); }
});

test("tts.mjs: sentences, WAV helpers, and the ElevenLabs response shape against a local stand-in (the real service is not called)", async () => {
  const { splitSentences, stripTags, makeTts, pcmFromWav, wavFromPcm, apiUrl } = await import("../examples/agent-server/tts.mjs");
  assert.deepEqual(splitSentences("Sure. [smile] That is a good question! I would start with the logs, e.g. the last one. Then restart it [nod]."),
    ["Sure. [smile] That is a good question!", "I would start with the logs, e.g. the last one.", "Then restart it [nod]."]);
  assert.deepEqual(splitSentences("[nod]"), []);
  assert.equal(stripTags("Hi [smile] , there [nod]."), "Hi, there.");
  assert.equal(apiUrl("http://h:1", "audio/speech"), "http://h:1/v1/audio/speech"); assert.equal(apiUrl("http://h:1/v1/", "audio/speech"), "http://h:1/v1/audio/speech");
  const round = pcmFromWav(wavFromPcm(new Int16Array([1, -2, 3]), 8000)); assert.deepEqual([...round.samples], [1, -2, 3]); assert.equal(round.rate, 8000);
  assert.throws(() => makeTts("nonsense"), /unknown --tts/);
  const tone = await makeTts("tone").synth("Hello."); assert.equal(tone.timings.length, 6); assert.ok(pcmFromWav(tone.wav).samples.length > 1000);

  const calls = [], pcm = Buffer.from(new Int16Array([100, 200, 300, 400]).buffer);
  const fakeFetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    const lines = [
      { audio_base64: pcm.subarray(0, 4).toString("base64"), alignment: { characters: ["H", "i"], character_start_times_seconds: [0, 0.1], character_end_times_seconds: [0.1, 0.2] } },
      { audio_base64: pcm.subarray(4).toString("base64"), alignment: null },
    ];
    return new Response(lines.map(l => JSON.stringify(l)).join("\n") + "\n", { status: 200 });
  };
  const before = process.env.ELEVENLABS_API_KEY;
  try {
    delete process.env.ELEVENLABS_API_KEY;
    assert.throws(() => makeTts("elevenlabs", { voice: "v1" }), /ELEVENLABS_API_KEY/);
    process.env.ELEVENLABS_API_KEY = "not-a-real-key";
    const el = await makeTts("elevenlabs", { voice: "voice-id", fetch: fakeFetch }).synth("Hi");
    assert.deepEqual(el.timings, [{ char: "H", start: 0, end: 0.1 }, { char: "i", start: 0.1, end: 0.2 }]);
    assert.deepEqual([...pcmFromWav(el.wav).samples], [100, 200, 300, 400]); assert.equal(pcmFromWav(el.wav).rate, 24000);
    assert.match(calls[0].url, /\/v1\/text-to-speech\/voice-id\/stream\/with-timestamps\?output_format=pcm_24000$/);
    assert.equal(calls[0].headers["xi-api-key"], "not-a-real-key"); assert.equal(calls[0].body.text, "Hi");
  } finally { if (before === undefined) delete process.env.ELEVENLABS_API_KEY; else process.env.ELEVENLABS_API_KEY = before; }
});

test("no page errors", () => { assert.deepEqual(page.errors, []); });
