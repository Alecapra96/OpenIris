// examples/phone: a live round against a stand-in for a text model's OpenAI-compatible endpoint, streamed so she
// starts speaking before the whole reply has arrived, a fallback to a plain request when streaming is refused, and
// the CORS-failure message. No real gateway, no GPU beyond the headless rendering the other browser tests here
// already use. There is no demo mode in this example (a scripted/no-credentials call was deliberately left out): the
// avatar shows first, alone, with "Start a call" the only way into the sign-in sheet (openSetup() below); the call
// button there stays disabled until a base URL and a key are both typed in, so every test here is a "live" round
// against the stand-in, at the two viewports this kit checks by hand.
//
//   node --test tests/phone.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { GL_ARGS, start, openPage } from "./helpers.mjs";
import { voiceNameFor, resolveVoiceFor, listVoices, resolveVoices } from "../examples/agent-server/browser-voice.js";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 15000, what = "condition") => { const t = Date.now(); while (!(await fn())) { if (Date.now() - t > ms) throw new Error("timed out waiting for " + what); await sleep(50); } };

/**
 * A stand-in for a text model's OpenAI-compatible endpoint, reachable from a browser (this one answers CORS
 * preflights itself: the page calls it directly, the way it would call a real gateway, Hugging Face's router, or
 * a server of your own). A streamed
 * request (`stream: true`, what the page asks for) is answered as SSE, one sentence at a time, each held back by
 * `delayMs`, so a test can see the avatar start speaking before the rest of the reply has arrived; a non-streamed
 * request gets one plain JSON reply after one `delayMs` wait.
 */
