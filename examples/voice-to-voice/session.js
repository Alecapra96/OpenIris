// One spoken conversation: the microphone, an adapter (adapters/brain.js or adapters/realtime.js), the stream player and her
// behaviour, as a small state machine. No DOM: the page listens to its events.
//
//   states   "off" → "listening" ⇄ "thinking" → "speaking" → "listening"
//   events   state { state, was }      user { speaking }      heard { text }      caption { text, final, interrupted }
//            metrics { … }             cue { name }           log { text }        error { message, fatal }
//
// Turn-taking: the page's voice-activity detector decides. The audio goes to the adapter from the first syllable (with 0.3 s
// of pre-roll); `silenceS` of silence ends the turn: commit(). User speech while she thinks is a barge-in: cancel(), and the
// new audio is the next turn. While she SPEAKS her own voice reaches the microphone (loudspeakers), and the detector calls that
// speech too: there a barge-in needs the evidence barge.js asks for (sustained, and clearly louder than her voice has been at
// the microphone). Sound heard during her reply that did not qualify is never sent to the model, and no turn starts with audio
// captured before she had been quiet for 0.3 s.
//
// Latency (metrics event, per turn), all in milliseconds:
//   speechEndToFirstAudioMs   from the END OF THE USER'S SPEECH (the last frame the detector called speech) to the first reply
//                             sample in the ear: what the user waits. = turn decision + model + playout
//   turnDecisionMs            the silence the page waited before it called the turn over
//   commitToFirstDeltaMs      from commit() to the first reply audio arriving: the models and the network
//   playoutMs                 from that arrival to the ear: the start buffer (0.16 s) + the lip-sync delay (0.12 s) + output latency
//
// Optional hooks of an adapter, called when it has them:
//   prepare()                 the detector's early pause (0.2 s of silence inside the turn): the turn is probably over. An adapter
//                             that needs time (speech recognition, a text model) may start now; nothing may be HEARD before commit().
//   unprepare()               the user spoke again: what prepare() started is void.
//   discard()                 a burst that was not speech: forget its audio.
//   played({ seconds, interrupted, text })   a reply stopped being heard: how much of its audio was heard, and the caption text
//                             up to there. On an interruption this is what the user really got.
//
// Captions: the reply text comes with no timestamps and ahead of its audio. Each delta is stamped with how much reply audio had
// ARRIVED when it came (its words are spoken after that point) and is shown when that much has been HEARD, never faster than a
// reading rate, so the words appear about as she says them and nothing she never said is shown after an interruption.
import { createTextHint } from "./visemes.js";
import { createBargeGate, rmsOf } from "./barge.js";
import { createEmitter } from "./pcm.js";

/** With voice barge-in off, the microphone stays closed this long after she stops. */
export const MIC_REOPEN_S = 0.6;
/** A face moves just before the words: an expression cue is performed this long before its place in the audio. */
export const CUE_LEAD_S = 0.12;
const CAPTION_CHARS_PER_S = 22;

export function createCaptions() {
  let items = [], shown = 0, total = "", lastAt = 0;
  return {
    reset() { items = []; shown = 0; total = ""; lastAt = 0; },
    /** @param {string} delta @param {number} audioPosS reply audio received when the delta arrived */
    push(delta, audioPosS) {
      if (!delta) return;
      const at = Math.max(audioPosS, lastAt);
      items.push({ text: delta, at }); total += delta;
      lastAt = at + delta.length / CAPTION_CHARS_PER_S;
    },
    /** The text to show when `playedS` of the reply has been heard. */
    at(playedS) { let s = ""; for (const it of items) { if (it.at > playedS) break; s += it.text; } shown = s.length; return s; },
    get shownChars() { return shown; },
    get text() { return total; },
  };
}

/**
 * @param {Object} o
 * @param {{ viewer: any, behaviour: any }} o.stage
 * @param {any} o.adapter         adapters/*: connect, append, commit, cancel, close, on
 * @param {import("./player.js").StreamPlayer} o.player
 * @param {ReturnType<import("./mic.js").createMic>} o.mic
 * @param {{ bargeIn?: boolean, textHint?: boolean, barge?: object }} [o.options]
 */
