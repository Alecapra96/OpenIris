// Hologram page: one avatar, four times, for a phone lying flat under a four-sided mirror pyramid (Pepper's ghost).
// Plain ES module, no framework, no build step, no server calls: only static files from this repository.
//
// One viewer renders into one hidden square canvas. That picture is copied into four squares on a full-screen 2D
// canvas, N / E / S / W of the screen centre, each turned so its top points away from the centre (the usual
// phone-pyramid layout). The picture is never mirrored. "Flip 180°" turns all four the other way.
//
// The viewer renders ONE view per frame. A front-facing avatar has no sides, so all four squares show that one view.
// The 360 avatar (the default) is shown as a solid object instead: the four squares show it from four directions a
// quarter turn apart, rendered in turn, one side per frame and cached, so each side updates at a quarter of the
// frame rate.
//
// URL options: ?size=tiny|small|full (default small), ?avatar=<id> (a folder under avatars/, default iris-360).
import { OpenAvatarViewer } from "../../viewer/openavatar-viewer.js";
import { AWAKE_SOURCES } from "./awake-video.js";
import { readScan } from "./scan.js";
import { setupVoice } from "./voice.js";

const $ = id => document.getElementById(id);
const q = new URLSearchParams(location.search);
const SIZES = ["tiny", "small", "full"], DEFAULT_AVATAR = "iris-360";
const CLIPS = [["iris", "Iris"], ["sofia", "Sofia"], ["marcus", "Marcus"], ["nova", "Nova"], ["nami", "Nami"]];   // media/samples/<id>.wav + <id>.json
const avatarId = q.get("avatar") || DEFAULT_AVATAR;

const STORE_KEY = "openiris-hologram-v1", HIDE_MS = 6000, LOOP_GAP_MS = 1500, MAX_RENDER = 512;
const TURN_RAD_PER_S = 0.3;                                       // a lap in about 21 s: a slow turn, not a spin

// Where each view sits and how far it is turned. dx, dy are unit steps from the centre; roll is the clockwise turn
// of the picture in radians (0 = upright). Top view upright, right view a quarter turn clockwise, bottom upside down,
// left a quarter turn anticlockwise: every picture's top points outward.
const VIEWS = [
  { dx: 0, dy: -1, roll: 0 },                // top (N)
  { dx: 1, dy: 0, roll: Math.PI / 2 },       // right (E)
  { dx: 0, dy: 1, roll: Math.PI },           // bottom (S)
  { dx: -1, dy: 0, roll: -Math.PI / 2 },     // left (W)
];
const DEFAULTS = { size: 30, gap: 10, bright: 100, zoom: 100, flip: false, loop: false, rotate: true, around: true, swap: false, trim: 0, helpSeen: false };
const settings = { ...DEFAULTS };
try { Object.assign(settings, JSON.parse(localStorage.getItem(STORE_KEY) || "{}")); } catch (e) { /* storage blocked or corrupt: use the defaults */ }
function save() { try { localStorage.setItem(STORE_KEY, JSON.stringify(settings)); } catch (e) { /* not remembered */ } }
let localScan = false;

const S = { viewer: null, ready: false, started: false, src: null, loopTimer: 0, wake: null, awake: "", blits: 0, orbit: false, full: false, lastTurn: 0, angle: 0, sweep: 0, side: 0, audioAttached: false, mic: null };

function say(text, isErr) { const s = $("status"); s.textContent = text || ""; s.classList.toggle("err", !!isErr); }
function startMsg(t) { $("startMsg").textContent = t; }

// ------------------------------------------------------------------ drawing: one picture, four places
const disp = $("screen"), sctx = disp.getContext("2d", { alpha: false });
let renderCanvas = null, sw = 1, sh = 1, sdpr = 1;
// "Each side shows its own angle": the last picture rendered for each of the four sides (null until its first frame)
const sideCache = [null, null, null, null];
const aroundOn = () => S.orbit && S.full && !!settings.around;
function keepSide(k) {                                           // copy the frame just rendered into side k's cache
  if (!renderCanvas || !renderCanvas.width) return;
  let c = sideCache[k]; if (!c) c = sideCache[k] = document.createElement("canvas");
  if (c.width !== renderCanvas.width || c.height !== renderCanvas.height) { c.width = renderCanvas.width; c.height = renderCanvas.height; }
  c.getContext("2d", { alpha: false }).drawImage(renderCanvas, 0, 0);
}

