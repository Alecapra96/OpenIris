# Basic example

A talking avatar on a plain web page. No build step, no server code, no network calls except for the files in this repository.

| Page | What it is |
|---|---|
| [`minimal.html`](minimal.html) | **Start here.** The smallest useful page, about 60 lines with comments: one canvas, one model, one clip with timings, a Play button. |
| [`index.html`](index.html) | The full demo: one avatar you can drag, two lines to play, live captions, a guided tour of expressions, an avatar dropdown. |
| [`grid.html`](grid.html) | The five avatars side by side, all driven by one clip. |

## Run it

From the repository root:

```bash
npm run serve
```

Then open <http://127.0.0.1:8787/examples/basic/>. Any static web server works. Opening the files from disk (`file://`) does not: browsers block ES modules and `fetch` there.

## What the pages do

**`index.html`**

- Drag to turn the head, scroll or pinch to zoom. A few seconds after you let go, the head turns back to face you. **Reset view** does it at once.
- **Hear her speak** (or a click on the avatar, or the space bar) plays a short greeting. The avatar takes a short thinking beat, then speaks. The lips follow the clip's character timings. The caption highlights each word as it is spoken.
- The greeting is written with expression tags, as a language model would write them (`[smile]`, `[brow]`). The tags are removed from the text and become expressions on the words they sit next to.
- **Show me what you can do** plays a guided tour of about 34 seconds: head turns, looks up and down, wide eyes, raised brows, a frown, a thinking look, a sad look, a smile, a laugh, a nod, a head shake and a slow blink. Each move is timed on the words (`tour.js`).
- Between lines an idle director keeps the avatar alive: it looks around and back at you, shifts posture, smiles, breathes and blinks. It glances at your pointer when it comes near the face.
- The dropdown switches between Iris, Sofia, Marcus, Nova and Nami. The new model loads behind the current one and is swapped in.

**`grid.html`**

- The five avatars load one after another. Pick the hello line or the tour line and press **Play the line**: every mouth follows it, and you hear it once, in Iris's voice.
- All five viewers share one `<audio>` element, so they stay in sync. An avatar that finishes loading while the line plays joins at the current word.
- Drag any face to turn them all. Faces scrolled off screen stop drawing.

**`minimal.html`**

- Iris, her sample line from `media/samples/`, a Play button and a caption. It uses the viewer and the behaviour module and nothing else. Copy it and change the paths.

## Address options

| Option | Effect |
|---|---|
| `index.html#sofia` or `index.html?avatar=sofia` | Start with that avatar (`iris`, `sofia`, `marcus`, `nova`, `nami`). The hash wins if both are given. |
| `?quality=full` / `small` / `tiny` | Choose the model size on any of the three pages. |

Without `?quality=`, `index.html` loads the full model (45 to 49 MB) on a device with a mouse and the small one (about 28 MB) on phones and tablets. `grid.html` and `minimal.html` load the small models. The tiny models (about 4 MB) load fast but look soft in close-up.

## Voices and clips

| Line | Iris | Marcus | Sofia, Nova, Nami |
|---|---|---|---|
| Greeting | `clips/sample.mp3` | `clips/marcus_hello.mp3` | the avatar's own sample line, `media/samples/<id>.wav` |
| Tour | `clips/sample2.mp3` | `clips/marcus_story.mp3` | Iris's recording, `clips/sample2.mp3` |

- The four recordings in `clips/` were made with ElevenLabs. `sample.mp3` and `sample2.mp3` are Iris's voice. `marcus_hello.mp3` and `marcus_story.mp3` are Marcus's voice, a stock ElevenLabs male voice. Each has a `.json` file beside it with the text and one `{ char, start, end }` entry (seconds) per character.
- Sofia, Nova and Nami greet with their own line and voice from `media/samples/`. The tagged text for those lines comes from `media/samples/samples.json`.
- There is no tour recording for Sofia, Nova and Nami, so their tour plays Iris's recording. The page says so when it starts.
- The tour's moves are timed on Iris's recording. Marcus's recording has the same text at a different pace, so each move's time is mapped onto the same character in his timings (`timeMap` in `tour.js`).
- The grid always plays Iris's two recordings.

The recordings in `clips/` are licensed CC BY 4.0, like the models. The code is Apache-2.0. The avatars are fictional characters.

## Files

| File | What it holds |
|---|---|
| `minimal.html` | the minimal page |
| `index.html` | the full demo page |
| `grid.html` | the grid page |
| `avatars.js` | the avatar list, and how the address picks an avatar and a model size |
| `tour.js` | the lines, clip loading, the tour's moves and the head-motion settings, shared by `index.html` and `grid.html` |
| `clips/` | the four recorded lines and their timings |

The pages import `../../viewer/openavatar-viewer.js` and `../../viewer/openavatar-behaviour.js`, and load models from `../../avatars/<id>/`. All URLs are relative, so the example works when the repository is served from a sub-path.

`index.html` and `grid.html` expose a read-only `window.__demo` object (the viewer, the avatar shown, word counts) for the automated test. `minimal.html` exposes the viewer and a word count the same way.

## What was tested

`tests/basic.test.mjs` runs the pages in headless Chromium with software rendering and the tiny models:

```bash
node --test tests/basic.test.mjs
```

It checks that:

- `minimal.html` loads, the mouth is closed before Play, the mouth controls open and close after Play, and the caption grows.
- `index.html` loads Iris, the greeting moves the mouth, the caption highlights one word and moves on, the button turns into Stop and back, the tour fires its first move, and Reset view returns the camera.
- `?avatar=sofia` loads Sofia and plays her own line; the dropdown then swaps to Marcus, updates the hash and plays his recording; `#nami` loads Nami.
- `grid.html` loads all five models, and after Play every face receives word events and moves its mouth while the one shared clip plays.
- No page logs an error.

During development the pages were also looked at in screenshots at 1280x800 and 390x844 (tiny models, and Nova's small model at 1280x800).

Not tested:

- How it sounds. The test has no ears; it reads the viewer's mouth controls and word events.
- Lip-sync accuracy against the audio.
- Real phones and tablets, touch gestures and pinch zoom. The phone layout was only checked as a narrow desktop window.
- Browsers other than Chromium.
- The full models, and the small models other than Nova's.
- The whole 34-second tour. Only its first move is checked by the test; the "eyes wide" moment was seen in one screenshot.
- The idle director, the pointer glance and the drag-and-return behaviour. They are carried over from the original demo unchanged, and no test covers them.
