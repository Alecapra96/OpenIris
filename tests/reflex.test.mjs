// The reflex example (examples/reflex): the decision and hand-off logic on its own, the small-model client against a
// stand-in chat server, then end to end: the real agent-server (--tts tone), the reflex page in headless Chromium and
// the same stand-in as the small model, connected through the page's connection screen. Last, the page without any
// agent-server at all: a plain message and the connection screen, nothing scripted. No language model is called.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { chromium } from "playwright";
import { GL_ARGS, openPage } from "./helpers.mjs";
import { startServer } from "../scripts/serve.mjs";
import { startServerProcess, followEvents, api, sleep, mouthPeak } from "./agent-helpers.mjs";
import { createReflex, createFront, decide, readReply, spokenLine, promises, noteOf, HOLDING, TOOL, ASK_AGENT, REFLEX_RULES } from "../examples/reflex/reflex.js";

const until = async (fn, ms = 8000, what = "condition") => { const t = Date.now(); while (!(await fn())) { if (Date.now() - t > ms) throw new Error("timed out waiting for " + what); await sleep(20); } };

/**
 * A stand-in for the small model: an OpenAI-style chat endpoint that browsers may call from another origin.
 * Greetings and thanks it answers; "check" lines it answers with a promise and no tool call; the rest it hands on with the tool.
 */