function syncScreen() {                                          // size the drawing buffer to the visible size
  const dpr = Math.min(globalThis.devicePixelRatio || 1, 2), w = disp.clientWidth, h = disp.clientHeight;
  if (!w || !h) return false;
  const bw = Math.round(w * dpr), bh = Math.round(h * dpr);
  if (disp.width !== bw || disp.height !== bh) { disp.width = bw; disp.height = bh; }
  sw = w; sh = h; sdpr = dpr; return true;
}
// Grow each view toward the centre once its outer edge reaches the screen.
function squareSize() {
  return Math.floor(Math.min(sw, sh) * settings.size / 100);
}
function layout() {
  const s = squareSize();
  const mid = Math.min(Math.ceil(s / 2) + settings.gap + s / 2, (Math.min(sw, sh) - s) / 2);
  return VIEWS.map(v => ({ cx: sw / 2 + v.dx * mid, cy: sh / 2 + v.dy * mid, s, roll: v.roll + (settings.flip ? Math.PI : 0) }));
}
// Bottom fade. The models' busts end abruptly near the bottom of the picture, which shows as a hard cut in a small
// square. Each picture therefore fades to black towards its bottom edge. bottomFade(zoom) = [row where the fade
// starts, row where it is black] as fractions of the picture height: [0.66, 0.875] at zoom 1. The zoom scales the
// picture about its centre row, so both rows move with it, and the black row never lies below the square.
function bottomFade(zoom, rows = [0.66, 0.875]) {
  const z = zoom > 0 ? zoom : 1, at = f => 0.5 + (f - 0.5) / z, end = Math.min(1, at(rows[1]));
  return [Math.min(at(rows[0]), end - 0.12), end];
}
const FADE_STOPS = [0, 0.156, 0.5, 0.844, 1];                     // a smooth step: no visible start or end of the fade
const fadeCanvases = new WeakMap();
function fadedCopy(src, rows) {                                  // src with its bottom faded to black
  let c = fadeCanvases.get(src); if (!c) { c = document.createElement("canvas"); fadeCanvases.set(src, c); }
  if (c.width !== src.width || c.height !== src.height) { c.width = src.width; c.height = src.height; }
  const x = c.getContext("2d", { alpha: false }), h = src.height, y0 = rows[0] * h, y1 = rows[1] * h;
  x.globalCompositeOperation = "source-over"; x.drawImage(src, 0, 0);
  const g = x.createLinearGradient(0, y0, 0, y1); FADE_STOPS.forEach((a, i) => g.addColorStop(i / (FADE_STOPS.length - 1), `rgba(0,0,0,${a})`));
  x.fillStyle = g; x.fillRect(0, y0, src.width, h - y0);
  return c;
}
function blit() {
  if (!renderCanvas || !syncScreen()) return;
  const c = sctx; c.setTransform(sdpr, 0, 0, sdpr, 0, 0); c.fillStyle = "#000"; c.fillRect(0, 0, sw, sh); c.imageSmoothingQuality = "medium";
  // a negative gap makes the squares overlap: add them, so one picture's black background does not cover its neighbour
  c.globalCompositeOperation = settings.gap < 0 ? "lighter" : "source-over";
  const around = aroundOn(), rows = bottomFade(settings.zoom / 100), faded = new Map(), boxes = layout();
  for (let k = 0; k < VIEWS.length; k++) {
    const raw = around ? sideCache[k] : renderCanvas, b = boxes[k], half = b.s / 2;
    if (!raw || !raw.width) continue;                            // this side has not been rendered yet: black for a frame or two
    let src = faded.get(raw);
    if (!src) { src = localScan ? raw : fadedCopy(raw, rows); faded.set(raw, src); }
    c.save(); c.translate(b.cx, b.cy); c.rotate(b.roll);
    // Keep enlarged views on their own side of the pyramid diagonals.
    if (settings.gap >= 0) {
      const mid = Math.hypot(b.cx - sw / 2, b.cy - sh / 2);
      const inner = Math.min(half, mid - half);
      const top = settings.flip ? half : -half;
      const corner = settings.flip ? -inner : inner;
      c.beginPath();
      c.moveTo(-half, top);
      c.lineTo(half, top);
      c.lineTo(half, corner);
      c.lineTo(inner, -top);
      c.lineTo(-inner, -top);
      c.lineTo(-half, corner);
      c.closePath();
      c.clip();
    }
    c.drawImage(src, -half, -half, b.s, b.s);
    c.restore();
  }
  c.globalCompositeOperation = "source-over";
  S.blits++;
}
function applyLook() {
  disp.style.filter = settings.bright > 100 ? `brightness(${settings.bright / 100})` : "";
  if (S.viewer) S.viewer.setPose({ zoom: settings.zoom / 100 });
  sizeRender(); blit();
}
// The hidden render canvas is square and as large as one view needs on this screen, in steps of 32 px, at most MAX_RENDER.
function sizeRender() {
  if (!renderCanvas || !syncScreen()) return;
  const want = Math.min(MAX_RENDER, Math.max(128, Math.ceil(squareSize() * sdpr / 32) * 32));
  if (renderCanvas.clientHeight !== want) { renderCanvas.style.width = renderCanvas.style.height = want + "px"; }
}
const relayout = () => { sizeRender(); blit(); };
new ResizeObserver(relayout).observe(disp);
addEventListener("resize", relayout);
addEventListener("orientationchange", () => setTimeout(relayout, 200));   // some phones report the new size late
document.addEventListener("fullscreenchange", relayout);

