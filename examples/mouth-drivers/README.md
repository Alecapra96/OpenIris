# Three ways to move a mouth

One recorded line plays on three copies of the same avatar. Each mouth is driven a different way, and a table says how
close the two cheaper ways come to the best one.

**Live: <https://mblakemore.github.io/OpenIris/examples/mouth-drivers/>**

```bash
npm run serve        # then open http://127.0.0.1:8787/examples/mouth-drivers/
```

The page needs no server of its own and sends nothing anywhere: the three mouths and the numbers are worked out in the
browser. Pick an avatar and one of the five recorded lines (`media/samples/<id>.wav` with its timings), press **Play**, or
drag the slider or the plot to hold one moment still. `?avatar=`, `?clip=` and `?quality=small|tiny|full` do the same from
the address.

## The three drivers

| Driver | What it needs | What it does | Where it is |
|---|---|---|---|
| **Timed** | The sound and the start and end time of every character of the text | Turns the text into sounds (with a pronouncing dictionary) and shows each sound's mouth shape at its time. Lips close for p, b and m and round for oo. | In the viewer: `driver: "timed"` |
| **Shapes from audio** | The sound only | Every 16 ms it compares a short window of the sound with stored examples of 15 mouth shapes and blends the nearest. It listens before a 0.12 s delay, so the shape is ready when the sound is heard. | [`../voice-to-voice/visemes.js`](../voice-to-voice/visemes.js) (`viseme-core.js`, `viseme-worklet.js`), registered with the viewer as `"audio-visemes"` |
| **Loudness** | The sound only | Opens the mouth with the level of the sound and guesses lip closures from the sound. | In the viewer: `driver: "loudness"` |

## Which to use

- **You have timings** (a speech service that reports them, or text you can align to the audio with the viewer's
  aligner): use the timed driver. It is the only one that knows which sound is being said.
- **You have sound and nothing else** (a speech-to-speech model, a recording, a voice with no timings) and you own the
  audio graph: shapes from audio. Over the five lines here it follows the timed mouth more closely than loudness does and
  is not early or late. It costs more to set up: an audio worklet, a 14 kB model file, and the sound must pass through
  your own Web Audio nodes with a delay of 0.12 s or more. [`../voice-to-voice/player.js`](../voice-to-voice/player.js)
  shows the whole graph.
- **You want the least code**, or the sound is live and cannot be delayed (a microphone): loudness. One call,
  `v.attachAudio(audio, { driver: "loudness" })`. The mouth moves with the voice, and that is all it promises.

Neither audio driver recovers the words. Shapes from audio opens and shuts the mouth at about the right times; it names the
right sound in about one frame in five (table below). If the exact lip shapes matter, get timings.

## What the numbers mean

All of them compare one audio driver with the timed driver on the same line. The timed driver is the reference, not the
truth: it is the viewer's reading of the text, not a recording of a real mouth.

Each driver is run off line, frame by frame at 60 pictures a second, as it would run in a page that plays the line through
a 0.12 s look-ahead delay: at every picture frame it is given only the sound it could have seen by then. A viseme frame is
taken to reach the page 20 ms after its window ends. The result is seven speech controls per frame (`ah`, `wide`, `oo`,
`ee`, `mid`, `smile`, `press`).

| Row in the page | Meaning |
|---|---|
| How well the opening follows it | "Opening" is the sum of the five opening shapes less the lip press, kept between 0 (shut) and 1 (wide open). The figure is the correlation of the two openings over the line: 1 is the same movement, 0 is unrelated. |
| Best lag | The two openings are slid against each other by up to 0.2 s. This is the shift at which they agree most; negative means the driver is early. The correlation at that shift is given beside it when the shift is not zero. |
| Average difference in opening | The mean of the absolute difference between the two openings, on the 0 to 1 scale. |
| Phrase starts matched | A phrase start is the opening rising through 0.2 after at least 0.12 s below it. Counted: how many of the timed mouth's starts have a start of this driver within 0.2 s. |
| Lag of those starts | For the matched starts, how much later this driver's start is: the median, and the 10th to 90th percentile. |
| How well the jaw drop follows it | The same correlation for the jaw alone (`wide` + 0.8 × `ah`). |
| Lips closing for p, b, m | The correlation of the `press` control. |
| Right sound, frame by frame | Shapes from audio only. For each 16 ms analysis frame inside a spoken sound: is the nearest of the 15 shapes the one that sound belongs to? The share that are. |

The plot shows the three openings over the line.

## Measured

**The five recorded lines of this repository** (Kokoro voices, 6.4 to 7.8 s each). These figures come from
`node examples/mouth-drivers/compare.mjs`; the page shows the same ones, and the test checks that it does.

