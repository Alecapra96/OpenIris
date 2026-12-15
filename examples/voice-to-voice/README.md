# Voice to voice

A spoken conversation with the avatar, with every model on your own machine. You speak, she answers aloud within a second
or two, and you can talk over her.

There are two modes:

| Mode | What runs | What you get |
|---|---|---|
| **Text model with a voice** (`mode=brain`, the default) | LFM3-Audio-2B hears you (speech recognition) and speaks (text to speech). A text model on a second server writes every answer. The lab this was built in used Qwen 4. | The text model's answers, a transcript of what you said, expression tags on her face. First sound 2.6 to 5.4 s after you stop in the lab's run with the audio model on a loaded CPU (see Measured) |
| **Speech to speech only** (`mode=realtime`) | LFM3-Audio-2B alone: audio in, audio out, over a WebSocket | First sound about 1.1 to 1.5 s after you stop. The answers are a 2B model's |

Why "voice to voice with Qwen 4" is built this way: Qwen 4 is a text model, it cannot hear or speak, so a small audio model
does the hearing and the speaking around it and every answer is still the big model's. The speech-to-speech mode drops the
text model: it starts speaking sooner and has no recognition step that can mishear you, but you trade away the big model's
answers, the transcript of your own words, the expression tags and an editable text history (after an interruption the
model is only asked, in a note, to forget what you did not hear).

