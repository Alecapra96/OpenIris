# Hologram: a floating head in a mirror pyramid

A page for a phone. It shows the avatar four times around the middle of a black screen, each copy turned so that
the top of the head points away from the middle. Stand a small clear pyramid upside down on the screen and each of
its four sides reflects one copy. Seen from the side, the four reflections sit in the same place inside the pyramid
and look like one head floating there. This is the old stage trick called Pepper's ghost.

With the default model (`iris-360`, which can be seen from every side) each side of the pyramid shows a different
angle, a quarter turn apart, so walking round the pyramid shows the front, the sides and the back.

Files: `index.html`, `hologram.js`, `hologram.css`, `awake-video.js` (a silent video used to keep the screen on),
`pyramid-template.svg` (a cutting template).

## Make a pyramid

You need thin clear plastic (an overhead transparency, or the flat part of clear packaging; 0.2 to 0.5 mm thick),
a ruler, a knife or scissors, and clear tape.

Cut **four identical trapezoids**. For a typical phone (screen about 65 to 70 mm wide):

| | |
|---|---|
| Wide edge `b` (the open top) | 60 mm |
| Narrow edge `a` (stands on the screen) | 10 mm |
| Distance between the two edges (the height of the trapezoid) | 35.4 mm |
| Each sloping edge | 43.3 mm |
| Angle between the wide edge and a sloping edge | 54.7° |

The two parallel edges are centred on each other. `pyramid-template.svg` is this trapezoid at actual size on an A4
page: print it at 100 % (not "fit to page"), check its 100 mm bar with a ruler, lay the plastic on it and cut.

Tape the four pieces together along their sloping edges. The result is a square pyramid with its tip cut off. Stood
on its narrow end it is 25 mm tall, 60 mm across at the top and 10 mm across at the bottom.

**The 45° rule.** The reflection only stands upright if each side leans at 45° to the screen. That fixes the
height of the trapezoid:

```
height of the trapezoid = (b - a) / √2 = (b - a) × 0.707
```

Why: each side leans outward by `(b - a) / 2` from bottom to top. At 45° the pyramid is then also `(b - a) / 2`
tall, and the sloping face between them is `√2` times that. Check with the numbers above: (60 - 10) × 0.707 = 35.4;
the pyramid is (60 - 10) / 2 = 25 mm tall. The sloping edges come out as `(b - a) × 0.866`. If the height of the
trapezoid differs from the rule, the sides are steeper or flatter than 45° and the head leans instead of standing
upright.

**Other sizes.** Multiply every length by the same number (the angles stay the same). Or choose `b` about as wide
as the short side of your screen, keep `a` at 10 to 20 mm, and work out the height with the rule. For example a
tablet with a 160 mm wide screen: `b` = 160, `a` = 20, height (160 - 20) × 0.707 = 99.0 mm, sloping edges 121.2 mm,
and the pyramid is 70 mm tall.

## Run it

The page must be served over HTTP; it does not work opened as a file.

1. On a computer, in the repository root: `npm run serve`, then open `http://127.0.0.1:8787/examples/hologram/`
   to try it in a desktop browser.
2. For a phone on the same network, let the server listen on the network:
   `node scripts/serve.mjs --host 0.0.0.0`, then on the phone open `http://<the computer's address>:8787/examples/hologram/`.
   On a plain `http://` address like this, browsers do not offer the screen wake lock or the microphone. The page
   then keeps the screen on with a silent looping video and hides the microphone button.
3. Or serve the repository over https. If the repository is published with GitHub Pages, the page is at the
   relative path `examples/hologram/` under the site's address.

Then:

1. Tap **Tap to start**. The page goes full screen, keeps the screen on and may now play sound.
2. Turn the screen brightness all the way up and make the room dark.
3. Lay the phone flat, screen up. Stand the pyramid upside down with its narrow end on the middle of the screen.
4. Look from the side, level with the pyramid.

