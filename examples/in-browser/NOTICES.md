# Third-party code and models in this folder

Everything under `vendor/` comes from the sources below. `vendor/manifest.json` lists every file with its size and
SHA-256, and `tests/in-browser.test.mjs` checks the folder against it. Nothing is loaded from another site at run time
except the model's weights, which the visitor's browser downloads from huggingface.co after a click.

The rest of this folder is OpenIris's own code (Apache-2.0, see the repository's `LICENSE`). It imports the
voice-to-voice example's modules; their third-party parts are listed in `../voice-to-voice/NOTICES.md`.

## Code in `vendor/`

| Path | What | Version and source | License | Changes |
|---|---|---|---|---|
| `vendor/lfm25-audio-demo/audio-model.js`, `audio-processor.js` | Liquid AI's browser runner for LFM2.5-Audio: it loads the ONNX files, computes the mel spectrogram, and runs the model step by step | The Hugging Face Space `LiquidAI/LFM2.5-Audio-1.5B-transformers-js` at revision `e37d7f673ee961a10bf82b0dbd9966679a7708db` (`vendor/lfm25-audio-demo/SOURCE` has the address). SHA-256 of the files as downloaded: `audio-model.js` `d5ea3aface4c7a37eeaa5a9ddf097769c7f09da433149f30c0ffa3889882cd58`, `audio-processor.js` `9d40f8433842c909171c7018576f4f8561ca66d9306d1f613c5ed6224b7e8d8a`, `LICENSE` `61d7e939a05911c765b7e98ffaa1ab5ca6c0174a65350766c25cb10197d19fc8` | **LFM Open License v1.0** (Liquid AI, Inc.). Text: `vendor/lfm25-audio-demo/LICENSE.txt` (the Space's `LICENSE`, verbatim, renamed so that a static host serves it as text) | `audio-model.js` is **modified** and says so in its first lines: (1) its two bare imports, `onnxruntime-web` and `@huggingface/transformers`, are relative paths to the copies in this folder; (2) `generateInterleaved` accepts `options.signal`, an `AbortSignal` that ends generation cleanly (two lines, marked `OpenIris`). `audio-processor.js` is verbatim |
| `vendor/onnxruntime-web/ort.all.bundle.min.mjs`, `ort-wasm-simd-threaded.jsep.mjs`, `ort-wasm-simd-threaded.jsep.wasm` | ONNX Runtime Web, the build whose WebGPU provider is written in JavaScript ("JSEP"), 29 MB | npm package `onnxruntime-web` 1.31.0-dev.20260914-8d85527a0, files from its `dist/` folder. SHA-256: `f29c476abc13f9be7bb0199b4453e822cd42cdb73b6cb37d341b1e9c459d3811`, `c2f80e915e9df63289788a99d434d8c4e00e64e9c1f030f4b80b022458dd2c99`, `62ff86b2f2fa3a79eb87a7e4720e8ea9051942bf975f314181bf7dcef2feac06` | **MIT**, Copyright (c) Microsoft Corporation. The npm package says `"license": "MIT"` and carries no license file; `vendor/onnxruntime-web/LICENSE` is the text of the project's license (<https://github.com/microsoft/onnxruntime/blob/main/LICENSE>). The compiled runtime contains third-party components listed in the project's `ThirdPartyNotices.txt` | none. `index.js` next to them is OpenIris code that names the build and where its files are |
| `vendor/transformers/transformers.js` | Transformers.js, used here for its tokenizer only (0.8 MB) | A single-file bundle of the npm package `@huggingface/transformers` 4.3.2 with its dependencies, made with esbuild in the lab this example comes from. It also contains a copy of `onnxruntime-web` 1.31.0-dev.20260914-8d85527a0 (JavaScript only), which is not used here. The bundle cannot be rebuilt from this folder | **Apache-2.0** (`vendor/transformers/LICENSE`). The packages inside it: `@huggingface/tokenizers` Apache-2.0, `@huggingface/jinja` MIT, `onnxruntime-web` and `onnxruntime-common` MIT, `flatbuffers` and `long` Apache-2.0, `platform` MIT, `guid-typescript` ISC, `protobufjs` and `@protobufjs/*` BSD-3-Clause. Their texts are in `vendor/transformers/licenses/` where the npm package carries one | none to the bundle. `index.js` next to it is OpenIris code: it points the bundle's unused ONNX Runtime at local files in place of its default, a CDN |

## The model, downloaded by the browser (not in this repository)

| Model | Source | Size | License |
|---|---|---|---|
| LFM2.5-Audio-1.5B, ONNX, 4-bit (`q4`) files | `LiquidAI/LFM2.5-Audio-1.5B-ONNX` on huggingface.co at revision `62318d95ddf42a65e742cdd6fd33df91874a801d` | 2,277,166,298 bytes (2.28 GB) | **LFM Open License v1.0** |

## The LFM Open License v1.0 is not a permissive license

It is shaped like Apache-2.0 and adds a commercial-use limit (its section 5): the rights for Commercial Use depend on You
or Your Legal Entity not exceeding the Threshold, defined as "annual revenue of 10 million United States dollars
($10,000,000) or more"; commercial use by a legal entity above it "is not licensed under this Agreement". Non-commercial
and research use by qualified non-profits is exempt from the threshold. Redistribution must carry a copy of the license
and changed files must carry notices of the change: both are done here (`vendor/lfm25-audio-demo/LICENSE.txt`, the first
lines of `audio-model.js`), and the page states the license before it downloads anything.

It applies to the runner in `vendor/lfm25-audio-demo/` and to the weights, and so to using this example. It does not
apply to the rest of OpenIris, and nothing outside this folder depends on it. Read the license itself before you rely on
this summary.

## Media used by the test

`tests/in-browser.test.mjs` plays part of `media/samples/iris.wav` (this repository's own clip) as the microphone. The
stand-in worker makes a tone. No third-party recording is used.