**What was tested.** This folder is a trimmed port of a lab page. The lab page was run against the real servers, and the
figures under [Measured](#measured) are the lab's. **This port has only been run against mock servers**
(`test/mock-servers.mjs`) in headless Chromium: it has not been run against LFM3-Audio, Qwen or any other real model. The
code that talks to the servers is the lab's with the parts this example does not need taken out.

## Set-up from nothing

### 1. llama.cpp

Both servers are `llama-server` from mainline [llama.cpp](https://github.com/ggml-org/llama.cpp) (MIT). The audio model
needs a recent build: one whose `llama-server` has the `/v1/realtime` WebSocket, `POST /v1/audio/speech` and the
`--tts-voice` option. The lab used commit `d317870`, built with the Vulkan backend on Linux:

```bash
git clone https://github.com/ggml-org/llama.cpp && cd llama.cpp
cmake -B build -DGGML_VULKAN=ON          # or -DGGML_CUDA=ON, -DGGML_METAL=ON; plain `cmake -B build` for the CPU only
cmake --build build --config Release -j --target llama-server
# the program is build/bin/llama-server
```

Only the Vulkan build (on an AMD Radeon) and the same build run on the CPU were used in the lab. The Vulkan build needs
the Vulkan SDK's headers, SPIRV-Headers included.

### 2. The audio model: LFM3-Audio-2B

From the Hugging Face repository `LiquidAI/LFM3-Audio-2B-GGUF`. You need the model and its projector, of the same
quantisation:

| File | Size |
|---|---|
| `LFM3-Audio-2B-Q8_0.gguf` | 1,846,236,704 bytes (1.85 GB) |
| `mmproj-LFM3-Audio-2B-Q8_0.gguf` | 303,811,840 bytes (304 MB) |
| `LFM3-Audio-2B-Q4_K_M.gguf` (smaller alternative) | 1,099,626,016 bytes (1.10 GB) |
| `mmproj-LFM3-Audio-2B-Q4_K_M.gguf` | 172,418,048 bytes (172 MB) |

```bash
huggingface-cli download LiquidAI/LFM3-Audio-2B-GGUF \
  LFM3-Audio-2B-Q8_0.gguf mmproj-LFM3-Audio-2B-Q8_0.gguf LICENSE --local-dir models/lfm3-audio
```

**License: LFM Open License v1.0, which is not a permissive license.** It is shaped like Apache-2.0 but has a
commercial-use limit: commercial use is licensed only while you or your legal entity stay under 10 million US dollars of
annual revenue. Read the `LICENSE` file in the model repository before you use the model for anything commercial. The
model is not part of this repository; nothing here is under that license.

Start it on a GPU (port 8900):

```bash
llama-server -m models/lfm3-audio/LFM3-Audio-2B-Q8_0.gguf --mmproj models/lfm3-audio/mmproj-LFM3-Audio-2B-Q8_0.gguf \
  --host 127.0.0.1 --port 8900 -ngl 99 -np 1 -c 32768 --temp 0 \
  --tts-voice female --tts-lang en --offline --no-webui
```

or on the CPU, when the GPU is full of the text model (8 threads, a smaller context):

```bash
llama-server -m models/lfm3-audio/LFM3-Audio-2B-Q8_0.gguf --mmproj models/lfm3-audio/mmproj-LFM3-Audio-2B-Q8_0.gguf \
  --host 127.0.0.1 --port 8900 --device none -ngl 0 -t 8 -np 1 -c 16384 --temp 0 \
  --tts-voice female --tts-lang en --offline --no-webui
```

These are the lab's two command lines. On a machine with more than one GPU the lab also passed `--device Vulkan1` to pick
the discrete card (`llama-server --list-devices` shows the names). `curl http://127.0.0.1:8900/health` answers 503 while
the model loads and 200 when it is ready. `--tts-voice` is the server's default voice; the page asks for `female` or
`male` itself, per avatar.

### 3. The text model (for the default mode)

Any server with an OpenAI-style `POST /v1/chat/completions` that streams. The lab used **Qwen4-35B-A3B** on
`llama-server`, port 8080, on the GPU, started like this (the `UD-Q6_K_XL` quantisation, a two-part GGUF, with its
`mmproj-F16.gguf`):

```bash
llama-server -m models/Qwen4-35B-A3B-UD-Q6_K_XL-00001-of-00002.gguf \
  --mmproj models/mmproj-F16.gguf --no-mmproj-offload \
  -ngl 999 -ot per_layer_token_embd=CPU \
  --spec-type draft-mtp --spec-draft-n-max 4 \
  --ctx-size 32768 --parallel 1 --kv-unified --cache-reuse 256 \
  --flash-attn on --cache-type-k q8_0 --cache-type-v q8_0 \
  --temp 1.0 --top-p 0.95 --top-k 20 --min-p 0.00 \
  --reasoning on --jinja --host 127.0.0.1 --port 8080
```

That is the command the lab's Qwen server ran with, apart from the file paths and the address (it listened on all
interfaces; `127.0.0.1` keeps it on this machine). It needs a recent llama.cpp build. `--reasoning on` leaves reasoning
available on the server; the page switches it off for each request, as described below. The image projector
(`--mmproj`) is not used by this example and can be left out. A smaller model works the same way:

```bash
llama-server -m models/<your-text-model>.gguf --host 127.0.0.1 --port 8080 -ngl 99 -c 8192 -np 1
```

For the model's license and download, check its model card.

The page sends `chat_template_kwargs: { "enable_thinking": false }` with every request, which is how llama.cpp switches
a Qwen model's reasoning off (reasoning text would add seconds before the first word). A server that refuses the field
with a 400 is asked again without it. The "Let the text model think" option leaves the field out.

### 4. Memory

From the lab's measurements (Vulkan, one slot):

| What | Graphics memory |
|---|---|
| LFM3-Audio-2B Q8_0 (model and projector, measured with an 8k context) | 2.7 GB |
| LFM3-Audio-2B Q4_K_M | 1.9 GB |
| Qwen4-35B-A3B at 6 bits | nearly fills a 32 GB card (not measured more exactly) |

Do not put LFM3 on a GPU that another model already fills: there it made speech at 0.65 times real time, which is
unusable. Run it on the CPU instead (second command above): 1.06 times real time over the WebSocket, 1.5 to 1.7 times
for `/v1/audio/speech`, measured on 8 threads of a Ryzen 7 9800X3D. That is only just fast enough, so other load on the
machine shows at once. The page itself downloads an avatar (4 to 49 MB) and 17 MB for turn detection.

### 5. The page

The page reaches the model servers through the kit's static server, which passes two paths on to them, so everything is
one origin:

```bash
node scripts/serve.mjs --base / --proxy /lfm3=http://127.0.0.1:8900 --proxy /brain=http://127.0.0.1:8080
```

Open <http://127.0.0.1:8787/examples/voice-to-voice/>, press **Start**, allow the microphone and speak. Use Chrome or
another Chromium browser (nothing else was tried). Esc, the Interrupt button or a tap on the avatar stops her; so does
speaking over her.

- **Whoever can reach the static server can use the proxied model servers.** It listens on 127.0.0.1 unless you change
  `--host`; keep it as private as the model servers should be.
- **Speech-to-speech mode connects directly** to `ws://127.0.0.1:8900/v1/realtime`: `scripts/serve.mjs` passes on GET,
  HEAD and POST but not WebSocket upgrades (checked: a WebSocket through `/lfm3` fails). So that mode needs the browser
  on the machine that runs the audio model, or a `wss://` address you provide. It needs no proxy and no text model:
  `node scripts/serve.mjs --base /` and `.../examples/voice-to-voice/?mode=realtime`.
- **Without the proxy** the default mode works with direct addresses too:
  `?lfm3=http://127.0.0.1:8900&brain=http://127.0.0.1:8080`. `llama-server` needs no extra flag for that: its default
  is `--cors-origins *`. (If you start it with `--tools`, `--agent` or an MCP option, that default becomes `localhost`
  and you have to pass `--cors-origins` yourself.) A page served over https can only reach `http://` and `ws://` on
  127.0.0.1 or localhost, not on another machine.

To see the page work with no model and no GPU, use the mock (a fixed transcript, a fixed answer, a tone for a voice):

```bash
node examples/voice-to-voice/test/mock-servers.mjs --port 8900
node scripts/serve.mjs --base / --proxy /lfm3=http://127.0.0.1:8900 --proxy /brain=http://127.0.0.1:8900
```

## Other servers and protocols

The Mode menu has three more entries, for speech models that take the turns themselves ("full duplex"): the page sends
the microphone all the time and the model decides when to speak. [SERVERS.md](SERVERS.md) says what each server is, where
its weights come from, how the lab started it, and what was measured.

| `mode` | Server | What its code has met |
|---|---|---|
| `dialogue-sophon` | Sophon-Realtime v2 29B behind a small WebSocket bridge ([`servers/sophon_bridge.py`](servers/sophon_bridge.py)). Good answers, 2 to 5 s to the first sound in the lab, 24 GB of graphics memory | run against a real server in the lab |
| `dialogue-haru` | Haru-4B on speech.cpp. Frame-by-frame duplex in real time; a research model whose answers are unreliable | run against a real server in the lab |
| `realtime-duplex` | llama.cpp's `/v1/realtime` with a model that speaks while it listens. The lab had no such model | only ever run against a mock |

"In the lab" means the lab's page. In this repository all three have only been run against the mock, like the two main
modes. The menu on the page says the same beside each entry.

- The address is the **Full-duplex server** field under Servers, or `server=<ws address>` in the page's address. Its
  default is the address SERVERS.md starts that server on. The page connects directly, without the static server's proxy.
- In these modes there is no turn decision of the page's, so the latency read-out is one figure, and "Turn ends after"
  and "Interrupt by voice" do nothing: the model hears you and decides. Esc, the button and a tap silence the page at
  once. Only the llama.cpp form can also be told to stop; Sophon's reply is muted until it is over and Haru is muted
  until it pauses.
- Sophon and Haru choose their voice when the server starts, so the Voice menu does not apply to them. Haru is sent a
  character card made from the avatar's name and the persona box, not the prompt itself.
- Use headphones: these servers hear the microphone all the time.

Added files: `adapters/dialogue.js` (Sophon bridge and Haru), `adapters/duplex.js` (llama.cpp's full-duplex form),
`adapters/index.js` (the menu entries), `duplex-session.js` (a conversation in which the model takes the turns),
`servers/sophon_bridge.py` and `servers/ws_relay.py` (the lab's two helper scripts; they need Python packages and were
not run from this repository). The mock serves all three: `node examples/voice-to-voice/test/mock-servers.mjs` prints
their addresses.

```bash
node --test tests/voice-to-voice-protocols.test.mjs      # from the repository root
```

One spoken turn per protocol against the mock, in headless Chromium: what the server is sent first (the bridge: a system
prompt; Haru: a character card at 24 kHz; llama.cpp: a session with no `output_modalities`), the microphone streamed all
the time, a reply heard with a moving mouth and a caption, the reply ending by itself, the one-figure latency, hanging
up, and Esc during a reply in the llama.cpp form. Not tested: any real server from this repository, the engine's `stop`
message arriving in the page, Esc with Sophon or Haru, echo.

## Address options

All optional. The panel on the page has the same settings.

| Option | Meaning | Default |
|---|---|---|
| `mode` | `brain` (text model with a voice) or `realtime` (speech to speech only) | `brain` |
| `avatar` | `iris`, `sofia`, `marcus`, `nova`, `nami` | `iris` |
| `quality` | `full` (about 45 MB), `small` (28 MB), `tiny` (4 MB) | `full` with a mouse, `small` on touch screens |
| `lfm3` | the audio model's http address, for `brain` mode | `/lfm3` on the page's own server |
| `brain` | the text model's http address (with or without `/v1`) | `/brain` on the page's own server |
| `model` | the model name sent to the text model's server | none (llama-server serves one model) |
| `think` | `1`: the text model may reason before it answers | off |
| `realtime` | the audio model's WebSocket address, for `realtime` mode | `ws://127.0.0.1:8900/v1/realtime` |
| `voice` | `female` or `male` (the two voices LFM3-Audio has) | the avatar's own (Marcus: `male`) |
| `silence` | milliseconds of silence that end your turn, 200 to 2000 | `600` |
| `bargein` | `0`: speaking over her does not stop her (the microphone is closed while she speaks) | `1` |
| `mouth` | `visemes` (shapes from the audio) or `loudness` | `visemes` |
| `vad` | `silero` or `energy` (turn detection, below) | `silero` |
| `hint` | `0`: the reply text is not used as a hint for the mouth shapes | `1` |
| `autostart` | `1`: start without the click, where the browser allows audio without one | off |

An API key for the text model's server can be typed into the page (Servers). It is kept in the tab's memory, sent as
`Authorization: Bearer`, and never stored.

## How it works

```
microphone → capture worklet (16 kHz frames) → Silero VAD → turn detector ─→ adapter ─→ model server(s)
reply PCM (24 kHz) + text ─→ player:  chunks → mix ──→ 120 ms delay → fade → speakers
                                                └→ viseme worklet + the viewer's loudness driver → the mouth
```

- **Turn detection** is the page's: neither mode has any on the server. Silero VAD v5 runs in a worker on ONNX Runtime
  Web (both vendored here, about 17 MB, see [NOTICES.md](NOTICES.md)). 0.6 s of silence ends your turn. If the model
  cannot load, a loudness detector takes over and the page says so.
- **The default mode starts before your turn is over.** At the first 0.2 s pause, recognition, the text model and the
  first sentence's voice start on what you have said. If you go on speaking, that work is thrown away. Nothing is played
  before the turn is called.
- **One sentence at a time.** The text model's answer is cut into sentences as it streams; each goes to
  `POST /v1/audio/speech` when the one before has finished (the audio server has one slot), and its PCM is played as it
  arrives.
- **Holding lines.** "Let me think.", "One moment.", "Hmm, let me see." and "Just a second." are synthesised when you
  press Start. If no sentence is on its way to the voice 1.5 s after your turn ended, one is played. Never in two turns
  running, and never in the text history.
- **Look-ahead.** The mouth drivers listen at the mix, 120 ms before the sound is heard, so shapes are ready on time.
  The mouth is the viewer's loudness driver, coloured by HeadAudio's audio-to-viseme classifier (rounded lips, spread
  lips, lips shut on p/b/m).
- **Why not the aligner in the default mode.** The reply text is known per sentence, and `viewer/openavatar-align.js`
  could turn text and audio into exact timings. But it needs a sentence's whole audio before the sentence starts, and
  the audio is streamed and played as it comes; waiting would add the length of each sentence's synthesis to the delay.
  So both modes use the audio-driven mouth. The text is used for the captions and as a weak hint for which mouth shapes
  are likely (`hint=0` turns the hint off).
- **Captions.** The text comes ahead of its audio and without timings. Each piece is shown when the audio that had
  arrived with it has been heard, never faster than 22 characters a second. After an interruption the caption keeps what
  was heard and ends in "—".
- **Interrupting.** Esc, the button and a tap are immediate: the sound fades in 70 ms and queued audio is dropped. By
  voice: while she speaks, her own voice reaches the microphone, so speech only counts as an interruption when it is at
  least 1.8 times as loud as her voice has been there, for 0.38 s out of 0.54 s (`barge.js`). With headphones it is
  surest.
- **History is what was heard** (default mode). The page keeps the text history. After an interruption it keeps the
  sentences that were played in full and the cut one up to an estimate of where it stopped, marked with "—". At most 40
  turns or 6,000 words are sent.
- **After an interruption in speech-to-speech mode** the server still has the whole generated reply in its context and
  no way to cut it. The page sends a text note with the next turn: "(Your previous reply was cut off after: “…”. The
  user did not hear the rest.)". It also counts how full the server's context is and opens a fresh session at 80 %.
- **Persona.** `personas.js` has a short system prompt per avatar: the name, one line of character, "one to three short
  spoken sentences, no markdown". You can edit it on the page before Start. In the default mode the page adds how to
  write for a voice and the expression tags (`[smile]`, `[nod]`, `[curious]` and the rest of the behaviour module's
  list). A tag is taken out of the sentence before the voice gets it and is performed when its place in the reply is
  heard, at most three a reply. In speech-to-speech mode there are no tags (the model would say them aloud), and the
  prompt ends with the line LFM3 needs: "Respond with interleaved text and audio."
- **Latency read-out.** From the end of your speech (the last frame the detector called speech) to her first sample in
  your ear, split into turn decision (the silence waited), model (from the end of the turn to the first reply audio
  arriving) and playout (0.16 s start buffer + 0.12 s look-ahead + the device's output latency).

## Measured

These are the lab's figures, from the lab page against the real servers. This port has not been measured.

One machine: Ryzen 7 9800X3D, 60 GB RAM, Radeon (RDNA 4) with 32 GB, Linux, llama.cpp `d317870` with Vulkan. The browser
was headless Chromium with software rendering, on the same machine. The questions were recorded clips played as the
microphone, so "end of speech" is exact. Playout is always 0.41 s there: 0.16 s start buffer + 0.12 s look-ahead +
0.128 s output latency reported by headless Chromium (a real output device is usually 0.01 to 0.05 s).

**Speech to speech only, LFM3-Audio-2B Q8_0 on the GPU:** end of speech → first sound **1.11 to 1.17 s** over 11 turns
= 0.60 turn decision + 0.10 to 0.15 model + 0.41 playout. Replies were generated at about 5 times real time, with no
underruns. On the server alone: first audio 0.08 to 0.13 s after the last audio chunk, 5.5 times real time.

**Speech to speech only, LFM3 on the CPU (8 threads):** four turns, **1.45 to 1.55 s** = 0.6 turn decision + 0.44 to
0.54 model + 0.41 playout.

**Text model with a voice: LFM3 Q8_0 on the CPU (8 threads), Qwen4-35B-A3B at 6 bits on the GPU, through `--proxy`.**
The machine was busy with unrelated jobs (load average 15 to 18), which slows the CPU model: read these as figures for a
loaded machine. One conversation of 10 answered turns, in milliseconds:

| Question (as recognised) | Recognition | Text model, first sentence | Voice, first audio | End of speech → her answer heard | Holding line heard at |
|---|---|---|---|---|---|
| What is the capital of France and what is it famous for? | 1988 | 802 | 578 | 3990 | 1929 |
| What time is it? (answered with a tool) | 652 | 845 | 513 | 2639 | |
| Tell me a long story about a lighthouse keeper and a storm. | 1530 | 874 | 855 | 3880 | 1916 |
| Wait, stop! How many days are in a week? (spoken over the story) | 1133 | 635 | 604 | 3000 | 1913 |
| I missed that. What was the last thing you said? | 1118 | 794 | 592 | 5374 | |
| How many days are there in a week? | 935 | 469 | 576 | 2610 | 1915 |
| What is the capital of France? | 781 | 898 | 520 | 2816 | |
| How big are worlds in Minecraft? | 1425 | 344 | 834 | 3200 | 1911 |
| Please remember that my favorite color is green. (answered with a tool) | 1045 | 330 | 724 | 4332 | |
| What is my favorite color? | 735 | 1639 | 2129 | 5130 | 1913 |

"End of speech → her answer heard" includes the 0.6 s turn decision and 0.41 s of playout; where a holding line was
played it is the answer after the line. Recognition and the text model start about 0.39 s before the turn is called. The
two rows above 5 s without a holding line are replies the player held back to play a phrase at a time, because the voice
was being made slower than real time just then (0.74 to 0.9 times; it needs more than 1). All ten questions were
recognised correctly. Four replies were cut by the next question, and the history kept only the heard part each time.
The lab page had tools (a clock, notes) that this example leaves out; two of the rows used them.

Not measured in the lab: the default mode with LFM3 on a GPU of its own. On the server alone, warm recognition took 0.32
to 0.37 s on the CPU, and `/v1/audio/speech` gave its first audio after about 0.9 s on the CPU.

## Tests

```bash
node --test tests/voice-to-voice.test.mjs      # from the repository root
```

Headless Chromium with software rendering, the tiny models, Chromium's fake microphone playing the first two sentences
of `media/samples/iris.wav`, and `test/mock-servers.mjs` standing in for both servers. It checks:

- default mode, one turn: Silero detects the turn; the recogniser is sent the whole turn as a WAV; the transcript and
  the reply caption appear; the expression tag is performed and not shown or spoken; there is sound at the output and
  the mouth moves; the viseme worklet classifies frames; the latency read-out fills in and its parts add up; the text
  model is sent the persona with thinking off; Esc gives silence and a shut mouth, and the caption and the history keep
  only what was heard; no page errors;
- default mode with a slow text model, another avatar and the loudness detector: a holding line is spoken first and
  stays out of the history; the avatar's persona and voice are the ones sent;
- speech-to-speech mode over a real WebSocket to the mock: the session settings, a turn, caption, sound, mouth,
  latency, and a tap that stops her;
- the pure parts: what was heard of a cut reply, the history, tag clean-up, the sentence splitter, address handling.

Not tested: any real model server; interrupting by voice (the gate in `barge.js` was unit-tested in the lab, with
synthetic echo, and is unchanged); a second turn after an interruption; the context guard; direct addresses in the
default mode; any browser but Chromium; a phone (screenshots at a phone-sized viewport only).

## Known limits

- **Echo with loudspeakers is untested.** Every automated run, here and in the lab, used a file as the microphone. The
  voice-interruption gate has only met synthetic echo. Use headphones if she interrupts herself or cannot be interrupted.
- The voice gate needs 1.5 s of her speech before it can work, so in the first moments of the first reply only Esc, the
  button and a tap stop her.
- A holding line is played whenever the answer is not on its way 1.5 s after your turn. On a loaded CPU that is most
  turns, short answers included.
- The cut point inside an interrupted sentence is estimated from the sentence's length and the time played.
- Speech-to-speech mode: the note after an interruption is a request to a 2B model, not a change to its context. A
  fresh session (at 80 % of the context) forgets everything but a note of her last replies. A burst of sound that the
  detector later rejects stays in the server's input buffer ahead of the next turn. The model ignores "one to three
  sentences" when asked for a story, and the first turn with a persona can be odd.
- LFM3-Audio's voice chat is English only (its model card), and it has two voices and no cloning.
- The audio server has one slot: two pages at once queue behind each other.
- A GPU that goes to sleep when idle can add 1.5 to 4 s to the first request after a pause (seen in the lab on a card
  with runtime power management).
- No tools, no memory between page loads, no switching avatar inside a conversation: changing the avatar reloads the page.

## Files

| File | What it is |
|---|---|
| `index.html`, `style.css`, `app.js` | the page |
| `personas.js`, `stage.js` | the five personas; the viewer and the behaviour module on the page |
| `session.js` | the conversation: states, turn-taking, captions, the latency figures |
| `adapters/brain.js` | default mode: recognition, the text model (streamed), one sentence of voice at a time, holding lines, history |
| `adapters/realtime.js` | speech-to-speech mode: the `/v1/realtime` WebSocket, the note after an interruption, the context guard |
| `mic.js`, `capture-worklet.js`, `segmenter.js`, `vad.js`, `vad-worker.js` | microphone, 16 kHz frames, turn detection |
| `player.js`, `resample.js`, `pcm.js` | streamed playout with the look-ahead delay; sample-rate conversion; PCM helpers |
| `visemes.js`, `viseme-core.js`, `viseme-worklet.js` | mouth shapes from the reply audio |
| `barge.js`, `splitter.js` | the voice-interruption gate and the context guard; the sentence splitter |
| `vendor/`, `NOTICES.md` | Silero VAD, ONNX Runtime Web, HeadAudio and their licenses |
| `test/mock-servers.mjs` | the mock of both servers |

Nothing here imports from outside this folder except `../../viewer/` and `../../avatars/`.
