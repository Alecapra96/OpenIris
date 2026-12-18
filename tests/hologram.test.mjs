// examples/hologram: the four views are placed and turned for a mirror pyramid, the 360 model shows four different
// angles, a front avatar shows the same view four times, and a recorded line moves the mouth.
// Run: node --test tests/hologram.test.mjs   (software GL, tiny models; takes a minute or two)
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { start, openPage } from "./helpers.mjs";

const PHONE = { width: 390, height: 844 }, DESKTOP = { width: 1280, height: 800 };
const N = 64;                                                     // side of the small grey copies the checks work on
let ctx;
// a fake microphone (Chromium's test tone) and no permission prompt, for the microphone test
before(async () => { ctx = await start(["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"]); });
after(async () => { await ctx.close(); });

// ---- helpers that run in the page (passed as source text) ---------------------------------------------------
// Square k of the screen canvas, turned back upright (or by `roll` instead of the page's own figure), as N x N grey values (0..255).
const GRAB = `(k, n, roll) => { const sq = __hologram.squares()[k], c = document.createElement("canvas"); c.width = c.height = n; const x = c.getContext("2d");
  x.translate(n / 2, n / 2); x.rotate(-(roll ?? sq.roll)); x.drawImage(document.getElementById("screen"), sq.cx - sq.s / 2, sq.cy - sq.s / 2, sq.s, sq.s, -n / 2, -n / 2, n, n);
  const d = x.getImageData(0, 0, n, n).data, g = []; for (let i = 0; i < d.length; i += 4) g.push(Math.round(0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2])); return g; }`;
// The whole screen canvas, read without help from the page's own layout: how many bright pixels lie in the wedge
// above, right of, below and left of the centre, where their middle is, and the brightest pixel near the centre.
const SURVEY = `() => { const c = document.getElementById("screen"), w = c.width, h = c.height, d = c.getContext("2d").getImageData(0, 0, w, h).data;
  const cx = w / 2, cy = h / 2, r0 = Math.min(w, h) * 0.08, wedge = [0, 1, 2, 3].map(() => ({ n: 0, x: 0, y: 0 })); let centreMax = 0, edgeMax = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4, l = 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2], dx = x - cx, dy = y - cy;
    if (dx * dx + dy * dy < r0 * r0) { if (l > centreMax) centreMax = l; continue; }
    if (x < 2 || y < 2 || x >= w - 2 || y >= h - 2) { if (l > edgeMax) edgeMax = l; }
    if (l < 40) continue;
    const k = Math.abs(dy) >= Math.abs(dx) ? (dy < 0 ? 0 : 2) : (dx > 0 ? 1 : 3), q = wedge[k]; q.n++; q.x += dx; q.y += dy; }
  return { w, h, centreMax, edgeMax, wedge: wedge.map(q => ({ n: q.n, x: q.n ? q.x / q.n : 0, y: q.n ? q.y / q.n : 0 })) }; }`;

const mean = a => a.reduce((s, v) => s + v, 0) / a.length;
const diff = (a, b) => mean(a.map((v, i) => Math.abs(v - b[i])));
const rows = (g, y0, y1) => g.slice(Math.round(y0 * N) * N, Math.round(y1 * N) * N);
const grab = (page, k) => page.evaluate(`(${GRAB})(${k}, ${N})`);

async function open(query, viewport) {
  const page = await openPage(ctx.browser, ctx.url + "examples/hologram/" + query, viewport);
  await page.waitForFunction(() => globalThis.__hologram && globalThis.__hologram.ready, null, { timeout: 120_000 });
  return page;
}
async function tapStart(page) {
  await page.click("#helpOpen");
  await page.click("#helpClose");
  assert.ok(!(await page.isVisible("#help")), "the help card can be dismissed");
  await page.click("#startBtn");                                  // the tap: full screen, wake lock, audio
  assert.ok(await page.isVisible("#panel"), "the controls show after the tap");
  // every side has been drawn at least once
  await page.waitForFunction(`[0, 1, 2, 3].every(k => (${GRAB})(k, 16).some(v => v > 40))`, null, { timeout: 60_000 });
}
async function showPanel(page) { if (!(await page.isVisible("#panel"))) await page.mouse.click(4, 4); await page.waitForSelector("#panel", { state: "visible" }); }

