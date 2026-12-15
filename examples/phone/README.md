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

1. Open <http://127.0.0.1:8787/examples/phone/> (`npm run serve`). She shows up first, by herself — nothing else,
   no sheet in front of her — with a **Start a call** button once she has finished loading.
2. Press **Start a call** to open the sign-in sheet, then fill in a base URL and a key. Three presets under the
   base-URL field fill in a starting address:
   - **UCSB AI Commons** — the base URL looks like `https://<stage>.execute-api.us-west-2.amazonaws.com/v1`.
   - **Hugging Face** — `https://router.huggingface.co/v1`, a Hugging Face access token as the key, and a model
     name like `<provider>/<model>` in the Model field.
   - **Your own server** — any `https://` address you run yourself (for example, reachable over Tailscale).

   Until both fields hold something, **Start call** stays disabled; the note under it explains why. There is no
   dummy data and no scripted conversation here: with no credentials, nothing plays.
3. Press **Start call**, allow the microphone, or type. While the call is live the microphone listens
   continuously, the way a phone call does, and closes itself while she is talking (the recognizer would otherwise
   hear her voice from the speakers and answer it); on headphones, check "I'm on headphones" and speaking over her
   becomes an interruption too. A tap on the avatar, the **Stop** button, or Esc always interrupts her.
4. **Switch avatars any time** — the small picker on the splash and call screens, or the Avatar field on the
   sign-in sheet, all switch in place: nothing else typed in is lost, and switching mid-call interrupts whatever
   she was saying, then keeps the same conversation going as the new face once it has loaded.

Address options, all optional: `avatar=iris|sofia|marcus|nova|nami`, `quality=full|small|tiny`, `base=<address>`,
`model=<name>` (default `claude-v5.5-sonnet`).

## The text model, straight from the page

The page calls the address you gave it directly with `fetch`: `POST <base>/v1/chat/completions`, header
`Authorization: Bearer <key>` (one of the three presets, not the only address this page accepts). The reply is
asked for with `stream: true` and spoken one sentence at a time, as the
model writes it — the avatar starts talking well before the rest of the reply has arrived, the same streaming
sentence splitter the voice-to-voice example uses for its own text model. If a server refuses `stream: true` (a 400,
for instance), the page tries once more as a single plain request instead of giving up; "thinking off" is not
offered on this endpoint the way it is on the Messages API, so nothing extra is sent for it either way. The key is
sent only to the base URL you typed, held in this tab's memory, and never logged, written down, or sent anywhere
else.

