// examples/basic in headless Chromium (software GL) with the tiny models: the pages load, the avatar speaks (the mouth controls
// move and word events arrive), captions advance, the tour fires its moves, the grid's five faces all speak, and no page logs an error.
// Not covered: how it sounds, lip-sync accuracy, real phones, the small and full models.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { start, openPage } from "./helpers.mjs";

const LOAD = 120_000;                       // a model load under software GL
const VIEW = { width: 520, height: 560 };   // small canvases: software GL is slow
let ctx, base;
before(async () => { ctx = await start(); base = ctx.url + "examples/basic/"; });
after(async () => { await ctx.close(); });

// Watch viewers' mouths for `ms`: for each one, the lowest and highest "openness" (the sum of the viewer's mouth-shape controls) seen.
// `pick` runs in the page and returns the viewers.
const watchMouths = (page, pick, ms) => page.evaluate(async ({ pick, ms }) => {
  const viewers = new Function("return (" + pick + ")()")();
  const SHAPES = ["ah", "wide", "oo", "ee", "mid"];
  const open = v => v.controls.filter(c => SHAPES.includes(c.name)).reduce((s, c) => s + c.value, 0);
  const seen = viewers.map(() => ({ min: Infinity, max: -Infinity }));
  const until = performance.now() + ms;
  while (performance.now() < until) {
    viewers.forEach((v, i) => { const o = open(v); seen[i].min = Math.min(seen[i].min, o); seen[i].max = Math.max(seen[i].max, o); });
    await new Promise(r => setTimeout(r, 30));
  }
  return seen;
}, { pick: String(pick), ms });

const assertMoved = (m, who) => assert.ok(m.max - m.min > 0.2, `${who}: the mouth should open and close while speaking (openness ${m.min.toFixed(2)}..${m.max.toFixed(2)})`);

test("minimal.html: loads, Play moves the mouth and the caption advances", { timeout: 240_000 }, async () => {
  const page = await openPage(ctx.browser, base + "minimal.html?quality=tiny", VIEW);
  try {
    await page.waitForFunction(() => window.__demo && !document.getElementById("play").disabled, null, { timeout: LOAD });
    assert.equal(await page.evaluate(() => window.__demo.viewer.info.n > 1000), true, "a model is loaded");
    const rest = (await watchMouths(page, () => [window.__demo.viewer], 600))[0];
    assert.ok(rest.max < 0.2, `the mouth is closed before Play (openness up to ${rest.max.toFixed(2)})`);

    await page.click("#play");
    await page.waitForFunction(() => window.__demo.words >= 2, null, { timeout: 30_000 });
    const words1 = await page.evaluate(() => window.__demo.words), cap1 = await page.textContent("#caption");
    assertMoved((await watchMouths(page, () => [window.__demo.viewer], 3000))[0], "minimal");
    const words2 = await page.evaluate(() => window.__demo.words), cap2 = await page.textContent("#caption");
    assert.ok(words2 > words1, `more words were spoken (${words1} -> ${words2})`);
    assert.ok(cap2.length > cap1.length && cap2.startsWith("Hello"), `the caption grew: "${cap1}" -> "${cap2}"`);
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); }
});

