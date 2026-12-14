# media/samples

One short line per avatar, used by the README and by the examples.

| File | What |
|---|---|
| `samples.json` | The lines, written the way a language model would write them, with expression tags such as `[smile]`. |
| `<id>.wav`, `<id>.json` | The line in that avatar's voice (24 kHz mono) and its timings: `{ text, timings: [{ char, start, end }] }`, one entry per character, in seconds. |
| `<id>.webm` | A recording of the avatar saying the line, picture and sound (VP9 and Opus, 480 by 600). |
| `<id>.webp` | The same recording as a silent animated picture. |

`iris-360` has no line of its own: its recording is Iris's line with the camera making one lap around the model.

The voices are Kokoro-82M voices (Apache-2.0 model): `af_heart` (Iris), `af_bella` (Sofia), `am_michael` (Marcus), `af_nova`
(Nova) and `af_river` (Nami). The recordings were made from this repository's own viewer by `scripts/make-samples.mjs`.

Everything here is CC BY 4.0 (`../../avatars/LICENSE`).