// Four pictures N / E / S / W of the centre, the centre black, nothing touching the screen edge, every top pointing outward.
async function checkLayout(page, viewport) {
  const s = await page.evaluate(`(${SURVEY})()`);
  assert.equal(s.w, viewport.width); assert.equal(s.h, viewport.height);
  assert.ok(s.centreMax < 12, `the centre is black (brightest ${s.centreMax})`);
  assert.ok(s.edgeMax < 12, `nothing reaches the edge of the screen (brightest ${s.edgeMax})`);
  const [n, e, so, w] = s.wedge, far = Math.min(s.w, s.h) * 0.15;
  for (const q of s.wedge) assert.ok(q.n > 300, `each side has a picture (${JSON.stringify(s.wedge.map(v => v.n))})`);
  assert.ok(n.y < -far && Math.abs(n.x) < far / 2, "one picture above the centre");
  assert.ok(e.x > far && Math.abs(e.y) < far / 2, "one to the right");
  assert.ok(so.y > far && Math.abs(so.x) < far / 2, "one below");
  assert.ok(w.x < -far && Math.abs(w.y) < far / 2, "one to the left");
  // Turned back upright, every picture has the head in its upper part and the faded-out bust at the bottom, so on the
  // screen each top points away from the centre (the bottom of a square is its edge nearest the centre unless flipped).
  const sq = await page.evaluate(() => __hologram.squares());
  for (let k = 0; k < 4; k++) {
    const g = await grab(page, k), top = mean(rows(g, 0.1, 0.6)), bottom = mean(rows(g, 0.9, 1));
    assert.ok(top > 15 && bottom < 3, `side ${k}: head in the upper part (${top.toFixed(1)}), black at the bottom (${bottom.toFixed(1)})`);
    assert.ok(sq[k].cx - sq[k].s / 2 >= 0 && sq[k].cx + sq[k].s / 2 <= s.w && sq[k].cy - sq[k].s / 2 >= 0 && sq[k].cy + sq[k].s / 2 <= s.h, `side ${k} lies on the screen`);
  }
  const turns = sq.map(q => Math.round(q.roll / (Math.PI / 2)));
  assert.deepEqual(turns, [0, 1, 2, -1], "top upright, right a quarter clockwise, bottom upside down, left a quarter anticlockwise");
}

// How much the mouth area of the top picture changes over `ms`: the largest change of each pixel against the first sample.
async function mouthChange(page, ms) {
  const first = await grab(page, 0), most = first.map(() => 0), t0 = Date.now();
  while (Date.now() - t0 < ms) { await page.waitForTimeout(120); (await grab(page, 0)).forEach((v, i) => { const d = Math.abs(v - first[i]); if (d > most[i]) most[i] = d; }); }
  const box = []; for (let y = 34; y < 43; y++) for (let x = 24; x < 40; x++) box.push(most[y * N + x]);   // lips and chin of both models at zoom 1
  return mean(box);
}
async function checkClipMovesMouth(page) {
  if (await page.isVisible("#rotateRow")) { await showPanel(page); await page.uncheck("#rotate"); await page.waitForTimeout(1200); }   // hold the bust still, front on top
  const quiet = await mouthChange(page, 2500);
  await showPanel(page); await page.click("#playClip");
  await page.waitForFunction(() => document.getElementById("player").currentTime > 0.3, null, { timeout: 30_000 });
  assert.equal(await page.evaluate(() => __hologram.state.viewer.getPreset().driver.name), "timed", "the recorded line plays with its character timings");
  const talking = await mouthChange(page, 7000);          // most of the line: a slow machine draws few frames a second
  assert.ok(talking > 6 && talking > quiet * 1.8, `the mouth area changes while the line plays (quiet ${quiet.toFixed(1)}, talking ${talking.toFixed(1)})`);
  await showPanel(page); await page.click("#stop");
  assert.ok(await page.evaluate(() => document.getElementById("player").paused), "Stop stops the line");
}

