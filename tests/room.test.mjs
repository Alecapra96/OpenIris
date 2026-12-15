// examples/room: the shared line on its own, then the page in headless Chromium (software GL, tiny models, three seats):
// the recorded demo with no servers, and a live round against examples/voice-to-voice/test/mock-servers.mjs. No model, no GPU.
//
//   node --test tests/room.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { startServer, REPO_ROOT } from "../scripts/serve.mjs";
import { GL_ARGS, start, openPage } from "./helpers.mjs";
import { startMock } from "../examples/voice-to-voice/test/mock-servers.mjs";
import { createLine, namesIn, isPass, createView, LINE } from "../examples/room/line.js";

// ---------------------------------------------------------------- line.js: who speaks next, with a clock and a random source the test owns

/** A clock that only moves when told to, and a random source that reads from a list (then a fixed pseudo-random sequence). */
function world(randoms = []) {
  let now = 0, seq = 0; const timers = new Map(), queue = [...randoms];
  const clock = { now: () => now, setTimeout: (fn, ms) => { timers.set(++seq, { fn, at: now + Math.max(0, ms) }); return seq; }, clearTimeout: id => timers.delete(id) };
  const advance = ms => {
    const end = now + ms;
    for (;;) { const next = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0]; if (!next) break; timers.delete(next[0]); now = Math.max(now, next[1].at); next[1].fn(); }
    now = end;
  };
  let seed = 12345; const lcg = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  return { clock, random: () => (queue.length ? queue.shift() : lcg()), advance, feed: (...r) => queue.push(...r), get now() { return now; }, get timers() { return timers.size; } };
}
const record = line => { const seen = []; for (const type of ["seize", "idle", "busy", "collision", "quiet"]) line.on(type, e => seen.push({ type, ...e })); return seen; };

test("dial tone: every station draws a wait, the shortest takes the line, the others hold while it is busy", () => {
  const w = world([0.9, 0.1, 0.5]), line = createLine(w), seen = record(line);
  for (const id of ["a", "b", "c"]) line.join(id);
  line.start();
  assert.equal(line.state, "idle"); assert.deepEqual(Object.values(line.waits()).map(v => v > 0), [true, true, true]);
  w.advance(LINE.waitMs[0] + 0.1 * (LINE.waitMs[1] - LINE.waitMs[0]) - 1); assert.equal(line.owner, null, "nobody speaks before a wait is over");
  w.advance(2); assert.equal(line.owner, "b"); assert.equal(line.state, "busy");
  assert.deepEqual(Object.values(line.waits()), [null, null, null], "nothing is drawn while the line is busy");
  w.advance(60000); assert.equal(line.owner, "b", "the line is the owner's until it lets go"); assert.equal(seen.filter(e => e.type === "seize").length, 1);
  assert.equal(line.release("a"), false, "only the owner can release");
});

test("after a release: the one that was called by name answers first, the one that just spoke waits longest", () => {
  const w = world([0.9, 0.1, 0.5]), line = createLine(w), order = [];
  line.on("seize", e => order.push(e.id));
  for (const id of ["a", "b", "c"]) line.join(id);
  line.start(); w.advance(5000);                                   // b
  w.feed(0.0, 0.0, 0.999);                                         // a ordinary and as early as can be, b (spoke last), c addressed and as late as can be
  line.release("b", { addressed: ["c", "b"] });
  w.advance(5000); assert.equal(order[1], "c", "addressed beats the earliest ordinary wait");
  for (let i = 0; i < 40; i++) { const who = line.owner; line.release(who); w.advance(6000); assert.notEqual(line.owner, who, "nobody speaks twice running when others want the line"); }
  assert.equal(line.turns, 42);
});

test("a collision: two waits that end together both back off, and the line goes to somebody a moment later", () => {
  const w = world([0.2, 0.2, 0.9, 0.05, 0.4]), line = createLine(w), seen = record(line);   // the last two: the second draws of the two that collide, from a window twice as wide
  for (const id of ["a", "b", "c"]) line.join(id);
  line.start();
  w.advance(LINE.waitMs[0] + 0.2 * (LINE.waitMs[1] - LINE.waitMs[0]) + 1);
  assert.deepEqual(seen.find(e => e.type === "collision").ids, ["a", "b"]); assert.equal(line.owner, null); assert.equal(line.collisions, 1);
  w.advance(20000); assert.equal(line.owner, "a");
  assert.equal(seen.filter(e => e.type === "seize").length, 1);
});

