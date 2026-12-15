// examples/mouth-drivers: the simulation functions under Node, then the page in headless Chromium with the tiny models.
//
//   node --test tests/mouth-drivers.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { start, openPage } from "./helpers.mjs";
import { pearson, bestLag, onsets, onsetLags, openness, jaw, decodeWav, compareTracks, SPEECH_CONTROLS } from "../examples/mouth-drivers/sim.js";
import { runComparison, SAMPLES, report } from "../examples/mouth-drivers/compare.mjs";
import { encodeWav } from "../examples/voice-to-voice/pcm.js";

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b}`);

test("the measures: correlation, lag, onsets, opening", () => {
  const a = [0, 1, 2, 3, 4, 3, 2, 1, 0, 0, 0, 0];
  near(pearson(a, a), 1); near(pearson(a, a.map(v => -v)), -1); assert.equal(pearson(a, a.map(() => 5)), 0, "a flat series correlates with nothing");
  // b is a three frames later: the best lag is +3 frames, and the correlation there is 1
  const wave = Array.from({ length: 240 }, (_, i) => Math.max(0, Math.sin(i / 9))), late = wave.map((_, i) => wave[i - 3] ?? 0);
  const lag = bestLag(wave, late, 60);
  near(lag.lag, 3 / 60); assert.ok(lag.r > 0.99);
  near(bestLag(late, wave, 60).lag, -3 / 60);
  // an onset is an upward crossing after a quiet stretch; a dip shorter than the quiet time is not a new one
  const series = [...Array(12).fill(0), 0.1, 0.3, 0.6, 0.6, 0.1, 0.6, 0.6, ...Array(12).fill(0), 0.4, 0.4];
  const on = onsets(series, 60, 0.2, 0.12);
  assert.equal(on.length, 2); near(on[0], 12.5 / 60, 1e-9); near(on[1], 30.5 / 60, 1e-9);
  assert.deepEqual(onsetLags([1, 2, 3], [1.05, 2.5, 2.9]), { lags: [0.050000000000000044, -0.10000000000000009], missed: 1 });
  // opening: the five opening shapes less the lip press, kept in 0..1; jaw: wide + 0.8 ah
  const row = c => Float32Array.from(SPEECH_CONTROLS, n => c[n] || 0);
  near(openness(row({ ah: 0.3, ee: 0.2 })), 0.5, 1e-6); near(openness(row({ ah: 0.3, press: 0.5 })), 0); near(openness(row({ ah: 0.8, wide: 0.7 })), 1);
  near(jaw(row({ wide: 0.5, ah: 0.5 })), 0.9, 1e-6);
  // compareTracks on a made-up simulation: a copy agrees fully, a shut mouth matches no onset
  const times = wave.map((_, i) => i / 60), track = wave.map(v => row({ ah: v * 0.8 })), sim = { fps: 60, times, controls: [...SPEECH_CONTROLS], tracks: { timed: track, same: track, shut: track.map(() => row({})) } };
  const same = compareTracks(sim, "timed", "same"), shut = compareTracks(sim, "timed", "shut");
  near(same.opennessR, 1); assert.equal(same.bestLagS, 0); near(same.meanAbsDiff, 0); assert.equal(same.onsets.matched, same.onsets.reference); assert.ok(same.onsets.reference >= 3);
  assert.equal(shut.opennessR, 0); assert.equal(shut.onsets.matched, 0); assert.ok(shut.meanAbsDiff > 0.2);
});

test("decodeWav reads 16-bit PCM and refuses anything else", () => {
  const pcm = Float32Array.from({ length: 480 }, (_, i) => Math.sin(i / 10) * 0.5), wav = encodeWav(pcm, 24000);
  const back = decodeWav(wav.buffer);
  assert.equal(back.sampleRate, 24000); assert.equal(back.pcm.length, 480);
  assert.ok(back.pcm.every((v, i) => Math.abs(v - pcm[i]) < 1 / 16000));
  const float = wav.slice(); new DataView(float.buffer).setUint16(20, 3, true);                       // format 3: float samples
  assert.throws(() => decodeWav(float.buffer), /16-bit PCM only/);
});

test("the three drivers on the recorded lines: both audio drivers follow the timed mouth, shapes from audio closer", () => {
  const all = SAMPLES.map(clip => runComparison({ clip })), mean = k => all.reduce((s, r) => s + k(r), 0) / all.length;
  for (const r of all) {
    const { sim, visemes, loudness } = r, n = sim.times.length;
    assert.deepEqual(Object.keys(sim.tracks).sort(), ["loudness", "timed", "visemes"]);
    for (const rows of Object.values(sim.tracks)) { assert.equal(rows.length, n); assert.ok(rows.every(row => row.length === 7 && row.every(v => v >= 0 && v <= 1))); }
    assert.ok(Math.abs(sim.duration - r.clip.pcm.length / 48000) < 1e-9 && n === Math.ceil((sim.duration + 0.5) * 60));
    // every driver opens the mouth during the line and has it shut in the silence after it
    for (const rows of Object.values(sim.tracks)) { assert.ok(Math.max(...rows.map(row => openness(row))) > 0.4); assert.ok(openness(rows[n - 1]) < 0.05); }
    assert.ok(visemes.opennessR > 0.45 && loudness.opennessR > 0.4, `${r.clip.text.slice(0, 20)}: r ${visemes.opennessR.toFixed(2)} / ${loudness.opennessR.toFixed(2)}`);
    assert.ok(Math.abs(visemes.bestLagS) <= 0.035, `shapes from audio are in time (${visemes.bestLagS})`);
    assert.ok(visemes.onsets.reference >= 3 && visemes.onsets.matched >= 2);
    assert.ok(r.accuracy.frames > 250 && r.accuracy.exact > 0.1 && r.accuracy.exact < 0.5 && r.accuracy.top3 >= r.accuracy.exact, JSON.stringify(r.accuracy));
    assert.match(report(r), /correlation of mouth opening\s+0\.\d\d\s+0\.\d\d/);
  }
  // over the five lines (not on every one: on Nova's the two are level)
  assert.ok(mean(r => r.visemes.opennessR) > mean(r => r.loudness.opennessR) + 0.05);
  assert.ok(mean(r => r.visemes.meanAbsDiff) < mean(r => r.loudness.meanAbsDiff) - 0.03);
  assert.ok(mean(r => Math.abs(r.visemes.bestLagS)) < mean(r => Math.abs(r.loudness.bestLagS)), "loudness runs early, shapes from audio do not");
});

/** Mean absolute difference (0..255) between two PNGs of the same size, over the lower middle of the picture: the mouth.
 * `bench` is a blank page: the example's own page may not fetch data: addresses (its Content-Security-Policy). */
const mouthDiff = (bench, a, b) => bench.evaluate(async ([a, b]) => {
  const load = async b64 => { const img = await createImageBitmap(await (await fetch("data:image/png;base64," + b64)).blob()); const c = new OffscreenCanvas(img.width, img.height), g = c.getContext("2d"); g.drawImage(img, 0, 0); return g.getImageData(Math.round(img.width * 0.3), Math.round(img.height * 0.45), Math.round(img.width * 0.4), Math.round(img.height * 0.35)).data; };
  const [x, y] = [await load(a), await load(b)]; let s = 0;
  for (let i = 0; i < x.length; i += 4) s += Math.abs(x[i] - y[i]) + Math.abs(x[i + 1] - y[i + 1]) + Math.abs(x[i + 2] - y[i + 2]);
  return s / (x.length / 4 * 3);
}, [a.toString("base64"), b.toString("base64")]);

test("the page: three faces, the numbers, a played line, another line", { timeout: 420000 }, async t => {
  const env = await start();
  t.after(() => env.close());
  const page = await openPage(env.browser, `${env.url}examples/mouth-drivers/?quality=tiny`, { width: 1280, height: 800 });
  await page.waitForFunction(() => window.mouthDrivers?.ready || window.mouthDrivers?.error, null, { timeout: 300000 });
  assert.equal(await page.evaluate(() => window.mouthDrivers.error), null);
  assert.equal(await page.locator(".stage canvas").count(), 3);
  assert.equal(await page.inputValue("#clip"), "iris");

  // the numbers are the ones the command line gives for the same line
  const node = runComparison({ clip: "iris" });
  const stats = await page.evaluate(() => window.mouthDrivers.stats);
  for (const n of ["visemes", "loudness"]) { near(stats[n].opennessR, node[n].opennessR, 1e-3); near(stats[n].meanAbsDiff, node[n].meanAbsDiff, 1e-3); assert.equal(stats[n].onsets.matched, node[n].onsets.matched); }
  const cells = await page.locator("#numbers tbody tr").evaluateAll(rows => rows.map(r => [...r.cells].map(c => c.textContent)));
  assert.equal(cells.length, 8);
  assert.ok(cells.every(r => r.length === 3 && r.every(c => c.trim().length > 0)), "every cell of the table is filled");
  assert.equal(cells[0][1], node.visemes.opennessR.toFixed(2)); assert.equal(cells[0][2], node.loudness.opennessR.toFixed(2));
  assert.equal(cells[3][1], `${node.visemes.onsets.matched} of ${node.visemes.onsets.reference}`);
  assert.match(cells[7][1], /^\d+ %$/);
  assert.match(await page.textContent("#clip-text"), /Hello, I'm Iris\./);

  // each face moves with its own driver: its picture at that driver's widest opening differs from its picture with the mouth shut
  const wide = await page.evaluate(() => { const m = window.mouthDrivers, best = {}; for (let t = 0.3; t < m.duration - 0.3; t += 1 / 60) { const o = m.opennessAt(t); for (const n in o) if (!best[n] || o[n] > best[n].open) best[n] = { t, open: o[n] }; } return best; });
  const bench = await env.browser.newPage();
  const shot = async (n, time) => { await page.evaluate(t => window.mouthDrivers.show(t), time); await page.waitForTimeout(500); return page.locator(`#stage-${n} canvas`).screenshot(); };
  for (const n of ["timed", "visemes", "loudness"]) {
    assert.ok(wide[n].open > 0.5, `${n} opens the mouth (${wide[n].open})`);
    const shut = await shot(n, 0), again = await shot(n, 0), opened = await shot(n, wide[n].t);
    const still = await mouthDiff(bench, shut, again), moved = await mouthDiff(bench, shut, opened);
    console.log(`# ${n}: mouth region changed by ${moved.toFixed(2)} levels at its widest opening (the same moment twice: ${still.toFixed(2)})`);
    assert.ok(moved > 1.5 && moved > 4 * still, `${n}: the mouth region changed by ${moved.toFixed(2)} levels (the same moment twice: ${still.toFixed(2)})`);
  }
  // at the moment loudness is furthest from the reference, the two faces show different mouths
  const far = (await page.evaluate(() => window.mouthDrivers.pick())).find(p => /loudness/.test(p.label));
  const at = await page.evaluate(t => window.mouthDrivers.opennessAt(t), far.t);
  assert.ok(Math.abs(at.loudness - at.timed) > 0.3, JSON.stringify(at));

  // playing: sound at the output, the clock runs, the faces follow, and it stops by itself at the end
  await page.evaluate(() => window.mouthDrivers.show(0));
  await page.click("#play");
  await page.waitForFunction(() => window.mouthDrivers.playing && window.mouthDrivers.time > 0.4, null, { timeout: 30000 });
  assert.equal(await page.textContent("#play"), "Stop");
  const heard = await page.evaluate(async () => {
    const m = window.mouthDrivers, a = m.context.createAnalyser(), buf = new Float32Array(a.fftSize), seen = { timed: new Set(), visemes: new Set(), loudness: new Set() }; m.output.connect(a);
    let peak = 0; const t0 = performance.now();
    while (performance.now() - t0 < 4500) { a.getFloatTimeDomainData(buf); let s = 0; for (const x of buf) s += x * x; peak = Math.max(peak, Math.sqrt(s / buf.length)); const o = m.opennessAt(m.time); for (const n in o) seen[n].add(o[n]); await new Promise(r => setTimeout(r, 30)); }
    return { peak, state: m.context.state, time: m.time, seen: Object.fromEntries(Object.entries(seen).map(([n, s]) => [n, s.size])) };
  });
  assert.equal(heard.state, "running"); assert.ok(heard.peak > 0.02, `the line reaches the output (rms ${heard.peak})`);
  assert.ok(heard.time > 2 && heard.time < 7, `the faces follow the clock (${heard.time} s)`);
  // On a slow, shared CI runner the sampling loop itself may run slowly, so this only checks for real movement, not a
  // sample count: a frozen face would repeat the same handful of values no matter how many times it is sampled.
  for (const n in heard.seen) assert.ok(heard.seen[n] > 5, `${n} showed ${heard.seen[n]} different openings while the line played`);
  await page.waitForFunction(() => !window.mouthDrivers.playing, null, { timeout: 30000 });
  assert.equal(await page.textContent("#play"), "Play");
  assert.match(await page.textContent("#time"), /^7\.\d\d s$/);

  // another line on the same faces: new numbers, no reload
  await page.selectOption("#clip", "marcus");
  await page.waitForFunction(() => window.mouthDrivers.clip === "marcus");
  const marcus = runComparison({ clip: "marcus" });
  assert.equal(await page.locator("#numbers tbody tr").first().locator("td").nth(1).textContent(), marcus.visemes.opennessR.toFixed(2));
  assert.match(await page.textContent("#clip-text"), /I'm Marcus\./);
  assert.match(page.url(), /clip=marcus/);
  assert.deepEqual(page.errors, []);
});

test("the page at a phone's size: three faces side by side, nothing wider than the screen", { timeout: 300000 }, async t => {
  const env = await start();
  t.after(() => env.close());
  const page = await openPage(env.browser, `${env.url}examples/mouth-drivers/?quality=tiny&avatar=nova`, { width: 390, height: 844 });
  await page.waitForFunction(() => window.mouthDrivers?.ready || window.mouthDrivers?.error, null, { timeout: 240000 });
  assert.equal(await page.evaluate(() => window.mouthDrivers.error), null);
  assert.equal(await page.evaluate(() => window.mouthDrivers.clip), "nova", "an avatar comes with its own line");
  const boxes = await page.locator(".stage").evaluateAll(els => els.map(e => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width }; }));
  assert.ok(boxes[0].x < boxes[1].x && boxes[1].x < boxes[2].x && Math.abs(boxes[0].y - boxes[1].y) < 2 && Math.abs(boxes[0].y - boxes[2].y) < 2 && boxes.every(b => b.w > 100));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scrolling");
  assert.deepEqual(page.errors, []);
});
