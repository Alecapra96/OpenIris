// The protocols beyond the page's two main modes: three servers that take the turns themselves ("full duplex"). Each entry
// says, in `tested`, what its code has really met. The interface is the one in realtime.js; duplex-session.js runs them.
//
//   { id: { label, tested, make(), defaultUrl, voice, note } }     voice: the page's voice menu applies to this server
import { createDuplexAdapter } from "./duplex.js";
import { createDialogueHaru, createDialogueSophon } from "./dialogue.js";

export const TESTED = Object.freeze({ lab: "run against a real server in the lab", mock: "only ever run against a mock" });

export const EXTRA_ADAPTERS = {
  "dialogue-sophon": { label: "Full duplex: Sophon-Realtime bridge", tested: TESTED.lab, make: () => createDialogueSophon(), defaultUrl: "ws://127.0.0.1:8904/", voice: false,
    note: "The server's own engine decides when you have finished and when you cut in. Good answers; 2 to 5 s to the first sound in the lab. Esc mutes the current reply. The voice is chosen when the server starts. Use headphones." },
  "dialogue-haru": { label: "Full duplex: Haru-4B on speech.cpp", tested: TESTED.lab, make: () => createDialogueHaru(), defaultUrl: "ws://127.0.0.1:8901/v1/dialogue", voice: false,
    note: "The model hears you while it speaks and decides for itself when to talk, frame by frame. A research model: the timing is real, the answers are unreliable. It cannot be told to stop: Esc mutes it until it pauses. Use headphones." },
  "realtime-duplex": { label: "Full duplex: llama.cpp /v1/realtime", tested: TESTED.mock, make: () => createDuplexAdapter(), defaultUrl: "ws://127.0.0.1:8900/v1/realtime", voice: true,
    note: "llama.cpp's WebSocket with a model that speaks while it listens: no turns, 80 ms in gives 80 ms out. No such model was available when this was written, so this mode has never met a real server." },
};