// An avatar whose rig has a full-circle orbit can be seen from all sides. With "Each side shows its own angle" the
// frame just drawn belongs to side S.side; it is kept, and the camera is then moved a quarter turn on for the next
// side. Square k (top, right, bottom, left) sees the bust from S.angle + k * 90 degrees ("Swap left and right"
// reverses the order, for pyramids that show the sides the other way round). Called after every rendered frame.
//
// "Left/right trim": the quarter turns were worked out on paper (see the README), and a real pyramid's four faces
// need not be exactly 90 degrees apart in practice - a small, consistent error there would show up as the left and
// right faces (odd S.side) sitting a little short of, or past, where the front and back faces (even S.side) say
// they should be, the two pairs needing to visibly "catch up" with each other. Trim nudges only the odd sides by a
// few degrees either way to close that gap; it is a hand calibration against one real pyramid, not a derived value.
function turn() {
  const v = S.viewer, now = performance.now(), dt = Math.min(0.2, (now - S.lastTurn) / 1000); S.lastTurn = now;
  if (!S.started) {
    const preview = $("preview");
    preview.getContext("2d").drawImage(renderCanvas, 0, 0, preview.width, preview.height);
    return;
  }
  if (!v || !S.orbit) return;
  const ol = v.orbitLimits;
  if (aroundOn()) {
    keepSide(S.side);
    if (settings.rotate) S.angle += dt * TURN_RAD_PER_S; else S.angle = 0;
    S.side = (S.side + 1) % 4;
    const trim = S.side % 2 ? (settings.trim || 0) * Math.PI / 180 : 0;
    v.setPose({ orbit: S.angle + (settings.swap ? -1 : 1) * S.side * Math.PI / 2 + trim });
    return;
  }
  if (!settings.rotate) return;
  if (ol && ol.full) { S.angle += dt * TURN_RAD_PER_S; v.setPose({ orbit: S.angle }); }
  else if (ol) { S.sweep += dt * TURN_RAD_PER_S; v.setPose({ orbit: (ol.min + ol.max) / 2 + (ol.max - ol.min) / 2 * Math.sin(S.sweep) }); }   // a part circle: sweep to and fro
}
function syncRotate() {
  $("rotateRow").hidden = !S.orbit; $("rotate").checked = !!settings.rotate;
  $("aroundLbl").hidden = $("swapLbl").hidden = $("trimRow").hidden = !(S.orbit && S.full);
  $("around").checked = !!settings.around; $("swap").checked = !!settings.swap; $("swap").disabled = !settings.around;
  $("trim").value = settings.trim || 0; $("trimO").textContent = (settings.trim || 0) + "°"; $("trim").disabled = !settings.around;
}
function resetSides() { sideCache.fill(null); S.side = 0; if (S.viewer && S.orbit) S.viewer.setPose({ orbit: S.angle }); }