test("a request gets the next dial tone ahead of every draw, also from somebody who is not a station", () => {
  const w = world(), line = createLine(w), order = [];
  line.on("seize", e => order.push(e.id));
  line.join("a"); line.join("b"); line.start(); w.advance(5000);
  const first = line.owner; line.request("you"); assert.equal(line.owner, first, "not while the line is busy");
  line.release(first); assert.equal(line.owner, "you", "at once when it is idle");
  line.release("you", { addressed: ["b"] }); w.advance(5000); assert.equal(line.owner, "b");
  line.release("b"); line.request("you"); assert.equal(line.owner, "you");
  assert.deepEqual(order.slice(1), ["you", "b", "you"]);
});

test("passing: a pass is not a turn, the passer waits longer, and a room where everybody passes goes quiet until somebody asks", () => {
  const w = world(), line = createLine(w), seen = record(line);
  for (const id of ["a", "b"]) line.join(id);
  line.start(); w.advance(9000);
  const one = line.owner; line.release(one, { passed: true }); assert.equal(line.turns, 0);
  w.advance(9000); const two = line.owner; assert.notEqual(two, one, "the other one is asked next"); assert.ok(!line.quiet);
  line.release(two, { passed: true });
  assert.equal(line.quiet, true); assert.equal(seen.filter(e => e.type === "quiet").length, 1);
  w.advance(60000); assert.equal(line.owner, null, "nobody is asked again"); assert.equal(w.timers, 0);
  line.request("you"); assert.equal(line.owner, "you"); line.release("you"); w.advance(9000); assert.ok(["a", "b"].includes(line.owner), "the room is awake again");
});

test("stop lets go of everything; a station that leaves while it owns the line frees it", () => {
  const w = world(), line = createLine(w);
  line.join("a"); line.join("b"); line.start(); w.advance(9000);
  const who = line.owner, other = who === "a" ? "b" : "a";
  line.leave(who); assert.equal(line.owner, null); w.advance(9000); assert.equal(line.owner, other);
  line.stop(); assert.equal(line.owner, null); assert.equal(w.timers, 0); w.advance(60000); assert.equal(line.owner, null);
  line.start(); w.advance(9000); assert.equal(line.owner, other, "and it starts again");
});

test("names in a line, and what counts as a pass", () => {
  assert.deepEqual(namesIn("Marcus, what do you think? And you, sofia?", ["Iris", "Marcus", "Sofia"]), ["Marcus", "Sofia"]);
  assert.deepEqual(namesIn("That is marcusian. Iris's idea!", ["Iris", "Marcus"]), ["Iris"]);
  for (const t of ["PASS", "Pass.", " [pass] ", "(pass)", "*PASS*"]) assert.equal(isPass(t), true, t);
  for (const t of ["", "I pass the question to Iris.", "Pass me the salt."]) assert.equal(isPass(t), false, t);
});

test("a talker's own view: the others are user lines, joined; its own are assistant lines; it always ends with a user message", () => {
  const v = createView({ maxMessages: 4 });
  assert.deepEqual(v.messages("go"), [{ role: "user", content: "go" }]);
  v.add("Host", "The topic is tea.", false); v.add("Marcus", "Tea is leaves in water.", false);
  assert.deepEqual(v.messages(), [{ role: "user", content: "Host: The topic is tea.\nMarcus: Tea is leaves in water." }]);
  v.add("Iris", "And yet it is lovely.", true);
  assert.equal(v.messages("nudge").at(-1).content, "nudge"); assert.equal(v.messages().at(-2).role, "assistant");
  v.add("Sofia", "", false); assert.equal(v.length, 2, "nothing said, nothing added");
  for (let i = 0; i < 6; i++) { v.add("Sofia", `line ${i}`, false); v.add("Iris", `mine ${i}`, true); }
  const m = v.messages(); assert.ok(m.length <= 5); assert.equal(m[0].role, "user"); assert.equal(m.at(-2).content, "mine 5");
});

