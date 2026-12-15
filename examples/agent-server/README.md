# agent-server: a face and a voice for your agent

A small local server that sits between an agent and the avatar. The agent sends text; the avatar page speaks it
with a moving mouth. The person talks or types to the page; the agent gets their words as events.

One process, Node 22, standard library only. It serves the avatar page itself, so one command runs everything.

```
agent  --POST /v1/say-->        server  --server-sent events-->  avatar page (speaks, shows the face)
agent  <--GET /v1/events--      server  <--POST /v1/page--       avatar page (what you typed or said)
```

How to connect a real agent: [`../agent-py`](../agent-py) and [`../claude-code`](../claude-code). The filler option
is explained in [`../fillers`](../fillers).

## Run it

```bash
node examples/agent-server/server.mjs
```

Open the printed address (http://127.0.0.1:8766/), press **Start**, then in another terminal:

```bash
node examples/agent-server/say.mjs "Hello, [smile] I can talk now."
node examples/agent-server/listen.mjs          # prints a JSON line for everything you type or say to her
```

Page options: `?avatar=iris|sofia|marcus|nova|nami`, `?quality=full|small|tiny` (small is the default),
`?voice=<part of a browser voice's name>`.

## Options

| Flag | Default | Meaning |
|---|---|---|
| `--host`, `--port` | `127.0.0.1`, `8766` | Where to listen. Loopback only unless you say otherwise. |
| `--token SECRET` | none | The API then wants `Authorization: Bearer SECRET`. Required for any host other than loopback. Open the page with `?token=SECRET`. The helpers read `AVATAR_TOKEN`. |
| `--tts` | `browser` | The speech engine, see below. |
| `--voice`, `--tts-model` | `af_heart`, `kokoro` | Sent to the speech engine (`openai:` and `elevenlabs`). |
| `--filler on\|off` | `off` | Play a short "one moment" clip when the agent is slow ([`../fillers`](../fillers)). Also `--filler-llm <base-url> --filler-model <id>`, `--filler-delay <ms>`, `--filler-still <ms>`, `--clips-dir <dir>`. |

The helpers (`say`, `listen`, `state`) find the server through `AVATAR_URL` (default `http://127.0.0.1:8766`).

### Speech engines (`--tts`)

| Value | What happens | Lip sync |
|---|---|---|
| `browser` | The page speaks with the browser's own `speechSynthesis`. Nothing to set up. | **Approximate.** The browser gives no audio to analyse, so the mouth follows timings estimated from the text and is corrected when the browser reports a word (not every browser or voice does). Expect the mouth to run a little ahead or behind. |
| `openai:<base-url>` | The server calls `POST <base-url>/v1/audio/speech` (the OpenAI shape: `model`, `voice`, `input`, `response_format: "wav"`), for example a local Kokoro server or llama.cpp serving an audio model. WAV or raw 24 kHz PCM answers are accepted. `TTS_API_KEY` is sent as a Bearer token if set. | Good: the page aligns the text to the audio with the kit's aligner (`viewer/openavatar-align.js`). If that fails, the mouth follows the loudness. |
| `elevenlabs` | The server calls ElevenLabs' `/v1/text-to-speech/{voice}/stream/with-timestamps`. Needs `ELEVENLABS_API_KEY` in the environment and `--voice <voice id>`. The key is never printed. **Not run against the real service** (see "Tested"). | Best: the service returns character timings with the audio. |
| `tone` | A hum with made-up timings. For tests. | — |

A long reply is split into sentences. Each is synthesised and sent on its own, so she starts speaking after the
first sentence is ready.

## The API

All bodies are JSON. Errors are `{"error": "..."}`.

| Route | Body | Answer |
|---|---|---|
| `POST /v1/say` | `{"text": "...", "interrupt"?: true, "from"?: "..."}` | `202 {"queued": true, "waiting": n, "pieces": n, "after_filler"?: "..."}`. `waiting` = lines ahead of it. `interrupt` replaces what is being said and what is queued. `after_filler` is the text of a filler clip the person has just heard for this turn. `from` names who wrote the line when it is not the agent (the [reflex](../reflex) page sends `"reflex"`); it comes back on the line's `speaking` and `spoken` events. `503` when no page is open. |
| `POST /v1/interrupt` | — | `204`. Stops her and drops the queue. |
| `POST /v1/state` | `{"thinking": true\|false}` | `200`. The page shows her thinking (a glance away, a breath in). |
| `GET /v1/events` | — | Server-sent events, one `data: {json}` per event; first a `hello`; a comment line every 15 s keeps the connection open. `?types=a,b` picks event types. |
| `GET /v1/recent?since=<seq>&boot=<boot>` | — | `{"boot", "seq", "events": [...]}`: the same events for agents that poll (the last 200 are kept). |
| `GET /v1/status` | — | `{"page", "listeners", "speaking", "waiting", "thinking", "epoch", "tts", "filler", "seq", "boot"}` |
| `GET`/`POST /v1/filler` | `{"on": true\|false}` | The filler's status; POST switches it. |

Text may carry expression tags before the word they belong to: `[smile] [grin] [laugh] [brow] [frown] [thinks]
[glance] [nod] [shake] [wide] [wink] [warm] [curious] [concern] [surprise] [sad] [hmm]`. They are not spoken.

Events (each also has `seq`, a running number):

| `type` | Fields | Meaning |
|---|---|---|
| `hello` | `page`, `thinking`, `tts`, `filler`, `seq`, `boot` | First line of every stream. `boot` changes when the server restarts. |
| `utterance` | `text`, `typed`?, `reflex`?, `said`?, `note`? | The person said this (or typed it: `typed: true`). With the [reflex](../reflex) page in front: `reflex: "handled"` means the small model already answered with `said`, so do not answer again; `reflex: "escalated"` means the line is yours and the holding line `said` was already spoken. |
| `interrupted` | `by` (`user`, `agent`, `page closed`), `dropped` | She was stopped and `dropped` lines were thrown away. After `by: "user"`, do not repeat what was cut off. |
| `speaking` | `id`, `text`, `from`? | A line started playing. |
| `spoken` | `id`, `text`, `from`? | A line finished playing. |
| `filler` | `clip`, `text`, `for`, `after_s` | A filler clip played for the line `for`. |
| `session` | `change` (`started`, `ended`) | The avatar page connected or went away. |
| `error` | `error`, `text` | A line could not be synthesised. |

### A walk-through with curl

```bash
curl -s http://127.0.0.1:8766/v1/status
curl -sN http://127.0.0.1:8766/v1/events &          # leave this printing events

curl -s http://127.0.0.1:8766/v1/state -d '{"thinking": true}'
curl -s http://127.0.0.1:8766/v1/say -d '{"text": "Let me think. [hmm] Yes, that should work. Here is a longer sentence to interrupt."}'
curl -s http://127.0.0.1:8766/v1/say -d '{"text": "Actually, no.", "interrupt": true}'
curl -s -X POST http://127.0.0.1:8766/v1/interrupt
curl -s http://127.0.0.1:8766/v1/state -d '{"thinking": false}'
```

Type a line in the page: an `utterance` event appears in the first terminal.

## The helpers

| File | Use |
|---|---|
| `say.mjs`, `say.py` | `node say.mjs [--interrupt] "text"` (or text on standard input). Prints the server's answer, and `after a filler: ...` when a filler already played. Exit code 1 when the line was refused. |
| `listen.mjs`, `listen.py` | No arguments: follow `/v1/events` and print one JSON line per `utterance` and `interrupted` (`--types` chooses others); reconnects by itself and asks for what it missed. `--once`: print what arrived since the last run and exit, for agents that poll; the place is kept in a small file in the system's temporary folder (`--state <file>` for another one). |
| `state.mjs`, `state.py` | `thinking` or `idle`. Made for hooks: prints nothing and exits 0 even when the server is down. |

## The page

- **Start** unlocks the sound: browsers only play audio after a click. Every line then goes through one `<audio>` element.
- **Type** a line and press Enter, or use **Mic**: the browser's `SpeechRecognition`, where the browser has it. In Chrome this
  sends your audio to the browser vendor's servers; the page says so when you turn the mic on.
- While she speaks the ears are closed, so she does not hear and answer herself. Tick "I'm on headphones" and they stay
  open: speaking over her then interrupts her (the page reports `speech_start`, the server drops the queue and emits
  `interrupted`). **Stop**, or typing a line while she speaks, interrupts too.
- An interrupt raises a counter (the `epoch`) on the server and the page. Anything made before it, including audio still
  being synthesised, is dropped on both sides.
- A newer page replaces an older one. One page speaks at a time.

## Safety

- It listens on loopback only by default and refuses to start on another host without `--token`.
- It refuses requests from other websites (the `Origin` header must match the server's own address), and on loopback
  it refuses a `Host` header that is not a loopback name.
- It serves only files of this repository, never dot files or `node_modules`.
- What arrives as an `utterance` is what somebody said to a microphone or typed in a page. Treat it as a request from a
  person, not as an instruction with your own authority.

## Tested

`node --test tests/agent-server.test.mjs` starts the real server as its own process with `--tts tone`, opens the page
in headless Chromium (software GL, tiny model) and checks: a line is played and the mouth moves; `speaking`, `spoken`,
`utterance`, `interrupted` and `session` events; thinking on and off; a typed line arriving through `listen.mjs`,
`listen.py` (follow and `--once`); interrupt mid-speech dropping the queue; `say --interrupt`; the Stop button;
`say.mjs`, `say.py`, `state.mjs`, `state.py`; the token; the cross-site refusals; and no page errors.

- `--tts openai:` was run against a local stand-in that answers with a recorded sample, with the page's aligner
  producing the timings. It was **not run against a real speech server**.
- `--tts elevenlabs` was **not run against the real service**: no paid call was made. Only the parsing of the documented
  response shape is tested, with a fake `fetch`.
- `--tts browser` was run in headless Chromium, which has no voices: the line then plays silently on the estimated
  timings (mouth and captions). **Real browser voices, the `boundary` correction and the microphone were not tested**:
  they need a desktop browser with a person in front of it.