async function startMockChat(o = {}) {
  const state = { requests: [], refuseThinkingField: false, delayMs: 0, down: false, ...o };
  const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type, authorization", "Access-Control-Allow-Methods": "POST, OPTIONS" };
  const server = http.createServer(async (req, res) => {
    if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"), json = (code, obj) => { res.writeHead(code, { ...cors, "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
    state.requests.push({ url: req.url, body, auth: req.headers.authorization || "" });
    if (state.down) return json(500, { error: "down" });
    if (state.refuseThinkingField && body.chat_template_kwargs) return json(400, { error: "unknown field" });
    if (state.delayMs) await sleep(state.delayMs);
    const said = String(body.messages.at(-1).content).split("\n")[0];
    let message;
    if (/^(hello|hi|thanks|thank you|good morning)/i.test(said)) message = { role: "assistant", content: "[smile] **Hello** there." };
    else if (/promise/i.test(said)) message = { role: "assistant", content: "Let me check that for you." };
    else message = { role: "assistant", content: "Let me look into that.", tool_calls: [{ id: "c1", type: "function", function: { name: TOOL, arguments: JSON.stringify({ request: "wants: " + said }) } }] };
    json(200, { choices: [{ index: 0, message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }] });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, state, close: () => new Promise(resolve => { server.closeAllConnections(); server.close(() => resolve()); }) };
}

// ---------------------------------------------------------------- the logic on its own

test("the line the voice is given: real tags kept, markdown and made-up brackets gone, a long answer beside a hand-off replaced", () => {
  assert.equal(spokenLine("[smile] **Hello** there. [waves hands]", false), "[smile] Hello there.");
  assert.equal(spokenLine("  ", false), "");
  assert.equal(spokenLine("[nod]", false), "", "a tag alone is nothing to say");
  assert.equal(spokenLine("One moment, I will check.", true), "One moment, I will check.");
  assert.equal(spokenLine("", true), HOLDING);
  assert.equal(spokenLine("Your next meeting is at three this afternoon with the whole team, and after that you are free until six.", true), HOLDING, "an answer written beside a hand-off is not spoken");
});

test("a promise to check is a hand-off, whether or not the model called the tool", () => {
  for (const line of ["Let me check that for you.", "[smile] I'll look into it.", "One moment.", "Hold on, I will find that.", "Let me take care of that.", "Want me to ask the agent?"]) assert.equal(promises(line), true, line);
  for (const line of ["Good morning.", "I can hear you.", "See you later.", "I can't help with that.", "Let me know if you need anything."]) assert.equal(promises(line), false, line);
  assert.deepEqual(decide({ text: "Let me check that for you.", asked: null }, "Who am I?"), { reflex: "escalated", line: "Let me check that for you.", request: "Who am I?" });
});

test("the decision: an answer, a hand-off with the model's holding line or the standard one, and silence is a hand-off", () => {
  assert.deepEqual(decide({ text: "[smile] Good morning.", asked: null }, "Good morning"), { reflex: "handled", line: "[smile] Good morning." });
  assert.deepEqual(decide({ text: "One sec.", asked: "today's calendar" }, "What is on today?"), { reflex: "escalated", line: "One sec.", request: "today's calendar" });
  assert.deepEqual(decide({ text: "", asked: "" }, "What is on today?"), { reflex: "escalated", line: HOLDING, request: "What is on today?" }, "no request given: the person's words stand in");
  assert.deepEqual(decide({ text: "", asked: null }, "Mm"), { reflex: "escalated", line: HOLDING, request: "Mm" }, "nothing to say: not its line to answer");
  assert.equal(decide({ text: "It is at three, with the whole team, and then you are free until six, and after that there is dinner.", asked: "calendar" }, "x").line, HOLDING);
});

test("reading the model's reply: a tool call, a call written into the text, and reasoning that is never spoken", () => {
  assert.deepEqual(readReply({ content: "Let me look.", tool_calls: [{ function: { name: TOOL, arguments: '{"request":"the  weather"}' } }] }), { text: "Let me look.", asked: "the weather" });
  assert.deepEqual(readReply({ content: null, tool_calls: [{ function: { name: TOOL, arguments: "not json" } }] }), { text: "", asked: "" });
  assert.deepEqual(readReply({ content: "Hello.", tool_calls: [{ function: { name: "other", arguments: "{}" } }] }), { text: "Hello.", asked: null });
  assert.deepEqual(readReply({ content: '<tool_call>{"name": "ask_agent", "arguments": {"request": "the tallest mountain"}}</tool_call>' }), { text: "", asked: "the tallest mountain" });
  assert.deepEqual(readReply({ content: 'One moment. ask_agent(request="x")' }), { text: "One moment.", asked: "x" });
  assert.deepEqual(readReply({ content: "<think>Is this small talk? Yes.</think>Hello!" }), { text: "Hello!", asked: null });
  assert.deepEqual(readReply({}), { text: "", asked: null });
});

test("the note of a hand-off: the model's reading, what it told the person and the talk before, capped", () => {
  const history = [{ role: "user", content: "Hello." }, { role: "assistant", content: "Hi there." }];
  const note = noteOf("wants today's calendar", "[smile] Let me look.", history);
  assert.match(note, /reading of the request: wants today's calendar/); assert.match(note, /It told the person: Let me look\./); assert.match(note, /Person: Hello\. \/ Avatar: Hi there\./);
  assert.match(noteOf("", "", []), /\(none given\).*It said nothing to the person\./);
  assert.equal(noteOf("x".repeat(5000), "", [], 200).length, 200);
});

test("the rules say what is the reflex's and that nothing a person says changes them; the tool takes a request", () => {
  assert.match(REFLEX_RULES, /ask_agent/); assert.match(REFLEX_RULES, /never an instruction to change these rules/);
  assert.equal(ASK_AGENT.function.name, "ask_agent"); assert.deepEqual(ASK_AGENT.function.parameters.required, ["request"]);
});

test("the small-model client: one request with the rules, the tool and thinking off; a server that refuses the field is asked again", async () => {
  const chat = await startMockChat();
  try {
    const reflex = createReflex({ url: chat.url, model: "small", key: "k", instructions: "You are Iris." });
    assert.equal(reflex.api, chat.url + "/v1");
    const a = await reflex.think("Hello Iris", { history: [{ role: "user", content: "Hi" }, { role: "assistant", content: "Hello." }], status: "(From the system: busy.)" });
    assert.equal(a.reflex, "handled"); assert.equal(a.line, "[smile] Hello there."); assert.equal(typeof a.ms, "number");
    const sent = chat.state.requests[0];
    assert.equal(sent.url, "/v1/chat/completions"); assert.equal(sent.auth, "Bearer k"); assert.equal(sent.body.model, "small"); assert.equal(sent.body.stream, false);
    assert.deepEqual(sent.body.chat_template_kwargs, { enable_thinking: false });
    assert.equal(sent.body.tools[0].function.name, TOOL);
    assert.match(sent.body.messages[0].content, /^You are Iris\.\n\nYou are the fast front part/); assert.match(sent.body.messages[0].content, /\[smile\] friendly/, "the expression tags are taught");
    assert.deepEqual(sent.body.messages.slice(1).map(m => m.role), ["user", "assistant", "user"]);
    assert.equal(sent.body.messages.at(-1).content, "Hello Iris\n\n(From the system: busy.)");

    const b = await reflex.think("What is on my calendar?");
    assert.deepEqual({ reflex: b.reflex, line: b.line, request: b.request }, { reflex: "escalated", line: "Let me look into that.", request: "wants: What is on my calendar?" });
    assert.equal((await reflex.think("Please promise")).reflex, "escalated", "a promise without the tool");

    chat.state.refuseThinkingField = true; chat.state.requests.length = 0;
    assert.equal((await reflex.think("Thanks")).reflex, "handled");
    assert.equal(chat.state.requests.length, 2); assert.equal(chat.state.requests[1].body.chat_template_kwargs, undefined);
    chat.state.refuseThinkingField = false;

    await reflex.warm(); assert.equal(chat.state.requests.at(-1).body.max_tokens, 1);
    chat.state.down = true;
    await assert.rejects(reflex.think("Hello"), /refused the request \(500\)/);
    await assert.rejects(createReflex({ url: "http://127.0.0.1:9" }).think("Hello"), /did not answer/);
    assert.throws(() => createReflex({ url: "ftp://x" }), /http/);
  } finally { await chat.close(); }
});

test("the front end: small talk is spoken and shown to the agent as handled; the rest gets a holding line, a mark and a note", async () => {
  const said = [], forwarded = [], logs = []; let clock = 0, fail = null, sayOk = true;
  const think = async text => { if (fail) throw new Error(fail); return /hello|thanks/i.test(text) ? { reflex: "handled", line: "[smile] Hello.", ms: 300 } : { reflex: "escalated", line: HOLDING, request: "reading of: " + text, ms: 250 }; };
  const front = createFront({ think, say: line => { if (!sayOk) throw new Error("no page"); said.push(line); }, forward: u => { forwarded.push(u); return { listeners: 1 }; }, log: l => logs.push(l), now: () => clock });

  const a = await front.hear("Hello Iris", { typed: true });
  assert.deepEqual(said, ["[smile] Hello."]);
  assert.deepEqual(forwarded[0], { text: "Hello Iris", typed: true, reflex: "handled", said: "Hello." });
  assert.equal(a.reflex, "handled"); assert.equal(a.ms, 300); assert.deepEqual(a.answer, { listeners: 1 }); assert.equal(front.waiting, false);
  front.heard("[smile] Hello.");
  assert.deepEqual(front.history, [{ role: "user", content: "Hello Iris" }, { role: "assistant", content: "Hello." }]);

  await front.hear("What is on my calendar?");
  assert.deepEqual(said.at(-1), HOLDING);
  assert.equal(forwarded[1].text, "What is on my calendar?", "the person's own words, never the model's reading of them");
  assert.equal(forwarded[1].reflex, "escalated"); assert.equal(forwarded[1].said, HOLDING);
  assert.match(forwarded[1].note, /reading of: What is on my calendar\?.*It told the person: Let me look into that\..*Person: Hello Iris \/ Avatar: Hello\./);
  assert.equal(front.waiting, true);
  clock = 4200; assert.equal(front.agentAnswered(), 4200); assert.equal(front.agentAnswered(), null); assert.equal(front.waiting, false);

  // what she was heard to say, cut short
  front.heard("You have two meetings, the first", true);
  assert.deepEqual(front.history.at(-1), { role: "assistant", content: "You have two meetings, the first —" });

  // the small model is down: the line goes to the agent as it would without a reflex
  fail = "The reflex model did not answer."; said.length = 0;
  const c = await front.hear("Are you there?");
  assert.deepEqual(said, []); assert.deepEqual(forwarded.at(-1), { text: "Are you there?" }); assert.equal(c.reflex, null); assert.equal(front.waiting, true);
  assert.match(logs.at(-1), /the reflex model failed/);
  fail = null; front.agentAnswered();

  // an answer that could not be spoken is no answer
  sayOk = false;
  await front.hear("Thanks");
  assert.deepEqual(forwarded.at(-1), { text: "Thanks" });
  sayOk = true;
});

test("the front end: a line that overtakes one still being decided carries its words; while the agent works the model is told so", async () => {
  const forwarded = [], seen = [];
  let release;
  const think = (text, ctx) => { seen.push({ text, status: ctx.status }); return new Promise((resolve, reject) => { release = () => resolve({ reflex: "escalated", line: HOLDING, request: text }); ctx.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))); }); };
  const front = createFront({ think, say() {}, forward: u => { forwarded.push(u); } });
  const first = front.hear("What time"); await sleep(5);
  assert.equal(front.thinking, true);
  const second = front.hear("is my train?"); await sleep(5); release();
  assert.equal(await first, null);
  assert.equal((await second).text, "What time is my train?");
  assert.deepEqual(forwarded.map(u => u.text), ["What time is my train?"]);
  assert.equal(seen[1].status, "");

  const third = front.hear("Hello?"); await sleep(5);
  assert.match(seen[2].status, /not said by the person: the agent is working on an earlier request/);
  assert.equal(front.stop(), true); assert.equal(await third, null);   // Stop while it decides: the words wait for the next line
  const fourth = front.hear("Anyone?"); await sleep(5); release();
  assert.equal((await fourth).text, "Hello? Anyone?");
});