**The browser's own password manager, not this page, may remember the key.** A `type="password"` field is exactly
what Chrome's save-password prompt looks for, with or without a `<form>` around it; the base-URL field (plain text)
is never offered this way, which is why reopening the page can show a key still filled in with no address to go
with it. `autocomplete="new-password"` on the key fields (here and on ElevenLabs') tells the browser this is not an
existing login to offer back, same as a "choose a new password" field elsewhere would - it stops the autofill
suggestion, though a browser can still ask to save a key you type and submit, independent of anything this page
does. If Chrome ever offers to save one of these, decline it (chrome://settings/passwords afterwards removes one
already saved).

**CORS.** A browser only calls another address when that address answers with CORS headers for this page's origin.
Some gateways don't expect a browser page as their caller; other servers vary. A direct call that fails this way
looks, from the page, exactly like a wrong address or no network at all: `fetch()` gives the same opaque rejection
for all three, so the page cannot tell them apart and says so. A server you don't control may need its own CORS
setting turned on; see its docs. A server of your own can simply allow the page's origin.

## Her voice

By default she speaks with the browser's own voice (Web Speech API), picked to match the avatar's gender and, now,
the exact region of your browser's own language (`en-US` rather than just "English") by the installed voice's own
name (`../agent-server/browser-voice.js`'s `voiceNameFor`), preferring a cloud ("network") voice over a local one
when both match — a cloud voice (Chrome's Google voices, Edge's "Online (Natural)" ones) is almost always far more
natural than an offline one of the same name. That guess is only ever a proxy for the real thing: a **Her voice**
dropdown on the sign-in sheet lists every voice your own browser actually has installed (via the same file's
`resolveVoices()`), defaulting to "Automatic" (the guess above), so you can just pick the one you want directly.
Picking one reloads the avatar with it, live or not.

**ElevenLabs**, under "Speak with ElevenLabs instead of the browser's voice" on the sign-in sheet, is optional and
off by default. Give an API key and a voice ID and every line is sent to ElevenLabs' "stream with timestamps" route
before it is queued, so the avatar speaks real ElevenLabs audio with real per-character timing instead of an
estimate (`elevenlabs.js`, the same route `../agent-server/tts.mjs`'s `elevenlabsEngine()` uses server-side,
reimplemented here without Node's `Buffer`). A failure (a bad key, a network problem) falls back to the browser's
voice for the rest of that call, once, with a note, rather than retrying ElevenLabs every sentence. Rather than
requiring you to already know (and paste in) a raw voice ID, **Find my voices** next to the voice-ID field calls
ElevenLabs' own `GET /v2/voices` with the key just typed in and offers the account's own voices, by name, as
suggestions on that same field.

**The key, here specifically, is a real tradeoff, not just this kit's usual "typed in, held in this tab's memory
only" one.** ElevenLabs' own guidance is that a key given to a browser should be treated as already compromised —
the sanctioned pattern is a short-lived token minted by a server you control, and this page has no server of its
own. If you use this, prefer a key scoped to ElevenLabs alone, and rotate it if you are ever unsure where it has
been. See the note on the page itself.

## What it reuses

- [`../agent-server/stage.js`](../agent-server/stage.js) and
  [`browser-voice.js`](../agent-server/browser-voice.js): the viewer, the behaviour module, and speaking with the
  browser's own voice on an estimated clock (imported, not edited — though `browser-voice.js`'s `voiceNameFor` picks
  up the network-voice preference above for every example that uses it, not just this one).
- [`../voice-to-voice/adapters/brain.js`](../voice-to-voice/adapters/brain.js): `brainApi` (an address with or
  without a trailing `/v1`), `streamChat` and `createSentences` (the streamed reply, split into speakable sentences
  as it arrives), `canonTags` and `tidySpoken` (near-miss expression tags corrected; markdown and tags taken out for
  the transcript), `capHistory` (what goes back to the model) (imported, not edited).

Added here: `gateway.js` (the one request to the text model, the persona, the presets, the CORS message),
`elevenlabs.js` (the optional real-voice call), `app.js`, `index.html`, `phone.css` (the page).

## Her persona

`gateway.js`'s `IRIS_PERSONA` is a short, original system prompt: a warm, helpful voice assistant, a little playful,
who keeps answers to one to three plain spoken sentences. It is editable on the page before the call, under "Her
instructions". A fixed line is always added after it, teaching the one expression tag a reply may carry
(`[smile]`, `[nod]`, …), which the avatar performs and never speaks.

## What she can do besides talk

Two more abilities, taught the same way as her expression tags above (the same fixed line in `gateway.js`'s
`FACE_HINT`, never shown in the editable persona box): a tag of her own choosing, in her own reply, performed and
never spoken.

- **`[look:left]`, `[look:right]`, `[look:center]`** turn her head that way — an eased camera move
  (`stage.viewer.setPose({ yaw }, { easeS })`), not a new expression in the viewer itself.
- **`[switch:<name>]`** (`iris`, `sofia`, `marcus`, `nova` or `nami`) becomes a different avatar mid-call, the same
  `loadAvatar()` the pickers use — but without interrupting the very turn that asked for it: any sentence still to
  come in that same reply speaks as the new face once it has loaded, not lost. She is told to switch when asked for
  someone else by name, or any time she judges it genuinely fits the moment — sparingly, and saying something as
  she does it, not silently.

Either tag may appear once, between sentences, in an otherwise ordinary reply (`"Let me check. [look:left] Yes,
that's the one."`); `app.js`'s `applyActions()` strips it out of what is spoken or shown before it ever reaches the
transcript, the TTS call, or the viewer's own tag parser.

## Known limits

- **No demo mode.** Nothing here plays without a real base URL and a real key; a scripted call was deliberately
  left out of this example.
- **No passcode or lock screen.** The base-URL-and-key sheet in front of the call is the whole gate: there is
  nothing narrower, such as a code that unlocks only the microphone.
- **The model's memory of a turn is only what she actually said (and did).** Each sentence, tag included, is added
  to history as it is spoken or performed, so interrupting her partway through a reply leaves exactly what she
  actually got to say or do, not the rest she never reached — the opposite risk from before: she may now "remember"
  starting an answer, or a switch, she did not finish. Either way, the transcript on screen only ever shows what was
  actually queued to speak.
- **Echo with loudspeakers is untested**, as in `../voice-to-voice/`: every automated run used a stand-in for your
  voice, never a real microphone. Use headphones if barge-in by voice does not behave.
- Browser speech recognition and speech synthesis vary a great deal by browser and operating system; only Chromium
  was tried, and only with its fake microphone and no installed voice (see Tests).
- No memory between page loads: this is a short call, not an agent. Her two abilities above are fixed, built-in
  actions, not a general tool-calling mechanism (no OpenAI "tools"/`tool_calls` - see `app.js`'s own comment on why).
- An API key typed into a published, public page is visible to anyone who opens that tab's network inspector while
  the call is live; it is never written to storage or logged, but the page itself cannot stop someone looking over
  your shoulder at your screen or your browser's own tools. **This applies doubly to an ElevenLabs key** — see
  "Her voice" above.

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
- **Switching avatars**, both before a call (the sheet's own picker) and during one (the call screen's picker):
  neither reloads the page or loses an already-typed base URL and key; a mid-call switch interrupts whatever she
  was saying and keeps the same transcript and conversation going as the new avatar once it has loaded.
- **Her own two abilities**: `[look:left]`/`[look:right]`/`[look:center]` turns her head without ever being spoken
  or shown; `[switch:<name>]` switches her face mid-reply without a page reload, without interrupting the rest of
  that same reply, and without losing the conversation so far - neither tag is ever shown in the transcript.
- **The voice picker**: `voiceNameFor`'s own unit tests cover the exact-region preference (an installed `en-GB`
  voice no longer answers an `en-US` request when an `en-US` one is also installed) and `listVoices`/
  `resolveVoices`; the page's own **Her voice** dropdown lists whatever the browser reports (nothing, in headless
  Chromium — see "Not tested" below) plus the "Automatic" default.
- **ElevenLabs**, against a stand-in reached by intercepting the page's own request to `api.elevenlabs.io` (Playwright
  route interception, not a real account): the key is sent as the `xi-api-key` header, never as part of the URL and
  never logged; the clean, tag-free line is what is sent, not the raw tagged reply; a bad key falls back to the
  browser's voice once, with a note, and the call keeps going rather than stalling; **Find my voices** lists an
  account's voices by name as suggestions on the voice-ID field.
- **The CORS-failure message**: the stand-in's connection is made to fail the way a cross-origin refusal would (the
  page's own `fetch` made to reject), and the page shows the message, not a crash. A real CORS refusal cannot be
  faithfully reproduced by a server this test also controls — a browser blocks the response before the page's code
  ever sees it, which is not the same as a server that answers late or not at all — so this checks the page's
  handling of that failure shape, not a real cross-origin block.
- Screenshots were looked at by hand at 1280×800 and 390×844.

**Not tested:** any real gateway, Hugging Face endpoint, server of your own, or real ElevenLabs account; a real
microphone or a real installed voice (headless Chromium has neither; the live-round test drives the page through
typed input, not speech); a real CORS refusal from a real other-origin server; any browser but Chromium; a long call
(context growth, many turns); a model that reliably chooses to use `[look:…]`/`[switch:…]` on its own (every test
here puts the tag directly in the stand-in's reply - whether a real model reaches for them, and how often, depends
on the model).
