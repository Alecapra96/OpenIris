# A room on one line

Several avatars (2 to 9 seats) talk with each other, and a person joins by typing. They share one line the way stations
share a wire: each seat waits until the line is free and then a random moment, the first one takes the line and speaks,
the others hold until it is free again.

One text model writes every seat's lines. Each seat has its own character and its own context, in which the others
appear only as lines of a conversation. One speech model gives every seat a voice. Both run on your own machine.

With no model servers the page plays a **recorded demo**: the same turn-taking, with each avatar's recorded sample line
in place of a model's words. That is what the published page shows:
<https://mblakemore.github.io/OpenIris/examples/room/>

**What was tested.** This folder is a port of a lab page. This port has been run in headless Chromium against mock
servers and in its recorded demo. **It has not been run against a real text model or a real speech model.** See
[Tests](#tests).

## Running it

### The recorded demo (no models)

```bash
npm run serve
```

Open <http://127.0.0.1:8787/examples/room/>. Nothing answers at the model addresses, so the page says so and offers
**Start the demo**. `?demo=1` goes straight to the demo without asking any server.

In the demo each seat says its recorded line (`media/samples/<id>.wav`) one sentence a turn, with lip sync from the
line's character timings. When a seat has said all its sentences it passes, and when all have passed the room goes
quiet. Type something to start it again. The seats cannot answer what you type, but if you type a seat's name, that
seat takes the next turn. The demo has five seats at most, because five avatars have a recorded line.

### With models

You need two servers:

- a **speech server** with `POST /v1/audio/speech` that streams PCM, such as LFM3-Audio-2B on llama.cpp;
- a **text model** behind an OpenAI-style `POST /v1/chat/completions` that streams, such as Qwen 4 on llama.cpp.

How to build llama.cpp, download the models, start both servers, and what the models' licenses are is written in the
[voice-to-voice README](../voice-to-voice/README.md#set-up-from-nothing). The room uses the same two servers, started
the same way. Then start the kit's static server so that it passes two paths on to them:

```bash
node scripts/serve.mjs --base / --proxy /lfm3=http://127.0.0.1:8900 --proxy /brain=http://127.0.0.1:8080
```

Open <http://127.0.0.1:8787/examples/room/>, type a topic and press **Start**. Use Chrome or another Chromium browser
(nothing else was tried).

- **Whoever can reach the static server can use the proxied model servers.** It listens on 127.0.0.1 unless you change
  `--host`.
- **Without the proxy**, give the addresses directly:
  `?lfm3=http://127.0.0.1:8900&brain=http://127.0.0.1:8080`. The servers must then allow requests from the page's
  origin (llama-server's default does). A page served over https can only reach `http://` on 127.0.0.1 or localhost.
- **To try the live path with no model**, use voice-to-voice's mock (every seat then says the same fixed answer, in a
  tone instead of a voice):

  ```bash
  node examples/voice-to-voice/test/mock-servers.mjs --port 8900
  node scripts/serve.mjs --base / --proxy /lfm3=http://127.0.0.1:8900 --proxy /brain=http://127.0.0.1:8900
  ```

When the page loads it asks both addresses once (`GET /props` on the speech server, `GET /v1/models` on the text
model). If either does not answer, it switches to the recorded demo and says which one was missing. **Use the model
servers** asks again.

## Address options

All optional.

| Option | Meaning | Default |
|---|---|---|
| `seats` | 2 to 9. Seats six to nine reuse an avatar with another name and character | `4` |
| `quality` | `full` (about 45 MB a seat), `small` (28 MB), `tiny` (4 MB) | `small` for up to four seats with a mouse, `tiny` otherwise |
| `topic` | what the room talks about | a question about the sea and the mountains |
| `turns` | stop after this many turns (yours count) | `30` |
| `lfm3` | the speech server's http address | `/lfm3` on the page's own server |
| `brain` | the text model's http address (with or without `/v1`) | `/brain` on the page's own server |
| `model` | the model name sent to the text model's server | none |
| `demo` | `1`: the recorded demo; no server is asked | off |
| `autostart` | `1`: start without the click, where the browser allows audio without one | off |

An API key for the text model's server can be typed into the page (Servers). It is kept in the tab's memory, sent as
`Authorization: Bearer`, and never stored.

## How the shared line works

`line.js` decides who speaks next. It has no network, no page and no timers of its own, so it runs the same in a test.
When the line becomes free, every seat draws a random wait (0.35 to 1.6 s). The seat whose wait ends first takes the
line; the others see that it is busy and draw nothing until it is free again. A seat that was just called by name
draws a short wait (0.08 to 0.3 s) and so answers first; the seat that spoke last and a seat that just passed draw long
ones, so nobody holds the floor. If two waits end within 40 ms of each other, both seats back off and draw again from a
wider window, and nobody gets the line that time. A seat that has not spoken for a whole round goes ahead of a seat
another seat named, so two seats that keep calling on each other cannot shut the rest out. A person who types gets the
line at the next turn, ahead of every draw. When every seat has passed in a row the room is quiet, and nothing is drawn
until somebody asks for the line.

## How a turn works

1. A seat takes the line. Its cell says "has the line", and the others turn their heads to it.
2. The text model is sent that seat's system prompt (`cast.js`: who it is, the room's shared rules, the expression
   tags) and that seat's view of the room: what the others said as `Name: …` user messages, what it said itself as
   assistant messages. Reasoning is switched off (`chat_template_kwargs: { "enable_thinking": false }`, as in
   voice-to-voice).
3. The answer is cut into sentences as it streams. A turn is two sentences at most; the request is stopped there. A
   name and a colon at the start is removed, and a line written for somebody else ends the turn.
4. Each sentence goes to `POST /v1/audio/speech` in the seat's voice (`female` or `male`), one at a time, and its PCM
   is played through the seat's own player, so only that seat's mouth moves. Expression tags are taken out before the
   voice gets the sentence and are performed when the sentence is heard.
5. When the last sample has been heard, what was said goes into every seat's view and the line is released, with the
   names the speaker said: those seats answer first.

The single word `PASS` releases the line without a sound. Only what was actually spoken enters the contexts. Three
failed turns in a row stop the room.

The shared rules ask the seats to work as a team: build on what somebody said, bring in somebody who has been quiet,
settle a point after two rounds, and pass when there is nothing to add.

## Tests

```bash
node --test tests/room.test.mjs      # from the repository root
```

- **`line.js` on its own**, with a clock and a random source the test owns: the shortest wait takes the line; nothing
  is drawn while it is busy; a named seat answers first; collisions back off; a request goes ahead of every draw;
  passing and the quiet room; stop and leave; two seats that call on each other do not shut out the rest; names and
  `PASS` are recognised; a seat's view of the room.
- **The recorded demo in headless Chromium** (software rendering, the tiny models, three seats, no server): the page
  finds no servers, says so and plays the demo. Each seat says its whole recorded line in order and then passes, and
  the room goes quiet. Sound is measured at each seat's output: never two seats at once, and only from the seat that
  has the line. The speaker's mouth opens and the others' stay shut. The lips press shut on p, b and m, which shows
  the mouth follows the recorded timings. A listener turns its head to the speaker. A line typed while a seat speaks
  appears right after that seat's line, and the seat it names speaks next. A typed line wakes the quiet room. Stop
  puts everything back.
- **`?demo=1` at a phone-sized viewport** (390 x 844): no server is asked, nine requested seats become five, the demo
  starts, the page does not scroll sideways, each canvas keeps the model's shape.
- **A live round against `examples/voice-to-voice/test/mock-servers.mjs`** through the static server's proxy, three
  seats, five turns: the page finds both servers; the speech endpoint is sent exactly the sentences in the transcript,
  one at a time, in each seat's voice; the text model is sent one request a turn with thinking off, the seat's own
  prompt, its own lines as assistant messages and the others' as `Name: …` lines; the third sentence of an answer is
  not spoken; a typed line gets the next turn and the seat it names answers first; one voice at a time; mouths move;
  no page errors.

Screenshots at 1280 x 800 and 390 x 844 were looked at by hand.

**Not tested:** any real text model or speech model, so nothing here says how well a model keeps to the rules or how
the conversation reads; more than five seats in a browser test; a failing server in the middle of a round; direct
addresses without the proxy; any browser but Chromium; a real phone. Software rendering in the test is not a measure
of speed: how many seats a given graphics card or phone can draw at once was not measured.

## Measured

Nothing. The lab's notes record that its room page worked, but hold no timings for it, and this port has not been run
against real servers. The figures for the two model servers on their own are in the
[voice-to-voice README](../voice-to-voice/README.md#measured).

## Known limits

- Every sentence waits for the text model and then for the voice, so there is a pause at the start of each turn. In
  the demo that pause is a fixed 0.45 s.
- The speech server has one slot and the room uses it one sentence at a time. Another page using the same server at
  the same time queues behind it.
- LFM3-Audio has two voices, so seats share voices.
- The page probes the servers with `GET /props` and `GET /v1/models`. A speech server without `/props` is treated as
  absent.
- The person joins by typing only. There is no microphone here; for a spoken conversation with one avatar see
  [voice-to-voice](../voice-to-voice/).
- Several models are drawn at once. Four seats download about 112 MB at `small` and about 17 MB at `tiny`.
- Stop (or Esc) cuts the speaker off. There is no way to interrupt one seat and let the room go on, other than typing,
  which waits for the turn to end.

## Files

| File | What it is |
|---|---|
| `index.html`, `room.css`, `room.js` | the page: the seats, the turns, the two servers, the transcript |
| `line.js` | the shared line: who speaks next; also a seat's view of the room, name matching and `PASS` |
| `cast.js` | the nine seats (name, avatar, voice, one line of character), the shared rules and the system prompt |
| `demo.js` | the recorded demo: reads a sample WAV and cuts the line into sentences with their timings |

The stage, the streamed player, the mouth shapes from audio, the sentence splitter and the text model's streaming come
from [`../voice-to-voice/`](../voice-to-voice/) (`stage.js`, `player.js`, `visemes.js`, `pcm.js`, `personas.js`,
`adapters/brain.js`), which also holds the vendored HeadAudio classifier and its license
([NOTICES.md](../voice-to-voice/NOTICES.md)). The viewer and the avatars are the kit's (`../../viewer/`,
`../../avatars/`), and the recorded lines are `../../media/samples/`.