test("two that keep calling on each other cannot shut the others out: whoever has waited a whole round goes first", () => {
  const w = world(), line = createLine(w), order = [];
  line.on("seize", e => order.push(e.id));
  for (const id of ["a", "b", "c", "d"]) line.join(id);
  line.start(); w.advance(9000);
  // every speaker names the one before it (or "a"): without the rule a and one other would alternate for ever
  for (let i = 0; i < 40; i++) { const who = line.owner; line.release(who, { addressed: [order.at(-2) || "a"] }); w.advance(9000); assert.ok(line.owner, "somebody has the line"); }
  for (const id of ["a", "b", "c", "d"]) assert.ok(order.filter(x => x === id).length >= 6, `${id} spoke ${order.filter(x => x === id).length} times of ${order.length}: ${order.join("")}`);
  for (let i = 1; i < order.length; i++) assert.notEqual(order[i], order[i - 1]);
  let gap = 0; for (const id of ["a", "b", "c", "d"]) { let lastAt = -1; order.forEach((x, i) => { if (x === id) { gap = Math.max(gap, i - lastAt); lastAt = i; } }); }
  assert.ok(gap <= 7, `nobody waits long: the longest gap was ${gap} turns`);
});

test("a station that was called by name and passes is not asked again, and one station passing over and over is not a quiet room", () => {
  const w = world(), line = createLine(w), seen = record(line), order = [];
  line.on("seize", e => order.push(e.id));
  for (const id of ["a", "b", "c"]) line.join(id);
  line.start(); w.advance(9000);
  const first = line.owner, named = first === "b" ? "c" : "b";
  line.release(first, { addressed: [named] }); w.advance(9000); assert.equal(line.owner, named);
  line.release(named, { passed: true }); w.advance(9000);
  assert.notEqual(line.owner, named, "it passed: somebody else is next, although it was named"); assert.ok(line.owner);
  assert.equal(seen.filter(e => e.type === "quiet").length, 0);
});

// ---------------------------------------------------------------- the page

const sleep = ms => new Promise(r => setTimeout(r, ms));
const waitFor = (page, fn, timeout = 120000, arg) => page.waitForFunction(fn, arg, { timeout, polling: 50 });
const sample = id => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, `media/samples/${id}.json`), "utf8"));
const LOUD = 0.01;

/**
 * Runs in the page: every 40 ms, while the room runs, who has the line and for every seat its state, how far its mouth is
 * open (the stage's probe of the mouth driver), how loud its own player is at the speakers' side, and where its head points.
 */
const SAMPLER = () => {
  const rec = (window.rec = { samples: [], probes: new Map() }), buf = new Float32Array(1024);
  setInterval(() => {
    const r = window.room; if (!r || !r.running) return;
    rec.samples.push({ at: performance.now(), owner: r.line?.owner ?? null, seats: r.seats.map(s => {
      let rms = 0;
      if (s.player) {
        let a = rec.probes.get(s.player);
        if (!a) { a = r.audioContext.createAnalyser(); a.fftSize = 1024; s.player.fade.connect(a); rec.probes.set(s.player, a); }
        a.getFloatTimeDomainData(buf); let q = 0; for (const x of buf) q += x * x; rms = Math.sqrt(q / buf.length);
      }
      const m = s.stage?.mouthNow;
      return { name: s.name, state: s.cell.dataset.seatState, open: m && performance.now() - m.at < 500 ? m.open : 0, rms, yaw: s.stage?.viewer.basePose.yaw ?? 0 };
    }) });
  }, 40);
};

