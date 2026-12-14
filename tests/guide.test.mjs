// Runs the code samples of docs/INTEGRATION.md in headless Chromium (software GL), so the guide cannot drift from the kit.
// Each tested block in the guide is preceded by an HTML comment "guide-test: <name>"; this file reads the blocks from there.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { start, openPage } from "./helpers.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GUIDE = fs.readFileSync(path.join(ROOT, "docs/INTEGRATION.md"), "utf8");
const IDS = ["iris", "sofia", "marcus", "nova", "nami", "iris-360"];
const FRONT_RIG = "ah wide oo ee mid smile press gazeX gazeY blink xBrowUp xFrown xEyeSmile xSmileOpen xEyesWide xSad xSmileAh browUp furrow breath";
const ORBIT_RIG = "ah wide oo ee mid smile press gazeX gazeY";
const LOAD_MS = 180_000;

function block(name) {
  const m = new RegExp("<!-- guide-test: " + name + " -->\\n```\\w+\\n([\\s\\S]*?)\\n```").exec(GUIDE);
  assert.ok(m, `the guide has a block marked "guide-test: ${name}"`);
  return m[1];
}
// Static imports can only stand at the top of a module: take them out of the blocks and merge them per file.
function hoistImports(blocks) {
  const names = new Map(), bodies = [];
  for (const src of blocks) bodies.push(src.replace(/^import \{([^}]+)\} from "([^"]+)";\n/gm, (_, list, file) => {
    const set = names.get(file) || new Set(); for (const n of list.split(",")) set.add(n.trim()); names.set(file, set); return "";
  }));
  const imports = [...names].map(([file, set]) => `import { ${[...set].join(", ")} } from "${file}";`).join("\n");
  return { imports, bodies };
}
// A page that exists only for this test, served from the repository root so the guide's "./viewer/..." paths resolve.
async function routed(browser, url, name, html, viewport) {
  const page = await browser.newPage({ viewport: viewport || { width: 600, height: 700 } });
  page.errors = [];
  page.on("pageerror", e => page.errors.push(String(e.message || e)));
  page.on("console", m => { if (m.type() === "error") page.errors.push(m.text()); });
  await page.route(url + name, r => r.fulfill({ contentType: "text/html; charset=utf-8", body: html }));
  await page.goto(url + name);
  return page;
}
// Helpers that run inside the page. mouth(): how far the five opening shapes are open right now.
const IN_PAGE = `
  window.T = {
    val: (v, n) => { const c = v.controls.find(c => c.name === n); return c ? c.value : 0; },
    mouth: v => ["ah", "wide", "oo", "ee", "mid"].reduce((s, n) => s + Math.abs(T.val(v, n)), 0),
    sleep: ms => new Promise(r => setTimeout(r, ms)),
    // watch the viewer for ms (or until stop() is true): the widest mouth, the strongest lip press, whether it reported speaking
    async watch(v, ms, stop) { const o = { mouth: 0, press: 0, speaking: false, frames: 0 }, t0 = performance.now();
      while (performance.now() - t0 < ms && !(stop && stop())) { o.mouth = Math.max(o.mouth, T.mouth(v)); o.press = Math.max(o.press, T.val(v, "press")); o.speaking = o.speaking || v.speaking; o.frames++; await T.sleep(30); }
      return o; }
  };`;

let S;
test.before(async () => { S = await start(); });
test.after(async () => { await S?.close(); });

test("every model: the rig table of the guide (headers of all sizes)", () => {
  for (const id of IDS) for (const size of ["full", "small", "tiny"]) {
    const fd = fs.openSync(path.join(ROOT, "avatars", id, size + ".bin"), "r"), b4 = Buffer.alloc(4); fs.readSync(fd, b4, 0, 4, 0);
    const hb = Buffer.alloc(b4.readUInt32LE(0)); fs.readSync(fd, hb, 0, hb.length, 4); fs.closeSync(fd);
    const h = JSON.parse(hb.toString("utf8"));
    assert.equal(h.rig.controls.join(" "), id === "iris-360" ? ORBIT_RIG : FRONT_RIG, `${id}/${size} controls`);
    assert.equal(`${h.img_w}/${h.img_h}`, "704/793", `${id}/${size} aspect`);
    assert.equal(!!h.rig.orbit, id === "iris-360", `${id}/${size} orbit`);
  }
});