// index.html with one avatar: press "Hear ... speak", check speech and captions, press it again to stop.
async function speakOn(page, who) {
  await page.waitForFunction(() => window.__demo && window.__demo.ready, null, { timeout: LOAD });
  const d = await page.evaluate(() => ({ shown: window.__demo.shown, quality: window.__demo.quality, name: document.getElementById("name").textContent }));
  assert.equal(d.shown, who); assert.equal(d.quality, "tiny");

  await page.click("#play");
  await page.waitForFunction(() => window.__demo.words >= 2, null, { timeout: 30_000 });
  assert.equal(await page.evaluate(() => window.__demo.playing), "hello");
  assert.equal(await page.textContent("#play"), "Stop");
  const at1 = await page.evaluate(() => window.__demo.wordIndex);
  assertMoved((await watchMouths(page, () => [window.__demo.v], 3000))[0], who);
  const cap = await page.evaluate(() => ({ at: window.__demo.wordIndex, state: window.__demo.state, hidden: document.getElementById("cap").hidden,
    now: document.querySelectorAll("#cap span.now").length, said: document.querySelectorAll("#cap span.said").length, text: document.getElementById("cap").textContent }));
  assert.ok(cap.at > at1, `the caption moved on (word ${at1} -> ${cap.at})`);
  assert.equal(cap.hidden, false); assert.equal(cap.now, 1, "one word is highlighted"); assert.ok(cap.said >= 2, "earlier words are marked as said");
  assert.equal(cap.state, "speaking");
  assert.match(cap.text, new RegExp(d.name), "the greeting names the avatar");

  await page.click("#play");                                              // Stop
  await page.waitForFunction(() => window.__demo.audio.paused && window.__demo.playing === null, null, { timeout: 10_000 });
  assert.match(await page.textContent("#play"), /^Hear (her|him|it) speak$/);
}

test("index.html: Iris loads, speaks her recorded line with captions, and the tour fires its moves", { timeout: 300_000 }, async () => {
  const page = await openPage(ctx.browser, base + "index.html?quality=tiny", VIEW);
  try {
    await speakOn(page, "iris");
    // the guided tour: its first move (the head turn at 3.45 s) and the caption running
    await page.click("#play2");
    await page.waitForFunction(() => window.__demo.playing === "story" && window.__demo.tourMoves >= 1 && window.__demo.words >= 8, null, { timeout: 40_000 });
    assert.equal(await page.textContent("#play2"), "Stop");
    await page.click("#play2");
    // Reset view eases the camera home
    await page.evaluate(() => window.__demo.v.setPose({ yaw: 0.3 }));
    await page.click("#reset");
    await page.waitForFunction(() => Math.abs(window.__demo.v.basePose.yaw) < 0.01, null, { timeout: 10_000 });
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); }
});

test("index.html: ?avatar= and the dropdown select avatars, each greets with its own line", { timeout: 400_000 }, async () => {
  const page = await openPage(ctx.browser, base + "index.html?quality=tiny&avatar=sofia", VIEW);
  try {
    await speakOn(page, "sofia");                                           // her own sample line from media/samples/
    await page.selectOption("#who", "marcus");                              // a model swap on the same page
    await page.waitForFunction(() => window.__demo.ready && window.__demo.shown === "marcus", null, { timeout: LOAD });
    assert.equal(new URL(page.url()).hash, "#marcus");
    await speakOn(page, "marcus");                                          // his recorded line from clips/
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); }
});

test("index.html#nami: the hash selects the avatar", { timeout: 240_000 }, async () => {
  const page = await openPage(ctx.browser, base + "index.html?quality=tiny#nami", VIEW);
  try {
    await page.waitForFunction(() => window.__demo && window.__demo.ready, null, { timeout: LOAD });
    assert.equal(await page.evaluate(() => window.__demo.shown), "nami");
    assert.equal(await page.textContent("#name"), "Nami");
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); }
});

test("grid.html: all five faces load and speak the shared line", { timeout: 600_000 }, async () => {
  // wide enough for one row of five: the page stops drawing cards that are scrolled off screen, and those would not speak
  const page = await openPage(ctx.browser, base + "grid.html?quality=tiny", { width: 1200, height: 600 });
  try {
    await page.waitForFunction(() => window.__demo && window.__demo.loaded, null, { timeout: 5 * LOAD });
    const cards = await page.evaluate(() => window.__demo.cards.map(c => ({ id: c.p.id, ok: !!(c.v && c.b), n: c.v ? c.v.info.n : 0, msg: c.msg.textContent })));
    assert.deepEqual(cards.map(c => c.id), ["iris", "sofia", "marcus", "nova", "nami"]);
    for (const c of cards) assert.ok(c.ok && c.n > 1000, `${c.id} loaded (${c.msg})`);

    await page.click("#play");
    await page.waitForFunction(() => window.__demo.cards.every(c => c.words >= 2), null, { timeout: 60_000 });
    const mouths = await watchMouths(page, () => window.__demo.cards.map(c => c.v), 3500);
    mouths.forEach((m, i) => assertMoved(m, cards[i].id));
    const words = await page.evaluate(() => window.__demo.cards.map(c => c.words));
    assert.ok(words.every(w => w >= 4), `every face got the words: ${words}`);
    assert.equal(await page.evaluate(() => window.__demo.audio.paused), false, "the one shared clip is playing");
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); }
});