/** What must hold in any run: one voice at a time, on the line's say-so, and the speaker's mouth moves while the others' stay shut. */
function checkOneAtATime(samples, turns, names) {
  const spoken = turns.filter(t => !t.passed);
  for (let i = 1; i < spoken.length; i++) assert.ok(spoken[i].fromMs >= spoken[i - 1].toMs, `turn ${i} (${spoken[i].seat}) began to be heard ${Math.round(spoken[i - 1].toMs - spoken[i].fromMs)} ms before ${spoken[i - 1].seat} had finished`);
  const heard = new Set(), opened = new Map(names.map(n => [n, 0])); let loudSamples = 0;
  for (const s of samples) {
    const loud = s.seats.filter(x => x.rms > LOUD), speaking = s.seats.filter(x => x.state === "speaking");
    assert.ok(loud.length <= 1, `two voices at once at ${Math.round(s.at)} ms: ${loud.map(x => x.name).join(" and ")}`);
    assert.ok(speaking.length <= 1, `two seats marked speaking at once: ${speaking.map(x => x.name).join(" and ")}`);
    if (loud.length) { loudSamples++; heard.add(loud[0].name); assert.equal(s.owner, loud[0].name, `${loud[0].name} was heard while the line was ${s.owner}'s`); }
    if (speaking.length) { assert.equal(s.owner, speaking[0].name); opened.set(speaking[0].name, Math.max(opened.get(speaking[0].name), speaking[0].open)); }
  }
  assert.ok(loudSamples > 20, `sound was measured at the output in ${loudSamples} samples`);
  // inside a turn, away from its edges (a mouth takes a moment to shut): only the speaker's mouth is open
  for (const t of spoken) {
    for (const s of samples.filter(s => s.at > t.fromMs + 600 && s.at < t.toMs - 100)) {
      for (const x of s.seats) if (x.name !== t.seat) assert.ok(x.open < 0.08, `${x.name}'s mouth was open (${x.open.toFixed(2)}) while ${t.seat} spoke`);
    }
  }
  return { heard: [...heard], opened: Object.fromEntries(opened) };
}

