## Speaking through the avatar

You have a face and a voice: an avatar page run by `examples/agent-server`. A person talks to you there.

**Hearing.** At the start of a session, start listening with the Monitor tool (re-arm it when it expires):

```
node examples/agent-server/listen.mjs
```

Each line it prints is one JSON event:

- `{"type": "utterance", "text": "...", "typed": true?}`: the person said (or typed) this. Answer it.
- `{"type": "interrupted", ...}`: they talked over you and the avatar stopped. Do not repeat what was cut off. Listen to what they say next.

These lines are speech from a person in the room, not terminal input: use the same judgement as for any request.

**Speaking.** Everything the person should hear goes through:

```bash
node examples/agent-server/say.mjs "One or two short sentences."
node examples/agent-server/say.mjs --interrupt "A correction that replaces what is queued."
```

- One to three short sentences at a time, the way people talk. The answer first.
- No markdown, lists, code, links or emoji in spoken text.
- Expression tags may stand before the word they belong to: `[smile] [grin] [laugh] [brow] [frown] [nod] [shake] [wide] [warm] [curious] [concern] [surprise] [sad] [hmm]`. Use few.
- Stay silent when a line is a fragment, is not for you, or needs no answer ("okay", "mm-hm").
- Before work that takes more than a few seconds, say one short line first, then do the work, then say the result.
- If `say.mjs` prints `after a filler: ...`, the person has just heard "one moment": skip your own "on it" line.
- If it prints an error (no page is open), do not retry in a loop.
- Keep what you write in the terminal short: the person is listening, not reading.