// Each avatar's model has its own baked-in default camera distance (Marcus's noticeably closer than the others), so the
// shared "home" zoom alone crops him tighter; avatars.js's homeZoomFor() corrects for that per avatar. Checked relative
// to Iris (whose correction is 1, i.e. none) rather than against a hard-coded zoom, so the page's own HOME_ZOOM can change.
// Each avatar's own correction (avatars.js's homeZoom field, 1 if absent) is read straight from the source, not duplicated here.
async function homeZoomOf(id) {
  const src = await (await fetch(ctx.url + "examples/basic/avatars.js")).text();
  const entry = src.match(new RegExp(`id:\\s*"${id}"[^}]*`));
  const m = entry && entry[0].match(/homeZoom:\s*([\d.]+)/);
  return m ? +m[1] : 1;
}

test("grid.html: every avatar's card is zoomed by its own homeZoom correction, so Marcus frames like the others", { timeout: 600_000 }, async () => {
  const page = await openPage(ctx.browser, base + "grid.html?quality=tiny", { width: 1200, height: 600 });
  try {
    await page.waitForFunction(() => window.__demo && window.__demo.loaded, null, { timeout: 5 * LOAD });
    const zooms = await page.evaluate(() => window.__demo.cards.map(c => ({ id: c.p.id, zoom: c.v.basePose.zoom })));
    const iris = zooms.find(z => z.id === "iris").zoom;
    for (const z of zooms) {
      const want = await homeZoomOf(z.id);
      assert.ok(Math.abs(z.zoom / iris - want) < 0.01, `${z.id}: zoom ${z.zoom} should be ${want}x Iris's ${iris}`);
    }
    assert.deepEqual(page.errors, []);
  } finally { await page.close(); }
});

// index.html: the single-avatar page has its own, separate HOME_ZOOM and must apply the same per-avatar correction, both
// on first load and after switching avatars (where the zoom carries over, rescaled, rather than snapping back to "home").
test("index.html: Marcus is framed the same as Iris, on first load and after switching from Iris", { timeout: 400_000 }, async () => {
  const want = await homeZoomOf("marcus");
  const direct = await openPage(ctx.browser, base + "index.html?quality=tiny#marcus", VIEW);
  try {
    await direct.waitForFunction(() => window.__demo && window.__demo.ready, null, { timeout: LOAD });
    const z = await direct.evaluate(() => window.__demo.v.basePose.zoom);
    const page = await openPage(ctx.browser, base + "index.html?quality=tiny", VIEW);
    try {
      await page.waitForFunction(() => window.__demo && window.__demo.ready, null, { timeout: LOAD });
      const irisZoom = await page.evaluate(() => window.__demo.v.basePose.zoom);
      assert.ok(Math.abs(z / irisZoom - want) < 0.01, `marcus's first-load zoom ${z} should be ${want}x Iris's ${irisZoom}`);

      await page.selectOption("#who", "marcus");
      await page.waitForFunction(() => window.__demo.ready && window.__demo.shown === "marcus", null, { timeout: LOAD });
      const z2 = await page.evaluate(() => window.__demo.v.basePose.zoom);
      assert.ok(Math.abs(z2 / irisZoom - want) < 0.01, `marcus's zoom after switching from Iris, ${z2}, should also be ${want}x Iris's ${irisZoom}`);
      assert.deepEqual(page.errors, []);
    } finally { await page.close(); }
  } finally { await direct.close(); }
});
