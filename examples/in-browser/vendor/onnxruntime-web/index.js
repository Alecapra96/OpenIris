// The one way to import ONNX Runtime Web in this example (OpenIris code, not part of the package).
// The build is the one with the WebGPU provider written in JavaScript ("JSEP"): the only one that ran the model's vocoder.
export * from "./ort.all.bundle.min.mjs";
export const ORT_BUILD = "jsep";
const here = new URL("./", import.meta.url).href;
/** The two halves of the WebAssembly runtime, next to this file: nothing comes from a CDN. */
export const ORT_WASM = Object.freeze({ mjs: here + "ort-wasm-simd-threaded.jsep.mjs", wasm: here + "ort-wasm-simd-threaded.jsep.wasm" });
export const ORT_VERSION = "1.31.0-dev.20260914-8d85527a0";