async function startGateway(o = {}) {
  const state = { requests: [], delayMs: 0, reply: () => "Hello there.", rejectStreaming: false, ...o };
  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin || "*";
    const cors = { "Access-Control-Allow-Origin": origin, Vary: "Origin", "Access-Control-Allow-Headers": "content-type, authorization", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
    if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
    const json = (code, obj) => { res.writeHead(code, { ...cors, "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (req.method === "GET" && req.url.endsWith("/models")) return json(200, { object: "list", data: [{ id: "claude-v5.5-haiku" }] });
    if (req.method !== "POST" || !req.url.endsWith("/chat/completions")) return json(404, { error: { message: "not found" } });
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    state.requests.push({ url: req.url, auth: req.headers.authorization || "", body });
    const text = state.reply(body);
    if (!body.stream || (body.stream && state.rejectStreaming)) {
      if (state.delayMs) await sleep(state.delayMs).catch(() => {});
      if (body.stream) return json(400, { error: { message: "this server does not support stream: true" } });
      try { json(200, { id: "chatcmpl_1", model: body.model, choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }] }); } catch { /* the page had already dropped the connection (an interruption) */ }
      return;
    }
    res.writeHead(200, { ...cors, "Content-Type": "text/event-stream" });
    try {
      // Word by word, as a real streaming model sends small token deltas: the splitter only confirms a sentence once
      // it can see a little past its end, so a test that sent one whole sentence per chunk would hold every sentence
      // back until the next one's chunk arrived, bunching them all up near the end instead of spreading them out.
      for (const word of text.match(/\S+\s*/g) || [text]) {
        if (state.delayMs) await sleep(state.delayMs).catch(() => {});
        res.write(`data: ${JSON.stringify({ id: "chatcmpl_1", model: body.model, choices: [{ index: 0, delta: { content: word }, finish_reason: null }] })}\n\n`);
      }
      res.write("data: [DONE]\n\n"); res.end();
    } catch { /* the page had already dropped the connection (an interruption) */ }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return { state, url: `http://127.0.0.1:${server.address().port}/v1`, close: () => new Promise(resolve => { server.closeAllConnections?.(); server.close(() => resolve()); }) };
}

// ---------------------------------------------------------------- picking a voice by the avatar's gender

// voiceNameFor/resolveVoiceFor's hasBrowserVoice() check needs this global to exist; Node has neither it nor speechSynthesis.
globalThis.SpeechSynthesisUtterance = globalThis.SpeechSynthesisUtterance || function () {};
function fakeVoices(voices) { globalThis.speechSynthesis = { getVoices: () => voices.map(name => ({ name, lang: "en-US" })), addEventListener: () => {} }; }

test("voiceNameFor: a female or male voice is picked by its own name, in no particular installed order; an unknown gender's name list, or no matching voice, falls back to null (the browser's own default)", () => {
  fakeVoices(["Microsoft David Desktop", "Microsoft Zira Desktop", "Google UK English Male"]);
  assert.equal(voiceNameFor("female"), "Microsoft Zira Desktop");
  assert.equal(voiceNameFor("male"), "Microsoft David Desktop");
  fakeVoices(["Google 日本語", "Otoya"]);
  assert.equal(voiceNameFor("female"), null, "no name on the female list is installed");
  fakeVoices([]);
  assert.equal(voiceNameFor("female"), null, "no voices at all yet");
  delete globalThis.speechSynthesis;
  assert.equal(voiceNameFor("female"), null, "no speech synthesis in this browser at all");
});

test("voiceNameFor: a lang filter only considers that language's voices", () => {
  globalThis.speechSynthesis = { getVoices: () => [{ name: "Microsoft Zira Desktop", lang: "en-US" }, { name: "Microsoft Hortense Desktop", lang: "fr-FR" }], addEventListener: () => {} };
  assert.equal(voiceNameFor("female", "fr-FR"), "Microsoft Hortense Desktop");
  assert.equal(voiceNameFor("female", "de-DE"), null, "no French or English voice counts for German");
});

test("voiceNameFor: an exact region match ('en-US') beats a same-language, different-region one ('en-GB'), so an installed British voice does not answer an American request", () => {
  globalThis.speechSynthesis = { getVoices: () => [{ name: "Microsoft Susan Desktop", lang: "en-GB" }, { name: "Microsoft Zira Desktop", lang: "en-US" }], addEventListener: () => {} };
  assert.equal(voiceNameFor("female", "en-US"), "Microsoft Zira Desktop", "en-US asked for, en-US installed: must win over the en-GB name match");
  // only a British voice installed at all: still falls back to it rather than to null, same language family
  globalThis.speechSynthesis = { getVoices: () => [{ name: "Microsoft Susan Desktop", lang: "en-GB" }], addEventListener: () => {} };
  assert.equal(voiceNameFor("female", "en-US"), "Microsoft Susan Desktop");
});

test("listVoices/resolveVoices: the real, installed voice list, for a page's own picker - not a name-matched guess", async () => {
  fakeVoices(["Microsoft Zira Desktop", "Microsoft David Desktop"]);
  assert.deepEqual(listVoices(), [{ name: "Microsoft Zira Desktop", lang: "en-US", network: false }, { name: "Microsoft David Desktop", lang: "en-US", network: false }]);
  assert.deepEqual(await resolveVoices(), listVoices());
  delete globalThis.speechSynthesis;
  assert.deepEqual(listVoices(), [], "no speech synthesis in this browser at all");
  assert.deepEqual(await resolveVoices(), []);
});

test("resolveVoiceFor: resolves at once when a voice is already installed, and waits for voiceschanged otherwise, up to half a second", async () => {
  fakeVoices(["Microsoft Zira Desktop"]);
  assert.equal(await resolveVoiceFor("female"), "Microsoft Zira Desktop", "no wait needed: the list is already there");

  let handler = null;
  globalThis.speechSynthesis = { getVoices: () => [], addEventListener: (name, fn) => { if (name === "voiceschanged") handler = fn; } };
  const pending = resolveVoiceFor("female");
  globalThis.speechSynthesis.getVoices = () => [{ name: "Microsoft Zira Desktop", lang: "en-US" }];
  handler();
  assert.equal(await pending, "Microsoft Zira Desktop", "voiceschanged fired, so the wait ends early");

  globalThis.speechSynthesis = { getVoices: () => [], addEventListener: () => {} };   // never fires: falls back to the 500ms timeout
  assert.equal(await resolveVoiceFor("female"), null);
  delete globalThis.speechSynthesis;
});

let site, browser, teardown;
test.before(async () => { const env = await start(GL_ARGS); site = env.url; browser = env.browser; teardown = env.close; });
test.after(async () => { await teardown(); });
async function openPhone(viewport) { return openPage(browser, `${site}examples/phone/?quality=tiny`, viewport); }

/** The splash shows the avatar first, with nothing else: "Start a call" opens the sign-in sheet, where every other
 * test here fills in a base URL and a key. */
async function openSetup(page) {
  await page.waitForFunction(() => !document.getElementById("opensetup").disabled, null, { timeout: 60000 });
  await page.click("#opensetup");
  await page.waitForFunction(() => document.getElementById("setup").hidden === false, null, { timeout: 5000 });
}

// ---------------------------------------------------------------- the splash, before anything is opened

test("the avatar shows first, with nothing else; 'Start a call' opens the sign-in sheet, not straight to it", { timeout: 30000 }, async () => {
  const page = await openPhone({ width: 1280, height: 800 });
  try {
    assert.equal(await page.isHidden("#setup"), true, "the sign-in sheet is not shown until asked for");
    await page.waitForFunction(() => !document.getElementById("opensetup").disabled, null, { timeout: 60000 });
    assert.equal(await page.textContent("#opensetup"), "Start a call");
    assert.equal(await page.isHidden("#chrome"), true, "no transcript, type box or End call button before a call has ever started");
    assert.equal(await page.evaluate(() => document.getElementById("canvas").getContext("webgl2") !== null), true, "the avatar's own canvas is already live");
    assert.equal(await page.getAttribute("#api-key", "autocomplete"), "new-password", "not 'off': Chrome's own password manager still offers a saved credential for 'off' password fields");
    assert.equal(await page.getAttribute("#el-key", "autocomplete"), "new-password");
    const pose = await page.evaluate(() => window.phone.stage.viewer.pose);
    assert.ok(pose.zoom > 1, "pulled back from the default close-up, which crops her hairline against the top of the canvas");
    assert.ok(pose.pitch < 0, "tilted down a little, so there is headroom above her hair rather than none at all");

    await page.click("#opensetup");
    await page.waitForFunction(() => document.getElementById("setup").hidden === false, null, { timeout: 5000 });
    assert.equal(await page.isHidden("#intro"), true, "the splash's own button is gone once the sheet is open");
    assert.equal(await page.isDisabled("#callbtn"), true, "the sheet opens empty: nothing is pre-filled to make it look like it already works");
  } finally { await page.close(); }
});

// ---------------------------------------------------------------- a live round against the stand-in, at a desktop size

test("a live round: the call button is gated on credentials, the key is sent as a bearer token and never logged, she starts speaking before the rest of the reply has streamed in, and a new line interrupts the old one", { timeout: 60000 }, async () => {
  const gateway = await startGateway({ delayMs: 150, reply: b => (/weather/i.test(b.messages.at(-1).content) ? "It is sunny where I am. That is, nowhere in particular." : "Hello there! It's good to meet you. I would be glad to help with whatever you have in mind today.") });
  const page = await openPhone({ width: 1280, height: 800 });
  const seenConsole = [];
  page.on("console", m => seenConsole.push(m.text()));
  try {
    await openSetup(page);
    assert.equal(await page.isDisabled("#callbtn"), true, "no base URL or key yet: nothing can start");
    await page.fill("#base-url", gateway.url);
    assert.equal(await page.isDisabled("#callbtn"), true, "a base URL alone is not enough");
    await page.fill("#api-key", "s3cret-test-key");
    await page.waitForFunction(() => !document.getElementById("callbtn").disabled, null, { timeout: 5000 });

    await page.click("#callbtn");
    await page.waitForFunction(() => document.getElementById("setup").hidden === true, null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth + 1), true, "no horizontal scroll");
    assert.equal((await page.textContent("#transcript")).trim(), "", "nothing plays by itself: no demo, no dummy data");

    await page.fill("#text", "Hi there, are you Iris?");
    await page.press("#text", "Enter");
    await until(async () => /good to meet you/.test(await page.textContent("#transcript")), 15000, "the second sentence, streamed in");
    assert.equal(await page.evaluate(() => window.phone.stage.speaking), true, "she is already speaking");
    assert.doesNotMatch(await page.textContent("#transcript"), /whatever you have in mind/, "the third sentence has not streamed in yet, so it is not shown or spoken");
    assert.equal(gateway.state.requests.length, 1, "one streamed request, no separate fallback request");
    assert.equal(gateway.state.requests[0].auth, "Bearer s3cret-test-key");
    assert.equal(gateway.state.requests[0].body.model, "claude-v5.5-sonnet");
    assert.equal(gateway.state.requests[0].body.stream, true, "she streams the reply instead of waiting for all of it");
    assert.match(gateway.state.requests[0].body.messages[0].content, /warm and helpful voice assistant/i);
    assert.deepEqual(gateway.state.requests[0].body.messages.slice(1).map(m => m.role), ["user"]);

    // a second line while the first reply is still streaming in: it interrupts her mid-stream and starts a new turn,
    // without the interrupted turn's unheard tail ever appearing or triggering a second request on its own
    await page.fill("#text", "What's the weather like?");
    await page.press("#text", "Enter");
    await until(async () => /sunny/.test(await page.textContent("#transcript")), 15000, "the second reply, streamed in");
    assert.equal(gateway.state.requests.length, 2, "the interrupted first stream did not retry or fall back on its own");
    assert.equal(gateway.state.requests[1].body.messages.at(-1).content, "What's the weather like?");
    // the transcript keeps both of the person's lines and both of her replies: nothing here claims to drop the unheard part
    assert.match(await page.textContent("#transcript"), /Hi there, are you Iris\?/);
    assert.match(await page.textContent("#transcript"), /What's the weather like\?/);
    assert.doesNotMatch(await page.textContent("#transcript"), /whatever you have in mind/, "the first reply's unheard tail, cut off mid-stream, never arrives after the interruption");

    await page.click("#stop");
    await until(async () => (await page.evaluate(() => window.phone.stage.speaking)) === false, 5000, "she falls silent after Stop");

    await page.click("#endcall");
    await page.waitForFunction(() => document.getElementById("setup").hidden === false, null, { timeout: 5000 });
    assert.equal((await page.textContent("#transcript")).trim(), "", "ending the call clears the transcript");
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close(); await gateway.close();
    assert.ok(!seenConsole.some(t => t.includes("s3cret-test-key")), "the key must never reach the console");
  }
});

// ---------------------------------------------------------------- switching avatars, before and during a call

test("the avatar picker switches the avatar in place, before and during a call, without a page reload or losing anything already typed in", { timeout: 60000 }, async () => {
  const gateway = await startGateway({ reply: () => "Hello there, it's good to meet you." });
  const page = await openPhone({ width: 1280, height: 800 });
  try {
    await openSetup(page);
    await page.fill("#base-url", gateway.url);
    await page.fill("#api-key", "s3cret-test-key");
    await page.evaluate(() => { window.__marker = "still-here"; });   // gone if the page ever actually navigates

    await page.selectOption("#avatar", "sofia");
    await page.waitForFunction(() => document.getElementById("title").textContent === "Call Sofia", null, { timeout: 15000 });
    assert.equal(await page.evaluate(() => window.__marker), "still-here", "no page reload happened");
    assert.equal(await page.inputValue("#base-url"), gateway.url, "the base URL typed in survives an avatar switch");
    assert.equal(await page.inputValue("#api-key"), "s3cret-test-key", "the key typed in survives an avatar switch");
    assert.match(await page.getAttribute("#text", "placeholder"), /Sofia/);
    assert.equal(await page.inputValue("#avatar-live"), "sofia", "the live picker on the call screen agrees with the one on the sheet");

    await page.waitForFunction(() => !document.getElementById("callbtn").disabled, null, { timeout: 60000 });
    await page.click("#callbtn");
    await page.waitForFunction(() => document.getElementById("setup").hidden === true, null, { timeout: 5000 });

    // switching mid-call interrupts whatever she was saying, then keeps the same conversation going as the new face
    await page.fill("#text", "Hi there, are you Iris?");
    await page.press("#text", "Enter");
    await until(async () => await page.evaluate(() => window.phone.stage.speaking), 15000, "she starts speaking");
    await page.selectOption("#avatar-live", "marcus");
    await page.waitForFunction(() => window.phone.stage?.avatar === "marcus", null, { timeout: 15000 });
    assert.equal(await page.evaluate(() => window.__marker), "still-here", "still no reload, even mid-call");
    assert.equal(await page.textContent("#title"), "Call Marcus");
    assert.equal(await page.inputValue("#avatar"), "marcus", "the sheet's own picker, though hidden, agrees too");
    assert.match(await page.textContent("#transcript"), /Hi there, are you Iris\?/, "the earlier turn is still there");
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); await gateway.close(); }
});

// ---------------------------------------------------------------- her own two abilities: a head turn, a self-switch

test("[look:left]/[look:right]/[look:center] in a reply turn her head that way, without ever being spoken or shown", { timeout: 30000 }, async () => {
  const gateway = await startGateway({ reply: () => "Let me check. [look:left] Yes, that's the one." });
  const page = await openPhone({ width: 1280, height: 800 });
  try {
    await openSetup(page);
    await page.fill("#base-url", gateway.url);
    await page.fill("#api-key", "a-key");
    await page.waitForFunction(() => !document.getElementById("callbtn").disabled, null, { timeout: 60000 });
    await page.click("#callbtn");
    await page.waitForFunction(() => document.getElementById("setup").hidden === true, null, { timeout: 5000 });

    const yawBefore = await page.evaluate(() => window.phone.stage.viewer.pose.yaw);
    await page.fill("#text", "Where did I put my keys?");
    await page.press("#text", "Enter");
    await until(async () => (await page.evaluate(() => window.phone.stage.viewer.pose.yaw)) > yawBefore + 0.15, 15000, "she turns her head left");
    await until(async () => /Yes, that's the one/.test(await page.textContent("#transcript")), 15000, "the rest of the reply still arrives");
    assert.ok(!/look/i.test(await page.textContent("#transcript")), "the tag itself is never shown");
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); await gateway.close(); }
});

test("[switch:<avatar>] in her own reply switches her face mid-reply, without interrupting the rest of that same reply or losing the conversation", { timeout: 30000 }, async () => {
  const gateway = await startGateway({ reply: () => "Sure, let me bring in Marcus. [switch:marcus] Hi, I'm Marcus now." });
  const page = await openPhone({ width: 1280, height: 800 });
  try {
    await openSetup(page);
    await page.fill("#base-url", gateway.url);
    await page.fill("#api-key", "a-key");
    await page.evaluate(() => { window.__marker = "still-here"; });
    await page.waitForFunction(() => !document.getElementById("callbtn").disabled, null, { timeout: 60000 });
    await page.click("#callbtn");
    await page.waitForFunction(() => document.getElementById("setup").hidden === true, null, { timeout: 5000 });

    await page.fill("#text", "Can I talk to someone else?");
    await page.press("#text", "Enter");
    await page.waitForFunction(() => window.phone.stage?.avatar === "marcus", null, { timeout: 15000 });
    assert.equal(await page.evaluate(() => window.__marker), "still-here", "no page reload, even for a switch she asked for herself");
    assert.equal(await page.textContent("#title"), "Call Marcus");
    await until(async () => /Hi, I'm Marcus now/.test(await page.textContent("#transcript")), 15000, "the rest of the same reply still speaks, now as the new face");
    assert.match(await page.textContent("#transcript"), /Can I talk to someone else\?/, "the turn that asked for it is still there");
    assert.ok(!/\[switch/i.test(await page.textContent("#transcript")), "the tag itself is never shown (the page's own 'Switching to Marcus…' note is fine)");
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); await gateway.close(); }
});

// ---------------------------------------------------------------- ElevenLabs, straight from the page

test("ElevenLabs speaks the line herself once an API key and voice ID are both given; the key goes only to ElevenLabs, as a header, never logged", { timeout: 30000 }, async () => {
  const gateway = await startGateway({ reply: () => "Hello there." });
  const page = await openPhone({ width: 1280, height: 800 });
  const elRequests = [], seenConsole = [];
  page.on("console", m => seenConsole.push(m.text()));
  try {
    await page.route("https://api.elevenlabs.io/**", async route => {
      const req = route.request(), body = req.postDataJSON();
      elRequests.push({ url: req.url(), key: req.headers()["xi-api-key"], text: body.text });
      const chars = [...body.text], samples = new Int16Array(800);
      const payload = JSON.stringify({ audio_base64: Buffer.from(samples.buffer).toString("base64"), alignment: { characters: chars, character_start_times_seconds: chars.map((_, i) => i * 0.04), character_end_times_seconds: chars.map((_, i) => (i + 1) * 0.04) } }) + "\n";
      await route.fulfill({ status: 200, contentType: "text/plain", body: payload });
    });
    await openSetup(page);
    await page.fill("#base-url", gateway.url);
    await page.fill("#api-key", "a-key");
    await page.evaluate(() => { document.getElementById("eldetails").open = true; });
    await page.fill("#el-key", "xi-test-key");
    await page.fill("#el-voice", "voice123");
    await page.waitForFunction(() => !document.getElementById("callbtn").disabled, null, { timeout: 60000 });
    await page.click("#callbtn");
    await page.waitForFunction(() => document.getElementById("setup").hidden === true, null, { timeout: 5000 });

    await page.fill("#text", "Hi there, are you Iris?");
    await page.press("#text", "Enter");
    await until(async () => elRequests.length > 0, 15000, "ElevenLabs was called");
    assert.equal(elRequests[0].key, "xi-test-key");
    assert.equal(elRequests[0].text, "Hello there.", "the clean, tag-free line, not the raw reply");
    assert.ok(!elRequests[0].url.includes("xi-test-key"), "the key is a header, never part of the URL");
    await until(async () => (await page.evaluate(() => window.phone.stage.speaking)) === false, 15000, "she finishes speaking the real audio");
    assert.deepEqual(page.errors, []);
  } finally {
    await page.close(); await gateway.close();
    assert.ok(!seenConsole.some(t => t.includes("xi-test-key")), "the ElevenLabs key must never reach the console");
  }
});

test("a bad ElevenLabs key falls back to the browser's voice, once, with a note, and the call keeps going", { timeout: 30000 }, async () => {
  const gateway = await startGateway({ reply: () => "Hello there, it's good to meet you." });
  const page = await openPhone({ width: 1280, height: 800 });
  let elCalls = 0;
  try {
    await page.route("https://api.elevenlabs.io/**", async route => { elCalls++; await route.fulfill({ status: 401, body: "unauthorized" }); });
    await openSetup(page);
    await page.fill("#base-url", gateway.url);
    await page.fill("#api-key", "a-key");
    await page.evaluate(() => { document.getElementById("eldetails").open = true; });
    await page.fill("#el-key", "wrong-key");
    await page.fill("#el-voice", "voice123");
    await page.waitForFunction(() => !document.getElementById("callbtn").disabled, null, { timeout: 60000 });
    await page.click("#callbtn");
    await page.waitForFunction(() => document.getElementById("setup").hidden === true, null, { timeout: 5000 });

    await page.fill("#text", "Hi there, are you Iris?");
    await page.press("#text", "Enter");
    await until(async () => /ElevenLabs/.test(await page.textContent("#transcript")), 15000, "the fallback note appears");
    await until(async () => /good to meet you/.test(await page.textContent("#transcript")), 15000, "the reply is still spoken (by the browser's voice) after the fallback");
    assert.equal(elCalls, 1, "ElevenLabs is tried once per call, not once per sentence, once it has failed");
  } finally { await page.close(); await gateway.close(); }
});

test("'Find my voices' lists an ElevenLabs account's own voices by name, as suggestions on the voice-ID field, rather than requiring an ID already known", { timeout: 30000 }, async () => {
  const page = await openPhone({ width: 1280, height: 800 });
  let seenKey = null;
  try {
    await page.route("https://api.elevenlabs.io/v2/voices**", async route => {
      seenKey = route.request().headers()["xi-api-key"];
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        voices: [
          { voice_id: "v1", name: "Rose", labels: { gender: "female", accent: "american" } },
          { voice_id: "v2", name: "Callum", labels: {} },
        ], has_more: false,
      }) });
    });
    await openSetup(page);
    await page.evaluate(() => { document.getElementById("eldetails").open = true; });
    await page.fill("#el-key", "xi-test-key");
    await page.click("#el-fetch-voices");
    await page.waitForFunction(() => document.getElementById("el-voice-list").options.length === 2, null, { timeout: 10000 });
    assert.equal(seenKey, "xi-test-key");
    const options = await page.evaluate(() => [...document.getElementById("el-voice-list").options].map(o => ({ value: o.value, label: o.label })));
    assert.deepEqual(options, [{ value: "v1", label: "Rose (female, american)" }, { value: "v2", label: "Callum" }]);
    assert.match(await page.textContent("#el-voice-status"), /2 voices found/);
  } finally { await page.close(); }
});