// ------------------------------------------------------------------ model
function modelUrl() {
  const id = avatarId, size = SIZES.includes(q.get("size")) ? q.get("size") : "small";
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) return null;             // a folder name under avatars/, nothing else
  return `../../avatars/${id}/${size}.bin`;
}
for (const select of [$("startAvatar"), $("avatar")]) {
  for (const [id, name] of [[DEFAULT_AVATAR, "Iris 360°"], ["micara", "Alejandro"], ...CLIPS]) select.add(new Option(name, id));
  if (!Array.from(select.options).some(option => option.value === avatarId)) select.add(new Option(avatarId, avatarId));
  select.value = avatarId;
  select.onchange = () => {
    const next = new URL(location.href);
    next.searchParams.set("avatar", select.value);
    location.href = next.href;
  };
}
for (const [button, direction] of [["previous", -1], ["next", 1]]) {
  $(button).onclick = () => {
    const select = $("startAvatar");
    const count = select.options.length - Number(localScan);
    select.selectedIndex = (select.selectedIndex + direction + count) % count;
    select.onchange();
  };
}
$("openScan").onclick = () => $("scanFile").click();
$("scanFile").onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  event.target.value = "";
  $("openScan").disabled = $("startBtn").disabled = true;
  try {
    const model = await readScan(file, f => startMsg("Leyendo " + Math.round(f * 100) + "%"));
    S.ready = false;
    S.viewer?.destroy();
    S.viewer = null;
    sideCache.fill(null);
    localScan = true;
    $("audioControls").hidden = true;
    for (const select of [$("startAvatar"), $("avatar")]) {
      select.querySelector('option[value="local"]')?.remove();
      select.add(new Option(file.name, "local"));
      select.value = "local";
    }
    S.ready = await loadModel(null, model);
    if (S.ready) startMsg("");
  } catch (error) {
    startMsg(error.message);
  } finally {
    $("openScan").disabled = false;
    $("startBtn").disabled = !S.ready;
  }
};
async function loadModel(url, model) {
  startMsg("Cargando avatar…");
  let v = null, err = null;
  for (let attempt = 0; attempt < 3 && !v; attempt++) {          // a WebGL context can be lost while a file loads (busy GPU, phone memory): start again with a fresh canvas
    if (renderCanvas) renderCanvas.remove();
    renderCanvas = document.createElement("canvas"); renderCanvas.id = "renderHost"; renderCanvas.setAttribute("aria-hidden", "true");
    document.body.append(renderCanvas); syncScreen(); sizeRender();
    try {
      v = await OpenAvatarViewer.create(renderCanvas, {
        modelUrl: url, model, pixelRatio: 1, background: "#000000",
        // Keep close-ups beyond 2x clear of the renderer's near plane.
        tele: localScan || avatarId === "micara" ? 3 : undefined,
        on: { progress: f => startMsg("Cargando " + Math.round(f * 100) + "%"), frame: () => { turn(); blit(); } }
      });
    } catch (e) { err = e; if (e.code === "version" || e.code === "format" || e.code === "http") break; await new Promise(r => setTimeout(r, 400)); }
  }
  if (!v) { startMsg("Error al cargar el avatar. " + ((err && err.message) || "Recargá la página para recuperar la conexión con la GPU.")); return false; }
  S.viewer = v; S.orbit = !!v.orbitLimits; S.full = !!(v.orbitLimits && v.orbitLimits.full); S.sweep = 0; S.angle = 0; resetSides(); syncRotate();
  if (S.orbit) v.setAutoOrbit(true, true);                       // this page only ever turns the bust by itself: one rigid body, no head-follow
  if (S.orbit && !settings.rotate) v.setPose({ orbit: 0 });
  try { const p = v.getPreset(); p.idle.enabled = true; p.idle.gaze.enabled = true; p.idle.sway.enabled = true; p.idle.blink.enabled = true; v.setPreset(p); } catch (e) { /* idle motion is optional */ }
  applyLook();
  return true;
}

