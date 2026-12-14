// Two small pure parts of a turn conversation, kept out of session.js so they can be tested with numbers alone.
//
// createBargeGate    Is the sound at the microphone, while she is speaking, the USER cutting in, or her own voice coming back
//                    from the speakers? The page's VAD cannot tell (both are speech). The gate asks for more than the VAD does:
//                      - the microphone has been clearly louder than anything her voice has put there, at `ratio` times the
//                        echo level or more (and never under `floor`), for `sustainS` (0.38 s) out of the last
//                        `sustainS / share` (0.54 s: speech has dips between syllables), and
//                      - the VAD is in a stretch of speech (a door or a cough is loud too). The VAD's answer for a frame comes
//                        a little after the frame, later on a busy machine: the loudness is counted as the frames come, and
//                        the gate opens when the VAD agrees.
//                    The echo level is the loudest the microphone has been while she spoke, fading over `decayS`. It is taken
//                    from frames at least `lagS` old, and a frame that is itself above the threshold never raises
//                    it: the user's own words are compared with what came before them, and a short loud sound from the user
//                    ("mm-hm") does not make the next barge-in harder. Her voice getting gradually louder is followed; a jump
//                    to nearly twice anything measured before is taken for the user. Until `lagS + learnS` (1.5 s) of her speech have been measured, in the first reply of
//                    a conversation, there is no echo level and the gate stays shut: Esc and a tap stop her at any time.
// createContextGuard How full is a llama.cpp realtime session's context? The server reports only the tokens it generated
//                    (`usage.output_tokens` in response.done: one per text token and one per 80 ms audio frame); the rest is
//                    counted here: 12.5 positions per second of the user's audio (measured: a 3.68 s question is 48 positions),
//                    a few per turn for the template, and the text of the instructions and notes at 3 characters a token.

export const BARGE = Object.freeze({ sustainS: 0.38, ratio: 1.8, floor: 0.015, share: 0.7, lagS: 0.5, learnS: 1, decayS: 6, tailS: 0.3 });

const mean = a => { let s = 0; for (const v of a) s += v; return a.length ? s / a.length : 0; };
export function rmsOf(pcm) { let s = 0; for (let i = 0; i < pcm.length; i++) s += pcm[i] * pcm[i]; return Math.sqrt(s / Math.max(1, pcm.length)); }

/** @param {Partial<typeof BARGE>} [over] */
export function createBargeGate(over = {}) {
  const o = { ...BARGE, ...over };
  let echo = 0, known = false, learnt = 0, lag = [], win = [], smooth = [], peak = 0, loudS = 0, inSpeech = false, skip = 0, run = 0, firedRunS = 0;
  return {
    options: o,
    /** The loudest her own voice has been at the microphone (RMS, 0..1), fading; 0 until it has been measured. */
    get echo() { return echo; },
    get calibrated() { return known; },
    /** The level a barge-in must reach. */
    get threshold() { return Math.max(o.floor, echo * o.ratio); },
    /** Of the stretch of speech now under way (or the last one): its loudest level, and for how long it was above the threshold. */
    get stretch() { return { peak, loudS }; },
    /** When frame() last returned true: how long before that the loud stretch had begun (the user's first words are that old). */
    get runS() { return firedRunS; },
    /**
     * One microphone frame captured while her voice is in the room.
     * @param {number} rms the frame's RMS  @param {number} frameS its length  @param {boolean} speech the VAD is inside a stretch of speech (as far as it has got)
     * @returns {boolean} true once: this is the user cutting in
     */
    frame(rms, frameS, speech) {
      smooth.push(rms); if (smooth.length > 3) smooth.shift();          // about 0.1 s: a syllable, not a click
      const level = mean(smooth), threshold = Math.max(o.floor, echo * o.ratio);
      const loud = known && level >= threshold;
      // a loud frame is not her echo, and neither are the three before and after it (a word's rise and fall)
      if (loud) { skip = 3; for (let k = 1; k <= 3 && k <= lag.length; k++) lag[lag.length - k] = 0; } else if (skip > 0) skip--;
      lag.push(loud || skip > 0 ? 0 : level);
      if (lag.length > Math.ceil(o.lagS / frameS)) { echo = Math.max(lag.shift(), echo * Math.exp(-frameS / o.decayS)); learnt += frameS; if (learnt >= o.learnS) known = true; }
      if (speech && !inSpeech) { peak = 0; loudS = 0; }
      inSpeech = speech;
      if (speech) { if (level > peak) peak = level; if (loud) loudS += frameS; }
      const need = Math.ceil(o.sustainS / frameS), span = Math.ceil(o.sustainS / o.share / frameS);
      win.push(loud ? 1 : 0); if (win.length > span) win.shift();
      let n = 0; for (const v of win) n += v;
      run = n ? run + 1 : 0;                                            // frames since the loud stretch began
      if (!speech || n < need) return false;
      firedRunS = run * frameS; win.length = 0; run = 0;
      return true;
    },
    /** She has stopped (and the room has had `tailS` to go quiet): what is buffered belongs to no reply. The echo level is kept. */
    quiet() { lag = []; win = []; smooth = []; inSpeech = false; run = 0; },
    reset() { echo = 0; known = false; learnt = 0; lag = []; win = []; smooth = []; },
  };
}

export const CONTEXT = Object.freeze({ audioPerS: 12.5, perTurn: 12, charsPerToken: 3, renewAt: 0.8, stopAt: 0.95, fallbackCtx: 8192 });

/**
 * @param {{ nCtx?: number|null, renewAt?: number }} [o]   nCtx: the server's context (GET /props); unknown: a small one is assumed
 */
export function createContextGuard(o = {}) {
  let nCtx = Number.isFinite(o.nCtx) && o.nCtx > 0 ? o.nCtx : CONTEXT.fallbackCtx, used = 0;
  const renewAt = o.renewAt ?? CONTEXT.renewAt;
  return {
    get nCtx() { return nCtx; },
    set nCtx(n) { if (Number.isFinite(n) && n > 0) nCtx = n; },
    /** Estimated positions in use. */
    get used() { return Math.round(used); },
    /** 0..1 (and beyond: an estimate). */
    get fill() { return used / nCtx; },
    /** Instructions or a text note. @param {string|number} text the text or its length */
    text(text) { used += Math.ceil((typeof text === "number" ? text : String(text || "").length) / CONTEXT.charsPerToken) + 4; },
    /** The user's audio, as it is sent. @param {number} seconds */
    audio(seconds) { used += seconds * CONTEXT.audioPerS; },
    /** A response ended. @param {number|undefined} outputTokens usage.output_tokens; without it: @param {{ audioS?: number, chars?: number }} [fallback] */
    response(outputTokens, fallback = {}) { used += CONTEXT.perTurn + (Number.isFinite(outputTokens) ? outputTokens : (fallback.audioS || 0) * CONTEXT.audioPerS + (fallback.chars || 0) / CONTEXT.charsPerToken); },
    /** Start a fresh session at the next idle moment. */
    get shouldRenew() { return used / nCtx >= renewAt; },
    /** Would `seconds` more audio leave no room for an answer? (The page then stops sending rather than let the server overflow.) */
    wouldOverflow(seconds = 0) { return (used + seconds * CONTEXT.audioPerS) / nCtx >= CONTEXT.stopAt; },
    reset() { used = 0; },
  };
}