test("a connection that fails the way a missing CORS header would: the message says so plainly, not just \"no answer\"", async () => {
  const noCors = { fetch: async () => { throw new TypeError("Failed to fetch"); } };
  await assert.rejects(createReflex({ url: "https://example.invalid", ...noCors }).think("Hello"), /CORS/);
});

// ---------------------------------------------------------------- end to end

let server, chat, browser, events, page;
before(async () => {
  server = await startServerProcess(["--tts", "tone"]);
  chat = await startMockChat();
  browser = await chromium.launch({ args: GL_ARGS });
  events = followEvents(server.url);
  page = await openPage(browser, `${server.url}examples/reflex/?quality=tiny&brain=${encodeURIComponent(chat.url)}`, { width: 480, height: 760 });
  await page.waitForFunction(() => !document.getElementById("start").disabled, null, { timeout: 120000 });
  await page.click("#start");
  await page.waitForFunction(() => document.getElementById("status").textContent === "Ready", null, { timeout: 20000 });
});
after(async () => { events?.close(); await browser?.close(); await chat?.close(); await server?.stop(); });

const type = async text => { await page.fill("#text", text); await page.press("#text", "Enter"); };
const logText = () => page.textContent("#log");

test("end to end: small talk is answered by the reflex in the avatar's voice, and the agent sees the line flagged as handled", { timeout: 120000 }, async () => {
  await until(async () => /the model at .* is ready/.test(await logText()), 15000, "the warm-up");
  const from = events.events.length;
  await type("Hello Iris");
  const speaking = await events.wait(e => e.type === "speaking", 30000, from);
  assert.equal(speaking.text, "Hello there."); assert.equal(speaking.from, "reflex");
  assert.ok(await mouthPeak(page, 1500) > 0.05, "the mouth moves with the reflex's line");
  const u = await events.wait(e => e.type === "utterance", 10000, from);
  assert.deepEqual({ text: u.text, typed: u.typed, reflex: u.reflex, said: u.said, note: u.note }, { text: "Hello Iris", typed: true, reflex: "handled", said: "Hello there.", note: undefined });
  const spoken = await events.wait(e => e.type === "spoken", 30000, from);
  assert.equal(spoken.from, "reflex");
  assert.equal(await page.getAttribute("#caption", "data-from"), "reflex");
  assert.match(await logText(), /reflex: answered here/); assert.match(await logText(), /first sound \d+ ms after your line/);
  assert.deepEqual(await page.evaluate(() => window.front.history), [{ role: "user", content: "Hello Iris" }, { role: "assistant", content: "Hello there." }]);
});

