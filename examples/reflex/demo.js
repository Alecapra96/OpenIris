// The demo (?demo=1): no server and no model. A few rules play the small model, a timer plays the agent, and the browser's
// own voice speaks. It shows the shape of the method, nothing more: a real small model decides far better than these rules.
import { HOLDING } from "./reflex.js";

/** The lines the demo plays by itself after Start. */
export const SCRIPT = ["Hello Iris!", "What is the tallest mountain on Earth?", "Thanks, that is all."];

const SMALL_TALK = [
  [/^(hi|hey|hello|good (morning|afternoon|evening))\b/i, "[smile] Hello! Good to see you."],
  [/^(thanks|thank you|cheers)\b/i, "[warm] You're welcome."],
  [/^(bye|goodbye|see you|good night)\b/i, "[smile] See you later."],
  [/\bhow are you\b/i, "[smile] I'm doing well, thank you."],
  [/\bcan you hear me\b/i, "[nod] Yes, I can hear you."],
  [/^(ok|okay|all right|alright|great|good|fine|got it|i see)\W*$/i, "[nod] All right."],
];
const wait = (ms, signal) => new Promise((resolve, reject) => { const t = setTimeout(resolve, ms); signal?.addEventListener("abort", () => { clearTimeout(t); reject(Object.assign(new Error("aborted"), { name: "AbortError" })); }); });

/** Stands in for createReflex().think: about a third of a second, then small talk or a hand-off. */
export async function demoThink(text, { signal } = {}) {
  const ms = 250 + Math.round(Math.random() * 200);
  await wait(ms, signal);
  const own = SMALL_TALK.find(([re]) => re.test(text.trim()));
  return own ? { reflex: "handled", line: own[1], ms } : { reflex: "escalated", line: HOLDING, request: text, ms };
}

/** Stands in for the agent: what it says to a handed-on line, and how long it "works" first. */
export function demoAgent(text) {
  if (/tallest mountain/i.test(text)) return { afterMs: 4000, text: "Mount Everest. [nod] Its summit is about eight thousand eight hundred and forty-nine metres above sea level." };
  return { afterMs: 4000, text: "This is the demo, so there is no real agent behind me. [smile] A real one would answer your question here, a few seconds after the holding line." };
}
