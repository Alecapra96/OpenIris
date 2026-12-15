// One conversation with a model that takes the turns itself ("full duplex"): the adapters whose `turnDetection` is "model"
// (adapters/duplex.js, adapters/dialogue.js). session.js is the one for the page's two main modes; this has the same shape
// (states, events, start / stop / interrupt / setOption / playerEvent), so the page treats both alike.
//
// What is different here:
//   - Every microphone frame goes to the adapter, silence included: the stream is the server's clock. There is no commit().
//   - The page's voice-activity detector still runs, only to measure and to tell the face that someone is talking.
//   - "speaking" is inferred: the reply may be one stream that never pauses (silence is audio too), so the avatar is speaking
//     while what is being heard is not silence, and a caption is finished when the stream falls quiet.
//   - Latency is one figure: from the end of the user's speech (by the page's detector) to the first sound heard after it.
//     The model may begin before the detector has called the turn over, or before the user has finished: the figure is
//     reported when both ends are known and can be negative. There is no split into turn decision, model and playout.
//   - The page cannot interrupt by voice: the model hears the user and decides. interrupt() (Esc, a tap) stops playback and
//     calls the adapter's cancel(), which mutes the reply where the server has no way to be told. A "flush" event from the
//     adapter means the SERVER decided the avatar was interrupted: playback stops and nothing is sent back.
import { createTextHint } from "./visemes.js";
import { rmsOf, createEmitter } from "./pcm.js";

const CAPTION_CHARS_PER_S = 22;
/** Reply audio quieter than this (RMS) is the model listening, not speaking. */
const QUIET = 0.003;

/** session.js's captions, with cut(): forget what has been shown (a stream that never ends says one thing after another). */
function createCaptions() {
  let items = [], shown = 0, shownItems = 0, total = "", lastAt = 0;
  return {
    reset() { items = []; shown = 0; shownItems = 0; total = ""; lastAt = 0; },
    push(delta, audioPosS) {
      if (!delta) return;
      const at = Math.max(audioPosS, lastAt);
      items.push({ text: delta, at }); total += delta;
      lastAt = at + delta.length / CAPTION_CHARS_PER_S;
    },
    at(playedS) { let s = "", n = 0; for (const it of items) { if (it.at > playedS) break; s += it.text; n++; } shown = s.length; shownItems = n; return s; },
    cut() { items = items.slice(shownItems); total = items.map(it => it.text).join(""); shown = 0; shownItems = 0; },
    get shownChars() { return shown; },
    get text() { return total; },
  };
}

/**
 * @param {Object} o
 * @param {{ viewer: any, behaviour: any }} o.stage
 * @param {any} o.adapter         turnDetection "model": connect, append, cancel, close, on; optional `continuous`, `startBufferS`
 * @param {import("./player.js").StreamPlayer} o.player
 * @param {ReturnType<import("./mic.js").createMic>} o.mic
 * @param {{ textHint?: boolean }} [o.options]
 */