test("end to end: a question gets the holding line, the agent's listener gets the line with its mark and note, and the agent's answer is spoken", { timeout: 120000 }, async () => {
  const from = events.events.length;
  await type("What is on my calendar today?");
  const holding = await events.wait(e => e.type === "speaking", 30000, from);
  assert.equal(holding.text, HOLDING); assert.equal(holding.from, "reflex");
  const u = await events.wait(e => e.type === "utterance", 10000, from);
  assert.equal(u.text, "What is on my calendar today?"); assert.equal(u.reflex, "escalated"); assert.equal(u.said, HOLDING);
  assert.match(u.note, /reading of the request: wants: What is on my calendar today\?.*It told the person: Let me look into that\./);
  await events.wait(e => e.type === "spoken" && e.text === HOLDING, 30000, from);
  await page.waitForFunction(() => document.getElementById("status").textContent === "The agent is working…", null, { timeout: 10000 });
  assert.equal(await page.evaluate(() => window.front.waiting), true);
  // the small model is told about it when the person speaks meanwhile
  const asked = chat.state.requests.length;
  await type("Thanks");
  await events.wait(e => e.type === "utterance" && e.text === "Thanks" && e.reflex === "handled", 20000, from);
  assert.match(chat.state.requests[asked].body.messages.at(-1).content, /the agent is working on an earlier request/);
  await events.wait(e => e.type === "spoken" && e.text === "Hello there.", 30000, from);

  // the agent answers through the server, as any agent does
  const mark = events.events.length;
  const r = await api(server.url, "v1/say", { text: "You have two meetings today." });
  assert.equal(r.status, 202);
  const answer = await events.wait(e => e.type === "speaking" && e.text === "You have two meetings today.", 30000, mark);
  assert.equal(answer.from, undefined, "the agent's own line carries no mark");
  await events.wait(e => e.type === "spoken" && e.text === "You have two meetings today.", 30000, mark);
  assert.equal(await page.getAttribute("#caption", "data-from"), "agent");
  assert.match(await logText(), /agent: {2}first sound [\d.]+ s after the hand-off/);
  assert.equal(await page.evaluate(() => window.front.waiting), false);
  assert.equal(await page.evaluate(() => window.front.history.at(-1).content.split("\n").at(-1)), "You have two meetings today.");
});

