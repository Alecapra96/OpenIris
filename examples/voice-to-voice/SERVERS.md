# The model servers

The speech models this example can talk to, how the lab this example comes from ran each one, and what it measured.
The page's two main modes need only the first. The other two are servers that take the turns themselves ("full duplex");
the page reaches them through the three extra entries of its Mode menu.

| Server | Kind | Page mode | Address | Graphics memory | First sound after you stop | In short |
|---|---|---|---|---|---|---|
| [LFM3-Audio-2B](#lfm3-audio-2b-on-llamacpp) on llama.cpp | turn by turn | `brain`, `realtime` | `ws://127.0.0.1:8900/v1/realtime` (and http on the same port) | 2.7 GB (Q8_0), 1.9 GB (Q4_K_M) | 0.08 to 0.13 s at the server; 1.1 to 1.2 s in the page | Fast, good short answers. Custom license with a commercial limit |
| [Sophon-Realtime v2 29B](#sophon-realtime-v2-29b-with-a-websocket-bridge) with a bridge | full duplex: its engine takes the turns and handles interruptions | `dialogue-sophon` | `ws://127.0.0.1:8904/` | 24.1 GB | 2.1 to 3.6 s at the server; 2.6 to 4.6 s in the page | Best answers, slow to start speaking. Apache-2.0 |
| [Haru-4B](#haru-4b-on-speechcpp) on speech.cpp | full duplex, frame by frame | `dialogue-haru` | `ws://127.0.0.1:8901/v1/dialogue` | 6.4 GB | 0.02 to 0.4 s at the server, when it answers; 1.14 s in the page for the one answer it gave | Real-time duplex timing. A research model: its answers are unreliable. Apache-2.0 |
| A full-duplex model on llama.cpp's `/v1/realtime` | full duplex | `realtime-duplex` | `ws://127.0.0.1:8900/v1/realtime` | | | [No such model was run](#llamacpps-full-duplex-form-never-run). The page's code for it has only met a mock |

**What was and was not run.** Everything below was done in the lab, with the lab's page, on one machine: Ryzen 7 9800X3D,
60 GB RAM, one Radeon (RDNA 4) with 32 GB, Linux, the Vulkan backend for every model. Nothing was run on an NVIDIA card,
on Windows or on macOS. **This repository's page has been run against none of these servers**, only against the mock in
`test/mock-servers.mjs`; its adapters are the lab's code with imports changed. The command lines are the lab's, with file
paths made generic.

All servers listen on 127.0.0.1. A page served over https can open `ws://` only to 127.0.0.1 or localhost of the machine
the browser runs on; for another machine you need `wss://` (see [From another machine](#from-another-machine)).

Use headphones with the full-duplex servers, or make sure the browser's echo cancellation is on: they hear the microphone
all the time, their own voice included.

## LFM3-Audio-2B on llama.cpp

Turn by turn: you speak, the page decides you have finished, the model answers. [README.md](README.md) has the complete
set-up (build, download, both command lines, the text model beside it). This section adds the protocol and the server's
own measurements.

- **What:** LiquidAI's LFM3-Audio-2B, a model and a projector of the same quantisation, on mainline
  [llama.cpp](https://github.com/ggml-org/llama.cpp) (MIT), commit `d317870`, Vulkan build.
- **Weights:** Hugging Face `LiquidAI/LFM3-Audio-2B-GGUF`: `LFM3-Audio-2B-Q8_0.gguf` + `mmproj-LFM3-Audio-2B-Q8_0.gguf`
  (or the two `Q4_K_M` files).
- **License:** LFM Open License v1.0. Not a permissive license: commercial use is licensed only while you or your legal
  entity stay under 10 million US dollars of annual revenue. Read the `LICENSE` in the model repository.
- **Start:**

  ```bash
  llama-server -m models/lfm3-audio/LFM3-Audio-2B-Q8_0.gguf --mmproj models/lfm3-audio/mmproj-LFM3-Audio-2B-Q8_0.gguf \
    --host 127.0.0.1 --port 8900 -ngl 99 -np 1 -c 32768 --temp 0 \
    --tts-voice female --tts-lang en --offline --no-webui
  ```

  On the CPU: replace `-ngl 99` with `--device none -ngl 0 -t 8` and use `-c 16384`. With more than one GPU the lab also
  passed `--device <name>` to pick the card (`llama-server --list-devices`). `GET /health` answers 503 while it loads.
- **Memory:** 2.7 GB of graphics memory with Q8_0 (model and projector, measured with an 8k context, one slot); 1.9 GB
  with Q4_K_M.
- **Origin:** any page origin is accepted (llama-server's default `--cors-origins *`).

### Protocol in brief

JSON text frames on `/v1/realtime`, shaped like OpenAI's Realtime API. Audio both ways is base64 PCM16 mono.

```
<< session.created      audio.input.format.rate 16000, audio.input.turn_detection null, audio.output rate 24000, voice "female"
>> session.update       { session: { instructions, output_modalities: ["text","audio"], audio: { input: { format: { type: "audio/pcm", rate } } } } }
<< session.updated
>> input_audio_buffer.append { audio }        as the user speaks
>> input_audio_buffer.commit
>> response.create
<< response.created
<< response.output_text.delta  x6             six text tokens ...
<< response.output_audio.delta x12            ... then the 0.96 s of audio that says them (80 ms each; the first 60 ms)
   ... repeated; when the text is finished only audio deltas follow
<< response.done        status "completed", usage { output_tokens }
```

- **No turn detection on the server.** The page ends the turn with `commit` and `response.create`.
- **Rates:** input 16000 Hz by default, any rate from 8000 to 192000 after `session.update` (the server resamples;
  24000 was tried). Output is always 24000 Hz.
- **Text runs far ahead of the audio.** The reply is generated at about 5.5 times real time, so for a 10 s reply all
  the text has arrived after about 1.5 s. Show each piece when its audio is heard, not when it arrives.
- **Persona:** `instructions` in `session.update`, with `Respond with interleaved text and audio.` as its last line.
  Without instructions the model repeats the question back.
- **Always send `output_modalities: ["text","audio"]`.** Left out, one turn in two came back as text only with a custom
  persona.
- **Voice:** `female` or `male`, per session (`session.update { session: { audio: { output: { voice } } } }`) or
  server-wide (`--tts-voice`). No cloning. English only for voice chat, by the model card.
- **Typed turns:** `conversation.item.create` with a user `message` of `input_text` parts, then `response.create`.
- **Interruption:** `response.cancel` is answered within 24 ms by `response.done` with `status: "cancelled"`; 0.24 s of
  audio already made still arrived. Because a reply of up to about 10 s is fully generated within 2 s, an interruption
  usually finds nothing left to cancel: the page must stop its own playback.
- The same port serves plain HTTP for the page's default mode: recognition (`POST /v1/chat/completions`, system message
  `Perform ASR in English.`, the turn as an `input_audio` WAV part; about 12.5 prompt positions per second of audio),
  speech (`POST /v1/audio/speech` with `{ input, voice, response_format: "pcm", stream: true }` gives
  `audio/pcm;rate=24000`), and `GET /props` (the context size, `default_generation_settings.n_ctx`).

### Measured at the server

Q8_0 on the GPU, questions streamed at the pace of speech in 100 ms chunks. Times run from the last audio chunk sent.

| Question | First text | First audio | Reply audio | Until `response.done` | Speed |
|---|---|---|---|---|---|
| "What is the capital of France, and what is it famous for?" (3.7 s) | 0.053 s | 0.093 s | 9.92 s | 1.81 s | 5.5 times real time |
| "Can you give me three tips for getting a good night's sleep?" (3.9 s) | 0.089 s | 0.128 s | 15.12 s | 2.77 s | 5.5 |
| "How many days are there in a week?" (2.2 s) | 0.049 s | 0.089 s | 4.24 s | 0.79 s | 5.4 |

The audio is taken in while it arrives, which is why the reply starts at once. Q4_K_M: first audio 0.08 to 0.2 s, 4.4 to
4.7 times real time. The replies, as a speech recogniser (Whisper) heard them: "The capital of France is Paris and it's
famous for landmarks like the Eiffel Tower and world-class art when cuisine. Want to know anything else about Paris?" /
"Stick to a regular bedtime and wake time even on weekends. Keep your bedroom pool, dark and quiet, and turn off screens
at least an hour before bed. Avoid caffeine or heavy meals late in the evening so your body can wind down. Do any of
these sound doable for you?" / "There are seven days in a week. Do you need anything else?"

| Where it runs | Speed of reply audio |
|---|---|
| A GPU to itself | 5.5 times real time |
| A GPU shared with a model that fills the card | 0.65 times: slower than speech, unusable |
| CPU, 8 threads | 1.06 times on `/v1/realtime`; `/v1/audio/speech` 1.5 to 1.7 times with first audio after about 0.9 s; recognition 0.32 to 0.37 s warm |

In the lab's page (`realtime` mode, Q8_0 on the GPU): end of speech to first sound heard 1.11 to 1.17 s over 11 turns =
0.60 s turn decision + 0.10 to 0.15 s model + 0.41 s playout.

### Known limits

- No turn detection on the server, and no way to cut unheard speech out of its context: it keeps the whole generated
  reply even when it was cancelled or never played. There is no `conversation.item.truncate`, no assistant items and no
  delete. A user text item joins the user turn that the next audio belongs to and does not start a reply; the page uses
  one to say where a reply was cut. It must be sent after the cancelled response's `response.done`.
- A conversation that outgrows the context ends with the error "the conversation does not fit in the context", and
  `usage` reports output tokens only (one per text token and one per 80 ms of audio). The page counts and starts a fresh
  session at 80 %.
- The first turn with a persona can be odd (it greeted and repeated the question instead of answering).
- One slot: a second session at the same time queues. Three turns of context were tried at the server.

## Sophon-Realtime v2 29B with a WebSocket bridge

Full duplex with good answers. The model's own engine decides when you have finished, thinks while it speaks, and stops
when you cut in.

- **What:** two `llama-server` processes built from a patched llama.cpp, plus the model repository's Python `engine.py`.
  The "brain" is `DuplexJev-27B` with an audio projector (it hears); the "talker" is `Sophon-TTS-Flash` with its
  projector (it speaks).
- **Weights:** Hugging Face `adventists-ai/Sophon-Realtime-v2-29B-GGUF`. The lab used `DuplexJev-27B-Q4_K_M.gguf`
  (16.7 GB), `mmproj-DuplexJev-27B-audio-F16.gguf` (0.79 GB), `Sophon-TTS-Flash-Q8_0.gguf` (1.85 GB) and
  `mmproj-Sophon-TTS-Flash-F16.gguf` (0.84 GB), with `engine.py`, `tokenizer/`, `patches/` and the system prompts from
  the same repository.
- **License:** Apache-2.0 (the repository's `LICENSE`; its card says the base models are Apache-2.0 too). llama.cpp is
  MIT.
- **Install:**
  1. llama.cpp at commit `4f9c6e7` with the repository's `patches/llama.cpp-sophon.patch` applied, built with the
     Vulkan backend like the build in the README. Read the patch before you apply it: it changes the audio projector
     graph, the streaming of the speech decoder and context checkpointing in the server, and reads `QWEN3TTS_*`
     environment variables. It is tied to that one commit, so this is a second build beside the one for LFM3. The lab
     did not keep its exact build commands.
  2. A Python environment with `numpy`, `soundfile`, `scipy`, `transformers` (for the tokenizer only) and `websockets`.
     No PyTorch.
  3. The bridge, [`servers/sophon_bridge.py`](servers/sophon_bridge.py). The engine only knows local audio devices and
     WAV files; the bridge feeds it what arrives on a WebSocket and sends back what it would have played. It adds no
     logic of its own. (The model family's own OpenAI-Realtime-compatible endpoint exists only in its vLLM release, not
     in the GGUF one.)
- **Start** (three processes; about 35 s until all are ready):

  ```bash
  # the brain, port 8902
  llama-server -m models/sophon/DuplexJev-27B-Q4_K_M.gguf --mmproj models/sophon/mmproj-DuplexJev-27B-audio-F16.gguf \
    --host 127.0.0.1 --port 8902 -c 32768 -np 2 -ngl 999 -fa on -cms 0 -ctxcp 64 --no-webui --offline

  # the talker, port 8903
  QWEN3TTS_SPEAKER=chelsie QWEN3TTS_FIRST=0 QWEN3TTS_DYN_FIRST=8 QWEN3TTS_DYN_STEP=10 \
  llama-server -m models/sophon/Sophon-TTS-Flash-Q8_0.gguf --mmproj models/sophon/mmproj-Sophon-TTS-Flash-F16.gguf \
    --host 127.0.0.1 --port 8903 -c 8192 -np 2 -ngl 999 --no-webui --offline

  # the bridge, port 8904, once both answer 200 on /health
  HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1 python examples/voice-to-voice/servers/sophon_bridge.py --root models/sophon \
    --port 8904 --brain http://127.0.0.1:8902 --voice-url http://127.0.0.1:8903
  ```

  `llama-server` here is the patched build. With more than one GPU the lab also passed `--device <name>` to both.
  Then open the page with `?mode=dialogue-sophon`.
- **Memory:** 24.1 GB of graphics memory with these files (brain context 32768, two slots); the model card's 36 GB is
  with the BF16 talker on CUDA or Metal. Main memory: brain 8.9 GB, talker 3.0 GB, bridge 0.2 GB. Nothing was offloaded
  to the CPU. The model card says "Not yet run on ROCm or Vulkan"; in the lab both servers loaded fully on the GPU with
  Vulkan and the brain answered a spoken question at the first try, at 31 tokens a second.
- **Origin:** the bridge accepts any `Origin` and any `Host`. Ports 8902 and 8903 are internal.

### Protocol in brief

One WebSocket, any path. JSON text frames and raw binary audio. It is shaped like Haru's, so one adapter drives both.

| The page sends | Meaning |
|---|---|
| `{"type":"start","sample_rate":16000,"instructions":"...","lang":"en","voice_wav_b64":"..."}` | First message. `sample_rate` of the PCM that follows (16000 is native; 24000 and 48000 are resampled). `instructions` replaces the system prompt (optional). `lang`: `en` or `zh`. `voice_wav_b64`: an optional 3 to 12 s recording to clone (passed on to the talker; not tried) |
| binary | PCM16 little-endian mono, any chunk size, **all the time and at the pace of real time, silence included**: the engine uses the stream as its clock |
| `{"type":"text","text":"..."}` | A typed turn, answered aloud. Whatever is playing is stopped. (The page does not use it.) |
| `{"type":"hang_up"}` | Ends the conversation |

| The bridge sends | Meaning |
|---|---|
| `{"type":"started","sample_rate":24000,"input_rate":16000}` | Ready |
| binary | Reply audio, PCM16 mono 24000 Hz, about 0.1 s a chunk, only while it speaks |
| `{"type":"stop"}` | **Drop what is queued and go silent now:** the user cut in (or the engine merged the turn) |
| `{"type":"text","text":"..."}` | A clause of the reply as it is handed to the talker, 0.4 to 1 s before its audio |
| `{"type":"event","event":{"ev":...}}` | The engine's events: `turn_check` (`p_finished`, `decision`), `reply_start`, `first_audio`, `reply_done` (`text`, `cancelled`), `barge_in` (`played_s`), `merge_abort`, `fallback`, `history_ready`, `error` |
| `{"type":"end"}`, `{"type":"error","error":{"message":...}}` | After `hang_up`; on failure, for example `conversation_in_progress` (one conversation at a time) |

A recorded first turn (seconds since `start`):

```
 0.000 >> {"type":"start","sample_rate":16000,"lang":"en"}
 0.005 << {"type":"started","sample_rate":24000,"input_rate":16000}
 0.501 .. the user starts speaking (a 3.68 s question; 20 ms binary chunks all along, in silence too)
 1.923 << event turn_check p_finished 0.004 decision "wait"       a pause inside the question: the engine asks the model
 2.739 << event turn_check p_finished 0.008 "wait"                "has the user finished?" (0.5 to 0.9 s each)
 4.181 .. the user stops speaking
 5.316 << event turn_check p_finished 0.992 decision "reply"
 5.322 << event reply_start
 5.814 << {"type":"text","text":"Paris is the capital,"}
 6.320 << event first_audio, then binary: 0.09 s, then 0.10 s chunks
 6.800 << {"type":"text","text":" famous for the Eiffel Tower and its art museums."}
10.850 << event reply_done text "Paris is the capital, famous for the Eiffel Tower and its art museums." cancelled false
```

And an interruption, 3.0 s into a story: `{"type":"stop"}` came 0.34 s after the user's first sample, then
`barge_in played_s 3.15` and `reply_done cancelled true`; the new reply's first audio came 4.3 s after the user stopped.
The engine cuts its history to what was played, so unlike LFM3 the model knows it was interrupted. It assumes the client
plays each chunk as soon as it arrives.

### Measured

At the server, through the bridge, audio sent at the pace of speech:

| Turn | First audio after the user's audio ended | Reply |
|---|---|---|
| The capital of France | 2.14 s, 2.30 s, 2.62 s (three runs) | 7 to 10 s of speech generated in 5.5 to 6.7 s |
| Three sleep tips | 2.78 s, 2.84 s | 17.6 s of speech in 10.8 s (1.6 times real time) |
| Days in a week | 3.64 s | "Let me count the days in a standard week for you. Hold on, let me verify the standard calendar week length. So the answer is 7." |
| After an interruption | 4.29 s | |
| Typed "What is your name?" | 1.10 s | "I'm Iris, your cheerful museum guide." (with that persona) |

About 1.2 to 1.5 s goes by until the model's own turn check says "finished" (each check is a 0.5 to 0.9 s request, and
one is usually running when the user stops), then 1.0 to 1.6 s to the first sound. The model's authors report 1.55 s on
an H100 and 2.6 s on an M1 Ultra with the same engine. Once speaking it keeps up with real time (replies are generated
at 1.3 to 1.6 times).

In the lab's page: end of speech to first sound heard 2.6, 3.3, 4.2 and 4.6 s over four turns, with one underrun of
0.34 s in an 11.9 s reply. The captions of that run: "The capital is Paris, famous for the Eiffel Tower and its
world-class museums. It's also renowned for its fashion, cuisine, and romantic atmosphere." / "Let me think about that
for a moment. Hold on, let me think about that for a moment. There are seven days in a week." / "Try keeping a consistent
sleep schedule every night. Avoid screens and caffeine a few hours before bed. Keep your room cool, dark, and quiet." The
engine's `stop` silenced the page when a second question began.

### Persona and voice

- Persona: `instructions` in `start`, a plain system prompt. The default is the repository's `system_en.txt`.
- Voice: a built-in speaker chosen when the talker starts (`QWEN3TTS_SPEAKER=chelsie`, the only name the card gives).
  Cloning through `voice_wav_b64` is wired and was not tried. The page's voice menu does not apply.
- Languages: the engine's prompts cover `en` and `zh`.

### Known limits

- Slow to start speaking: 2 to 4 s on the lab's GPU. That is the model's size.
- It expects echo-cancelled microphone audio, or it interrupts itself. The repository's own echo canceller is not used
  by the bridge.
- The bridge serves one conversation at a time and leaves two idle threads behind per conversation. Restart it now and
  then.
- The page cannot tell the engine to stop: Esc mutes the current reply in the page until that reply is over.
- Sound tags and tool calling of the model's main (vLLM) release are not in the GGUF engine, by its card.
- The talker is a text-to-speech model of its own (`POST /tts` on port 8903 with
  `{"input":"...","lang":"en","stream":true,"response_format":"pcm"}` streams float32 PCM at 24 kHz) and would speak any
  model's text. The hearing part is not separable: its projector is trained for that one brain.

## Haru-4B on speech.cpp

True full duplex: for every 133 ms of microphone audio, one 133 ms frame of the model's audio comes back, silence
included. It hears you while it speaks and decides for itself when to talk.

- **What:** Haru-4B on [speech.cpp](https://github.com/nyosegawa/speech.cpp) 0.16.0 (commit `3df264c`), built from
  source with `-DGGML_VULKAN=ON`. (speech.cpp's documentation lists only NVIDIA as checked for Vulkan; it worked on the
  lab's AMD card.)
- **Weights:** Hugging Face `sakasegawa/Haru-4B-GGUF`, file `Haru-4B-Q8_0.gguf` (6.62 GB). Not Q4_K: the model card says
  its text "breaks into runs of punctuation and stray characters".
- **License:** Haru-4B Apache-2.0; its codec's parameters (the VibeVoice acoustic tokenizer) MIT; speech.cpp MIT.
- **Start:**

  ```bash
  speech serve models/haru/Haru-4B-Q8_0.gguf --host 127.0.0.1 --port 8901 --max-seconds 600 --cors-origin '*'
  ```

  The lab also passed `--device <name>`: speech.cpp's `auto` picks the first GPU, which on a machine with an integrated
  one may be the wrong one. Ready when `GET /health` answers 200. Then open the page with `?mode=dialogue-haru`. The same
  port serves speech.cpp's own test page at `http://127.0.0.1:8901/` (Talk tab), handy for a check without this page.
- **Memory:** 6.4 GB of graphics memory (Q8_0, `--max-seconds 600`), unchanged during a conversation.
  `--max-seconds 3600` adds about 1.4 GB.
- **Origin and Host:** `speech serve` refuses a page origin it was not told about (`403 origin_not_allowed`);
  `--cors-origin '*'` allows all, or name yours (`--cors-origin http://127.0.0.1:8787`, repeatable). Apart from that,
  `/v1/dialogue` answers only when the request's `Host` is `127.0.0.1`, `localhost` or `[::1]` with the server's port
  (`403 host_not_allowed` otherwise), and no flag changes that. A browser on the same machine is fine. Through a TLS
  proxy it is refused: see [From another machine](#from-another-machine).

### Protocol in brief

| The page sends | Meaning |
|---|---|
| `{"type":"start","sample_rate":24000, ...}` | First message. Options by name: `language`, `name`, `persona`, `gender`, `backchannel`, `other_name`, `relationship`, `situation`, `voice`, `seed`, `speak_first`, `max_seconds`, `temperature`, `top_k`, `top_p`, `guidance_scale`, `eop_bias` |
| binary | PCM16 little-endian mono at `sample_rate`, any chunk size (20 ms was tried), all the time |
| `{"type":"hang_up"}` | End |

| The server sends | Meaning |
|---|---|
| `{"type":"started","sample_rate":24000,"frame_samples":3200}` | The prompt has run (0.2 to 0.8 s) |
| binary, 6400 bytes | One frame (133.3 ms) of the model's audio, PCM16 mono 24 kHz: one right after `started`, then exactly one per whole frame of input. Mostly silence while it listens |
| `{"type":"text","text":" Paris"}` | The text the model begins to say in the frame that comes next: one message per token, just before that frame |
| `{"type":"end","frames":202,"samples":646400}` | The answer to `hang_up`, then it closes |
| `{"type":"error","error":{...}}` | For example an option out of range, `max_seconds` reached, or a second conversation (`conversation_in_progress`) |

A recorded conversation (1 s of silence, the France question, 12 s of silence, the week question, 8 s of silence):

```
 0.014 >> {"type":"start","sample_rate":24000,"language":"en","name":"Iris",
           "persona":"A friendly, knowledgeable assistant who answers questions clearly.","seed":1}
 0.832 << {"type":"started","sample_rate":24000,"frame_samples":3200}
 0.832 << {"type":"text","text":" "}       then 6400 bytes: the frame that answers the prompt
 0.832 >> binary, 960 bytes every 20 ms ...
 0.980 << binary, 6400 bytes               one frame out per 133 ms in, 15 to 20 ms after its last input sample
 5.530 << {"type":"text","text":"Paris"}   the question ended at 5.51: the reply starts at once
 5.650 << "," " the" " Lou" "vre" " Museum" ... "."
14.040 << " Hi" "," " Iris" "."            unprompted, during the silence
15.645 << " What" "'s" " the" " capital" " of" " France" "?"       (it asked the question back)
25.2   << " Sevent" "y" "."                the answer to "How many days are there in a week?", 5.5 s late and wrong
27.8   << {"type":"end","frames":202,"samples":646400}
```

Text and audio are locked together: one token per frame, the text one frame ahead of its sound, so captions can be shown
as they arrive. There is no transcript of the user.

### Measured

- **It keeps up with real time with room to spare.** Off line: 26.93 s of audio in 202 frames computed in 5.48 s (4.9
  times real time, 27 ms per 133 ms step). Over the WebSocket at the pace of speech each output frame arrived 15 to
  20 ms (median), at most 42 ms, after the last sample of its input frame. The same with LFM3 loaded beside it (the two
  together took 9.1 GB).
- **Reply onset:** the first token of a reply came 0.02 to 0.4 s after the end of the question in the runs where it
  answered. The model decides for itself, and sometimes waits seconds or does not answer.
- **In the lab's page:** it said "Iris, are you?" unprompted, answered the France question with "Paris," 1.14 s after it
  ended (heard, playout included), then said "Iris, you're a cute face and voice. What are you answering for?" and gave
  no spoken answer to two other questions.
- **The answers are the limit, as its model card warns** ("not a reliable source of facts, does not follow instructions
  as an assistant does, and breaks easily"). The same two questions with different seeds and cards:
  - seed 1, name and persona: "Paris, the Louvre Museum, and the Eiffel Tower." / "Hi, Iris." / "What's the capital of
    France?" / "Seventy."
  - seed 2, with `other_name` and `situation` too: "Paris," / "I am here to help you with your questions." / "Seven
    days, [the user's name]." / "What is the capital of France?"
  - seed 3, the same card: "Hello [name], how are you?" / "Paris is the capital of France." / "Paris is famous for its." /
    "There are seventy days in a week."
  - seed 3 without `situation`: "Welcome to the Ask Iris podcast. I'm your host, Iris. ..."
  - no card at all: "That's so cool" / "That's so great" / "And it's free", over and over.

  The speech itself is clear; the content is the problem.

### Persona, voice, interruptions

- The persona is a "character card": `name`, `persona`, `gender`, `backchannel`, `other_name`, `relationship` and
  `situation` in `start`, and `language` is then required. `other_name` (the user's name) with a `situation` ("[name] asks Iris
  questions and Iris answers them.") made it noticeably more like an assistant. A card is a prior, not an instruction. The page
  makes one from the avatar's name and the first paragraph of the persona box.
- Voice: without one the model picks its own (it varies with `seed`). A fixed voice is a recording of one speaker, at
  least 3 s long, added when the server starts (`--add-voice iris=/path/to/iris.wav`) and chosen with `"voice":"iris"`
  in `start`. Not tried in the lab; the page sends no voice.
- Interruptions: there is no cancel message. The model hears the user while it speaks and decides for itself. With
  `speak_first` and a talkative persona, a question spoken over it: with seed 2 it fell silent for the whole question
  and then said "Oh, I don't know."; with seed 1 it kept talking. In the page, Esc mutes it until it next pauses; nothing
  can make the model stop.

### Known limits

- Unreliable as an assistant (above). Treat it as a demonstration of duplex timing.
- One conversation at a time.
- It hears its own voice without headphones or echo cancellation.

## llama.cpp's full-duplex form: never run

llama.cpp's `/v1/realtime` has a second form for a model that speaks while it listens: no turns, the first
`input_audio_buffer.append` opens a response, every 80 ms of input gives 80 ms of output, `response.cancel` ends the
response and the next audio opens another, and `input_audio_buffer.commit` and `response.create` are rejected.

The lab had no model for this form, so the page's `realtime-duplex` mode was written from llama.cpp's description of the
protocol and **has only ever been run against a mock**, in the lab and here. Treat it as untested code.

## Servers that were looked at and not run

- **Sophon-Realtime-4B-Flash and -E2E** (the same family's smaller models) need vLLM with vLLM-Omni. The published vLLM
  builds are for CUDA, and the lab's card is an AMD one, so they were not installed. A community GGUF conversion exists
  (`Xylolabs/Sophon-Realtime-4B-Flash-GGUF`); it was not evaluated.
- **MiniCPM-o 4.5** on llama.cpp-omni was a fallback and was not attempted.
- A ROCm (HIP) build of llama.cpp was not made, so Vulkan and HIP were not compared.

## Which fits which card

From the lab's measurements with Vulkan on an AMD card; other backends will differ a little. Only the 32 GB card was
used: the 8 GB column is arithmetic, not a test.

| Model | Graphics memory measured | On an 8 GB card |
|---|---|---|
| LFM3-Audio-2B Q8_0 | 2.7 GB | should fit easily |
| LFM3-Audio-2B Q4_K_M | 1.9 GB | should fit easily |
| Haru-4B Q8_0, `--max-seconds 600` | 6.4 GB | only with nothing else on the card. speech.cpp's documentation reports an RTX 2080 (8 GB) running late on about half the steps of a first conversation when desktop programs held 3.2 GB. The avatar needs graphics memory too |
| Sophon-Realtime v2 29B | 24.1 GB | no |

LFM3 and Haru ran side by side (9.1 GB). Sophon needs a 32 GB card nearly to itself.

## Two things about the GPU

- **A card that sleeps when idle costs seconds.** On Linux, a discrete card with no display attached and runtime power
  management set to `auto` suspended after 5 s of idleness in the lab. The next request then paid for the wake-up and
  for moving the weights back: 1.4 s more on a one-token request to the Sophon brain, 3.4 s more on a short speech
  request; Sophon's first audio was up to 3.9 s without a remedy. The lab kept the card awake by opening its render node
  every 2 s while a server was running (0.04 s and 0.25 s for the same requests). The permanent setting needs root:
  write `on` to `/sys/bus/pci/devices/<the card's address>/power/control`.
- **Free memory can read wrong after such a sleep.** With the `amdgpu` driver, `mem_info_vram_used` read about 0 after a
  suspend although the memory was still claimed (it showed up under `gtt_used`). Add the two before you conclude that a
  card is empty.

## From another machine

A page served over https may open `ws://` only to 127.0.0.1 or localhost of the browser's own machine. Three ways round
that; the lab used only the first:

1. Run the browser on the machine that runs the model server.
2. An SSH tunnel, so that the server's port appears on your own machine: `ssh -N -L 8900:127.0.0.1:8900 user@server`, and
   keep the page's address at `ws://127.0.0.1:8900/...`. Not tried.
3. A TLS front for the model server, which makes it `wss://`. Not tried. llama.cpp and the Sophon bridge accept any
   `Origin` and `Host`, so a proxy can point straight at them. Haru does not (above): start
   [`servers/ws_relay.py`](servers/ws_relay.py) beside it and point the proxy at the relay.

   ```bash
   python examples/voice-to-voice/servers/ws_relay.py --port 8911 --upstream ws://127.0.0.1:8901/v1/dialogue
   ```

   The relay accepts any `Host` and `Origin` on its own port and opens Haru as a local client; a whole conversation was
   run through it in the lab, on one machine. It needs the Python package `websockets`.

`scripts/serve.mjs --proxy` passes on http requests only, not WebSockets, so none of the WebSocket addresses can go
through it.
