# Iris, 360°: provenance

The same fictional character as Iris (`../iris/`), in a model that can be viewed from every side. Not a likeness of any real
person.

## Files

| File | Bytes | SHA-256 |
|---|---|---|
| `full.bin` | 56,466,687 | `60f33fc86e82f687a8b8b3d54f245d0517eb1091af6beec185dbdabccd9ca326` |
| `small.bin` | 35,218,227 | `29b6f651eab38203b30996a848e183fea1b1b0503ae29e146b0b2a3fb828ce5f` |
| `tiny.bin` | 2,300,498 | `a0710892ab9cb851647046bfdd3738da0d32746b2db91410883941d27c528c2c` |

The three `.bin` files are the same model at three sizes. The same sizes and hashes are in `../catalogue.json`.

## How the model was made

The training images were generated with Wan 2.2 T2V-A14B (Apache-2.0), one frame per image. The model was trained from them
with the OpenAvatar training pipeline (not part of this repository).

## Licence

Creative Commons Attribution 4.0 International (CC BY 4.0, `../LICENSE`). Credit:

> "Iris" avatar by Mike Blakemore, from OpenIris (https://github.com/mblakemore/OpenIris), CC BY 4.0

## Known visual gaps

- The face is softer than the front-facing Iris.
- It has speech shapes and gaze only: no blink, brow, breathing or trained expressions.

## A request about use

Please do not present Iris as a real person, and do not use her to deceive people about who or what they are talking to.