// ------------------------------------------------------------------ audio: the recorded lines, or the microphone
// Timings are fetched when the page loads, so that the tap plays at once (phones allow sound only in the tap itself).
const clipTimings = new Map();
async function fetchTimings(id) {
  try { const r = await fetch(`../../media/samples/${id}.json`); if (!r.ok) return null; const j = await r.json(); return Array.isArray(j.timings) ? j.timings : null; } catch (e) { return null; }
}
async function fillClips() {
  const sel = $("clip"), own = q.get("avatar");
  if (own === "micara") {
    const response = await fetch("../../avatars/micara/clips.json", { cache: "no-cache" }).catch(() => null);
    const clips = response?.ok ? await response.json().catch(() => []) : [];
    for (const [index, file] of clips.entries()) {
      const option = new Option("Alejandro · " + file.replace(/\.[^.]+$/, "").replaceAll("_", " "), "alejandro-" + index);
      option.dataset.recording = "../../avatars/micara/" + encodeURIComponent(file);
      sel.add(option);
    }
    if (clips.length) return;
  }
  for (const [id, name] of CLIPS) { sel.add(new Option("Voz de " + name, id)); clipTimings.set(id, fetchTimings(id).then(t => { clipTimings.set(id, t); return t; })); }
  if (CLIPS.some(c => c[0] === own)) sel.value = own;            // a front avatar starts on its own line
}
const player = $("player");
// One <audio> element for every clip: an element can be wired into Web Audio only once, and it must happen in a tap.
function attachAudio() {
  if (localScan || !S.viewer || S.audioAttached) return;
  try { S.viewer.attachAudio(player, { driver: "loudness" }); S.audioAttached = true; } catch (e) { say("Audio inaccesible. " + e.message, true); }
}
function playClip(id, timings, label, url) {
  clearTimeout(S.loopTimer); micOff(); attachAudio();
  const v = S.viewer, timed = timings && timings.length ? timings : null;
  try {
    // with character timings the lips close for p/b/m and round for oo; without, the mouth follows loudness
    if (v && S.audioAttached) { if (timed) { v.setDriver("timed", { timings: timed }); v.setTrack({ timings: timed }); } else v.setDriver("loudness"); }
  } catch (e) { say(e.message, true); }
  S.src = { id };
  player.src = url || `../../media/samples/${id}.wav`;
  player.play().then(() => say(label)).catch(e => say("El navegador bloqueó el audio (" + e.message + "). Tocá Escuchar otra vez.", true));
}
player.addEventListener("ended", () => {
  if (!settings.loop || !S.src) return;
  clearTimeout(S.loopTimer);
  S.loopTimer = setTimeout(() => { if (settings.loop && S.src) { player.currentTime = 0; player.play().catch(() => {}); } }, LOOP_GAP_MS);   // a pause between repeats
});
function stopAudio() { clearTimeout(S.loopTimer); S.src = null; player.pause(); try { player.currentTime = 0; } catch (e) { /* no media yet */ } say(""); }

// Microphone: the stream goes into the viewer's loudness driver only, never to the speakers (no echo). The mouth is
// about 40 ms late, which cannot be avoided with live sound. Browsers offer the microphone only on https or localhost.
const micAvailable = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && (globalThis.AudioContext || globalThis.webkitAudioContext));
let micCtx = null;
async function micOn() {
  if (S.mic || !S.viewer) return;
  stopAudio();
  // made and resumed inside the tap, before the permission prompt: iOS only starts a context from a gesture
  micCtx = micCtx || new (globalThis.AudioContext || globalThis.webkitAudioContext)(); micCtx.resume().catch(() => {});
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
  catch (e) { say("Micrófono inaccesible. " + e.message, true); return; }
  const node = micCtx.createMediaStreamSource(stream);
  try { S.viewer.attachAudio(node, { driver: "loudness", lookahead: 0 }); }
  catch (e) { stream.getTracks().forEach(t => t.stop()); say("Error de micrófono. " + e.message, true); return; }
  S.mic = { stream, node }; S.audioAttached = false;             // the player is no longer the viewer's source
  $("mic").setAttribute("aria-pressed", "true"); $("mic").textContent = "Apagar micrófono"; say("Hablá para mover los labios.");
}
function micOff() {
  if (!S.mic) return;
  S.mic.stream.getTracks().forEach(t => t.stop()); try { S.mic.node.disconnect(); } catch (e) { /* already gone */ }
  S.mic = null; if (S.viewer) S.viewer.detachAudio();
  $("mic").setAttribute("aria-pressed", "false"); $("mic").textContent = "Usar micrófono"; say("");
}

