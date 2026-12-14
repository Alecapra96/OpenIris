// The filler method with no agent and no server: a timer plays the agent, the browser's voice plays the clips.
// The decision and the timing are filler.mjs, the same module the agent-server uses.
import { createStage } from "../agent-server/stage.js";
import { createFiller, classify } from "./filler.mjs";

const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
const status = (text, busy = false) => { $("status").textContent = text; $("status").classList.toggle("busy", busy); };
const clips = (await (await fetch("clips/clips.json")).json()).clips;

const stage = await createStage({
  canvas: $("canvas"), audio: $("voice"), avatar: query.get("avatar") || "iris", quality: query.get("quality") || "small",
  onProgress: f => status(`Loading ${Math.round(f * 100)}%`),
  onCaption: (text, item) => { $("caption").textContent = text; $("caption").style.opacity = item.filler ? 0.6 : 1; },
  onIdle: () => { if (!working) status("Ready"); },
}).catch(e => { status("Could not load the avatar: " + e.message); throw e; });
window.avatar = stage;

let working = false, replyTimer = 0, t0 = 0, n = 0;
const LETTERS = { A: "A, a plain acknowledgement", S: "S, a soft acknowledgement", N: "N, no clip" };
const log = (line, fresh = false) => { $("log").textContent = (fresh ? "" : $("log").textContent) + `+${((performance.now() - t0) / 1000).toFixed(1).padStart(4)} s  ${line}\n`; };

const filler = createFiller({
  clips,
  playAtMs: Number(query.get("mark")) || 2000,                    // ?mark= and ?still= (milliseconds) shorten the waits for a quick look
  stillAtMs: Number(query.get("still")) || 15000,
  isSilent: () => !stage.speaking,                                 // never over her own voice
  isBusy: () => working,                                           // only while the "agent" is still working
  play(clip) { log(`filler: "${clip.text}"`); stage.enqueue({ id: "f" + n++, text: clip.text, filler: true }); },
});

function hear(text) {
  // A new line while she works or speaks: the old turn is over. Stop her, forget the old reply and its filler.
  clearTimeout(replyTimer); if (stage.speaking) stage.drop();
  t0 = performance.now(); $("heard").textContent = text;
  log(`heard: "${text}"`, true);
  log(filler.on ? `classifier: ${LETTERS[classify(text)]}` : "the filler is off");
  const wait = Number($("delay").value);
  working = true; stage.behaviour.think(); status("Thinking…", true);
  filler.utterance(text);
  replyTimer = setTimeout(() => {                                  // the pretend agent is done
    working = false;
    const after = filler.agentSaid();                              // what a real agent's say() would be told
    log(`reply${after ? ` (the agent is told: a filler already played, "${after}")` : ""}`);
    stage.enqueue({ id: "r" + n++, text: `[smile] Here is my answer, after ${wait} seconds of pretend work.` });
  }, wait * 1000);
}

$("delay").oninput = () => { $("delayout").textContent = $("delay").value + " s"; };
$("on").onchange = () => filler.setOn($("on").checked);
$("type").onsubmit = e => { e.preventDefault(); const text = $("text").value.trim(); if (text) { $("text").value = ""; hear(text); } };
for (const b of $("examples").children) b.onclick = () => hear(b.textContent);
$("start").onclick = () => {
  stage.unlock();                                                  // inside the click: sound may start from now on
  $("start").hidden = true; status("Ready");
  for (const el of document.querySelectorAll("#text, #send, #examples button")) el.disabled = false;
};
status("Press Start"); $("start").disabled = false;
addEventListener("pagehide", () => stage.destroy());
