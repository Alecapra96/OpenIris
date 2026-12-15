# Speech to speech in the browser

A speech model that runs inside the browser tab and drives the avatar. Your voice goes into the model as sound and its
voice comes out as sound. There is no model server: the page is static files, and the visitor's browser downloads the
model's weights from Hugging Face the first time, after a click.

The model is **LFM2.5-Audio-1.5B** by Liquid AI, in 4-bit ONNX files, run by Liquid AI's own browser runner on ONNX
Runtime Web's WebGPU provider, in a worker. It answers in turns: it waits until you stop speaking.

**What was tested.** This folder is a port of a lab page. The lab ran the model for real, on one machine, and the
figures under [Measured](#measured) are the lab's. **Here the model was not run**: no weights were downloaded and no
graphics card was used. The model path (`worker.js` and `vendor/`) is carried over from the lab, which ran it; here only
the page and the wiring were tested, with a stand-in worker in place of the model. See [Tests](#tests).

## Run it

```bash
npm run serve
# then open http://127.0.0.1:8787/examples/in-browser/
```

Any static host works, GitHub Pages included: the page needs no special headers (see
[Cross-origin isolation](#cross-origin-isolation)). On the project's site it is at
<https://mblakemore.github.io/OpenIris/examples/in-browser/>. It must be opened over https or from localhost: browsers
give WebGPU and the microphone to no other page.

The page shows what it is about to download and checks the browser first. Nothing is fetched from the model's host until
you press the button. Then it loads the model, asks for the microphone, and listens. Speak, then wait. Esc, a tap on the
avatar, or your own voice stops the reply.

## What it needs

| | |
|---|---|
| Browser | A desktop browser with WebGPU. The lab used Chromium only. Firefox and Safari were not tried |
| Graphics memory | Roughly 4 GB free. Measured in the lab: 2.0 GB with the model loaded, 2.83 GB at the peak of a three-turn conversation |
| RAM | About 5 GB for the browser (4.4 GB with the model loaded, 5.0 GB at the peak) |
| A fast graphics card | The lab's card only just reached the speed of speech. On a slower one the voice has gaps |
| Download | 2,277,166,298 bytes (2.28 GB), once |
| Disk | The same 2.28 GB, in the browser's storage for the site |

What the page checks before the download, and what it cannot:

- **WebGPU.** No WebGPU, or no graphics adapter behind it: the page says so, the button stays off, and nothing is
  downloaded. A software adapter gets a warning.
- **Memory.** A page cannot see how much graphics memory is free, so that stays a stated requirement. The page does warn
  when the device reports less than 8 GB of RAM (`navigator.deviceMemory`, Chromium only).
- **Storage.** It warns when the browser offers the site less room than the model takes.
- **Cache.** If the model is already in this browser, the button says so and there is no download.

## What is downloaded, and where it is kept

| | |
|---|---|
| Repository | [`LiquidAI/LFM2.5-Audio-1.5B-ONNX`](https://huggingface.co/LiquidAI/LFM2.5-Audio-1.5B-ONNX) on huggingface.co |
| Revision | `62318d95ddf42a65e742cdd6fd33df91874a801d` (pinned in `adapter.js`) |
| Files | The `q4` set. The largest: the decoder's weights (about 1.2 GB), the token embeddings (about 0.5 GB), then the vocoder, the audio encoder, the audio embeddings and the audio detokenizer |
| Size | 2,277,166,298 bytes (2.28 GB), as counted by the lab's page. It took 50 s on the lab's connection |
| Kept in | The browser's Cache Storage for the site, under the name `onnx-models-v1` (the runner falls back to an IndexedDB database, `onnx-model-cache`, where there is no Cache Storage) |

Later visits load the model from there: 5.7 to 5.8 s in the lab. The page has a button that deletes the stored copy.
The files go from huggingface.co straight to the browser; the site that serves the page never sees them.

## License

**The model and the code that runs it are under the LFM Open License v1.0, which is not a permissive license.** It is
shaped like Apache-2.0 but limits commercial use: commercial use is licensed only while you or your legal entity stay
under 10 million US dollars of annual revenue. The text is in
[`vendor/lfm25-audio-demo/LICENSE.txt`](vendor/lfm25-audio-demo/LICENSE.txt); read it before you use this example for
anything commercial. The page says the same before it downloads anything.

That license covers the runner in `vendor/lfm25-audio-demo/` and the weights. The rest of this folder is OpenIris code
under Apache-2.0, ONNX Runtime Web is MIT and Transformers.js is Apache-2.0. [`NOTICES.md`](NOTICES.md) has the sources,
versions, hashes and what was changed. Nothing outside this folder depends on the LFM license.

## Size of this folder

About 30 MB (30.3 million bytes). Nearly all of it is one file, ONNX Runtime's WebAssembly binary
(`vendor/onnxruntime-web/ort-wasm-simd-threaded.jsep.wasm`, 28.4 MB). No file is over 50 MB. The model's weights are not
in the repository.

## Cross-origin isolation

Not needed. Some in-browser models need `SharedArrayBuffer` for WebAssembly threads, which a page only gets when its
server sends COOP and COEP headers, and GitHub Pages cannot send them. This one does not: the worker runs ONNX Runtime
with one WebAssembly thread (`numThreads = 1` in `worker.js`), because the graphics card does the work. The lab ran the
model from a plain static server without those headers.

Checked here, without the model: on a page served without the headers (`SharedArrayBuffer` undefined), the real
`worker.js` loads all its modules, and its build of ONNX Runtime starts and opens a small model on the WebAssembly
provider. The kit's server has an `--isolate` option; this page does not need it.

## Address options

All optional.

| Option | Meaning |
|---|---|
| `avatar=iris\|sofia\|marcus\|nova\|nami` | The face and the persona. Default `iris` |
| `quality=full\|small\|tiny` | The avatar's model. Default: `full` with a mouse, `small` on a touch screen |
| `silence=<ms>` | Silence that ends your turn. Default 600 |
| `bargein=0` | Do not let your voice interrupt the reply |
| `mouth=loudness` | Drive the mouth from loudness only, not from shapes heard in the audio |
| `hint=0` | Do not use the reply text as a hint for the mouth |
| `vad=energy` | A loudness detector in place of Silero VAD |
| `verify=1` | After each reply, compare the streamed audio with the runner's own whole-reply decode (figures in `window.inBrowser.speed`) |
| `ort=<json>` | ONNX session options, for experiments |
| `worker=fake` | A stand-in worker with no model, for the tests: it answers with a fixed sentence and a tone |

## How it works

```
microphone ─► voice-activity detector ─► the whole turn (16 kHz) ─► worker: LFM2.5-Audio on WebGPU
                                                                        │ text, as it is written
                                                                        │ audio (24 kHz), decoded in small chunks
avatar's mouth ◄─ shapes heard in the audio ◄─ player ◄────────────────┘
```

- **`adapter.js`** gives the model the same interface as the voice-to-voice example's adapters, so that example's
  session, player, microphone, captions and mouth are used unchanged (they are imported from `../voice-to-voice/`).
  The model's encoder takes a finished clip, so the adapter collects your audio while you speak and hands it over whole
  when the turn ends.
- **`worker.js`** loads the model with Liquid AI's runner and adds three things. It counts downloaded bytes for the
  progress bar. It decodes the reply's audio in chunks of 6 frames (80 ms each; the first chunk is 3) while the model is
  still generating, so the avatar starts to speak after a few frames and not after the whole reply. And it releases the
  runner's graphics-memory buffers as they are replaced: without that the lab measured 2 GB after loading, 4 GB after
  one reply and 25 GB after three.
- **The player** holds the first sound for 0.4 s, not its usual 0.16 s, because the model only just keeps up with
  speech.
- **Captions** are the model's own text, shown as its audio is heard. There is no transcript of you.
- **An interruption** stops the worker at once, so the model's memory of the conversation ends near what you heard.
- **Stop and Start** keep the model in memory and start a new conversation. Another avatar can be chosen between them
  without loading the model again.
- The page sends no voice setting: every avatar speaks with the runner's default voice.

## Measured

These are the lab's figures, not this folder's. One machine: Ryzen 7 9800X3D, Radeon RDNA 4 with 32 GB, Linux
(Vulkan, RADV), Playwright's Chromium, headless, with hardware WebGPU. The questions were recorded clips played as the
microphone, so the end of speech is exact.

| | Measured |
|---|---|
| Download | 2,277,166,298 bytes, 50 s on that connection; afterwards from the browser's cache |
| Load from the cache | 5.7 to 5.8 s in the worker, about 6 to 7 s from the click to listening |
| End of your speech → first sound | 2.0 to 2.1 s on the first turn, 1.68 to 1.74 s after. That is 0.60 s to decide the turn is over, 0.43 to 0.49 s of model, and 0.65 s of playout (which includes the 0.4 s start buffer) |
| Generation speed | 0.95 to 1.14 times real time over 10 replies of 2.5 to 26 s: 80 ms of speech takes about 70 to 84 ms to make |
| Gaps in the voice | None in 9 turns with the 0.4 s start buffer; one (0.19 s) in the one turn run with 0.16 s |
| Graphics memory, whole card, nothing else on it | 0.27 GB with the page and the avatar, 2.0 GB with the model loaded, 2.83 GB at the peak over three turns (38 s of speech) |
| Browser memory (all its processes) | 1.1 GB with the page only, 4.4 GB loaded, 5.0 GB at the peak |
| Avatar frame rate while the model generates | 60 frames a second, full-quality model |
| Streamed audio against the runner's whole-reply decode | Correlation 0.973 to 0.994, signal-to-noise 12.5 to 19.2 dB over 6 replies |

The answers are a small model's. In the lab it answered "A week consists of seven days. Does that answer your
question?" in one run, and in another run said that Paris is known for "its annual Carnival celebrations".

## Tests

```bash
node --test tests/in-browser.test.mjs
```

The test downloads no weights, runs no model and uses no graphics card. It runs headless Chromium with software
rendering, which offers no WebGPU adapter. It covers:

1. **The folder.** Every file in `vendor/` matches `vendor/manifest.json`; no file is over 50 MB; the license is there
   and the changed runner file says it was changed.
2. **The adapter's messages**, in Node against a fake `Worker`: the load, progress, a turn (your audio handed over as
   one buffer with the instructions), reply text and audio passed on, an interruption (later messages of that reply
   dropped), a new conversation on Start, and a failed load.
3. **The page before the download**, at 1280x800 and 390x844, served from a sub-path: the avatar draws, the notice
   names the repository, the bytes, the host, the license and its revenue limit and what the browser needs; the missing
   WebGPU is reported, the button is off, there are no page errors, and no request leaves the page's own server. Also
   with `navigator.gpu` removed.
4. **The real worker without the model**, on a page that is not cross-origin isolated: its modules load (the runner,
   ONNX Runtime, Transformers.js), and its ONNX Runtime build opens a small model with one thread.
5. **One spoken turn with the stand-in worker** (`worker=fake`): a recorded line is the microphone; the turn is
   detected and sent whole with the persona; the stand-in's text and tone come back; sound reaches the output; the
   mouth moves, driven by the shapes heard in the audio; the latency and speed tables fill; Esc stops the reply and the
   worker; Stop, another avatar and Start reuse the same worker.

**Not tested here:** the model itself. Not the download from Hugging Face, the progress of a real download, the cache,
the "already downloaded" path or the delete button against a real stored model; not the WebGPU found path of the checks;
not the worker's loading, streaming decode or memory handling; not the published page on GitHub Pages. All of the model
path ran in the lab, from a plain static server on localhost, before it was moved here. Two things changed in the move:
the import paths, and the copy of Transformers.js now sits in this folder with its own small `index.js`.

## Known limits

- Run on one machine and one graphics card. Not run on a card with 8 GB, on an NVIDIA or Intel card, on Windows or
  macOS, on a phone, or in Firefox or Safari.
- Speed is the open risk. The lab's card only just reached real time, and much of each step is fixed overhead that
  depends on the processor and the driver as much as on the card. Below real time the voice has gaps; the page inserts
  silence and carries on, the log counts the gaps, and the speed table shows the factor.
- ONNX Runtime's newer WebGPU provider could not run this model's vocoder in the lab, so the older JavaScript-based one
  is used. On WebAssembly alone the model ran at 0.11 times real time.
- The model needs your whole turn before it starts, so it cannot begin to answer while you speak.
- A conversation is bounded by the model's context. Nothing is trimmed; a long one will fail. Stop and Start begin a new
  one.
- Its memory use grows with the conversation. Three turns were measured.
- It is a 1.5B model: answers can be wrong.
- Interrupting by voice on loudspeakers was tested only with synthetic echo, never with real loudspeakers.
- What an interrupted download leaves behind was not tried. From the runner's code, files that finished stay in the
  cache and the unfinished one is fetched again.
- Only English was tried.

## Files

| File | What |
|---|---|
| `index.html`, `in-browser.css` | The page. It uses `../voice-to-voice/style.css` |
| `app.js` | The controls, the notice, one conversation |
| `checks.js` | What the browser has, before the download; deleting the stored model |
| `adapter.js` | The model as an adapter; the pinned repository and revision |
| `worker.js` | The model: loading, turns, streamed audio |
| `vendor/` | Liquid AI's runner, ONNX Runtime Web, Transformers.js; `manifest.json` |
| `test/fake-worker.js` | The stand-in worker for the tests |
| `NOTICES.md` | Licenses, sources, versions, changes |