export function createDuplexSession(o) {
  const { adapter, player, mic } = o, B = () => o.stage?.behaviour || null, opt = { textHint: true, ...(o.options || {}) };
  const events = createEmitter(), emit = events.emit;
  const captions = createCaptions(), hint = createTextHint();
  let state = "off", started = false, userSpeaking = false, turn = 0;
  let replyId = null, replySeq = 0, captionTimer = null, stateTimer = null, lastCaption = "", loudUntil = 0, firstLoud = false, segmentDone = false;
  // When the user last started and stopped (by the page's detector) and when the avatar was first heard after that.
  const dx = { userStartAt: null, userEndAt: null, herHeardAt: null, reported: true };
  const history = [], offs = [];
  const now = () => performance.now();
  const log = text => emit("log", { at: now(), text });
  const setState = s => { if (s === state) return; const was = state; state = s; emit("state", { state: s, was }); };
  const face = fn => { try { const b = B(); if (b) fn(b); } catch (error) { console.error("[voice-to-voice] the behaviour module threw", error); } };

  const report = () => {
    if (dx.reported || dx.userEndAt === null || dx.herHeardAt === null) return;
    dx.reported = true;
    const m = { turn, speechEndToFirstAudioMs: Math.round(dx.herHeardAt - dx.userEndAt), turnDecisionMs: null, commitToFirstDeltaMs: null, playoutMs: null, reason: "model" };
    history.push(m); emit("metrics", m);
    log(`turn ${m.turn}: end of speech → first audio ${m.speechEndToFirstAudioMs} ms (full duplex: the model decided)`);
  };

  const startCaptions = () => {
    if (captionTimer !== null) return;
    captionTimer = setInterval(() => {
      const text = captions.at(player.playedS);
      if (text !== lastCaption) { lastCaption = text; emit("caption", { text, final: false }); }
      if (player.visemes) player.visemes.setPrior(opt.textHint ? hint.prior(captions.shownChars / 15) : null);
    }, 40);
  };
  const stopCaptions = () => { if (captionTimer !== null) { clearInterval(captionTimer); captionTimer = null; } };
  const finishReply = (interrupted, playedS) => {
    stopCaptions();
    const text = interrupted ? captions.at(playedS ?? player.playedS) : captions.text;
    lastCaption = text;
    // (a continuous stream's last caption was already given as final when it fell quiet)
    if (!(segmentDone && !interrupted)) emit("caption", { text: interrupted && text ? text.replace(/\s+$/, "") + " —" : text.trim(), final: true, interrupted });
    player.visemes?.setPrior(null);
    firstLoud = false; replyId = null;
  };
  const openReply = () => { replyId = `reply-${++replySeq}`; captions.reset(); hint.reset(); lastCaption = ""; segmentDone = false; firstLoud = false; };
  const stopPlaying = reason => {
    const playedS = player.cancel();
    loudUntil = 0;                                                   // what was queued will not be heard: the next stream starts as silence
    if (replyId !== null) finishReply(true, playedS);
    face(b => b.yield());
    log(`interrupted (${reason}) after ${playedS.toFixed(2)} s of the reply`);
    emit("metrics", { turn, interrupted: true, reason, heardS: playedS });
    setState("listening");
  };

  const session = {
    captions, history, options: opt,
    get state() { return state; },
    get userSpeaking() { return userSpeaking; },
    on: events.on,
    /** Esc, the button, a tap: silence now. What the server does next is the server's affair (see the adapter's cancel()). */
    interrupt(reason = "user") {
      if (state !== "speaking" && !adapter.responding && !player.speaking) return false;
      adapter.cancel();
      stopPlaying(reason);
      return true;
    },
    setOption(name, value) { opt[name] = value; },

    async start() {
      if (started) return;
      started = true;
      await player.attach();
      wire();
      await mic.start();
      setState("listening");
      log(`listening (${adapter.id}; the model takes the turns; speech detector, for measuring only: ${mic.vadKind})`);
    },
    stop() {
      if (!started) return;
      started = false;
      for (const off of offs.splice(0)) off();
      stopCaptions(); clearInterval(stateTimer); stateTimer = null;
      adapter.cancel(); player.cancel(); mic.stop();
      face(b => b.endReply());
      setState("off");
    },

    playerEvent(type, payload) {
      if (type === "ended") {
        if (payload.interrupted) return;                             // stopPlaying() does the rest
        finishReply(false);
        face(b => b.endReply());
        if (state === "speaking") setState("listening");
      } else if (type === "underrun") log(`underrun: ${(payload.gap * 1000).toFixed(0)} ms of silence inserted`);
      else if (type === "pause") log(`waited ${(payload.gap * 1000).toFixed(0)} ms between phrases (the model is slower than speech)`);
      else if (type === "slow") log(payload.slow ? `the model makes ${payload.rate.toFixed(2)} s of speech a second: playing phrase by phrase from now on` : `the model keeps up again (${payload.rate.toFixed(2)}x): playing as it comes`);
    },
  };

  function wire() {
    // --- the microphone: everything goes to the model; the detector only measures
    mic.onFrame = frame => { if (started) adapter.append(frame); };
    offs.push(() => { mic.onFrame = null; });
    offs.push(mic.on("speechstart", () => {
      userSpeaking = true; emit("user", { speaking: true }); face(b => b.user?.({ type: "speechstart" }));
      dx.userStartAt = now(); dx.userEndAt = null; dx.herHeardAt = null; dx.reported = false;
    }));
    offs.push(mic.on("speechend", e => {
      userSpeaking = false; emit("user", { speaking: false });
      face(b => { b.user?.({ type: "speechend" }); b.user?.({ type: "turnend", turnLen: e.durationS }); });
      turn++; dx.userEndAt = now() - (e.reason === "silence" ? mic.silenceS : 0) * 1000;
      report();
    }));
    offs.push(mic.on("misfire", () => { userSpeaking = false; emit("user", { speaking: false }); face(b => b.user?.({ type: "speechend" })); dx.reported = true; }));
    offs.push(mic.on("level", e => emit("level", e)));
    offs.push(mic.on("error", e => emit("error", e)));

    // --- the adapter. A stream may have opened before this session listened (a server that sends from the first frame):
    // what an adapter delivers is always live (it drops what was cancelled itself), so text or audio with no reply opens one.
    offs.push(adapter.on("response", openReply));
    offs.push(adapter.on("log", e => log(e.text)));
    offs.push(adapter.on("text", e => {
      if (replyId === null) openReply();
      const r = player.reply && player.reply.id === replyId ? player.reply : null;
      captions.push(e.delta, r ? r.receivedS : 0); hint.push(e.delta);
    }));
    offs.push(adapter.on("audio", e => {
      if (replyId === null) openReply();
      if (!player.reply || player.reply.id !== replyId) { player.begin(replyId, e.sampleRate, { startBufferS: adapter.startBufferS }); startCaptions(); }
      player.push(replyId, e.pcm);
      if (rmsOf(e.pcm) <= QUIET) return;
      // Sound, not silence: she is "speaking" until 0.35 s after the last of it has been heard.
      const r = player.reply; if (r.at === null) return;
      loudUntil = r.at + r.scheduledS + r.gapS + 0.35;
      if (firstLoud) return;
      firstLoud = true;
      const heardAtMs = player.heardAtMs(r.at + r.scheduledS + r.gapS - e.pcm.length / e.sampleRate);
      if (dx.herHeardAt === null && dx.userStartAt !== null && heardAtMs > dx.userStartAt + 300) dx.herHeardAt = heardAtMs;
    }));
    offs.push(adapter.on("done", e => {
      log(`response ${e.status}: ${e.audioS.toFixed(2)} s of audio, ${e.text.length} characters of text`);
      if (replyId === null) return;
      if (player.reply && player.reply.id === replyId) player.end(replyId);
      else finishReply(false);                                       // a response with no audio
    }));
    offs.push(adapter.on("flush", e => { if (replyId !== null || player.speaking) stopPlaying(e?.reason || "server"); }));
    offs.push(adapter.on("error", e => { log("server error: " + e.message); emit("error", e); }));
    offs.push(adapter.on("close", e => { emit("error", { message: `The connection to the model was lost${e.reason ? ` (${e.reason})` : ""}.`, fatal: true }); session.stop(); }));

    // --- the state follows what is heard
    stateTimer = setInterval(() => {
      if (!started) return;
      const r = player.reply, heard = player.heard(), speaking = !!r && !r.done && r.at !== null && heard >= r.at && heard < loudUntil;
      if (speaking && state !== "speaking") {
        report();
        if (segmentDone) { segmentDone = false; captions.cut(); lastCaption = ""; }
        const t0 = heard;
        face(b => b.speak({ clock: () => player.heard() - t0, duration: 4 }));
        setState("speaking");
      } else if (!speaking && state === "speaking") {
        face(b => b.endReply());
        firstLoud = false;
        // A stream that never ends (one response for the whole conversation): what was just said is a finished caption.
        if ((adapter.continuous ?? true) && replyId !== null && lastCaption) { emit("caption", { text: lastCaption.trim(), final: true, interrupted: false }); segmentDone = true; }
        setState("listening");
      }
    }, 30);
  }
  return session;
}
