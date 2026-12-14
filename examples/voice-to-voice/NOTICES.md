# Third-party code and models in this folder

Everything under `vendor/` is copied unchanged from the sources below. Nothing is loaded from another site at run time.
The rest of this folder is OpenIris's own code (Apache-2.0, see the repository's `LICENSE`).

| Path | What | Version and source | License |
|---|---|---|---|
| `vendor/silero-vad/silero_vad_v5.onnx` | Silero VAD v5, the voice-activity model used for turn detection (2.3 MB) | The model is by the Silero Team (<https://github.com/snakers4/silero-vad>). This file was taken from the npm package `@ricky0123/vad-web` 0.0.31, which redistributes it; none of that package's code is used. sha256 `2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f` | **MIT**, Copyright (c) 2020-present Silero Team. Text: `vendor/silero-vad/LICENSE` |
| `vendor/onnxruntime-web/ort.wasm.min.mjs`, `ort-wasm-simd-threaded.mjs`, `ort-wasm-simd-threaded.wasm` | ONNX Runtime Web, the WebAssembly-only build (no WebGPU), which runs the model above (14.3 MB) | npm package `onnxruntime-web` 1.31.0-dev.20260914-8d85527a0, files from its `dist/` folder. sha256 of the `.wasm`: `06ba057753da3847e4c24f02d91ab133455b0817c69a44993a9a53a2146df9e3` | **MIT**, Copyright (c) Microsoft Corporation. The npm package says `"license": "MIT"` and carries no license file; `vendor/onnxruntime-web/LICENSE` is the text of the project's license (<https://github.com/microsoft/onnxruntime/blob/main/LICENSE>). The compiled runtime contains third-party components listed in the project's `ThirdPartyNotices.txt` |
| `vendor/headaudio/modules/*.mjs`, `vendor/headaudio/dist/model-en-mixed.bin` | HeadAudio by Mika Suominen: the audio-to-viseme processor (MFCC features, an energy gate, Gaussian phoneme prototypes) and its English model (14 kB) | npm package `@met4citizen/headaudio` 1.1.0 (<https://github.com/met4citizen/HeadAudio>) | **MIT**, Copyright (c) 2025 Mika Suominen. Text: `vendor/headaudio/LICENSE` |

`viseme-core.js`, `viseme-worklet.js` and `visemes.js` are OpenIris code written against HeadAudio's modules and model
format. `vad.js` and `vad-worker.js` are OpenIris code that runs the Silero model on ONNX Runtime Web.

## Models you download yourself (not in this repository)

| Model | Used for | Source | License |
|---|---|---|---|
| LFM3-Audio-2B (GGUF) | speech recognition, speech, and the speech-to-speech mode | `LiquidAI/LFM3-Audio-2B-GGUF` on Hugging Face | **LFM Open License v1.0** (Liquid AI, Inc.). Not a permissive license: commercial use is licensed only while you or your legal entity stay under 10 million US dollars of annual revenue. Read the license in the model repository |
| A text model, for example Qwen 4 | the answers in the default mode | your choice | check the model card |
| llama.cpp (`llama-server`) | runs both | <https://github.com/ggml-org/llama.cpp> | MIT |

## Media used by the test

`tests/voice-to-voice.test.mjs` plays part of `media/samples/iris.wav` (this repository's own clip) as the microphone.
The mock servers make a tone; no third-party recording is used.