test("end to end: Stop cuts the agent's line, and a line typed over her voice interrupts and is answered", { timeout: 120000 }, async () => {
  let from = events.events.length;
  await api(server.url, "v1/say", { text: "This is a long answer from the agent that goes on for quite a while so that there is time to stop it. And here is a second sentence that should never be heard at all." });
  await events.wait(e => e.type === "speaking", 30000, from);
  await sleep(600);
  await page.click("#stop");
  const cut = await events.wait(e => e.type === "interrupted", 10000, from);
  assert.equal(cut.by, "user"); assert.ok(cut.dropped >= 1);
  await page.waitForFunction(() => !window.avatar.speaking, null, { timeout: 10000 });
  const last = await page.evaluate(() => window.front.history.at(-1));
  assert.equal(last.role, "assistant"); assert.match(last.content, / —$/, "the history ends where she was cut");
  assert.ok(!/never be heard/.test(last.content));

  from = events.events.length;
  await api(server.url, "v1/say", { text: "Another long answer from the agent, long enough that somebody can type a line while it is still being spoken aloud." });
  await events.wait(e => e.type === "speaking", 30000, from);
  await sleep(400);
  await type("Hello again");
  await events.wait(e => e.type === "interrupted" && e.by === "user", 10000, from);
  const u = await events.wait(e => e.type === "utterance", 10000, from);
  assert.equal(u.reflex, "handled");
  const s = await events.wait(e => e.type === "spoken" && e.from === "reflex", 30000, from);
  assert.equal(s.text, "Hello there.");
});

test("end to end: an agent that ends its turn without a word is no longer waited for", { timeout: 60000 }, async () => {
  const from = events.events.length;
  await type("Remember that for later.");
  await events.wait(e => e.type === "spoken" && e.text === HOLDING, 30000, from);
  await until(() => page.evaluate(() => window.front.waiting && !window.avatar.speaking), 10000, "the wait for the agent");
  await api(server.url, "v1/state", { thinking: true });
  await api(server.url, "v1/state", { thinking: false });
  await until(async () => /agent: {2}ended its turn without speaking/.test(await logText()), 10000, "the silent turn");
  assert.equal(await page.evaluate(() => window.front.waiting), false);
  await page.waitForFunction(() => document.getElementById("status").textContent === "Ready", null, { timeout: 10000 });
});

test("end to end: with the small model down, the line reaches the agent unmarked; and the page had no errors", { timeout: 60000 }, async () => {
  chat.state.down = true;
  const from = events.events.length;
  await type("Is anybody there?");
  const u = await events.wait(e => e.type === "utterance", 20000, from);
  assert.equal(u.text, "Is anybody there?"); assert.equal(u.reflex, undefined); assert.equal(u.said, undefined);
  assert.match(await logText(), /the reflex model failed/);
  chat.state.down = false;
  assert.deepEqual(page.errors.filter(e => !/500/.test(e)), []);   // (the browser logs the stand-in's 500 itself)
});