test("the recorded demo, which is what the page shows when no server answers: three seats take turns on the line, one voice at a time, mouths move, a typed line gets the next turn", { timeout: 420000 }, async t => {
  const env = await start();
  t.after(() => env.close());
  // No demo=1 here: nothing answers at /lfm3 and /brain on this server, as on the public site.
  const page = await openPage(env.browser, `${env.url}examples/room/?seats=3&quality=tiny&autostart=1`, { width: 1280, height: 800 });
  await page.evaluate(SAMPLER);
  await waitFor(page, () => window.room && (window.room.running || window.room.error), 240000);
  const begun = await page.evaluate(() => ({ error: window.room.error, mode: window.room.mode, servers: window.room.servers, notice: document.getElementById("notice-text").textContent, hidden: document.getElementById("notice").hidden,
    pill: document.getElementById("mode").textContent, topicHidden: document.getElementById("topic").closest("label").hidden, button: document.getElementById("switch").textContent }));
  assert.equal(begun.error, null); assert.equal(begun.mode, "demo"); assert.deepEqual(begun.servers, { speech: false, brain: false });
  assert.equal(begun.hidden, false); assert.match(begun.notice, /No answer from the speech model at .*\/lfm3 and the text model at .*\/brain\..*recorded demo/);
  assert.equal(begun.pill, "recorded demo"); assert.equal(begun.topicHidden, true); assert.equal(begun.button, "Use the model servers");

  // The first seat speaks. The person types while it still has the line (in one step in the page: a recorded sentence can be a
  // second long): the line is theirs at the next turn, and the seat they named comes after them.
  await waitFor(page, () => document.querySelector('.cell[data-seat-state="speaking"]'));
  const typed = await page.evaluate(() => {
    const first = document.querySelector('.cell[data-seat-state="speaking"]').dataset.seat, named = first === "Sofia" ? "Marcus" : "Sofia", before = window.room.line.owner;
    document.getElementById("say").value = `${named}, go on.`; document.getElementById("say-form").requestSubmit();
    return { first, named, before, after: window.room.line.owner, status: document.getElementById("status").textContent };
  });
  const { first, named } = typed;
  assert.equal(typed.before, first); assert.equal(typed.after, first, "not while the line is busy"); assert.match(typed.status, /You have the line at the next turn/);
  // while a seat speaks: its cell is the one marked, the line says who, its caption is shown
  await waitFor(page, () => { const c = document.querySelectorAll('.cell[data-seat-state="speaking"]'); return c.length === 1 && document.getElementById("line").textContent === `line: ${c[0].dataset.seat}` && window.room.line.owner === c[0].dataset.seat && c[0].querySelector(".say-bubble[data-show]")?.textContent; });
  if (process.env.ROOM_SHOTS) await page.screenshot({ path: path.join(process.env.ROOM_SHOTS, "room-demo-1280.png") });

  // every seat says every sentence of its recorded line, then passes: the room goes quiet
  await waitFor(page, () => window.room.line.quiet, 240000);
  const r = await page.evaluate(() => ({ turns: window.room.turns, transcript: window.room.transcript, samples: window.rec.samples, line: document.getElementById("line").textContent,
    mouth: Object.fromEntries(window.room.seats.map(s => [s.name, s.stage.mouth.map(m => ({ at: m.at, press: m.press }))])) }));
  const lines = r.transcript.filter(x => x.kind !== "note"), spoken = r.turns.filter(x => !x.passed);
  assert.equal(lines[0].speaker, first); assert.equal(lines[1].speaker, "You"); assert.equal(lines[1].text, `${named}, go on.`); assert.equal(lines[2].speaker, named, "the seat the person named answers first");
  for (const [name, id] of [["Iris", "iris"], ["Marcus", "marcus"], ["Sofia", "sofia"]]) {
    assert.equal(spoken.filter(x => x.seat === name).map(x => x.text).join(" "), sample(id).text, `${name} said its whole recorded line, in order`);
    assert.ok(r.turns.some(x => x.seat === name && x.passed), `${name} passed when it had no more to say`);
  }
  assert.deepEqual(lines.filter(x => x.speaker !== "You").map(x => x.text), spoken.map(x => x.text));
  assert.equal(spoken.length, 8); assert.match(r.line, /quiet/);
  assert.match(r.transcript.at(-1).text, /the room has gone quiet/);
  const seen = checkOneAtATime(r.samples, r.turns, ["Iris", "Marcus", "Sofia"]);
  assert.deepEqual(seen.heard.sort(), ["Iris", "Marcus", "Sofia"]);
  assert.ok(r.samples.some(x => x.seats.some(y => y.state === "speaking") && x.seats.some(y => y.state !== "speaking" && Math.abs(y.yaw) > 0.05)), "a listener turned its head to the speaker");
  for (const [name, open] of Object.entries(seen.opened)) assert.ok(open > 0.2, `${name}'s mouth opened while it spoke (most: ${open.toFixed(2)}): ${JSON.stringify(seen.opened)}`);

  // Timed lip sync: the mouth follows the recorded character timings, so the lips are pressed shut on p, b and m and not elsewhere.
  const lips = [], rest = [];
  for (const turn of spoken) {
    const meta = sample(turn.seat.toLowerCase()), a = meta.text.indexOf(turn.text), chars = meta.timings.slice(a, a + turn.text.length);
    const cutS = a ? (meta.timings[a - 2].end + meta.timings[a].start) / 2 : 0;    // where demo.js cut the sentence out of the line
    for (const f of r.mouth[turn.seat].filter(f => f.at >= turn.fromMs && f.at <= turn.toMs)) {
      const at = (f.at - turn.fromMs) / 1000 + cutS, c = chars.find(x => at >= x.start && at < x.end);
      if (c) (/[pbm]/i.test(c.char) ? lips : rest).push(f.press);
    }
  }
  const mean = list => list.reduce((p, x) => p + x, 0) / Math.max(1, list.length);
  assert.ok(lips.length >= 10 && rest.length >= 100, `picture frames on p/b/m: ${lips.length}, on other letters: ${rest.length}`);
  assert.ok(mean(lips) > 0.4 && mean(rest) < 0.2, `lips pressed on p/b/m ${mean(lips).toFixed(2)}, on other letters ${mean(rest).toFixed(2)}`);

  // a word from the person wakes a quiet room: the recorded lines start again
  await page.fill("#say", "Once more, please."); await page.click("#say-send");
  await waitFor(page, n => window.room.turns.filter(x => !x.passed).length > n, 60000, spoken.length);
  await page.click("#start");                                      // Stop
  await sleep(2500);                                               // the heads ease back
  const end = await page.evaluate(() => ({ running: window.room.running, line: document.getElementById("line").textContent, start: document.getElementById("start").textContent, yaw: window.room.seats.map(s => s.stage.viewer.basePose.yaw),
    states: window.room.seats.map(s => s.cell.dataset.seatState), sayDisabled: document.getElementById("say").disabled }));
  assert.equal(end.running, false); assert.equal(end.line, "line: off"); assert.equal(end.start, "Start the demo"); assert.equal(end.sayDisabled, true);
  assert.ok(end.states.every(s => s === "holding")); assert.ok(end.yaw.every(y => Math.abs(y) < 0.04), `everybody faces front when the line is off: ${JSON.stringify(end.yaw)}`);
  // The two requests that found no server are the only errors (the browser logs a failed request itself).
  assert.equal(page.errors.filter(e => /status of 404/.test(e)).length, 2, JSON.stringify(page.errors));
  assert.deepEqual(page.errors.filter(e => !/status of 404/.test(e)), []);
});