// ------------------------------------------------------------------ start: full screen, wake lock, audio
// Keeping the screen on. First choice is the Screen Wake Lock API, but browsers only offer it on https or localhost,
// and a phone often reaches this page on a plain http:// LAN address. Fallback: a small silent video that loops for
// as long as the page is open (see awake-video.js). It lies under the drawing canvas and fills the screen, because
// some browsers only count a video that is large and on screen.
let awakeVideo = null;
function awakeByVideo() {
  if (!awakeVideo) {
    const v = awakeVideo = document.createElement("video");
    v.setAttribute("playsinline", ""); v.setAttribute("webkit-playsinline", ""); v.loop = true; v.muted = false; v.volume = 1; v.disableRemotePlayback = true; v.tabIndex = -1;
    v.setAttribute("aria-hidden", "true"); v.style.cssText = "position:fixed;inset:0;width:100%;height:100%;object-fit:fill;z-index:-1;pointer-events:none;background:#000";
    for (const s of AWAKE_SOURCES) { const e = document.createElement("source"); e.type = s.type; e.src = s.src; v.append(e); }
    v.addEventListener("pause", () => { if (S.started && document.visibilityState === "visible") v.play().catch(() => {}); });   // something paused it (another sound took over): start it again
    document.body.prepend(v);
  }
  return awakeVideo.play().then(() => true).catch(() => false);
}
async function wakeLock() {
  let how = "";
  try {
    if ("wakeLock" in navigator) { S.wake = await navigator.wakeLock.request("screen"); S.wake.addEventListener("release", () => { S.wake = null; }); how = "lock"; }
  } catch (e) { S.wake = null; }                                  // refused (battery saver, not a secure address)
  if (!how && await awakeByVideo()) how = "video";
  S.awake = how;
  $("awake").textContent = how ? "" : "Aumentá el tiempo de bloqueo de la pantalla.";
}
function goFullscreen() { const el = document.documentElement; if (el.requestFullscreen && !document.fullscreenElement) el.requestFullscreen({ navigationUI: "hide" }).catch(() => {}); }
document.addEventListener("visibilitychange", () => { if (S.started && document.visibilityState === "visible" && !S.wake) wakeLock(); });   // a wake lock is dropped when the page is hidden
addEventListener("pointerdown", () => { if (S.started && !S.wake && awakeVideo && awakeVideo.paused) awakeVideo.play().catch(() => {}); }, true);   // a tap may restart a video the browser stopped
$("full").onclick = () => { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); else goFullscreen(); };

$("startBtn").onclick = () => {
  S.started = true; $("start").hidden = true; goFullscreen(); wakeLock(); attachAudio();
  player.muted = false; showPanel(true); setTimeout(() => $("hint").classList.add("gone"), 6000);
  if (q.get("voz") === "grabar" && !localScan) $("myVoice").click();
  setTimeout(relayout, 300);
};

// ------------------------------------------------------------------ help card (shown by itself on the first visit)
function showHelp(on) { $("help").hidden = !on; if (on) $("helpClose").focus(); else if (!settings.helpSeen) { settings.helpSeen = true; save(); } }
$("helpClose").onclick = () => { showHelp(false); if (!S.started && !$("startBtn").disabled) $("startBtn").focus(); };
$("helpOpen").onclick = $("helpBtn").onclick = () => showHelp(true);


// ------------------------------------------------------------------ controls panel
const panel = $("panel"); let hideTimer = 0;
function armHide() { clearTimeout(hideTimer); hideTimer = setTimeout(() => showPanel(false), HIDE_MS); }
function showPanel(on) { panel.hidden = !on; if (on) armHide(); else { clearTimeout(hideTimer); if (document.activeElement && panel.contains(document.activeElement)) document.activeElement.blur(); } }
document.addEventListener("click", e => {                         // a tap anywhere else shows or hides the panel
  if (!S.started || panel.contains(e.target) || e.target.closest("#start, #help, #voiceBox")) return;
  showPanel(panel.hidden);
});
for (const ev of ["pointerdown", "input", "keydown", "change"]) panel.addEventListener(ev, () => armHide());