test("every model loads in the viewer: controls, limits, orbit, blink", { timeout: 600_000 }, async () => {
  const page = await routed(S.browser, S.url, "guide-rigs.html", `<!doctype html><meta charset="utf-8"><div id="host"></div><script type="module">
    import { OpenAvatarViewer } from "./viewer/openavatar-viewer.js";
    window.rig = async id => {
      const c = document.createElement("canvas"); c.style.cssText = "width:176px;aspect-ratio:704/793"; document.getElementById("host").replaceChildren(c);
      const v = await OpenAvatarViewer.create(c, { modelUrl: "./avatars/" + id + "/tiny.bin" });
      const deg = a => a.map(x => Math.round(x * 180 / Math.PI * 10) / 10), L = v.limits;
      const o = { names: v.controlNames().join(" "), yaw: deg(L.yaw), pitch: deg(L.pitch), roll: deg(L.roll), zoom: L.zoom, orbit: v.orbitLimits, blink: v.blink(), aspect: v.info.aspect, n: v.info.n, renderer: v.stats.renderer };
      if (v.orbitLimits) { v.setPose({ orbit: Math.PI / 2 }); o.orbitSet = v.basePose.orbit; }
      let threw = null; try { v.setControls({ noSuchControl: 1 }); } catch (e) { threw = e.message; } o.threw = threw;
      v.setControls({ noSuchControl: 1, smile: 0.5 }, { ignoreUnknown: true }); o.smile = v.controls.find(c => c.name === "smile").value >= 0;
      v.renderOnce(); v.destroy(); return o;
    };
    window.ready = true;
  </script>`);
  await page.waitForFunction(() => window.ready);
  for (const id of IDS) {
    const r = await page.evaluate(i => window.rig(i), id);
    const front = id !== "iris-360";
    assert.equal(r.names, front ? FRONT_RIG : ORBIT_RIG, id + " controls");
    assert.ok(Math.abs(r.aspect - 704 / 793) < 1e-9, id + " aspect");
    assert.deepEqual(r.zoom, [0.25, 2.5]);
    assert.match(r.renderer, /^gpu/, id + " renderer");
    assert.equal(r.threw, "unknown control noSuchControl");
    if (front) { assert.deepEqual([r.yaw, r.pitch, r.roll], [[-40, 40], [-3, 3], [-1, 4]], id + " head limits"); assert.equal(r.orbit, null); assert.equal(r.blink, true); }
    else { assert.deepEqual([r.yaw, r.pitch], [[-34, 34], [-2, 2]], id + " head limits"); assert.equal(r.orbit.full, true); assert.equal(r.blink, false); assert.ok(Math.abs(r.orbitSet - Math.PI / 2) < 1e-6, "orbit set: " + r.orbitSet + " " + JSON.stringify(r.orbit)); }
  }
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the minimal page, as written in the guide: loads, Talk plays the clip, the mouth moves", { timeout: 400_000 }, async () => {
  // The only change: the last line of the script also publishes `v`, so the test can read the mouth.
  const html = block("minimal").replace("</script>", "  window.__v = v;\n</script>");
  const page = await routed(S.browser, S.url, "guide-minimal.html", html);
  await page.addScriptTag({ content: IN_PAGE });
  const seen = [];                                              // the progress text the page shows while loading
  const poll = setInterval(() => page.textContent("#status").then(t => seen.push(t)).catch(() => {}), 200);
  await page.waitForFunction(() => !document.getElementById("talk").disabled, null, { timeout: LOAD_MS });
  clearInterval(poll);
  assert.equal(await page.textContent("#status"), "");
  assert.ok(await page.evaluate(() => /^gpu/.test(window.__v.stats.renderer)));
  assert.ok(Math.abs(await page.evaluate(() => { const c = document.getElementById("avatar"); return c.clientWidth / c.clientHeight - window.__v.info.aspect; })) < 0.01, "canvas box has the model's aspect");
  await page.click("#talk");
  const w = await page.evaluate(() => T.watch(window.__v, 5000));
  assert.ok(w.mouth > 0.15, "mouth opened with the loudness driver: " + JSON.stringify(w));
  assert.ok(w.speaking, "v.speaking was true");
  assert.ok(await page.evaluate(() => document.getElementById("voice").currentTime > 0.5), "the clip played");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("the guide's snippets: timed clip, aligner, API block, behaviour, filler, node clock, clean-up", { timeout: 600_000 }, async () => {
  const { imports, bodies } = hoistImports([block("clip"), block("behaviour"), block("filler")]);
  const html = `<!doctype html><meta charset="utf-8"><div id="host"><canvas id="avatar" style="width:240px;aspect-ratio:704/793"></canvas></div>
<audio id="voice" preload="auto"></audio>
<script>${IN_PAGE}</script>
<script type="module">
import { OpenAvatarViewer } from "./viewer/openavatar-viewer.js";
${imports}
const got = { progress: [], loaded: 0, late: 0 };
const v = await OpenAvatarViewer.create(document.getElementById("avatar"), { modelUrl: "./avatars/iris/tiny.bin", on: { progress: f => got.progress.push(f), loaded: () => got.loaded++ } });
v.on("progress", () => got.late++); v.on("loaded", () => got.late++);
const lexicon = await OpenAvatarViewer.loadLexicon();
${bodies.join("\n")}
window.G = { OpenAvatarViewer, v, b, audio, got, lexicon, playClip, startThinking, speakReply, playFiller, parseTags, alignAudio,
  api() {
${block("api")}
  },
  elevenlabs(res) {
${block("elevenlabs")}
    return timings;
  },
  cleanup() {
${block("cleanup")}
  } };
window.ready = true;
</script>`;
  const page = await routed(S.browser, S.url, "guide-snippets.html", html);
  await page.waitForFunction(() => window.ready, null, { timeout: LOAD_MS });

  // create(): events and the lexicon
  const got = await page.evaluate(() => ({ ...G.got, lexicon: G.lexicon }));
  assert.ok(got.progress.length > 0 && got.progress.at(-1) === 1 && got.progress.every((f, i, a) => f >= 0 && f <= 1 && (i === 0 || f >= a[i - 1])), "progress runs 0..1, never backwards");
  assert.equal(got.loaded, 1); assert.equal(got.late, 0, "handlers added after create() never fire");
  assert.ok(got.lexicon > 100000, "the lexicon loaded: " + got.lexicon);

  // timed driver with the sample clip and its timings
  const timed = await page.evaluate(async () => {
    const s = await (await fetch("./media/samples/iris.json")).json(); window.S1 = s;
    const words = []; const off = G.v.on("word", e => words.push(e.text)); let starts = 0, ends = 0; G.v.on("speechstart", () => starts++); G.v.on("speechend", () => ends++);
    await G.playClip("./media/samples/iris.wav", s.text, s.timings);
    const w = await T.watch(G.v, 20000, () => G.audio.ended); await T.sleep(600); off();
    return { ...w, words, starts, ends, all: G.OpenAvatarViewer.wordsFromTimings(s.timings).map(x => x.text), chars: s.timings.length === s.text.length, latency: G.v.audioLatency };
  });
  assert.ok(timed.chars, "the sample has one timing per character");
  assert.ok(timed.mouth > 0.3, "timed driver opened the mouth: " + timed.mouth);
  assert.ok(timed.press > 0.5, "lips pressed for p/b/m: " + timed.press);
  assert.deepEqual(timed.words, timed.all, "one word event per word, in order");
  assert.ok(timed.starts >= 1 && timed.ends >= 1, "speechstart and speechend fired");
  assert.ok(timed.latency >= 0.12 && timed.latency < 0.5, "audioLatency includes the 0.12 s look-ahead: " + timed.latency);

  // the same clip without timings: playClip calls the aligner
  const aligned = await page.evaluate(async () => {
    const r = await G.alignAudio("./media/samples/iris.wav", S1.text);
    const p = G.playClip("./media/samples/iris.wav", S1.text); await p;
    const w = await T.watch(G.v, 3000); G.audio.pause();
    const a = G.OpenAvatarViewer.wordsFromTimings(r.timings), b = G.OpenAvatarViewer.wordsFromTimings(S1.timings);
    const diff = a.map((x, i) => Math.abs(x.start - b[i].start)).sort((x, y) => x - y);
    return { ...w, n: r.timings.length, text: S1.text.length, keys: Object.keys(r).sort(), median: diff[diff.length >> 1], max: diff.at(-1) };
  });
  assert.equal(aligned.n, aligned.text, "the aligner returns one timing per character");
  assert.deepEqual(aligned.keys, ["cost", "nonSpeech", "pauses", "phones", "timings"]);
  assert.ok(aligned.mouth > 0.3, "mouth moved with aligned timings");
  assert.ok(aligned.median < 0.15, "aligned word starts are near the sample's own timings (median " + aligned.median + " s)");

  // the API block and what it says about clamping
  const api = await page.evaluate(async () => {
    G.api();
    G.v.setPose({ yaw: 2, zoom: 9 }); await T.sleep(300); const far = { yaw: G.v.pose.yaw, max: G.v.limits.yaw[1], zoom: G.v.basePose.zoom };
    G.v.setPose({ yaw: 0, zoom: 1 }); G.v.setOutputGain(1);
    return far;
  });
  assert.ok(api.yaw <= api.max + 0.05, "yaw is clamped to v.limits"); assert.equal(api.zoom, 2.5);
  assert.deepEqual(await page.evaluate(() => G.elevenlabs({ alignment: { characters: ["H", "i"], character_start_times_seconds: [0, 0.1], character_end_times_seconds: [0.1, 0.3] } })),
    [{ char: "H", start: 0, end: 0.1 }, { char: "i", start: 0.1, end: 0.3 }]);

  // behaviour: think, then speak with tags and cues
  const beh = await page.evaluate(async () => {
    const lines = (await (await fetch("./media/samples/samples.json")).json()).lines;
    const states = [], cues = []; G.b.on("state", e => states.push(e.state)); G.b.on("cue", e => cues.push(e.name));
    const t0 = performance.now(); while (G.b.state !== "idle" && performance.now() - t0 < 30000) await T.sleep(200);
    const o = { start: G.b.state, settle: Math.round(performance.now() - t0), before: states.join(">"), clean: G.parseTags(lines.iris).text === S1.text, tags: G.parseTags(lines.iris).tags.map(t => t.name) };
    G.startThinking("Well, [smile] let me see."); await T.sleep(500); o.thinking = G.b.state;
    await G.speakReply("./media/samples/iris.wav", lines.iris, S1.timings);
    const w = await T.watch(G.v, 20000, () => G.audio.ended); o.atEnd = G.b.state; await T.sleep(1200); o.soon = G.b.state; await T.sleep(1800); o.later = G.b.state;
    window.LINES = lines;
    return { ...o, ...w, states, cues, breath: T.val(G.v, "breath") };
  });
  assert.equal(beh.start, "idle", "settled to idle after " + beh.settle + " ms via " + beh.before); assert.equal(beh.thinking, "thinking");
  assert.ok(beh.clean, "parseTags gives the text the sample clip speaks"); assert.deepEqual(beh.tags, ["smile", "brow", "smile"]);
  assert.ok(beh.states.includes("speaking"), "state went to speaking: " + beh.states);
  assert.ok(beh.cues.includes("smile") && beh.cues.includes("brow"), "the tags fired as cues: " + beh.cues);
  assert.ok(beh.mouth > 0.3 && beh.press > 0.5, "lip sync is intact with the behaviour module");
  assert.equal(beh.soon, "yielding", "the reply ended: yielding (states " + beh.states + ")"); assert.equal(beh.later, "listening");
  assert.ok(beh.breath !== undefined);

  // yield mid-reply, then a filler that leaves the state in "thinking"
  const turn = await page.evaluate(async () => {
    await G.speakReply("./media/samples/iris.wav", LINES.iris, S1.timings); await T.sleep(2500);
    const h = G.b.yield(); G.audio.pause(); const afterYield = G.b.state; const heard = G.b.heard();
    await T.sleep(400);
    await G.playFiller({ url: "./media/samples/iris.wav", text: S1.text, timings: S1.timings });
    const w = await T.watch(G.v, 2500); const during = G.b.state; G.audio.pause(); await T.sleep(500);
    // the real reply after a filler: speakReply hands the states back to the module
    const states = []; G.b.on("state", e => states.push(e.state));
    await G.speakReply("./media/samples/iris.wav", LINES.iris, S1.timings); await T.sleep(1500); G.audio.pause(); await T.sleep(1500);
    const stuck = G.b.state; G.b.endReply(); await T.sleep(600);      // a reply stopped early: the page must say so
    return { stuck, h, afterYield, heardKeys: Object.keys(heard), during, states, auto: G.b.auto, ...w };
  });
  assert.equal(turn.afterYield, "listening");
  assert.ok(typeof turn.h.spokenText === "string" && turn.h.spokenText.length > 0 && typeof turn.h.remainingText === "string" && turn.h.remainingText.length > 0 && turn.h.atS > 1, "yield reports how far the reply got: " + JSON.stringify(turn.h));
  assert.ok(turn.mouth > 0.3, "the filler moved the mouth"); assert.equal(turn.during, "thinking", "the filler left the behaviour in thinking");
  assert.ok(turn.auto && turn.states[0] === "speaking", "after the filler the reply runs the states again: " + turn.states);
  assert.equal(turn.stuck, "speaking", "a paused reply stays in speaking"); assert.equal(turn.states.at(-1), "yielding", "endReply() lets it go: " + turn.states);

  // a Web Audio node with startTime (the timed driver's clock), then without it
  const node = await page.evaluate(async () => {
    const ctx = new AudioContext(), ab = await ctx.decodeAudioData(await (await fetch("./media/samples/iris.wav")).arrayBuffer());
    const run = async withClock => { const src = ctx.createBufferSource(); src.buffer = ab; src.connect(ctx.destination); const t0 = ctx.currentTime + 0.1; src.start(t0);
      G.v.attachAudio(src, withClock ? { driver: "timed", startTime: t0 } : { driver: "timed" }); G.v.setDriver("timed", { timings: S1.timings }); G.v.setTrack({ timings: S1.timings });
      const words = []; const off = G.v.on("word", e => words.push(e.text)); const w = await T.watch(G.v, 3000); off(); src.stop(); G.v.detachAudio(); await T.sleep(300); return { ...w, words: words.length, gain: G.v.setOutputGain(0.5) }; };
    const a = await run(true), b = await run(false); await ctx.close(); return { a, b };
  });
  assert.ok(node.a.mouth > 0.3 && node.a.words >= 3, "node + startTime: timed driver ran: " + JSON.stringify(node.a));
  assert.ok(node.b.mouth > 0.1 && node.b.words === 0, "node without startTime: no word events (loudness fallback): " + JSON.stringify(node.b));

  // clean-up, then a new viewer on a new canvas with the same audio element
  const again = await page.evaluate(async () => {
    G.cleanup();
    let foreign = null; { const el = new Audio(), c = new AudioContext(); c.createMediaElementSource(el); window.FOREIGN = el; await c.close(); }
    const c = document.createElement("canvas"); c.style.cssText = "width:240px;aspect-ratio:704/793"; document.getElementById("host").replaceChildren(c);
    const v2 = await G.OpenAvatarViewer.create(c, { modelUrl: "./avatars/iris/tiny.bin" });
    try { v2.attachAudio(window.FOREIGN, { driver: "loudness" }); } catch (e) { foreign = e.name || e.message; }
    G.audio.src = "./media/samples/iris.wav"; v2.attachAudio(G.audio, { driver: "loudness" }); await G.audio.play();
    const w = await T.watch(v2, 3000); G.audio.pause(); const r = v2.stats.renderer; v2.destroy();
    return { ...w, renderer: r, foreign };
  });
  assert.ok(again.mouth > 0.15 && /^gpu/.test(again.renderer), "the second viewer renders and talks: " + JSON.stringify(again));
  assert.ok(again.foreign, "attachAudio throws for an element some other code already wired: " + again.foreign);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("create() rejects with the error codes the guide lists", { timeout: 300_000 }, async () => {
  const page = await routed(S.browser, S.url, "guide-errors.html", `<!doctype html><meta charset="utf-8"><div id="host"></div><script type="module">
    import { OpenAvatarViewer } from "./viewer/openavatar-viewer.js";
    const canvas = () => { const c = document.createElement("canvas"); document.getElementById("host").replaceChildren(c); return c; };
    const code = async opts => { let handler = null; try { const v = await OpenAvatarViewer.create(canvas(), { ...opts, on: { error: e => { handler = e.code; } } }); const r = v.stats.renderer; v.destroy(); return "ok:" + r; } catch (e) { return e.code + "/" + handler; } };
    const noGl = async () => { const c = canvas(); c.getContext("2d"); try { await OpenAvatarViewer.create(c, { modelUrl: "./avatars/iris/tiny.bin" }); return "ok"; } catch (e) { return e.code; } };
    window.R = { http: await code({ modelUrl: "./avatars/iris/missing.bin" }), format: await code({ model: new Uint8Array(64) }), notModel: await code({ modelUrl: "./package.json" }),
      webgl2: await noGl(), cpu: await code({ modelUrl: "./avatars/iris/tiny.bin", renderer: "cpu" }), major: OpenAvatarViewer.FORMAT_MAJOR,
      profiles: Object.keys(OpenAvatarViewer.RENDER_PROFILES).sort().join(" ") };
  </script>`);
  await page.waitForFunction(() => window.R, null, { timeout: LOAD_MS });
  const R = await page.evaluate(() => window.R);
  assert.equal(R.http, "http/http"); assert.equal(R.format, "format/format"); assert.equal(R.notModel, "format/format"); assert.equal(R.webgl2, "webgl2");
  assert.equal(R.cpu, "ok:cpu"); assert.equal(R.major, 2); assert.equal(R.profiles, "desktop phone portrait");
  await page.close();                                           // the 404 for missing.bin is logged as a console error on purpose: not checked here
});
