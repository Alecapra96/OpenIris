# phone: a phone call with the avatar

A self-contained "phone call with Iris" page: you type a text model's base URL and an API key or token straight
into the page, like signing in, and then talk with her as a voice assistant by microphone or by typing, hear her
answer out loud, and watch her lips move. There is no server of your own to run.

It is the browser-only counterpart to [`../voice-to-voice/`](../voice-to-voice/), which needs local model servers:
here the ears and the voice are the browser's own speech recognition and speech synthesis (as
[`../agent-server/browser-voice.js`](../agent-server/browser-voice.js) already does), and the brain is a text model
called directly from the page.

**What was tested.** This example is new to this kit, not a port. It has been run in headless Chromium: a live
round against a stand-in server written for its test that answers like an OpenAI-compatible chat endpoint, and the
CORS-failure message. **It has not been run against a real gateway, a real browser's microphone, or a real
installed voice.** See [Tests](#tests) and [Known limits](#known-limits).

## Try it

1. Open <http://127.0.0.1:8787/examples/phone/> (`npm run serve`).
2. Fill in a base URL and a key. Three presets under the base-URL field fill in a starting address:
   - **UCSB AI Commons** — see [`../ai-commons/README.md`](../ai-commons/README.md) for where to get a key; the
     base URL looks like `https://<stage>.execute-api.us-west-2.amazonaws.com/v1`.
   - **Hugging Face** — `https://router.huggingface.co/v1`, a Hugging Face access token as the key, and a model
     name like `<provider>/<model>` in the Model field.
   - **Your own server** — any `https://` address you run yourself (for example, reachable over Tailscale).

   Until both fields hold something, **Start call** stays disabled; the note under it explains why. There is no
   dummy data and no scripted conversation here: with no credentials, nothing plays.
3. Press **Start call**, allow the microphone, or type. While the call is live the microphone listens
   continuously, the way a phone call does, and closes itself while she is talking (the recognizer would otherwise
   hear her voice from the speakers and answer it); on headphones, check "I'm on headphones" and speaking over her
   becomes an interruption too. A tap on the avatar, the **Stop** button, or Esc always interrupts her.

Address options, all optional: `avatar=iris|sofia|marcus|nova|nami`, `quality=full|small|tiny`, `base=<address>`,
`model=<name>` (default `claude-v5.5-sonnet`).

## The text model, straight from the page

The page calls the address you gave it directly with `fetch`, exactly as
[`../ai-commons/proxy.mjs`](../ai-commons/proxy.mjs)'s own comment describes the AI Commons gateway's shape (one of
the three presets, not the only address this page accepts): `POST <base>/v1/chat/completions`, header
`Authorization: Bearer <key>`. The reply is asked for with `stream: true` and spoken one sentence at a time, as the
model writes it — the avatar starts talking well before the rest of the reply has arrived, the same streaming
sentence splitter the voice-to-voice example uses for its own text model. If a server refuses `stream: true` (a 400,
for instance), the page tries once more as a single plain request instead of giving up; "thinking off" is not
offered on this endpoint the way it is on the Messages API, so nothing extra is sent for it either way. The key is
sent only to the base URL you typed, held in this tab's memory, and never logged, written down, or sent anywhere
else.

**CORS.** A browser only calls another address when that address answers with CORS headers for this page's origin.
The AI Commons gateway does not expect a browser page as its caller; other servers vary. A direct call that fails
this way looks, from the page, exactly like a wrong address or no network at all: `fetch()` gives the same opaque
rejection for all three, so the page cannot tell them apart and says so. If you are using the AI Commons gateway and
the call fails, the message points at the fix: run [`../ai-commons/proxy.mjs`](../ai-commons/proxy.mjs) on your own
machine —

```bash
AICOMMONS_BASE_URL="https://<stage>.execute-api.us-west-2.amazonaws.com/v1" AICOMMONS_API_KEY="<key>" \
  node examples/ai-commons/proxy.mjs
```

— and put `http://127.0.0.1:8770/v1` in the base-URL field instead of the gateway's own address, then call again.
The proxy adds the key and allows the browser to call it; your key then never reaches the page's network tab at
all. A server of your own, or Hugging Face's router, may need its own CORS setting turned on instead; see its docs.

## What it reuses

- [`../agent-server/stage.js`](../agent-server/stage.js) and
  [`browser-voice.js`](../agent-server/browser-voice.js): the viewer, the behaviour module, and speaking with the
  browser's own voice on an estimated clock (imported, not edited).
- [`../voice-to-voice/adapters/brain.js`](../voice-to-voice/adapters/brain.js): `brainApi` (an address with or
  without a trailing `/v1`), `streamChat` and `createSentences` (the streamed reply, split into speakable sentences
  as it arrives), `canonTags` and `tidySpoken` (near-miss expression tags corrected; markdown and tags taken out for
  the transcript), `capHistory` (what goes back to the model) (imported, not edited).

Added here: `gateway.js` (the one request to the text model, the persona, the presets, the CORS message), `app.js`,
`index.html`, `phone.css` (the page).

## Her persona

`gateway.js`'s `IRIS_PERSONA` is a short, original system prompt: a warm, helpful voice assistant, a little playful,
who keeps answers to one to three plain spoken sentences. It is editable on the page before the call, under "Her
instructions". A fixed line is always added after it, teaching the one expression tag a reply may carry
(`[smile]`, `[nod]`, …), which the avatar performs and never speaks.

## Known limits

- **No demo mode.** Nothing here plays without a real base URL and a real key; a scripted call was deliberately
  left out of this example.
- **No passcode or lock screen.** The base-URL-and-key sheet in front of the call is the whole gate: there is
  nothing narrower, such as a code that unlocks only the microphone.
- **The model's memory of a turn is only what she actually said.** Each sentence is added to history as it is
  spoken, so interrupting her partway through a reply leaves exactly the sentences already queued in her memory of
  the conversation, not the rest she never got to — the opposite risk from before: she may now "remember" starting
  an answer she did not finish, rather than one she never started. Either way, the transcript on screen only ever
  shows what was actually queued to speak.
- **Echo with loudspeakers is untested**, as in `../voice-to-voice/`: every automated run used a stand-in for your
  voice, never a real microphone. Use headphones if barge-in by voice does not behave.
- Browser speech recognition and speech synthesis vary a great deal by browser and operating system; only Chromium
  was tried, and only with its fake microphone and no installed voice (see Tests).
- One avatar per call: changing the avatar menu reloads the page.
- No memory between page loads, and no tools: this is a short call, not an agent.
- An API key typed into a published, public page is visible to anyone who opens that tab's network inspector while
  the call is live; it is never written to storage or logged, but the page itself cannot stop someone looking over
  your shoulder at your screen or your browser's own tools.

## Tests

```bash
node --test tests/phone.test.mjs      # from the repository root
```

- **A live round** against a small stand-in HTTP server written in the test file, answering an OpenAI-compatible
  shape (a model list and a chat completion): the call button stays disabled until a base URL and a key are both
  typed in; the key is sent as `Authorization: Bearer …` and never appears in the page's console; the base URL is
  accepted with or without a trailing `/v1`; the reply is spoken and shown in the transcript; a second line sent
  while she is still speaking interrupts her (the first request is aborted, never answered twice); the page has no
  errors and does not scroll sideways at a phone-sized viewport.
- **The CORS-failure message**: the stand-in's connection is made to fail the way a cross-origin refusal would (the
  page's own `fetch` made to reject), and the page shows the message, not a crash. A real CORS refusal cannot be
  faithfully reproduced by a server this test also controls — a browser blocks the response before the page's code
  ever sees it, which is not the same as a server that answers late or not at all — so this checks the page's
  handling of that failure shape, not a real cross-origin block.
- Screenshots were looked at by hand at 1280×800 and 390×844.

**Not tested:** any real gateway, Hugging Face endpoint, or server of your own; a real microphone or a real
installed voice (headless Chromium has neither; the live-round test drives the page through typed input, not
speech); a real CORS refusal from a real other-origin server; any browser but Chromium; a long call (context growth,
many turns).