test("phone, 360 model: four sides, four angles, a clip moves the mouth, the microphone attaches", { timeout: 300_000 }, async () => {
  const page = await open("?size=tiny", PHONE);
  await tapStart(page);
  assert.equal(await page.evaluate(() => __hologram.around), true, "the 360 model shows each side its own angle");
  await checkLayout(page, PHONE);
  // One side is drawn per frame, so on a slow machine the four pictures need a while to reach their own angles.
  let g = [], least = 0;
  for (const t0 = Date.now(); Date.now() - t0 < 45_000; await page.waitForTimeout(500)) {
    g = []; for (let k = 0; k < 4; k++) g.push(await grab(page, k));
    least = Infinity; for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) least = Math.min(least, diff(g[i], g[j]));
    if (least > 5) break;
  }
  assert.ok(least > 5, `the four sides show different angles (smallest difference ${least.toFixed(1)})`);
  // the controls fit the phone screen
  const box = await page.locator("#panel").boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= PHONE.width && box.y >= 0 && box.y + box.height <= PHONE.height, "the panel is on the screen");
  for (const id of ["playClip", "stop", "mic", "flip", "full", "reset"]) { const b = await page.locator("#" + id).boundingBox(); assert.ok(b && b.height >= 40, `#${id} is large enough to tap`); }
  assert.equal(await page.locator("#clip option").count(), 5, "five recorded lines");
  await checkClipMovesMouth(page);
  // flip turns every picture half a turn: the black bottom is now the outer edge
  await showPanel(page); await page.click("#flip");
  const flipped = (await page.evaluate(() => __hologram.squares())).map(q => Math.round(q.roll / (Math.PI / 2)));
  assert.deepEqual(flipped, [2, 3, 4, 1]);
  const raw = await page.evaluate(`(${GRAB})(0, ${N}, 0)`);          // the top square as it is on the screen: now upside down
  assert.ok(mean(rows(raw, 0, 0.1)) < 3 && mean(rows(raw, 0.4, 0.9)) > 15, "flipped: the black end of the top picture is at its outer edge");
  await page.click("#flip");
  // microphone (Chromium's fake device): the stream becomes the viewer's sound source, Stop releases it
  await showPanel(page); await page.click("#mic");
  await page.waitForFunction(() => !!__hologram.state.mic, null, { timeout: 15_000 });
  assert.equal(await page.getAttribute("#mic", "aria-pressed"), "true");
  await showPanel(page); await page.click("#stop");
  assert.equal(await page.evaluate(() => !!__hologram.state.mic), false);
  // the panel hides by itself
  await page.waitForSelector("#panel", { state: "hidden", timeout: 15_000 });
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("desktop, 360 model: layout, and the settings are remembered", { timeout: 300_000 }, async () => {
  const page = await open("?size=tiny", DESKTOP);
  await tapStart(page);
  await checkLayout(page, DESKTOP);
  let least = 0;
  for (const t0 = Date.now(); Date.now() - t0 < 45_000; await page.waitForTimeout(500)) {
    const g = []; for (let k = 0; k < 4; k++) g.push(await grab(page, k));
    least = Infinity; for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) least = Math.min(least, diff(g[i], g[j]));
    if (least > 5) break;
  }
  assert.ok(least > 5, `the four sides show different angles (smallest difference ${least.toFixed(1)})`);
  await showPanel(page);
  await page.locator("#size").fill("20");
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("openiris-hologram-v1")));
  assert.equal(stored.size, 20); assert.equal(stored.helpSeen, true);
  await page.reload();
  await page.waitForFunction(() => globalThis.__hologram && globalThis.__hologram.ready, null, { timeout: 120_000 });
  assert.ok(!(await page.isVisible("#help")), "the help card does not come back by itself");
  assert.equal(await page.inputValue("#size"), "20");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("swap and trim default off, and Trim nudges only the left/right (odd) sides, not front/back", { timeout: 300_000 }, async () => {
  const page = await open("?size=tiny", DESKTOP);
  await tapStart(page);
  assert.equal(await page.evaluate(() => __hologram.settings.swap), false, "swap is off by default");
  assert.equal(await page.evaluate(() => __hologram.settings.trim), 0, "trim is 0 by default");
  await showPanel(page);
  await page.uncheck("#rotate");                                  // freezes S.angle at 0: every side's own-angle formula becomes exact, not a moving target
  await page.locator("#trim").fill("15");
  assert.equal(await page.evaluate(() => __hologram.settings.trim), 15);

  // turn() advances S.side, then sets the camera for *that* side; sampling pose.orbit right after is deterministic
  // with rotate off (setPose() applies at once - see openavatar-viewer.js's applyPose()), so no frame wait is needed.
  const angularDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
  const sampleAfter = side => page.evaluate(s => { __hologram.state.side = s; __hologram.turn(); return __hologram.state.viewer.pose.orbit; }, side);
  const EPS = 0.01;
  assert.ok(Math.abs(angularDiff(await sampleAfter(0), Math.PI / 2 + 15 * Math.PI / 180)) < EPS, "side 1 (right): a quarter turn plus the 15° trim");
  assert.ok(Math.abs(angularDiff(await sampleAfter(1), Math.PI)) < EPS, "side 2 (back/bottom): a half turn, trim does not apply to an even side");
  assert.ok(Math.abs(angularDiff(await sampleAfter(2), -Math.PI / 2 + 15 * Math.PI / 180)) < EPS, "side 3 (left): three quarter turns plus the 15° trim");
  assert.ok(Math.abs(angularDiff(await sampleAfter(3), 0)) < EPS, "side 0 (front/top): back to no turn, trim does not apply");
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("phone, front avatar (?avatar=iris): the same view four times, a clip moves the mouth", { timeout: 300_000 }, async () => {
  const page = await open("?size=tiny&avatar=iris", PHONE);
  await tapStart(page);
  assert.equal(await page.evaluate(() => __hologram.around), false);
  assert.ok(!(await page.isVisible("#rotateRow")), "no rotate controls without an orbit");
  await checkLayout(page, PHONE);
  const g = []; for (let k = 0; k < 4; k++) g.push(await grab(page, k));
  for (let k = 1; k < 4; k++) assert.ok(diff(g[0], g[k]) < 2, `side ${k} shows the same picture as side 0 (${diff(g[0], g[k]).toFixed(2)})`);
  await checkClipMovesMouth(page);
  assert.deepEqual(page.errors, []);
  await page.close();
});

test("phone: Alejandro renders four views and responds to recorded speech", { timeout: 180_000 }, async () => {
  const page = await open("?size=tiny", PHONE);
  await page.selectOption("#startAvatar", "micara");
  await page.waitForURL(url => url.searchParams.get("avatar") === "micara");
  await page.waitForFunction(() => globalThis.__hologram?.ready, null, { timeout: 120_000 });
  await page.click("#startBtn");
  await page.waitForFunction(`[0, 1, 2, 3].every(k => (${GRAB})(k, 16).some(v => v > 40))`, null, { timeout: 60_000 });
  assert.equal(await page.inputValue("#avatar"), "micara");
  assert.equal(await page.evaluate(() => __hologram.around), true);
  assert.ok(await page.evaluate(() => __hologram.state.viewer.info.n >= 60000));
  await showPanel(page);
  await page.uncheck("#rotate");
  await page.uncheck("#around");
  await page.selectOption("#clip", { label: "Alejandro · Bienvenida" });
  await page.click("#playClip");
  await page.waitForFunction(() => __hologram.state.viewer.controls.some(c => c.value > 0.1));
  assert.match(await page.evaluate(() => document.querySelector("#player").currentSrc), /micara\/Bienvenida\.wav$/);
  assert.equal(await page.evaluate(() => __hologram.state.viewer.getPreset().driver.name), "loudness");
  assert.deepEqual(page.errors, []);
  await page.close();
});
