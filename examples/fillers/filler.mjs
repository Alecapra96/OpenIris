// The filler method: a short pre-recorded "one moment" while an agent is still working on its reply.
// This file is only the decision and the timer. It plays nothing itself: you give it a play() function.
// It runs in Node (the agent-server imports it) and in a browser (the demo page in this folder imports it).
//
//   t0            a line meant for the agent arrives           -> filler.utterance(text)
//   t0            the classifier is asked: plain, soft or no clip
//   t0 + 2 s      the clip plays if the classifier answered in time with plain or soft, the agent is
//                 still silent and it is still busy
//   15 s later    "Still on it." once, if the agent is still silent and busy
//
// Cancelled when the agent speaks first (agentSaid), the person talks again (userSpeaking or a new
// utterance), a turn that started after the line ends without a word (turn(false)), or the switch goes off.

export const DEFAULT_CLIPS = [
  { id: "ack1", letter: "A", text: "Sure, one moment." },
  { id: "ack2", letter: "A", text: "Okay, give me a second." },
  { id: "soft", letter: "S", text: "Oh no. Give me a moment." },
  { id: "still", letter: null, text: "Still on it." },
];

// ---------------------------------------------------------------- which clip: the rule-based classifier

const words = t => t.toLowerCase().replace(/[^\p{L}\p{N}' -]/gu, " ").split(/\s+/).filter(Boolean);
const WHOLE_LINE_NONE = new RegExp("^(?:" + [
  "(?:hi|hello|hey|good (?:morning|afternoon|evening|night)|bye|goodbye|see you)(?: there| again)?(?: \\w+)?",   // greetings: the agent answers them itself
  "(?:thanks|thank you|cheers|great|perfect|nice|cool|awesome)(?: (?:a lot|so much|very much|\\w+))?",          // thanks and praise
  "(?:go on|keep going|continue|carry on|and then|mm+-?hm+|uh-?huh|ok(?:ay)?|yes|yeah|yep|no|nope|right|sure|got it|i see|alright|fine)",   // continuers
].join("|") + ")$");
const STOP = /^(?:stop|wait|hold on|hang on|quiet|be quiet|shut up|never ?mind|cancel|pause|enough|forget it)\b/;
const CORRECTION = /^(?:no|nope|not that|actually),? (?:i (?:meant|said)|not|that's not|wait)\b/;
const DANGLING = /(?:\b(?:and|but|or|so|because|the|a|an|to|of|with|for|if|that|then|my|is|are|was|i|in|on|at)|\.\.\.|…|,|-)$/;
const SAD = /\b(?:died|dead|death|passed away|funeral|cancer|hospital|surgery|diagnos\w+|miscarr\w+|accident|injur\w+|sick|ill|hurt|in pain|laid off|lost my (?:job|\w+)|got fired|fired me|broke up|divorce\w*|evict\w+|robbed|stolen|bad news|terrible news|worried|scared|afraid|anxious|depress\w+|lonely|heartbroken|devastat\w+|grie\w+|bankrupt\w*)\b/;
const QUESTION = /^(?:what|what's|why|how|how's|when|where|who|who's|which|whose|can|could|would|will|is|are|am|was|were|do|does|did|should|shall|may|have|has|any)\b/;
const REQUEST = /^(?:please|tell|show|find|check|look|open|close|run|make|write|read|give|explain|list|search|fix|add|remove|delete|create|set|help|summari[sz]e|translate|play|start|build|test|compare|remind|schedule|book|call|send|draft|describe|count|convert|calculate|let's|i need|i want|i'd like|i would like|we need)\b|\b(?:can|could|would|will) you\b|\bplease\b/;

/** One line -> "A" (plain acknowledgement), "S" (soft acknowledgement) or "N" (no clip). When in doubt, N. */
export function classify(text) {
  const raw = String(text || "").trim(), w = words(raw), line = w.join(" ");
  if (w.length === 0) return "N";
  if (WHOLE_LINE_NONE.test(line) || STOP.test(line) || CORRECTION.test(line)) return "N";
  if (DANGLING.test(raw.toLowerCase())) return "N";              // "can you check the" stopped mid-sentence: more is coming
  const asks = raw.endsWith("?") || QUESTION.test(line) || REQUEST.test(line);
  if (w.length < 2 && !asks) return "N";                          // a fragment
  if (SAD.test(line)) return "S";                                 // never a cheerful "Sure!" to bad news
  return asks ? "A" : "N";
}

// ---------------------------------------------------------------- which clip: a small model (optional)

export const LLM_PROMPT = `You pick a short filler clip for a voice assistant to play while it works on its reply.
Answer with exactly one letter and nothing else:
A - a plain acknowledgement fits ("Sure, one moment."): a question or a request for the assistant that needs a moment.
S - a soft acknowledgement fits ("Oh no. Give me a moment."): the person shares sad, worrying or painful news.
N - no clip: fragments and unfinished sentences; talk meant for someone else; continuers ("go on", "mm-hm", "okay"); corrections ("no, I meant..."); greetings and thanks (the assistant answers those at once, a clip would repeat it); stop, wait or be quiet; anything the assistant's last line already answered.
Never answer A to sad or worrying news. When in doubt, N.`;

/** The letter in a model's answer: A, S or N; anything else is N. */
export function letterOf(answer) {
  const m = /^\s*\**\s*([A-Za-z])\b/.exec(String(answer || "")), letter = m ? m[1].toUpperCase() : "N";
  return "ASN".includes(letter) ? letter : "N";
}

/** A classifier that asks an OpenAI-compatible chat endpoint for one letter. It streams and stops at the first text, and
 *  gives up after `deadlineMs`: the returned promise then rejects, and the filler counts a miss and plays nothing. */
export function llmClassifier({ baseUrl, model, apiKey, deadlineMs = 1500, fetch: f = fetch }) {
  const b = String(baseUrl).replace(/\/+$/, ""), url = (/\/v\d+$/.test(b) ? b : b + "/v1") + "/chat/completions";
  return async (text, { recent = [], lastSaid = null } = {}) => {
    const cut = s => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > 300 ? t.slice(0, 299) + "…" : t; };
    const user = [...(lastSaid ? [`Assistant last said: ${cut(lastSaid)}`] : []), ...recent.map(r => `Person: ${cut(r)}`), `New line: ${cut(text)}`, "Letter:"].join("\n");
    const res = await f(url, {
      method: "POST", signal: AbortSignal.timeout(deadlineMs),
      headers: { "Content-Type": "application/json", ...(apiKey ? { Authorization: "Bearer " + apiKey } : {}) },
      body: JSON.stringify({ model, stream: true, temperature: 0, max_tokens: 8, messages: [{ role: "system", content: LLM_PROMPT }, { role: "user", content: user }] }),
    });
    if (!res.ok) throw new Error(`the classifier model answered ${res.status}`);
    const reader = res.body.getReader(), dec = new TextDecoder(); let buf = "", out = "";
    try {
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        for (let nl; (nl = buf.indexOf("\n")) >= 0;) {
          const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
          if (!line.startsWith("data:") || line.endsWith("[DONE]")) continue;
          try { out += JSON.parse(line.slice(5)).choices[0].delta?.content || ""; } catch { /* a keepalive or a partial line */ }
        }
        if (out.trim()) break;                                    // the first token is the answer: no need for the rest
      }
    } finally { reader.cancel().catch(() => {}); }
    return letterOf(out);
  };
}

// ---------------------------------------------------------------- the timer

/**
 * @param {object} o
 * @param {(clip: {id, text}, info: {for: string, afterMs: number}) => void} o.play   start the clip (your page or server does the sound)
 * @param {() => boolean} o.isSilent    true while the agent is neither speaking nor has a line queued
 * @param {() => boolean} [o.isBusy]    true while somebody is working on the line (default: always)
 * @param {(text: string, ctx: object) => string | Promise<string>} [o.classify]   "A" | "S" | "N" (default: the rules above)
 * @param {number} [o.playAtMs=2000] @param {number} [o.stillAtMs=15000] @param {boolean} [o.on=true]
 * @param {Array<{id, letter, text}>} [o.clips]   which clips exist; one that is missing is simply not played
 */
export function createFiller(o) {
  const cfg = { playAtMs: 2000, stillAtMs: 15000, classify, isBusy: () => true, clips: DEFAULT_CLIPS };
  for (const [k, v] of Object.entries(o)) if (v !== undefined) cfg[k] = v;
  const counts = { lines: 0, played: 0, misses: 0, errors: 0 };
  let on = o.on !== false, line = null, lastAck = null, lastSaid = null;
  const recent = [];                                              // the last lines, as context for a model
  const clip = id => cfg.clips.find(c => c.id === id) || null;

  function cancel(why) { if (!line) return; clearTimeout(line.timer); line.cancelled = why; if (!line.played) line = null; }
  function fire(l, c) {
    if (!c) return false;
    l.played = l.played || c; counts.played++;                    // the first clip is what the agent is told about
    cfg.play({ id: c.id, text: c.text }, { for: l.text.slice(0, 80), afterMs: Date.now() - l.t0 });
    return true;
  }
  const stillWanted = l => line === l && !l.cancelled && on && cfg.isSilent() && cfg.isBusy();

  function mark(l) {                                              // the 2 s mark
    if (!stillWanted(l)) return;
    if (l.letter === undefined) { counts.misses++; l.missed = true; return; }   // the classifier is late: nothing plays (see the README)
    if (l.letter === "N") return;
    const ack = l.letter === "S" ? clip("soft") : clip(lastAck === "ack1" ? "ack2" : "ack1") || clip("ack1");   // the two plain ones alternate
    if (!fire(l, ack)) return;
    if (l.letter === "A") lastAck = ack.id;
    l.timer = setTimeout(() => { if (stillWanted(l)) fire(l, clip("still")); }, cfg.stillAtMs);
  }

  return {
    get on() { return on; },
    setOn(v) { on = !!v; if (!on) cancel("switched off"); return on; },
    /** A whole line meant for the agent arrived. */
    utterance(text) {
      cancel("the person spoke again"); line = null;
      const t = String(text || ""); recent.push(t); if (recent.length > 3) recent.shift();
      if (!on) return;
      const l = line = { text: t, t0: Date.now(), letter: undefined, played: null, cancelled: null, turnStarted: false, timer: null };
      counts.lines++;
      Promise.resolve().then(() => cfg.classify(t, { recent: recent.slice(0, -1), lastSaid }))
        .then(letter => { l.letter = letterOf(letter); if (l.missed) l.late = true; }, () => { counts.errors++; l.letter = "N"; });
      l.timer = setTimeout(() => mark(l), cfg.playAtMs);
    },
    /** The agent speaks. Returns the text of the filler that played for the line it is answering (once), or null. */
    agentSaid(text) {
      const played = line && line.played ? line.played.text : null;
      if (line) { clearTimeout(line.timer); line = null; }
      if (text) lastSaid = String(text);
      return played;
    },
    /** The person started talking again: no clip for the old line. */
    userSpeaking() { cancel("the person is talking"); },
    /** The agent's harness reports a turn starting (true) or ending (false). A turn that started after the line and ends
     *  without a word means the agent chose to stay silent, so no clip (and no "Still on it.") follows. */
    turn(thinking) {
      if (!line) return;
      if (thinking) line.turnStarted = true;
      else if (line.turnStarted) { cancel("the turn ended in silence"); line = null; }
    },
    stop() { cancel("stopped"); line = null; },
    status() { return { on, play_at_s: cfg.playAtMs / 1000, still_at_s: cfg.stillAtMs / 1000, clips: cfg.clips.map(c => c.id), waiting: !!line && !line.played && !line.cancelled, ...counts }; },
  };
}