test("demo=1 asks no server; the demo has five seats at most and starts with them; a phone-sized page does not scroll sideways", { timeout: 300000 }, async t => {
  const env = await start();
  t.after(() => env.close());
  const page = await openPage(env.browser, `${env.url}examples/room/?seats=9&quality=tiny&demo=1&autostart=1`, { width: 390, height: 844 });
  await waitFor(page, () => window.room && (window.room.running || window.room.error), 240000);
  await waitFor(page, () => window.room.turns.some(x => !x.passed), 60000);
  const r = await page.evaluate(() => ({ error: window.room.error, mode: window.room.mode, servers: window.room.servers, seats: window.room.seats.map(s => s.name), select: document.getElementById("seats").value, notice: document.getElementById("notice").hidden,
    start: document.getElementById("start").textContent, overflow: document.documentElement.scrollWidth - innerWidth, canvases: [...document.querySelectorAll(".cell canvas")].map(c => { const b = c.getBoundingClientRect(); return b.width / b.height; }),
    startTop: document.getElementById("start").getBoundingClientRect().top }));
  if (process.env.ROOM_SHOTS) await page.screenshot({ path: path.join(process.env.ROOM_SHOTS, "room-demo-390.png") });
  assert.equal(r.error, null); assert.equal(r.mode, "demo"); assert.equal(r.servers, null, "no server was asked"); assert.equal(r.notice, true);
  assert.deepEqual(r.seats, ["Iris", "Marcus", "Sofia", "Nova", "Nami"]); assert.equal(r.select, "5"); assert.equal(r.start, "Stop");
  assert.ok(r.overflow <= 0, `the page is ${r.overflow} px wider than the screen`);
  for (const ratio of r.canvases) assert.ok(Math.abs(ratio - 704 / 793) < 0.02, `a canvas keeps the model's shape (${ratio.toFixed(3)})`);
  assert.deepEqual(page.errors, []);
});