const SLIDERS = { size: v => v + "%", gap: v => v + " px", bright: v => (v / 100).toFixed(2) + "×", zoom: v => v + "%", startZoom: v => v + "%" };
function syncSliders() {
  for (const [k, fmt] of Object.entries(SLIDERS)) {
    $(k).value = k === "zoom" || k === "startZoom" ? 10000 / settings.zoom : settings[k];
    $(k + "O").textContent = fmt(+$(k).value);
  }
}
for (const [k, fmt] of Object.entries(SLIDERS)) {
  const el = $(k);
  el.addEventListener("input", () => {
    // The renderer's zoom is camera distance. Increasing the slider magnifies.
    if (k === "startZoom" || k === "zoom") settings.zoom = 10000 / +el.value;
    else settings[k] = +el.value;
    syncSliders();
    save();
    applyLook();
  });
}
syncSliders();
// The panel covers some of the pictures on a phone. While a slider is being moved the panel turns see-through, so
// the effect of the slider can be seen under it (and in the pyramid).
let seeTimer = 0;
const seeThrough = hold => { panel.classList.add("adjusting"); clearTimeout(seeTimer); if (!hold) seeTimer = setTimeout(() => panel.classList.remove("adjusting"), 900); };
for (const k of Object.keys(SLIDERS)) {
  if (k === "startZoom") continue;
  $(k).addEventListener("pointerdown", () => seeThrough(true));
  for (const ev of ["input", "pointerup", "pointercancel", "change"]) $(k).addEventListener(ev, () => seeThrough(false));
}
$("loop").checked = !!settings.loop;
function syncFlip() { $("flip").setAttribute("aria-pressed", String(!!settings.flip)); }
$("rotate").onchange = () => { settings.rotate = $("rotate").checked; save(); if (S.viewer && S.orbit && !settings.rotate) { S.angle = 0; S.viewer.setPose({ orbit: 0 }); } };
$("around").onchange = () => { settings.around = $("around").checked; save(); resetSides(); syncRotate(); };
$("swap").onchange = () => { settings.swap = $("swap").checked; save(); resetSides(); };
$("trim").addEventListener("input", () => { settings.trim = +$("trim").value; $("trimO").textContent = settings.trim + "°"; save(); resetSides(); });
$("trim").addEventListener("pointerdown", () => seeThrough(true));
for (const ev of ["input", "pointerup", "pointercancel", "change"]) $("trim").addEventListener(ev, () => seeThrough(false));
$("flip").onclick = () => { settings.flip = !settings.flip; syncFlip(); save(); blit(); };
syncFlip();
$("loop").onchange = () => { settings.loop = $("loop").checked; save(); if (settings.loop && S.src && player.ended) player.dispatchEvent(new Event("ended")); if (!settings.loop) clearTimeout(S.loopTimer); };
$("reset").onclick = () => {
  Object.assign(settings, { ...DEFAULTS, loop: settings.loop, helpSeen: settings.helpSeen }); resetSides(); syncRotate(); syncSliders(); syncFlip(); save(); applyLook();
};
$("playClip").onclick = async () => {
  const o = $("clip").selectedOptions[0]; if (!o) return;
  if (o.dataset.recording) return playClip(o.value, null, o.textContent, o.dataset.recording);
  let t = clipTimings.get(o.value); if (t && typeof t.then === "function") t = await t;
  playClip(o.value, t || null, "Reproduciendo " + o.textContent);
};
$("stop").onclick = () => { stopAudio(); micOff(); };
$("mic").hidden = !micAvailable;
$("mic").onclick = () => { if (S.mic) micOff(); else micOn(); };
setupVoice(() => {
  stopAudio();
  micOff();
  showPanel(false);
}, url => playClip("custom", null, "Mi voz", url), avatarId);

// ------------------------------------------------------------------ start-up
async function boot() {
  const clipsReady = fillClips();
  const url = modelUrl();
  if (!url) { startMsg("Elegí un avatar válido."); return; }
  const loaded = await loadModel(url);
  await clipsReady;
  $("openScan").disabled = false;
  if (!loaded) return;
  S.ready = true;
  startMsg("");
  $("startBtn").disabled = false; if ($("help").hidden) $("startBtn").focus();
}
if (OpenAvatarViewer.loadLexicon) OpenAvatarViewer.loadLexicon();   // pronouncing dictionary: word stress for the timed mouth; without it, letter rules
// For the browser tests and for poking around in the console. squares() gives each view's centre, side and turn in
// drawing-buffer pixels of #screen, in the order top, right, bottom, left.
globalThis.__hologram = {
  state: S, settings, turn,
  get ready() { return S.ready; }, get started() { return S.started; }, get around() { return aroundOn(); },
  squares: () => (syncScreen(), layout().map(b => ({ cx: b.cx * sdpr, cy: b.cy * sdpr, s: b.s * sdpr, roll: b.roll }))),
};
addEventListener("pagehide", () => { micOff(); if (awakeVideo) awakeVideo.pause(); if (S.wake) S.wake.release().catch(() => {}); if (S.viewer) S.viewer.destroy(); });
boot();