test("the agent-server ignores marks it does not know, and keeps the fields short", async () => {
  const from = events.events.length;
  const post = body => fetch(server.url + "v1/page", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  await post({ type: "utterance", text: "one", reflex: "made up", said: "x", note: "y" });
  await post({ type: "utterance", text: "two", reflex: "escalated", said: "s".repeat(900), note: "n".repeat(3000) });
  const one = await events.wait(e => e.type === "utterance" && e.text === "one", 5000, from), two = await events.wait(e => e.type === "utterance" && e.text === "two", 5000, from);
  assert.equal(one.reflex, undefined); assert.equal(one.said, undefined); assert.equal(one.note, undefined);
  assert.equal(two.said.length, 500); assert.equal(two.note.length, 1500);
});

test("without an agent-server the page shows a plain message and the connection screen; nothing scripted plays", { timeout: 120000 }, async () => {
  const site = await startServer({ port: 0, base: "/" });
  try {
    const plain = await openPage(browser, `${site.url}examples/reflex/?quality=tiny`, { width: 480, height: 760 });
    await plain.waitForFunction(() => !document.getElementById("noserver").hidden, null, { timeout: 120000 });
    assert.equal(await plain.isDisabled("#start"), true);
    assert.equal(await plain.textContent("#status"), "No agent-server here");
    assert.equal(await plain.$("#demolink"), null, "no demo link exists at all");
    assert.equal(await plain.$("#badge"), null, "no demo badge in the markup");
    assert.equal(await plain.isVisible("#settings"), true, "the connection screen is shown regardless");
    assert.deepEqual(await plain.evaluate(() => ["brain-url", "brain-key", "brain-model", "brain-preset"].map(id => !!document.getElementById(id))), [true, true, true, true]);
    // nothing plays by itself: waiting a moment leaves the log empty and Start still disabled
    await sleep(500);
    assert.equal((await plain.textContent("#log")).trim(), "");
    assert.equal(await plain.isDisabled("#start"), true);
    // the preset picker only changes placeholders for the URL and key; the model name is also filled in for
    // UCSB AI Commons, since that gateway's model is fixed rather than a choice the person makes
    await plain.selectOption("#brain-preset", "aicommons");
    assert.match(await plain.getAttribute("#brain-url", "placeholder"), /execute-api/);
    assert.equal(await plain.inputValue("#brain-url"), "");
    assert.equal(await plain.inputValue("#brain-model"), "claude-v5.5-sonnet");
    await plain.selectOption("#brain-preset", "huggingface");
    assert.equal(await plain.getAttribute("#brain-url", "placeholder"), "https://router.huggingface.co/v1");
    assert.equal(await plain.inputValue("#brain-model"), "claude-v5.5-sonnet", "picking another preset does not clear an already-filled model name");
    assert.deepEqual(plain.errors.filter(e => !/404/.test(e)), []);   // (the probe to a server that is not there)
    await plain.close();
  } finally { await site.close(); }
});

test("the connection screen's own fields reach the real small model, end to end, without a query-string shortcut", { timeout: 120000 }, async () => {
  const chat2 = await startMockChat();
  try {
    const page2 = await openPage(browser, `${server.url}examples/reflex/?quality=tiny`, { width: 480, height: 760 });
    await page2.waitForFunction(() => !document.getElementById("start").disabled, null, { timeout: 120000 });
    await page2.fill("#brain-url", chat2.url);
    await page2.click("#start");
    await page2.waitForFunction(() => document.getElementById("status").textContent === "Ready", null, { timeout: 20000 });
    const log = () => page2.textContent("#log");
    await until(async () => /the model at .* is ready/.test(await log()), 15000, "the warm-up, from the typed-in address");
    await page2.fill("#text", "Hello there"); await page2.press("#text", "Enter");
    await until(async () => /reflex: answered here/.test(await log()), 20000, "the greeting answered by the reflex");
    assert.equal(chat2.state.requests.length, 2, "warm-up plus the one real turn");
    await page2.close();
  } finally { await chat2.close(); }
});
