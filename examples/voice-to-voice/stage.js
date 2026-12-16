// The avatar on the page: the viewer, the behaviour module (breathing, gaze, blinks, thinking, expressions) and a probe that
// records what the mouth is doing each picture frame (the latency of a mouth is hard to see; the tests read the numbers).
import { OpenAvatarViewer } from "../../viewer/openavatar-viewer.js";
import { createBehaviour } from "../../viewer/openavatar-behaviour.js";
import { homeZoomFor } from "../../avatars/home-zoom.js";

export const QUALITIES = ["full", "small", "tiny"];
/** The small model (about 28 MB) on a phone or tablet, the full one (about 45 MB) on a desktop. tiny (about 4 MB) is for tests. */
export const defaultQuality = () => (matchMedia("(pointer: fine)").matches ? "full" : "small");

/**
 * @param {HTMLElement} target   the canvas is put inside it
 * @param {{ persona: { id: string, seed: number, mood: object }, quality: string, onProgress?: (f: number) => void }} o
 * @returns {Promise<{ viewer: any, behaviour: any, mouth: Array<object>, mouthNow: object|null, destroy(): void }>}
 */
export async function createStage(target, o) {
  const canvas = document.createElement("canvas");
  canvas.className = "stage-canvas";
  canvas.setAttribute("aria-label", "The avatar");
  target.prepend(canvas);
  let viewer;
  try {
    viewer = await OpenAvatarViewer.create(canvas, { modelUrl: new URL(`../../avatars/${o.persona.id}/${o.quality}.bin`, import.meta.url).href, background: "#0f1013",
      on: { progress: f => o.onProgress?.(f) } });
  } catch (error) { canvas.remove(); throw error; }
  // Marcus's own default camera distance differs from the rest at this quality tier; corrects for it so he frames
  // the same amount of head and shoulders as whichever other avatar sits in the next seat, or the last one shown.
  viewer.setPose({ zoom: homeZoomFor(o.persona.id, o.quality) });
  // The lexicon gives the mouth's text hint its pronunciations; without it the viewer falls back to spelling rules.
  OpenAvatarViewer.loadLexicon?.().catch(() => {});
  // autoThink off: the session calls think() itself when the turn is over. leanIn 0: in a cropped view a lean reads as a zoom.
  const behaviour = createBehaviour(viewer, { persona: { seed: o.persona.seed, leanIn: 0 }, config: { autoThink: false, thinkTimeoutS: 120 } });
  try { behaviour.setMood(o.persona.mood); behaviour.setDirector?.(true); } catch { /* an older module */ }
  const stage = { viewer, behaviour, canvas, mouth: [], mouthNow: null,
    destroy() { try { behaviour.destroy(); viewer.destroy(); } catch { /* gone */ } canvas.remove(); } };
  // The speech controls as the mouth driver wrote them, every picture frame.
  viewer.addLayer(ctx => {
    const w = ctx.driverWeights || {}; let open = 0;
    for (const k of ["wide", "ah", "ee", "oo", "mid"]) open += w[k] || 0;
    stage.mouthNow = { at: performance.now(), open, press: w.press || 0 };
    stage.mouth.push(stage.mouthNow); if (stage.mouth.length > 6000) stage.mouth.splice(0, 3000);
    return {};
  });
  return stage;
}
