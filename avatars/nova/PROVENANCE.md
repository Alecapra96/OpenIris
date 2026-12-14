# Nova: provenance

Nova is a fictional android character, not a likeness of any real person.

## Files

| File | Bytes | SHA-256 |
|---|---|---|
| `full.bin` | 44,525,459 | `6c1644757450ea55a911021a1bd8ac2cc716032a8d9f2b27e05ecf739a8044e8` |
| `small.bin` | 27,691,864 | `299978e92c0c5a63935e2672117b3238d27ac1dee3302f5ba2fd52f81110a3aa` |
| `tiny.bin` | 4,162,956 | `5d3f21427e94766c5b3837bf6d9d9e65d9e4ceb8f67d3c51def49d3ac8ab1dc8` |

The three `.bin` files are the same model, version **v1-hq**, at three sizes. The same sizes and hashes are in `../catalogue.json`.

## How the model was made

The training images were generated with Wan 2.2 T2V-A14B (Apache-2.0), one frame per image. The model was trained from them
with the OpenAvatar training pipeline (not part of this repository).

## License

Creative Commons Attribution 4.0 International (CC BY 4.0, `../LICENSE`). Credit:

> "Nova" avatar by Mike Blakemore, from OpenIris (https://github.com/mblakemore/OpenIris), CC BY 4.0

## Known visual gaps

- A grey seam area at the neck, under the high collar.
- Mouth shapes are less exact than on the human avatars: the face tracker used in training misreads an android face.

## A request about use

Please do not present Nova as a real person, and do not use her to deceive people about who or what they are talking to.
