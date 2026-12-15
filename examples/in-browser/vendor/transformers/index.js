// The one way to import Transformers.js in this example (OpenIris code, not part of the package).
// Only its tokenizer is used. The bundle also contains a copy of ONNX Runtime Web whose default is to fetch its WebAssembly
// files from cdn.jsdelivr.net: no session is ever created through it here, and it is pointed at the files in this folder's
// sibling so that it could never reach for the CDN.
export * from "./transformers.js";
import { env } from "./transformers.js";
const ort = new URL("../onnxruntime-web/", import.meta.url).href;
env.backends.onnx.wasm.wasmPaths = { mjs: ort + "ort-wasm-simd-threaded.jsep.mjs", wasm: ort + "ort-wasm-simd-threaded.jsep.wasm" };
env.useWasmCache = false;
env.allowLocalModels = false;
export const TRANSFORMERS_VERSION = "4.3.2";