test("a live round against the mock servers, through the proxy: the text model's lines are spoken by the speech endpoint, each seat from its own context", { timeout: 420000 }, async t => {
  const ANSWER = "[smile] Here is a thought for the room. Marcus, what do you make of it? This third sentence is never spoken.";
  const mock = await startMock({ answer: ANSWER, speed: 6 });
  const server = await startServer({ port: 0, base: "/", proxies: [`/lfm3=${mock.url}`, `/brain=${mock.url}`] });
  const browser = await chromium.launch({ args: GL_ARGS });
  t.after(async () => { await browser.close(); await server.close(); await mock.close(); });
  const page = await openPage(browser, `${server.url}examples/room/?seats=3&quality=tiny&turns=5&autostart=1&topic=${encodeURIComponent("Tea or coffee?")}`, { width: 1280, height: 800 });
  await page.evaluate(SAMPLER);
  await waitFor(page, () => window.room && (window.room.running || window.room.error), 240000);
  const begun = await page.evaluate(() => ({ error: window.room.error, mode: window.room.mode, servers: window.room.servers, notice: document.getElementById("notice").hidden, pill: document.getElementById("mode").hidden }));
  assert.equal(begun.error, null); assert.equal(begun.mode, "live"); assert.deepEqual(begun.servers, { speech: true, brain: true }); assert.equal(begun.notice, true); assert.equal(begun.pill, true);

  await waitFor(page, () => document.querySelector('.cell[data-seat-state="speaking"]'));
  await sleep(500);
  if (process.env.ROOM_SHOTS) await page.screenshot({ path: path.join(process.env.ROOM_SHOTS, "room-live-1280.png") });
  await page.fill("#say", "Hello Sofia, it is me."); await page.click("#say-send");
  await waitFor(page, () => !window.room.running, 240000);
  const r = await page.evaluate(() => ({ turns: window.room.turns, transcript: window.room.transcript, samples: window.rec.samples, status: document.getElementById("status").textContent, line: document.getElementById("line").textContent, error: window.room.error }));
  assert.match(r.status, /Stopped after 5 turns/); assert.equal(r.line, "line: off"); assert.equal(r.error, null);

  // what was said: two sentences a turn, no tag, nobody twice running, the person's line in its place
  const SAID = "Here is a thought for the room. Marcus, what do you make of it?";
  const lines = r.transcript.filter(x => x.kind !== "note"), spoken = r.turns.filter(x => !x.passed);
  assert.equal(r.transcript[0].text, "Topic: Tea or coffee?");
  assert.equal(spoken.length, 4, JSON.stringify(r.turns)); assert.ok(spoken.every(x => x.text === SAID));
  assert.ok(lines.some(x => x.speaker === "You" && x.text === "Hello Sofia, it is me."));
  for (let i = 1; i < lines.length; i++) assert.notEqual(lines[i].speaker, lines[i - 1].speaker, "nobody speaks twice running");
  assert.deepEqual(lines.filter(x => x.speaker !== "You").map(x => x.text), spoken.map(x => x.text));
  assert.deepEqual(spoken.find(x => x.seat !== "Marcus").addressed, ["Marcus"]);

  // the speech endpoint was given exactly what was said, a sentence at a time, in each seat's voice
  const speech = mock.requests.filter(x => x.kind === "speech"), chats = mock.requests.filter(x => x.kind === "chat");
  assert.deepEqual(speech.map(x => x.input), spoken.flatMap(() => ["Here is a thought for the room.", "Marcus, what do you make of it?"]));
  assert.ok(speech.every(x => x.response_format === "pcm" && x.stream === true));
  assert.deepEqual(speech.filter((_, i) => i % 2 === 0).map(x => x.voice), spoken.map(x => (x.seat === "Marcus" ? "male" : "female")));
  // the text model: one request a turn, thinking off, each seat as itself with the others as "Name: …" lines
  const who = c => /^You are (\w+)\./.exec(c.messages[0].content)?.[1];
  assert.deepEqual(chats.map(who), spoken.map(x => x.seat));
  for (const c of chats) {
    assert.deepEqual(c.chat_template_kwargs, { enable_thinking: false }); assert.equal(c.stream, true); assert.equal(c.max_tokens, 120);
    assert.match(c.messages[0].content, /You work as a team: the aim is to get somewhere together, not to win\./); assert.match(c.messages[0].content, /\[smile\] friendly/);
    assert.match(c.messages[1].content, /^Host: Let us talk about this: Tea or coffee\? Whoever has the line first, begin\./); assert.equal(c.messages.at(-1).role, "user");
  }
  const last = chats.at(-1), me = who(last), before = spoken.slice(0, -1);
  assert.deepEqual(last.messages.filter(m => m.role === "assistant").map(m => m.content), before.filter(x => x.seat === me).map(x => x.text), "its own lines are its assistant messages");
  const others = last.messages.filter(m => m.role === "user").map(m => m.content).join("\n");
  for (const x of before.filter(x => x.seat !== me)) assert.ok(others.includes(`${x.seat}: ${x.text}`), `${me} was told what ${x.seat} said`);
  assert.ok(!others.includes(`${me}: `), "its own words never come back as somebody else's");
  const after = chats.filter(c => c.messages.some(m => m.role === "user" && /You: Hello Sofia, it is me\./.test(m.content)));
  assert.ok(after.length >= 1 && who(after[0]) === "Sofia", "the seat the person named answers first");

  // the sound and the mouths
  const seen = checkOneAtATime(r.samples, r.turns, ["Iris", "Marcus", "Sofia"]);
  assert.deepEqual(seen.heard.sort(), [...new Set(spoken.map(x => x.seat))].sort());
  for (const name of seen.heard) assert.ok(seen.opened[name] > 0.2, `${name}'s mouth opened while it spoke (most: ${seen.opened[name].toFixed(2)})`);
  assert.deepEqual(page.errors, []);
});