test("the voice-select dropdown lists the browser's own installed voices (plus an Automatic default), and picking one reloads the avatar with it", { timeout: 30000 }, async () => {
  const page = await openPhone({ width: 1280, height: 800 });
  try {
    await page.waitForFunction(() => !document.getElementById("opensetup").disabled, null, { timeout: 60000 });
    const labels = await page.evaluate(() => [...document.getElementById("voice-select").options].map(o => o.textContent));
    assert.equal(labels[0], "Automatic", "the first option never commits to a guess");
    // A headless browser installs no voices at all, so the list has nothing more to offer than that default - this
    // only confirms the dropdown never throws and always keeps the one safe option, not the real, installed list
    // (impossible to test outside a real browser with real voices; see the README's own "not tested" note).
    assert.deepEqual(labels, ["Automatic"]);
  } finally { await page.close(); }
});

// ---------------------------------------------------------------- the CORS-failure message, at a phone size

test("a failure shaped like a missing CORS header shows a plain message, not a crash, at a phone-sized viewport", { timeout: 30000 }, async () => {
  const gateway = await startGateway();
  const page = await openPhone({ width: 390, height: 844 });
  try {
    // A real cross-origin CORS block happens in the browser before the page's code ever sees a response; a server this
    // test also controls cannot reproduce that. The nearest faithful stand-in is to make the page's own fetch to that
    // address reject outright, which is what askGateway() actually receives in either case (see the README).
    await page.route(`${gateway.url}/chat/completions`, route => route.abort("failed"));
    await openSetup(page);
    await page.fill("#base-url", gateway.url);
    await page.fill("#api-key", "whatever-key");
    await page.waitForFunction(() => !document.getElementById("callbtn").disabled, null, { timeout: 60000 });
    await page.click("#callbtn");
    await page.waitForFunction(() => document.getElementById("setup").hidden === true, null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth + 1), true, "no horizontal scroll at a phone's width");

    await page.fill("#text", "Hello?");
    await page.press("#text", "Enter");
    await until(async () => !(await page.isHidden("#corsnote")), 10000, "the CORS note");
    assert.match(await page.textContent("#corsnote"), /CORS\s+headers/);
    assert.match(await page.textContent("#corsnote"), /this page's origin/);
    assert.equal(gateway.state.requests.length, 0, "the stand-in was never actually reached");
    // the browser itself logs the aborted request to the console, the way it would a real CORS block's own failed fetch
    assert.deepEqual(page.errors.filter(e => !/net::ERR_FAILED/.test(e)), []);
  } finally { await page.close(); await gateway.close(); }
});