Tap the screen to show or hide the controls. They hide by themselves after a few seconds.

- **Play / Stop / Loop**: five recorded lines from `media/samples/` (one per voice), played with their character
  timings so the lips close and round at the right moments. Loop repeats the line with a 1.5 second pause.
- **Use my microphone**: the mouth follows your voice. Your voice is not played back. Needs https or `localhost`.
- **Size** and **Centre gap**: move the four pictures until each head sits under the middle of one side. A side
  only reflects what lies under it: anything further from the middle of the screen than half the wide edge
  (30 mm for the pyramid above) is cut off, so reduce Size or Centre gap if the top of the head is missing.
  The panel turns see-through while you move a slider.
- **Brightness**, **Zoom**: lighten the picture; move the camera closer or farther.
- **Flip 180°**: turns every picture half a turn, for a setup where the screen faces down onto the narrow end of a pyramid standing the right way up.
- **Auto-rotate**, **Each side shows its own angle**, **Swap left and right sides**, **Left/right trim** (360 model
  only; the last two also need "Each side shows its own angle" on). Swap and trim are both off (0°) by default; if
  walking round the pyramid turns the head the wrong way, tick Swap. If that makes it "almost right" but the left
  and right faces still sit a little ahead of or behind where the front and back faces say they should, nudge Trim
  a few degrees either way until all four line up - see "The 45° rule" above and Limits below for why a real
  pyramid rarely matches the paper calculation exactly.

The slider and switch settings are kept in the browser's local storage under `openiris-hologram-v1`.

## URL options

| Option | Meaning |
|---|---|
| `?size=tiny` \| `small` \| `full` | Which model file to load. Default `small` (about 28 MB for `iris-360`; `tiny` about 4 MB, `full` about 48 MB). |
| `?avatar=<id>` | A folder under `avatars/`: `iris-360` (default), or a front-facing avatar: `iris`, `sofia`, `marcus`, `nova`, `nami`. A front-facing avatar has no sides or back, so all four sides show the same front view. |

Example: `examples/hologram/?avatar=nova&size=tiny`.

## Limits

- **The 360 model is softer** in the face than the front-facing avatars. It has speech shapes and gaze only:
  no blinks, brows, breathing or expressions.
- **Each side updates at a quarter of the frame rate** with the 360 model, because the four angles are drawn in
  turn, one per frame.
- **A mirror swaps left and right.** Each reflection is a mirror image of its picture. The page does not correct
  for this.
- **It is a reflection in clear plastic**, so it is faint. It needs a dark room and a bright screen, and it is
  only visible from the side, not from above.
- With auto-rotate on, the speaker has her back to you part of the time. Turn it off to keep the front on one side.

## What was tested

`node --test tests/hologram.test.mjs` runs the page in headless Chromium with software rendering and the tiny
models, at 390 × 844 and 1280 × 800. It checks that there are no page errors; that the screen has four pictures
above, right of, below and left of a black centre, none touching the screen edge, each with the top of the head
pointing away from the centre; that the four sides of the 360 model differ and the four sides of a front avatar are
the same; that playing a recorded line changes the mouth area; that the microphone button attaches Chromium's fake
microphone; that Flip turns the pictures; that the controls fit a phone screen and hide by themselves; and that the
settings survive a reload.

Not tested: a real phone, a real pyramid, Safari and Firefox, a real microphone, and whether full screen and the
wake lock take effect on a device (headless Chromium used the silent-video fallback). The order of the four angles
around the pyramid, and the exact 90° spacing between them, were worked out on paper, not checked with a pyramid;
that is what Swap and Trim are for - a real pyramid's four faces need not be exactly 90° apart, and which way
"left" and "right" actually fall depends on which way up the pyramid sits and which way it is walked around.

Code: Apache-2.0. Models and recorded lines: CC BY 4.0. The avatars are fictional characters.