export function createSession(o) {
  const { adapter, player, mic } = o, B = () => o.stage?.behaviour || null, opt = { bargeIn: true, textHint: true, ...(o.options || {}) };
  const events = createEmitter(), emit = events.emit;
  const captions = createCaptions(), hint = createTextHint();
  let state = "off", turnOpen = false, userSpeaking = false, replyId = null, replySeq = 0, captionTimer = null, lastCaption = "", reopenTimer = null;
  let marks = {}, turn = 0, started = false;
  // Her voice in the room: `herUntil` is the wall time until which it may still be at the microphone (while she is heard, and
  // tailS after); `candidate` is a stretch the detector called speech that began inside that time and has not qualified as a
  // barge-in; `cleanSince` is the earliest capture time a turn's pre-roll may hold.
  const gate = createBargeGate(opt.barge);
  let herUntil = 0, wasHer = false, candidate = false, cleanSince = 0;
  const history = [];                                              // the metrics of every answered turn
  const now = () => performance.now();
  const log = text => emit("log", { at: now(), text });
  const setState = s => { if (s === state) return; const was = state; state = s; emit("state", { state: s, was }); };
  const offs = [];
  const face = fn => { try { const b = B(); if (b) fn(b); } catch (error) { console.error("[voice-to-voice] the behaviour module threw", error); } };

  // Expression cues of the reply being played (an adapter's "cue" events): each is due when the audio that had arrived when it
  // came, plus its place in its sentence, has been heard.
  let cues = [];
  const dueCues = playedS => { while (cues.length && cues[0].at - CUE_LEAD_S <= playedS) { const cue = cues.shift(); face(b => b.cue(cue.name)); emit("cue", { name: cue.name }); log(`her face: ${cue.name}`); } };
  const startCaptions = () => {
    if (captionTimer !== null) return;
    captionTimer = setInterval(() => {
      dueCues(player.playedS);
      const text = captions.at(player.playedS);
      if (text !== lastCaption) { lastCaption = text; emit("caption", { text, final: false }); }
      // The words being spoken about now are the ones around the last caption character shown: a weak prior for the mouth.
      if (player.visemes) player.visemes.setPrior(opt.textHint ? hint.prior(captions.shownChars / 15) : null);
    }, 40);
  };
  const stopCaptions = () => { if (captionTimer !== null) { clearInterval(captionTimer); captionTimer = null; } };

  const told = (seconds, interrupted, text) => { try { adapter.played?.({ seconds, interrupted, text }); } catch (error) { console.error("[voice-to-voice] adapter.played threw", error); } };
  const finishReply = (interrupted, playedS) => {
    stopCaptions();
    if (!interrupted) dueCues(Infinity);
    cues = [];
    const text = interrupted ? captions.at(playedS ?? player.playedS) : captions.text;
    lastCaption = text;
    told(interrupted ? playedS ?? player.playedS : player.reply?.scheduledS ?? 0, !!interrupted, text);
    emit("caption", { text: interrupted && text ? text.replace(/\s+$/, "") + " —" : text.trim(), final: true, interrupted });
    player.visemes?.setPrior(null);
    replyId = null;
  };

  const interrupt = (reason = "user") => {
    if (state !== "thinking" && state !== "speaking" && !adapter.responding) return false;
    adapter.cancel();
    const playedS = player.cancel();
    if (replyId !== null) finishReply(true, playedS); else told(0, true, "");
    face(b => b.yield());
    log(`interrupted (${reason}) after ${playedS.toFixed(2)} s of the reply`);
    emit("metrics", { turn, interrupted: true, reason, heardS: playedS });
    setState("listening");
    if (!opt.bargeIn) mic.resume();
    return true;
  };

  const endTurn = (reason, silenceS) => {
    turnOpen = false;
    turn++;
    marks = { turn, speechEndAt: now() - silenceS * 1000, commitAt: now(), turnDecisionMs: Math.round(silenceS * 1000), reason };
    captions.reset(); hint.reset(); lastCaption = ""; cues = [];  // before commit(): an adapter that began early answers inside it
    if (!adapter.commit()) { emit("error", { message: "The turn could not be sent: the connection is closed.", fatal: true }); return; }
    face(b => b.think());
    setState("thinking");
    if (!opt.bargeIn) mic.pause();
  };

  const session = {
    captions, history, options: opt,
    get state() { return state; },
    get userSpeaking() { return userSpeaking; },
    on: events.on,
    interrupt,
    setOption(name, value) { opt[name] = value; },

    /** Open the microphone and begin. The adapter must be connected. */
    async start() {
      if (started) return;
      started = true;
      await player.attach();
      wire();
      await mic.start();
      setState("listening");
      log(`listening (${adapter.id}; a turn ends after ${Math.round(mic.silenceS * 1000)} ms of silence; speech detector: ${mic.vadKind})`);
    },
    stop() {
      if (!started) return;
      started = false;
      for (const off of offs.splice(0)) off();
      clearTimeout(reopenTimer); stopCaptions();
      adapter.cancel(); player.cancel(); mic.stop(); candidate = false; herUntil = 0; wasHer = false; gate.reset();
      face(b => b.endReply());
      setState("off");
    },

    /** The player's events (it has one emit function; the page passes them on). */
    playerEvent(type, payload) {
      if (type === "first-audio") {
        const m = { turn: marks.turn, speechEndToFirstAudioMs: Math.round(payload.heardAtMs - marks.speechEndAt), turnDecisionMs: marks.turnDecisionMs,
          commitToFirstDeltaMs: marks.firstDeltaAt !== undefined ? Math.round(marks.firstDeltaAt - marks.commitAt) : null,
          playoutMs: marks.firstDeltaAt !== undefined ? Math.round(payload.heardAtMs - marks.firstDeltaAt) : null, reason: marks.reason };
        const parts = typeof adapter.timings === "function" ? adapter.timings() : null;   // an adapter's own breakdown of "model"
        if (parts) m.parts = parts;
        history.push(m); emit("metrics", m);
        log(`turn ${m.turn}: end of speech → first audio ${m.speechEndToFirstAudioMs} ms (turn decision ${m.turnDecisionMs} + model ${m.commitToFirstDeltaMs} + playout ${m.playoutMs})`);
        // The behaviour module's clock is the reply's own time as it is heard: its head beats stay with the sound.
        face(b => b.speak({ clock: () => player.heard() - payload.at, duration: Math.max(2, (player.reply?.scheduledS || 0) + 1) }));
        setState("speaking");
      } else if (type === "ended") {
        if (payload.interrupted) return;                             // interrupt() does the rest
        finishReply(false);
        face(b => b.endReply());
        if (state === "speaking" || state === "thinking") setState("listening");
        if (!opt.bargeIn) { clearTimeout(reopenTimer); reopenTimer = setTimeout(() => mic.resume(), MIC_REOPEN_S * 1000); }
      } else if (type === "underrun") log(`underrun: ${(payload.gap * 1000).toFixed(0)} ms of silence inserted`);
      else if (type === "pause") log(`waited ${(payload.gap * 1000).toFixed(0)} ms between phrases (the voice is slower than speech)`);
      else if (type === "slow") log(payload.slow ? `the voice makes ${payload.rate.toFixed(2)} s of speech a second: playing phrase by phrase from now on` : `the voice keeps up again (${payload.rate.toFixed(2)}x): playing as it comes`);
    },
  };

  function wire() {
    // --- the microphone
    const userStarted = () => { userSpeaking = true; emit("user", { speaking: true }); face(b => b.user?.({ type: "speechstart" })); };
    mic.onFrame = frame => {
      if (!started) return;
      const t = now();
      if (player.speaking) herUntil = t + gate.options.tailS * 1000;
      const her = t < herUntil;
      if (her) {
        if (gate.frame(rmsOf(frame), frame.length / 16000, candidate) && opt.bargeIn) {
          // The user is cutting in. Their first words began gate.runS ago (under her voice: there is no cleaner copy).
          candidate = false; userStarted();
          log(`barge-in: ${Math.round(gate.options.sustainS * 1000)} ms of speech above ${gate.threshold.toFixed(3)} at the microphone (her own voice there: ${gate.echo.toFixed(3)})`);
          interrupt("barge-in");
          turnOpen = true;
          for (const f of mic.preRoll(0, gate.runS + 0.15)) adapter.append(f);   // this frame is the ring's last
          wasHer = her;
          return;
        }
      } else if (wasHer) {
        // She has been quiet for tailS. A stretch the detector opened on her voice is dropped whole: if the user is in fact
        // speaking now, the detector opens a new one at once, on clean audio.
        gate.quiet(); cleanSince = t;
        if (candidate) { candidate = false; mic.pause(); mic.resume(); }
      }
      wasHer = her;
      if (turnOpen) adapter.append(frame);
    };
    offs.push(() => { mic.onFrame = null; });
    offs.push(mic.on("speechstart", () => {
      if (now() < herUntil && !turnOpen) { candidate = true; return; }   // her voice may be what the detector heard: the gate decides
      userStarted();
      if ((state === "thinking" || state === "speaking") && opt.bargeIn) interrupt("barge-in");
      if (!turnOpen) { turnOpen = true; for (const f of mic.preRoll(cleanSince)) adapter.append(f); }
    }));
    offs.push(mic.on("pause", () => { if (turnOpen) { try { adapter.prepare?.(); } catch (error) { console.error(error); } } }));
    offs.push(mic.on("resume", () => { if (turnOpen) { try { adapter.unprepare?.(); } catch (error) { console.error(error); } } }));
    offs.push(mic.on("speechend", e => {
      if (candidate) {
        candidate = false; const x = gate.stretch;
        log(`${e.durationS.toFixed(2)} s of sound while she spoke was not a barge-in: ignored (${gate.calibrated ? `loudest ${x.peak.toFixed(3)}, above ${gate.threshold.toFixed(3)} for ${x.loudS.toFixed(2)} s; her own voice at the microphone ${gate.echo.toFixed(3)}` : "her voice at the microphone had not been measured yet"})`);
        return;
      }
      userSpeaking = false; emit("user", { speaking: false });
      face(b => { b.user?.({ type: "speechend" }); b.user?.({ type: "turnend", turnLen: e.durationS }); });
      if (!turnOpen) return;
      log(`turn ${turn + 1}: ${e.durationS.toFixed(2)} s of audio (${e.speechS.toFixed(2)} s speech), ended by ${e.reason}`);
      endTurn(e.reason, e.reason === "silence" ? mic.silenceS : 0);
    }));
    offs.push(mic.on("misfire", e => {
      if (candidate) { candidate = false; return; }
      userSpeaking = false; emit("user", { speaking: false });
      face(b => b.user?.({ type: "speechend" }));
      if (turnOpen) { turnOpen = false; const dropped = typeof adapter.discard === "function"; if (dropped) adapter.discard(); log(`a burst of ${e.durationS.toFixed(2)} s was not speech (${e.reason}); ${dropped ? "dropped" : "it stays in the server's buffer ahead of the next turn"}`); }
    }));
    offs.push(mic.on("level", e => emit("level", e)));
    offs.push(mic.on("error", e => emit("error", e)));

    // --- the adapter
    offs.push(adapter.on("response", () => { replyId = `reply-${++replySeq}`; marks.responseAt = now(); }));
    offs.push(adapter.on("heard", e => { emit("heard", e); log(`she heard: “${e.text}”`); }));
    offs.push(adapter.on("log", e => log(e.text)));
    offs.push(adapter.on("text", e => {
      if (replyId === null) return;
      const r = player.reply && player.reply.id === replyId ? player.reply : null;
      captions.push(e.delta, r ? r.receivedS : 0); hint.push(e.delta);
    }));
    offs.push(adapter.on("cue", e => {
      if (replyId === null || !e?.name) return;
      const r = player.reply && player.reply.id === replyId ? player.reply : null;
      cues.push({ name: e.name, at: (r ? r.receivedS : 0) + (e.offsetS || 0) });
    }));
    offs.push(adapter.on("audio", e => {
      if (replyId === null) return;
      if (!player.reply || player.reply.id !== replyId) { player.begin(replyId, e.sampleRate); startCaptions(); }
      if (marks.firstDeltaAt === undefined) marks.firstDeltaAt = now();
      player.push(replyId, e.pcm, { boundary: e.boundary === true });
    }));
    offs.push(adapter.on("done", e => {
      log(`response ${e.status}: ${e.audioS.toFixed(2)} s of audio, ${e.text.length} characters of text`);
      if (replyId === null) return;
      if (player.reply && player.reply.id === replyId) player.end(replyId);
      else { finishReply(false); face(b => b.endReply()); if (state === "thinking") { setState("listening"); if (!opt.bargeIn) mic.resume(); } }   // a response with no audio
    }));
    offs.push(adapter.on("error", e => { log("server error: " + e.message); emit("error", e); }));
    offs.push(adapter.on("close", e => { emit("error", { message: `The connection to the model was lost${e.reason ? ` (${e.reason})` : ""}.`, fatal: true }); session.stop(); }));
  }
  return session;
}