// ---------------------------------------------------------------- a server that does not support streaming

test("a server that refuses stream: true gets one plain, non-streamed request instead, and still speaks the reply", { timeout: 30000 }, async () => {
  const gateway = await startGateway({ rejectStreaming: true, reply: () => "Hello there, it's good to meet you." });
  const page = await openPhone({ width: 1280, height: 800 });
  try {
    await openSetup(page);
    await page.fill("#base-url", gateway.url);
    await page.fill("#api-key", "a-key");
    await page.waitForFunction(() => !document.getElementById("callbtn").disabled, null, { timeout: 60000 });
    await page.click("#callbtn");
    await page.waitForFunction(() => document.getElementById("setup").hidden === true, null, { timeout: 5000 });

    await page.fill("#text", "Hi there, are you Iris?");
    await page.press("#text", "Enter");
    await until(async () => /good to meet you/.test(await page.textContent("#transcript")), 15000, "the reply, after falling back");
    // streamChat itself retries a 400 once without `chat_template_kwargs` before giving up on streaming (the same
    // retry the voice-to-voice brain adapter relies on for a server that rejects that field) - two streamed attempts,
    // then one plain, non-streamed request that succeeds.
    assert.equal(gateway.state.requests.length, 3, "two refused streamed attempts, then one plain request");
    assert.ok(gateway.state.requests.slice(0, 2).every(r => r.body.stream === true), "streaming was tried (twice) first");
    assert.equal(gateway.state.requests.at(-1).body.stream, false, "then a plain request, not a crash or a stuck call");
    assert.equal(await page.isHidden("#corsnote"), true, "a server that just lacks streaming is not reported as a CORS problem");
    // the two refused stream: true attempts are themselves logged by the browser as failed loads; nothing else should be
    assert.deepEqual(page.errors.filter(e => !/responded with a status of 400/.test(e)), []);
  } finally { await page.close(); await gateway.close(); }
});
