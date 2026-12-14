# Integration guide

How to put one of the OpenIris talking avatars into your own web page or agent. It is written for developers and for coding
agents working on their behalf. Every path is relative to the root of this repository.

## Contents

- [Quick start](#quick-start)
- [What is in the kit](#what-is-in-the-kit)
- [The avatars](#the-avatars)
- [Examples](#examples)
- [Copy the files and serve them](#copy-the-files-and-serve-them)
- [The minimal page](#the-minimal-page)
- [Unlock audio](#unlock-audio)
- [Drive the mouth](#drive-the-mouth): [timings format](#timings-format), [the aligner](#the-aligner), [sync rules](#keep-the-mouth-in-sync)
- [Viewer API](#viewer-api): [defaults and render options](#defaults-and-render-options), [clean up](#clean-up)
- [The behaviour module](#the-behaviour-module): [states](#states), [tags and cues](#tags-and-cues), [mood and idle](#mood-presence-and-the-idle-director), [interruptions](#interruptions), [personas](#personas)
- [Filler clips while your agent works](#filler-clips-while-your-agent-works)
- [Speech](#speech)
- [Browser support and performance](#browser-support-and-performance)
- [Keep the files current](#keep-the-files-current)
- [Checklist before you say it works](#checklist-before-you-say-it-works)
- [Troubleshooting](#troubleshooting)
- [Licence and credit](#licence-and-credit)
- [How this guide was tested](#how-this-guide-was-tested)

## Quick start

1. Copy `viewer/` and one avatar folder (for example `avatars/iris/`) into your project.
2. Save [the minimal page](#the-minimal-page) next to them and give it an audio clip.
3. Serve the folder over HTTP. In a clone of this repository: `npm run serve`, then open `http://127.0.0.1:8787/`. `file://` does not work.
4. Open the page and press **Talk**. The mouth moves with the clip.
5. For better lip sync, add character timings ([Drive the mouth](#drive-the-mouth)). For breathing, gaze and expressions, add
   [the behaviour module](#the-behaviour-module). Then go through the [checklist](#checklist-before-you-say-it-works).

## What is in the kit

A talking head (a Gaussian-splat model) that renders in a WebGL 2 canvas and moves its mouth in time with audio you play.
Plain ES modules: no build step, no npm package, no run-time dependencies, no server of its own.

| File | What it is |
|---|---|
| `viewer/openavatar-viewer.js` | The viewer. Exports `OpenAvatarViewer`. With a model, the only file you must have. |
| `viewer/openavatar-behaviour.js` | Optional. Breathing, blinks, gaze, conversation states, head motion from the voice, expression tags. |
| `viewer/openavatar-align.js` | Optional. Text + audio in, per-character timings out, in the browser. It imports `./openavatar-viewer.js`: keep the two together. |
| `viewer/lexicon/cmudict.txt` | Optional pronouncing dictionary (3.3 MB) and its licence file. Improves lip shapes with timed speech. The viewer looks for it at `lexicon/` next to `openavatar-viewer.js`. |
| `avatars/<id>/full.bin`, `small.bin`, `tiny.bin` | One avatar in three sizes. You need one file. |
| `media/samples/<id>.wav`, `<id>.json` | A short line in each front-facing avatar's voice, with its text and character timings. |

Two upstream modules, `openavatar-listen.js` (microphone listener) and `openavatar-attention.js` (camera attention), are not part of this kit.

## The avatars

All six are fictional characters, not likenesses of real people. Every model has the same canvas aspect, 704 / 793.

| id | Who | File size: full / small / tiny | Gaussians: full / small / tiny |
|---|---|---|---|
| `iris` | woman, 30s | 47.7 / 27.9 / 4.2 MB | 124,649 / 72,911 / 10,799 |
| `sofia` | woman, late 20s | 46.8 / 27.7 / 4.2 MB | 122,433 / 72,438 / 10,798 |
| `marcus` | man, early 30s | 48.7 / 28.0 / 4.2 MB | 127,285 / 73,095 / 10,799 |
| `nova` | android | 44.5 / 27.7 / 4.2 MB | 116,459 / 72,392 / 10,798 |
| `nami` | water spirit, 20s (teal hair, glowing forehead markings) | 48.1 / 28.1 / 4.2 MB | 125,779 / 73,529 / 10,799 |
| `iris-360` | Iris, viewable from every side | 56.5 / 35.2 / 2.3 MB | 247,571 / 154,376 / 10,000 |

Sizes are the files on disk (1 MB = 1,000,000 bytes). Use `full` on a desktop, `small` on phones, and `tiny` in tests or where the
download matters most. `tiny` has a softer face; every mouth shape still works.

**Rig.** Read from the model files through the viewer (`v.controlNames()`, `v.limits`, `v.orbitLimits`); the same in all three sizes.

| Models | Controls | Head |
|---|---|---|
| `iris`, `sofia`, `marcus`, `nova`, `nami` | Speech shapes `ah wide oo ee mid smile press`; gaze `gazeX gazeY`; `blink`; `browUp`, `furrow`; `breath`; seven trained expressions `xBrowUp xFrown xEyeSmile xSmileOpen xEyesWide xSad xSmileAh` | The camera stays in front. The head turns up to ±40°, tilts ±3° up and down, and rolls −1° to +4°. |
| `iris-360` | Speech shapes and gaze only: `ah wide oo ee mid smile press gazeX gazeY` | Orbit: the camera goes all the way round (`setPose({ orbit })`). Head turn ±34°, tilt ±2°. |

`iris-360` has no blink, brow, breath or expression controls. The behaviour module runs on it, but its blinks and expression cues
do nothing there, and `v.blink()` returns `false`.

**Known visual limits.** These come from the model builders' review notes, not from this guide's tests. Look at your own screenshots.

| id | Known limits |
|---|---|
| `iris` | Big grins and laughs show a narrow mouth slit with see-through tooth edges. A faint blue-grey patch under the lower lip at 15° to 30° turns to one side. |
| `sofia` | One ear is pale and soft at 15° to 30° turns. A soft blur band at the far jaw edge at a 30° turn. A soft reddish patch on the lower lip in laughs and grins. Loose hair has no strand detail. |
| `marcus` | No visible lower-teeth row (a thin dark gap instead). A fine crinkle texture on the forehead. A soft centre line on the lower lip at ee, mm and oo. Slight cheek mottle with a strong eye smile on a turned head. |
| `nova` | A white haze inside the open mouth on open vowels. Brow raise, frown and wide eyes draw faint grey eyebrow strokes. The open smile creases one cheek and muddies the mouth. |
| `nami` | Softer than the others: irises and lashes are soft at 30° turns, there is no lower-teeth row, and the oo opening is small. A pale outline in front of one ear at far turns, a small dark smudge on top of the bun, a faint cyan band at the base of the neck. |

`iris-360` has a softer face than `iris`. On every `tiny` model open smiles look poor, and the behaviour module caps them there:
prefer `small` or `full` if you use `[grin]` or `[laugh]`. Seen close up, the mouths of the other four are softer than Iris's.

## Examples

Working pages to copy from. Each folder has its own README that says how to run it and what was tested.

| Folder | What it shows |
|---|---|
| [`examples/basic/`](../examples/basic/) | The avatar on a page with speech and captions, and a grid of all five. Start from [`minimal.html`](../examples/basic/minimal.html). |
| [`examples/hologram/`](../examples/hologram/) | A four-sided mirror-pyramid display that can use `iris-360`. |
| [`examples/agent-server/`](../examples/agent-server/) | A small server through which an agent makes the avatar speak. |
| [`examples/agent-py/`](../examples/agent-py/) | An agent in Python driving the avatar. |
| [`examples/claude-code/`](../examples/claude-code/) | The avatar as the face of a coding agent. |
| [`examples/fillers/`](../examples/fillers/) | Short pre-recorded lines while the agent works. |
| [`examples/voice-to-voice/`](../examples/voice-to-voice/) | A spoken conversation: microphone in, avatar out. |

## Copy the files and serve them

Copy `viewer/` (all of it, with `lexicon/` inside) and the avatar folders you want. Keep the same layout and the samples in this
guide work unchanged; otherwise change the paths in `import` and `modelUrl`.

- **Serve over HTTP(S), not `file://`.** ES modules and `fetch` do not work from `file://`.
- **Same origin.** Serve the page, the viewer, the model and your audio from one origin. Anything from another origin needs an
  `Access-Control-Allow-Origin` header for your page.
- **MIME types.** `.js` must be served as JavaScript (`text/javascript`). `.bin` can be `application/octet-stream`.
- **Compression.** Let your server gzip or brotli the `.bin` files. Measured with `gzip -1`: `iris/full.bin` goes from 47.7 MB to
  19.8 MB. The `progress` event still runs from 0 to 1 and reaches 1 only when the download ends.
- **Caching.** A model changes only when you replace it. Long cache lifetimes are fine with a version in the URL (`full.bin?v=2`).
- **HTTPS** is needed for the microphone, except on `localhost`.

## The minimal page

Save this as `index.html` in a folder that holds `viewer/`, `avatars/iris/` and `media/samples/iris.wav` at these paths (the root of
a clone of this repository does). Then replace the clip with your own.

<!-- guide-test: minimal -->
```html
<!doctype html>
<meta charset="utf-8">
<canvas id="avatar" style="width:480px;aspect-ratio:704/793"></canvas>
<p id="status">Loading…</p>
<audio id="voice" src="./media/samples/iris.wav" preload="auto"></audio>
<button id="talk" disabled>Talk</button>
<script type="module">
  import { OpenAvatarViewer } from "./viewer/openavatar-viewer.js";

  const status = document.getElementById("status");
  let v;
  try {
    v = await OpenAvatarViewer.create(document.getElementById("avatar"), {
      modelUrl: "./avatars/iris/small.bin",
      background: "#000000",   // any CSS colour; match your page
      pointer: true,           // drag to turn the head, wheel or pinch to zoom; leave out for a fixed view
      // progress must be passed here: create() resolves after the download
      on: { progress: f => { status.textContent = `Loading ${Math.round(f * 100)} %`; } },
    });
  } catch (e) {                // e.code: "webgl2" | "http" | "format" | "version"
    status.textContent = e.code === "webgl2" ? "This browser has no WebGL 2." : `Could not load the avatar: ${e.message}`;
    throw e;
  }
  status.textContent = "";
  await OpenAvatarViewer.loadLexicon();   // optional; resolves to 0 if lexicon/ is missing, never rejects

  const audio = document.getElementById("voice");
  const talk = document.getElementById("talk");
  talk.disabled = false;
  talk.onclick = async () => {
    v.attachAudio(audio, { driver: "loudness" });   // inside the click, so the viewer's AudioContext starts unlocked
    try { await audio.play(); }
    catch (e) { status.textContent = "Tap Talk again to hear the avatar."; }   // play() was blocked (NotAllowedError)
  };
  addEventListener("pagehide", () => v.destroy());
</script>
```

- **Errors.** `create()` rejects when WebGL 2 is missing or the model cannot be loaded. The error has a `code`: `webgl2`, `http` (the
  model URL answered with an error status), `format` (not a model file, or cut short), `version` (the model is newer than the
  viewer). An `error` handler passed in `on` gets the same error.
- **Events during `create`.** `progress` (0 to 1) and `loaded` fire before `create()` resolves, so pass their handlers in
  `on: { progress, loaded, error }`. A `v.on("progress", …)` added afterwards never fires.
- **Canvas aspect.** `v.info.aspect` is the model's width / height (about 0.89). Give the canvas's CSS box that aspect. The viewer
  handles the device pixel ratio itself.

## Unlock audio

Browsers start sound only after a user gesture. The viewer routes an attached `<audio>` or `<video>` element through its own Web
Audio graph (an `AudioContext` with a short delay line), so the element and that context must both be allowed to play.

- **Attach inside the first gesture.** Call `v.attachAudio(audio, …)` in a click or tap handler, then `audio.play()`. The viewer
  creates the element's `AudioContext` on its first attach and resumes it on the element's `play` event.
- **Reuse one element for every clip.** An element is wired into its `AudioContext` once, for good. Keep one `<audio>` element for
  the page and change its `src` for each reply. A `new Audio()` made later, outside a gesture, gets a new context that may stay suspended.
- **Handle a refused `play()`.** It rejects with `NotAllowedError` when no gesture has unlocked the page. Show a button and retry
  from its click.
- **Do not connect the element yourself.** The browser allows `createMediaElementSource` once per element. If your code already
  called it, `attachAudio` throws. For your own Web Audio graph, attach a node instead ([sync rules](#keep-the-mouth-in-sync)).

## Drive the mouth

Pick the driver by what you have.

| You have | Do this | Result |
|---|---|---|
| Audio and character timings | `v.attachAudio(audio, { driver: "timed" })`, then `v.setDriver("timed", { timings }); v.setTrack({ timings });` | Best. Lips close for p, b and m and round for oo. With the lexicon, stressed syllables open more. |
| Audio and its text | `const { timings } = await alignAudio(url, text)`, then as above | Close to the first. Runs in the browser; no model download. |
| Audio only | `v.attachAudio(audio, { driver: "loudness" })` | Good. The mouth follows the loudness, and lip closures are guessed from the sound. |
| A microphone or another Web Audio node | `v.attachAudio(node, { driver: "loudness", lookahead: 0 })` | The mouth is slightly late: the viewer cannot see live sound coming. |

A helper for timed clips. It reuses one audio element, as the audio rules require:

<!-- guide-test: clip -->
```js
import { alignAudio } from "./viewer/openavatar-align.js";

const audio = document.getElementById("voice");      // one element for the whole page
let attached = false;
async function playClip(url, text, timings) {        // timings are optional: aligned from the text when missing
  if (!timings) ({ timings } = await alignAudio(url, text));
  if (!attached) { v.attachAudio(audio, { driver: "timed" }); attached = true; }   // first call inside a user gesture
  audio.src = url;
  v.setDriver("timed", { timings }); v.setTrack({ timings });
  await audio.play();
}
```

Try it with the kit's sample: `media/samples/iris.json` holds `{ text, timings }` for `media/samples/iris.wav`.

### Timings format

An array with one entry for every character of the text, spaces and punctuation included, in order, in seconds from the start of
the clip: `[{ "char": "H", "start": 0.08, "end": 0.16 }, { "char": "e", "start": 0.16, "end": 0.24 }, …]`.

ElevenLabs "with-timestamps" responses carry the same data in three arrays. Map them like this (field names as in the ElevenLabs API
documentation; not run against the real service here):

<!-- guide-test: elevenlabs -->
```js
const a = res.alignment;
const timings = a.characters.map((char, i) => ({
  char, start: a.character_start_times_seconds[i], end: a.character_end_times_seconds[i] }));
```

### The aligner

| Call | Returns |
|---|---|
| `alignAudio(urlOrArrayBuffer, text)` | A promise of `{ timings, phones, cost, pauses, nonSpeech }`. Fetches, decodes and aligns. |
| `alignText(pcm, sampleRate, text)` | The same, from decoded mono samples (synchronous). |
| `decodeAudio(urlOrArrayBuffer)` | A promise of `{ pcm, sr }`: mono samples and their rate. The behaviour module wants these too. |

Pass the clean text that was spoken, with expression tags stripped. The aligner uses English letter-to-sound rules.

### Keep the mouth in sync

The viewer reads the audio clock fresh every frame, so the mouth cannot drift as long as it has a clock. You never re-align per frame.

1. **Give the viewer a clock.** An `<audio>` element is its own clock. A Web Audio node is not: pass the context time at which your
   clip starts, `src.start(t0); v.attachAudio(src, { driver: "timed", startTime: t0 })`. Without `startTime` the timed driver has no
   clock and falls back to the loudness driver. For streamed speech, chain the chunks on one context and keep `startTime` at the
   first chunk's start.
2. **Give the behaviour module the same clock.** Always pass `clock` to `b.speak`: the time the avatar is heard,
   `audio.currentTime - v.audioLatency` for an element, `ctx.currentTime - t0 - v.audioLatency` for a node. `v.audioLatency` is the
   device's output latency plus, for an element, the 0.12 s look-ahead delay the viewer plays it through (`driver.lookahead`).
3. **Let that clock reach the end.** An element's `currentTime` stops when the clip ends, so a clock that only subtracts the latency
   never passes the last word, and the module stays in `speaking`. `heardTime` in [the behaviour sample](#the-behaviour-module)
   handles this.
4. **Do not cut the audio to match the picture.** If you call `v.pause()` when the page is hidden, call `v.resume()` on
   `visibilitychange`. Nothing else needs re-aligning.

- **Several viewers, one clip.** Attach the same `<audio>` element to every viewer. Copies of a clip start at different times and drift apart.
- **How far the mouth opens.** `v.setDriver("timed", { articulation: 1.1 })`. 1.1 is the default; 1.3 is emphatic.

## Viewer API

`const v = await OpenAvatarViewer.create(canvas, options)`

| Option | Meaning |
|---|---|
| `modelUrl` or `model` | The model: a URL, or an `ArrayBuffer` / `Uint8Array` you already hold. One is required. |
| `background` | Any CSS colour. |
| `pointer` | `true`: drag turns the head (or orbits `iris-360`), wheel or pinch zooms. |
| `on` | `{ event: handler }`. The only way to hear `progress`, `loaded` and `error`. |
| `render`, `preset` | Render options and tuning overrides ([below](#defaults-and-render-options)). |
| `limits` | Head range overrides: `{ yawDeg, pitchDownDeg, pitchUpDeg, rollDeg: [min, max] }`. The kit's models carry their own. |
| `renderer` | `"cpu"` forces the older, slower renderer. Default: the GPU renderer. |
| `instanced` | `true` / `false` forces the draw path. Default: chosen by GPU type ([performance](#browser-support-and-performance)). |
| `autostart` | `false`: do not start the render loop; call `v.resume()` or `v.renderOnce()`. |

The calls in this block run as written on any of the five front-facing models:

<!-- guide-test: api -->
```js
v.setPose({ yaw: 0.3, pitch: 0, roll: 0, zoom: 1 });   // radians; clamped to v.limits; zoom 0.25..2.5, above 1 is farther away
v.setPose({ yaw: 0 }, { easeS: 0.4 });                 // eased; use it for a "reset view" button
v.setControls({ smile: 0.6 });                         // hold a control; an unknown name throws
v.setControls({ browUp: 0.4 }, { ignoreUnknown: true });   // skip names this model lacks (iris-360)
v.setControls({ smile: null });                        // null gives one control back to the driver
v.clearControls();                                     // gives all of them back
v.setGazeTarget({ x: 5, y: 2 });                       // degrees; x + is toward the picture's right; "camera" or null also work
v.nod({ deg: 3 });                                     // one nod
v.blink({ kind: "long" });                             // "full" | "half" | "long"; false on a model without a blink control
v.tilt(3); v.lean(0.03);                               // degrees / fraction closer; held until set back to 0
v.tilt(0); v.lean(0);
const removeLayer = v.addLayer(ctx => ({ pitchDeg: 0.5, controls: { browUp: 0.2 } }));   // additive motion, called every frame
removeLayer();
v.setBackground("#101418");
v.setOutputGain(0.25, { rampS: 0.07 });                // volume of the attached element; lip sync is unchanged
const stopListening = v.on("word", e => console.log(e.index, e.text));   // returns an unsubscribe function
stopListening();
v.pause(); v.resume();                                 // stop and start the render loop, for example while hidden
```

Pose signs: `+yaw` turns the face toward the picture's left, `+pitch` lifts the chin, `+roll` tilts the top of the head toward the
picture's left.

| Member | What it gives or does |
|---|---|
| `v.info` | `{ aspect, n (Gaussians), version, … }` |
| `v.limits` | `{ yaw: [min, max], pitch, roll, zoom }`, angles in radians |
| `v.pose`, `v.basePose` | The pose shown now (with idle motion) and the pose you set |
| `v.orbitLimits` | `null` on front-facing models. On `iris-360`: `{ full: true, … }`; turn with `v.setPose({ orbit: radians })` |
| `v.setAutoOrbit(on)`, `v.setFollowHead(on)` | `iris-360` only. Auto orbit: the bust turns as one rigid body. Follow head: near the front, the head turns part of the way toward the camera. |
| `v.controls`, `v.controlNames()` | `[{ name, index, min, max, rest, value, … }]`, and just the names |
| `v.stats` | `{ fps, renderer: "gpu" \| "gpu-1pass" \| "cpu", cpuMs, … }` |
| `v.speaking` | `true` while the driver sees speech |
| `v.audioLatency` | Seconds from the audio clock to the ear ([sync rules](#keep-the-mouth-in-sync)) |
| `v.attachAudio(src, { driver, lookahead, startTime, gain })` | `src`: a media element or a Web Audio node |
| `v.detachAudio()`, `v.pauseAudio()` | Stop driving the mouth; pause the attached element |
| `v.setDriver(name, settings)`, `v.setTrack({ timings })` | `"loudness"` or `"timed"`, driver settings, and the timings of the clip |
| `v.setRender(options)`, `v.getRender()` | Change or read render options |
| `v.getPreset()`, `v.setPreset(obj)` | All tuning (driver, idle motion, head beats) as JSON |
| `v.destroy()` | See [Clean up](#clean-up) |

| Event (`v.on(name, fn)`) | When |
|---|---|
| `speechstart`, `speechend` | The avatar starts and stops speaking |
| `word` | Each word starts (timed driver): `{ index, text, t, end, stress, phrase }`. For captions, `OpenAvatarViewer.wordsFromTimings(timings)` gives the word list; highlight `words[e.index]`. |
| `phrase`, `frame` | A phrase starts; a frame was drawn |
| `progress`, `loaded`, `error` | During `create()` only: pass them in the `on` option |

### Defaults and render options

| Default | What it does | Change it |
|---|---|---|
| Idle motion | A slight head sway, gaze drift with blinks, small nods while speaking. The viewer alone does not breathe; the behaviour module adds that. | `preset.idle`, `preset.speech` |
| Lip blend, `render.lookNorm: true`; mouth-opening limit, `render.motionNorm: 0.5` | Overlapping mouth shapes blend instead of stacking, so lip edges stay clean. No change for a single shape. | `lookNorm: false`, `motionNorm: 0` |
| Detail pass, `render.detail` | Sharpening (0.35) and fine grain (0.015) after the splats are drawn. | `detail: { sharpen, grain, upscale: "fsr1" \| "bilinear" }` or `detail: false` |
| Motion smoothing, `preset.motion` | Head offsets and expressions from layers are smoothed. Speech shapes, lip closures and gaze are not. | `preset: { motion: { enabled: false } }` |

`OpenAvatarViewer.RENDER_PROFILES` has three starting points; nothing applies them by itself: `desktop` (`supersample: 1.5`),
`portrait` (eye catchlights and a vignette) and `phone` (cheaper drawing, a little popping). Pass `phone` at create,
`render: OpenAvatarViewer.RENDER_PROFILES.phone`, because its smaller splats cannot be changed later. For pixel baselines without
the blends and the detail pass: `render: { lookNorm: false, motionNorm: 0, detail: false }`.

### Clean up

When your component unmounts or the page goes away:

<!-- guide-test: cleanup -->
```js
b?.destroy();     // the behaviour module first: it removes its layer and restores the viewer's preset
v.destroy();      // stops the loop and the sort worker, detaches the audio, removes pointer handlers, releases WebGL
audio.pause();    // the <audio> element is yours: stop it yourself
```

- After `destroy()` the canvas's WebGL context is lost on purpose. To show the avatar again, create a viewer on a **new** `<canvas>`.
- The `<audio>` element stays wired to its `AudioContext` for life. In a single-page app keep the element across viewers and attach
  it to the next one. `destroy()` also drops every handler added with `v.on`.
- `create()` is async. If your component unmounts before it resolves, destroy the viewer as soon as it arrives. In React's
  development mode, double mounting otherwise leaves two viewers.

## The behaviour module

`viewer/openavatar-behaviour.js` drives the viewer through a motion layer: breathing, blinks, gaze, conversation states, head and
brow motion from the pitch of the voice, and expression cues. It never changes the mouth weights, so lip sync is unaffected. Here
`v` is the viewer, and `audio` and `playClip` come from [Drive the mouth](#drive-the-mouth).

<!-- guide-test: behaviour -->
```js
import { alignAudio, decodeAudio } from "./viewer/openavatar-align.js";
import { createBehaviour, parseTags, anchorCues } from "./viewer/openavatar-behaviour.js";

const b = createBehaviour(v, { persona: { seed: 1 } });   // the seed fixes habits: thinking direction, tilt side, nod style
b.setMood({ valence: 0.25, arousal: 0.45, engagement: 0.7 });
b.on("state", e => console.log(e.state));                 // idle | listening | thinking | speaking | yielding

// While your LLM and TTS work:
function startThinking(replyWithTags) {
  b.think();                                              // glance away and breathe in, so the wait reads as thought
  if (replyWithTags) b.preview(replyWithTags);            // optional, once the text is known: a hedging opener gets a lip press
}

// When the reply clip is ready. replyWithTags: "Hello, [smile] I'm Iris."
async function speakReply(url, replyWithTags, timings) {
  const { text, tags } = parseTags(replyWithTags);        // clean text for TTS and the aligner, plus the tags
  if (!timings) ({ timings } = await alignAudio(url, text));
  const { pcm, sr } = await decodeAudio(url);             // optional: gives head and brow motion from the voice's pitch
  b.auto = true;                                          // in case a filler clip held the state (see "Filler clips")
  b.speak({ pcm, sampleRate: sr, timings, cues: anchorCues(tags, timings), clock: heardTime });   // always pass a clock
  await playClip(url, text, timings);
}
// The clip time the user hears now. Once the element has ended, all of it has been heard.
const heardTime = () => (audio.ended ? audio.duration : Math.max(0, audio.currentTime - v.audioLatency));
```

Options at creation: `createBehaviour(v, { persona, config, bargeIn, legacy })`. `config` overrides `DEFAULT_BEHAVIOUR`. Two
switches worth knowing: `config: { analysisAsync: true }` (or `b.speak({ …, async: true })`) runs the voice analysis off the main
thread, and `legacy: true` turns off the small content-timed movements and the livelier head motion.

### States

`b.state` is one of `idle`, `listening`, `thinking`, `speaking`, `yielding`.

- `b.think()` enters `thinking`. Without a reply it falls back to `listening` after 9 s (`config.thinkTimeoutS`).
- As soon as the viewer reports speech, the state becomes `speaking`.
- When the reply ends it becomes `yielding` (the gaze returns to the user), `listening` 1.6 s later, and `idle` after 8 quiet
  seconds (`config.idleAfterS`).
- `b.setState(name)` sets a state by hand. `b.auto = false` stops the automatic changes until you set it back.

### Tags and cues

Ask your LLM to write tags in its reply, strip them with `parseTags` before TTS, and pass them to `b.speak` through `anchorCues`.
Each tag lands on the start of the next word.

- **Tags:** `[smile] [grin] [laugh] [brow] [frown] [wide] [thinks] [glance] [nod] [shake] [wink]`, and the composites
  `[warm] [curious] [concern] [surprise] [sad] [hmm]`. `[smile]` is an eye smile, `[grin]` and `[laugh]` an open smile, `[wink]` a slow
  blink with a half smile. Unknown `[words]` stay in the text. `TAGS` is the full list, `LEGACY_TAGS` the first eleven.
- The open smile is forced off while the lips press for p, b and m, so tags do not break lip sync.
- One-off, outside a reply: `b.cue("smile")` with any tag name, and `{ strength, dur }` as options.
- One recording can be played warm, cheerful or concerned: tags and mood change the face, not the audio.

### Mood, presence and the idle director

| Call | Effect |
|---|---|
| `b.setMood({ valence, arousal, engagement })` | `valence` −1..1, the others 0..1. A negative valence adds a little sadness. |
| `b.glanceAt(xDeg, yDeg)` | A glance, for example at a pointer near the face. Ignored while speaking. |
| `b.noticeUser()` | A small "there you are" reaction, for example when the user returns to the tab. |
| `b.setDirector(true)` | Varied idle actions (glances, small smiles, posture shifts; 16 kinds) at irregular times. Off by default. |
| `b.pauseDirector(seconds)` | Hold the director, for example while the user drags the head. |
| `b.enable(false)`, `b.destroy()` | Switch the module off (and on again); remove it for good. |

Events (`b.on(name, fn)`): `state`, `gaze`, `cue`, `turnyield` (the gaze came back to the user: a good moment to open your
microphone), `yield`, `yielded`, `holdfloor`, `director`, `analysis`, `micro`.

The viewer does not bring the head back to centre after a drag. To do that, create it with `pointer: false`, handle the drag in
your page and ease back with `v.setPose({ yaw: 0, pitch: 0 }, { easeS: 0.4 })`.

### Interruptions

- `b.yield()` gives up the turn: the avatar looks at the user and the state becomes `listening`. It returns, and emits as `yielded`,
  `{ spokenText, cutWord, heardText, remainingText, atS, … }`: how far the reply got. Stop the audio yourself. `b.heard()` returns
  the same without yielding. `b.holdFloor(2)` signals "I am not done" for two seconds.
- If you stop a reply early without `b.yield()` (you paused the audio), call `b.endReply()`. Otherwise the state stays `speaking`.
- **Automatic barge-in** is opt-in: `createBehaviour(v, { bargeIn: { duck: 0.25, confirmMs: 300 } })`, with the user's voice supplied
  by `b.attachListener(analyserNode)` (an `AnalyserNode` on the microphone). The voice ducks at once; if the user keeps talking it
  pauses and yields, otherwise the volume returns. It needs an echo-cancelled microphone or headphones. Not tested for this guide.

### Personas

`persona: { seed }` derives a stable set of habits from a number: where the avatar looks when thinking, which way it tilts, single or
double nods, how expressive it is. Give each avatar its own seed. Fields can be set directly, as in
`persona: { seed: 7, expressiveness: 0.9, nodStyle: "single" }`; `DEFAULT_PERSONA` lists them. The five front-facing models share one
rig, so everything in this guide works on all of them. They have no voice of their own: use any TTS voice.

## Filler clips while your agent works

An LLM agent often needs several seconds before it speaks. A short pre-recorded line in the avatar's own voice ("Sure, one moment.")
covers the gap, so the person knows they were heard. This is a pattern for your own server, not a feature of the viewer;
[`examples/fillers/`](../examples/fillers/) has a working version.

- **Render the clips once** with your TTS voice and keep their character timings: one or two plain acknowledgements that alternate,
  a softer one for bad news, and a "Still on it." for long waits.
- **Decide on the server** when to play one: the user's turn ended, the line was meant for the agent, and the agent is still silent
  and busy about two seconds later. A fast model can choose between a plain clip, a soft clip and no clip.
- **Tell the agent** which filler was played, so it does not add its own "on it" line.
- **Never overlap the reply.** Check that the agent is still silent right before the clip starts. If the reply arrives while the
  clip plays, queue it until the clip ends.

In the page, play the clip through the viewer alone (no `b.speak`) and hold the state, so the avatar keeps its thinking look while
it says the filler. Without `b.auto = false` the module sees speech and switches to `speaking`.

<!-- guide-test: filler -->
```js
// clips = { ack1: { url: "ack1.mp3", text: "Sure, one moment.", timings: [...] }, ... }
async function playFiller(clip) {
  b.think();                                           // the user's turn ended: the avatar looks away to think
  b.auto = false;                                      // hold "thinking" while the mouth speaks the filler
  await playClip(clip.url, clip.text, clip.timings);   // mouth only: no b.speak
}
// When the real reply is ready: wait for the clip's "ended" event or stop it, then call speakReply(...),
// which sets b.auto back to true.
```

## Speech

The kit does not synthesise speech. Use your own TTS, keep its API keys on your server, and have the page fetch audio and timings.

- **A service that returns character timings** (ElevenLabs "with-timestamps" does): map them as in [Timings format](#timings-format).
- **Any other TTS:** pass the audio and the text you sent to `alignAudio`. **No text at all:** use the loudness driver.
- **Streaming:** play the chunks through Web Audio on one context and attach the node with `startTime` ([sync rules](#keep-the-mouth-in-sync)).

## Browser support and performance

- **WebGL 2 is required.** Without it `create()` rejects with code `webgl2`.
- **The splats are drawn on the GPU.** `v.stats.renderer` reports `"gpu"` (or `"gpu-1pass"` where float render targets are missing).
  `v.stats.fps` and `v.stats.cpuMs` (main-thread milliseconds per frame) tell you how a device copes.
- **Software GL.** Where the browser draws WebGL in software (no usable GPU, a blocked driver, many virtual machines), the viewer
  detects SwiftShader or llvmpipe and switches by itself to a non-instanced draw path that is faster there. `instanced: true | false`
  forces either path. Expect low frame rates at large canvas sizes; use `small` or `tiny`.
- **Phones.** Load `small`. If a phone still struggles, add `RENDER_PROFILES.phone` at create.
- **Tested for this guide:** headless Chromium with software GL only. No phone and no other browser engine.

## Keep the files current

To update, copy again from a newer release of this repository.

- **Safe to replace:** everything in `viewer/` (the three modules and `lexicon/`) and any `avatars/<id>/*.bin`. Never edit these
  files in your project; then replacing them is always safe.
- **Replace the viewer and the models together.** Model files carry a format version. A viewer refuses a model whose major version
  is newer than `OpenAvatarViewer.FORMAT_MAJOR` with error code `version`. A newer viewer reads older models.
- **Bust caches:** change the version in your model URLs when you replace a model.

## Checklist before you say it works

1. The page loads with no console errors, and `v.stats.renderer` is `"gpu"` or `"gpu-1pass"`.
2. The face is not stretched: the canvas aspect is about 0.89.
3. Play a clip. The mouth moves with the sound and closes in pauses. With timings, the lips shut on p, b and m.
4. On a real phone: the first tap plays sound, and a second, later reply plays too.
5. On a phone or a weak machine, try `small`, then `tiny`.
6. With the behaviour module: the avatar breathes and blinks while idle, glances away before speaking and looks back as it finishes,
   and `b.state` returns to `listening` after a reply. `b.cue("laugh")` shows an open smile.
7. If your page can unmount the avatar: destroy it, mount it again on a new canvas, and check that it renders and talks.
8. Take a screenshot and look at it.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `Failed to fetch`, or a CORS error | The viewer, model or audio comes from another origin. Serve them from your own. |
| The module fails to load (MIME type error) | Opened from `file://`, or `.js` is not served as JavaScript. |
| Black canvas, `create()` rejects | Log `e.code`: `webgl2` (no WebGL 2), `http` (wrong model URL), `format` (not a model file). |
| `version` error, or a progress handler that never runs | A model newer than the viewer: replace `viewer/` too. A handler added after `create()`: pass it in `on`. |
| The mouth does not move | The audio is not attached, or `play()` was blocked. Call `attachAudio` in a click, before `play()`. |
| The mouth moves but there is no sound | The viewer's `AudioContext` is suspended. Attach inside a tap and reuse one `<audio>` element. |
| `attachAudio` throws for an element | Your code already called `createMediaElementSource` on it. Let the viewer own the element, or attach a node. |
| `unknown control …` is thrown | `setControls` got a name this model lacks (for example `blink` on `iris-360`). Pass `{ ignoreUnknown: true }`. |
| The mouth is late | A microphone or node has no look-ahead; that is expected. For files, attach the element itself. |
| The face falls behind the audio, worse after switching tabs | Something runs on frame time: a Web Audio node attached without `startTime`, or `b.speak` without `clock`. |
| The avatar stays in `speaking` after a reply | The clock passed to `b.speak` stops short of the clip's end, or the reply was stopped without `b.yield()` or `b.endReply()`. |
| A filler clip ends the thinking look | Set `b.auto = false` before the filler and `b.auto = true` before the reply. |
| Blank canvas after remounting | The new viewer was created on a canvas that an earlier `destroy()` released. Use a new `<canvas>`. |
| A streak or odd line on one device | Try `renderer: "cpu"`. If that fixes it, please open an issue with the device and browser. |
| Very slow on one machine | Check `v.stats` and `chrome://gpu`. If the browser draws in software, use `small` or `tiny`. |

## Licence and credit

- **Code** (everything in `viewer/`, the examples and the scripts): Apache-2.0, see `LICENSE`.
- **Avatar models and sample clips:** Creative Commons Attribution 4.0 (CC BY 4.0), see `avatars/LICENSE`. Give credit where your
  users can find it, with the avatar's own name. If you changed a model, say so.

  > "Iris" avatar by Mike Blakemore, from OpenIris (https://github.com/mblakemore/OpenIris), CC BY 4.0
- **`viewer/lexicon/cmudict.txt`** is the CMU Pronouncing Dictionary, BSD-2-Clause. Keep `LICENSE-cmudict.txt` beside it.
- **`viewer/openavatar-viewer.js`** contains GLSL ports of two AMD FidelityFX shaders, CAS and FSR 1 (EASU), both MIT. Their
  copyright notices are in `NOTICE`.

## How this guide was tested

`node --test tests/guide.test.mjs` reads the code blocks out of this file and runs them in headless Chromium with software GL: the
minimal page, the timed helper with the sample clip and with the aligner, a Web Audio node with and without `startTime`, the API
block, the behaviour block (`think`, `speak` with tags and cues, the states after a reply, `yield`, `endReply`), the filler helper,
clean-up and a second viewer, the error codes, and the controls and head limits of all six models. Not tested: real phones, other
browsers, a hardware GPU, a live microphone, automatic barge-in, any TTS service, and how the avatars look.
