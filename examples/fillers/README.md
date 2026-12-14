# Filler clips: "one moment" while the agent works

An agent often needs several seconds before it says anything. Silence after a question feels like not being heard.
The filler method covers the gap with a short, pre-recorded line in the avatar's own voice. The agent's real reply
follows as it always would.

The filler never answers anything and never delays anything: the agent gets every line at the same moment as before.
It only decides whether to play a clip, and which.

## Try it

```bash
npm run serve        # then open http://127.0.0.1:8787/examples/fillers/
```

The page needs no agent. A slider sets after how many seconds a pretend agent "replies". Type a line (or press an
example), and watch the log: the line, what the classifier said, the filler at 2 s if the reply has not come, then
the reply. Set the slider under 2 s and no filler plays. The voice is your browser's own. `?mark=<ms>` and
`?still=<ms>` change the two waits; `?avatar=` and `?quality=` pick the model.

With a real agent: `node examples/agent-server/server.mjs --filler on` ([`../agent-server`](../agent-server)).
`POST /v1/filler {"on": true|false}` switches it while the server runs.

## The method

| When | What |
|---|---|
| t0 | A whole line meant for the agent arrives. The classifier is asked: plain, soft or no clip. |
| t0 + 2 s | If the agent has not started speaking, is still busy, and the classifier said plain or soft: play one clip. |
| 15 s after the clip | If the agent is still silent and busy: "Still on it." Once. |

The clips ([`clips/clips.json`](clips/clips.json)):

| id | Text | Used for |
|---|---|---|
| `ack1`, `ack2` | "Sure, one moment." / "Okay, give me a second." | Questions and requests. The two alternate. |
| `soft` | "Oh no. Give me a moment." | Sad or worrying news. A cheerful "Sure!" would be wrong there. |
| `still` | "Still on it." | Once, 15 s after a filler. |

**No clip, or the clip is cancelled, when:**

- the agent speaks first (its `say` cancels the timer);
- the person starts talking again, or sends another line;
- a turn that started after the line ends without a word: the agent chose silence;
- the agent is already speaking or has a line queued (a clip never overlaps the reply);
- nobody is working on the line (the agent has not reported "thinking" and nothing is listening to the events);
- the classifier says no: fragments and unfinished sentences, greetings, thanks, "stop", continuers ("go on", "okay"), corrections, plain remarks;
- the switch is off.

**The agent is told.** Its next `say` is answered with `"after_filler": "Sure, one moment."`, so it does not add an
"on it" line of its own. The helpers print it. The server also emits a `filler` event.

**If the reply arrives while the clip plays**, the reply waits for the clip to end. Both go through the page's one
audio element, one after the other.

**On the face.** The clip moves the mouth only. The avatar stays in her "thinking" state (eyes away) until the real
reply, which gets the full speaking behaviour.

## Which clip: the classifier

Default: a small set of rules in [`filler.mjs`](filler.mjs) (`classify`). Questions and requests get the plain clip,
lines with sad-news words the soft one, everything else none. It is instant and deliberately cautious: when in doubt,
no clip. It only knows English.

Optional: a small language model. `--filler-llm <OpenAI-compatible base URL> --filler-model <id>` on the agent-server
asks `POST <base>/v1/chat/completions` for one letter (`A` plain, `S` soft, `N` none) with the new line, the two lines
before it and the agent's last line. The request streams and stops at the first token. It has a 1.5 s deadline.
`FILLER_LLM_API_KEY` is sent as a Bearer token if set.

## Known limits

These come from running the same design with a hosted small model:

- **A slow classifier misses the mark.** That model's first token took about 1.3 s. With the mark at 2 s, a slow call
  arrives too late, and then nothing plays: a filler that comes late is worse than none. Here a call that passes its
  1.5 s deadline counts as an error, an answer after the mark as a miss; both are counted in `GET /v1/filler`.
- **It sometimes fires on remarks that wanted no answer.** The agent then stays silent after "one moment". The rules
  have the same weakness in another place: they miss requests phrased as statements ("the build is broken again").
- **It needs a busy signal.** Without one the server cannot tell "working" from "decided to say nothing". The agent's
  hooks report turns (`POST /v1/state`); with only a listener connected, the filler assumes the agent is working.
- **A filler is a promise.** After "one moment" the agent should say something, even "I can't do that".

## Real clips in the avatar's voice

The repository ships the clip texts, not recordings. So:

- with `--tts browser` and in the demo page, the browser's voice speaks the clip's text;
- with `--tts tone`, a tone;
- with `--tts openai:...` or `elevenlabs`, **a filler only plays once you have rendered the clips** in that voice:

```bash
node examples/fillers/make-clips.mjs --tts openai:http://127.0.0.1:8880 --voice af_heart
node examples/fillers/make-clips.mjs --check --voice af_heart
```

Each clip is synthesised once, cut to 60 ms of quiet at both ends, and given 250 ms of silence in front (a sound
device that wakes up late then does not swallow the first syllable). The files go to `clips/rendered/<voice>/`:
`<id>.wav` and `manifest.json`. The manifest holds a hash of each clip's text and voice. **A clip whose text or voice
changed is not played until it is rendered again.** It also holds character timings when the engine gives them;
the OpenAI-style route does not, and the page then aligns the text to the audio itself. Start the server with the
same `--voice`. Rendered clips are yours to license; the texts here are CC BY 4.0 like the rest of the media.

## Use it in your own code

[`filler.mjs`](filler.mjs) has no dependencies and runs in Node and in a browser:

```js
import { createFiller } from "./filler.mjs";

const filler = createFiller({
  isSilent: () => !avatarIsSpeaking(),          // never over the reply
  isBusy: () => agentIsWorking(),               // optional
  play: clip => playClip(clip.id, clip.text),   // your sound: mouth only, do not call behaviour.speak()
});
filler.utterance("Can you check the build?");   // a whole line for the agent arrived
filler.turn(true); filler.turn(false);          // the agent's turn started / ended
const after = filler.agentSaid(replyText);      // the agent speaks: "Sure, one moment." if a clip played, else null
filler.userSpeaking();                          // the person talks again
```

## Tested

`node --test tests/fillers.test.mjs`:

- the rules on about thirty lines; the timer with a fake clock (the mark, alternating clips, "Still on it." once, and
  every cancel rule above, including a classifier that answers too late);
- the model classifier against a local stand-in that streams one letter, and its deadline. **No real language model
  was called**, so how well a model picks is not tested here;
- rendering with the tone engine and through a local stand-in for an OpenAI-style speech route: trimming, the lead-in,
  the hash, a changed text being refused. **No real speech engine was called.**
- end to end with the agent-server and the page in headless Chromium: no reply, so the filler plays at the mark and
  "Still on it." follows; `say` then returns `after_filler`; a reply before the mark, thanks, a second line, a silent
  turn and the switch all give no filler; a reply that arrives during the clip starts after it;
- the demo page: a slow pretend agent gets the filler, a fast one does not.

Not tested: how it sounds. Headless Chromium has no voices, so no clip was heard by a person in these runs.