| Line | Opening correlation: shapes / loudness | Best lag: shapes / loudness | Average difference: shapes / loudness | Phrase starts matched: shapes / loudness | Right sound (shapes) |
|---|---|---|---|---|---|
| Iris | 0.70 / 0.58 | 0 / -50 ms | 0.18 / 0.25 | 6 of 8 / 4 of 8 | 25 % |
| Sofia | 0.68 / 0.50 | 0 / -50 ms | 0.20 / 0.34 | 4 of 5 / 4 of 5 | 23 % |
| Marcus | 0.66 / 0.51 | 0 / -33 ms | 0.20 / 0.30 | 2 of 4 / 2 of 4 | 23 % |
| Nova | 0.52 / 0.54 | -17 / -33 ms | 0.26 / 0.28 | 3 of 9 / 3 of 9 | 20 % |
| Nami | 0.70 / 0.50 | -17 / -67 ms | 0.16 / 0.29 | 3 of 5 / 3 of 5 | 14 % |
| **All five** | **0.65 / 0.53** | | **0.20 / 0.29** | **18 of 31 / 16 of 31** | **21 %** |

In plain words: shapes from audio follows the timed mouth better than loudness on four lines of five and about equally on
Nova's. It is on time, where loudness runs 33 to 67 ms early. It does not tell the sounds apart: the nearest shape is
right for 14 to 25 % of frames, and a vowel is told from a consonant for 50 to 64 %. The jaw alone and the lip closures
are followed poorly by both (jaw 0.17 to 0.42 for shapes and 0.36 to 0.58 for loudness; lip press 0.32 or less for
shapes and 0.41 or less for loudness).

**The lab this example comes from** measured the same code on another clip (a 7.2 s Kokoro greeting that is not in this
repository). Its figures, copied from its notes:

| Against the timed driver | Shapes from audio | Loudness |
|---|---|---|
| Correlation of mouth opening | 0.67 | 0.51 |
| Best lag (positive is late) | 0 ms | -83 ms (0.59 there) |
| Mean absolute difference of opening | 0.19 | 0.30 |
| Phrase starts matched | 4 of 6 | 3 of 6 |
| Start lag, median (10th to 90th percentile) | 23 ms (-72 to 34) | 36 ms (14 to 99) |
| Correlation of jaw drop | 0.28 | 0.24 |
| Lip closure (`press`) | 0.13 | 0.13 |

Over three Kokoro clips the lab's opening correlation averaged 0.70 against 0.57, and starts matched 76 % against 52 %.
Frame by frame the nearest shape was right 17 % of the time (in the top three 35 %, vowel or consonant 49 %). The lab also
timed the analysis in a real page: frames reached the mouth driver 17 to 59 ms (mean) and at most 96 ms after their sound
with a hardware GPU, inside the 120 ms delay. On a loaded machine drawing in software the mean reached 110 ms and the
maximum 171 ms in some runs.

The classifier is [HeadAudio](https://github.com/met4citizen/HeadAudio)'s (MIT, see
[`../voice-to-voice/NOTICES.md`](../voice-to-voice/NOTICES.md)): 12 MFCCs against 39 Gaussian prototypes of the 15 Oculus
visemes, with its prototypes unchanged.

## Command line

```bash
node examples/mouth-drivers/compare.mjs                 # all five lines, and the totals
node examples/mouth-drivers/compare.mjs --clip nova     # one line
node examples/mouth-drivers/compare.mjs --clip path/to/clip --json out.json
```

Node 22, standard library only: no browser, no GPU. A clip of your own is `clip.wav` (16-bit PCM, any rate, mono or
stereo) beside `clip.json` (`{ "text": "...", "timings": [{ "char": "H", "start": 0.08, "end": 0.16 }, ...] }`, one entry
per character, in seconds). `--json` writes the per-frame tracks as well.

## What was tested

```bash
node --test tests/mouth-drivers.test.mjs      # from the repository root
```

- Under Node: the measures on made-up series (correlation, best lag, phrase starts, opening, jaw); the WAV reader; the three
  drivers on all five lines (every driver opens the mouth and shuts it after the line; shapes from audio is within 35 ms
  of the timed mouth on every line and closer than loudness over the five).
- In headless Chromium with software rendering and the tiny models, 1280 by 800: the page loads three faces; the table
  is full and its figures are the command line's; for each face, the picture of the mouth at that driver's widest opening
  differs from the picture with the mouth shut, and the same moment drawn twice does not differ; Play gives sound at the
  output, the clock runs, all three openings change, and it stops at the end of the line; another line gives new
  figures without a reload; no page errors.
- At 390 by 844: the three faces stay side by side and level, nothing is wider than the screen, and an avatar opens with
  its own line.

Not tested: any browser but Chromium; a real phone; the small and full models in the automated test (the page was looked
at with the small model in screenshots); whether a person finds one mouth more convincing than another. Nobody rated the
pictures: the numbers compare controls, not what a viewer sees.

## Files

| File | What it is |
|---|---|
| `index.html`, `style.css`, `page.js` | the page |
| `sim.js` | the three drivers run off line on one clip, and the measures that compare them |
| `compare.mjs` | the same on the command line |

The stage, the personas, the resampler, the viseme analyser and its model are imported from
[`../voice-to-voice/`](../voice-to-voice/); nothing is copied.
