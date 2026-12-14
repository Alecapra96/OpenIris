# Avatar provenance

| Avatar | Version | Files | Details |
|---|---|---|---|
| **Iris** | v25 | `iris/full.bin`, `iris/small.bin`, `iris/tiny.bin` | [`iris/PROVENANCE.md`](iris/PROVENANCE.md) |
| **Sofia** | v8 | `sofia/full.bin`, `sofia/small.bin`, `sofia/tiny.bin` | [`sofia/PROVENANCE.md`](sofia/PROVENANCE.md) |
| **Marcus** | v4 | `marcus/full.bin`, `marcus/small.bin`, `marcus/tiny.bin` | [`marcus/PROVENANCE.md`](marcus/PROVENANCE.md) |
| **Nova** | v1-hq | `nova/full.bin`, `nova/small.bin`, `nova/tiny.bin` | [`nova/PROVENANCE.md`](nova/PROVENANCE.md) |
| **Nami** | v1 | `nami/full.bin`, `nami/small.bin`, `nami/tiny.bin` | [`nami/PROVENANCE.md`](nami/PROVENANCE.md) |
| **Iris, 360°** | v6b | `iris-360/full.bin`, `iris-360/small.bin`, `iris-360/tiny.bin` | [`iris-360/PROVENANCE.md`](iris-360/PROVENANCE.md) |

All are fictional characters, not likenesses of real people. The training images of every model were generated with
Wan 2.2 T2V-A14B (Apache-2.0). The 360° model is Iris again, trained on views from all around. `catalogue.json` records the
size and SHA-256 of each file.

## License

The model files and posters in this folder are licensed under Creative Commons Attribution 4.0 International (CC BY 4.0,
`LICENSE` in this folder). Give credit where your users can find it, such as an about page, with the avatar's own name:

> "Iris" avatar by Mike Blakemore, from OpenIris (https://github.com/mblakemore/OpenIris), CC BY 4.0

If you changed the model, say so. The viewer code that draws the avatars is in `../viewer/` under Apache-2.0.

## Adding an avatar

Each avatar has a `PROVENANCE.md` beside its files that says whether the character is fictional, what generated the source
images, and the license.
