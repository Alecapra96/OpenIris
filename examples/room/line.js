// One shared line, many stations: who may speak next in a room of talkers. It is the old shared-wire rule
// (carrier sense, random back-off, collision): a station listens, and speaks only into silence.
//
//   idle       "dial tone". Every station that wants the line draws a random wait. Shorter when the last speaker said its name
//              (it was asked), longer when it has just spoken or has just passed (so nobody holds the floor).
//   seize      the station whose wait runs out first takes the line. When another's wait would have run out within `collisionMs`
//              of it, the two have spoken at once: a collision. Nobody gets the line, and those two draw again from a wider window.
//   quiet ones a station that has not had the line for as many turns as there are stations goes first, ahead of one that was
//              called by name: two that keep calling on each other cannot shut the rest out.
//   busy       the others hear the carrier and hold. Nothing is drawn while the line is busy.
//   release    the owner is done (or passed): the line is idle again and everybody draws anew.
//
// A station may also `request` the line: it gets it at the next dial tone, ahead of every draw (a person typing into the room).
// When every station has passed in a row the room has nothing more to say: "quiet" (once), and the line stops drawing.
//
// No DOM, no timers of its own: the clock and the random source are given, so it runs the same in node, in a test and on the page.

export const LINE = Object.freeze({
  waitMs: [350, 1600],          // an ordinary station's wait
  overdueMs: [10, 60],          // one that has not had the line for a whole round of the others
  addressedMs: [80, 300],       // one that was just called by name (always ahead of an ordinary wait, and clear of colliding with one)
  lastMs: [1900, 3400],         // the one that spoke last
  passedMs: [2400, 4200],       // one that passed at its last chance
  collisionMs: 40,              // two waits this close together collide
  collisionGrow: 2,             // after a collision the two draw from a window this many times as wide (up to 3 doublings)
});

/**
 * @param {Object} [o]
 * @param {{ now(): number, setTimeout(fn: () => void, ms: number): any, clearTimeout(id: any): void }} [o.clock]
 * @param {() => number} [o.random]   0 ≤ x < 1
 * @param {Partial<typeof LINE>} [o.timing]
 */
export function createLine(o = {}) {
  const clock = o.clock || { now: () => performance.now(), setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: id => clearTimeout(id) };
  const random = o.random || Math.random, T = { ...LINE, ...(o.timing || {}) };
  const listeners = new Map(), stations = new Map();              // id → { id, due, widen, passed }
  const emit = (type, payload) => { for (const fn of [...(listeners.get(type) || [])]) { try { fn(payload); } catch (error) { console.error(`[line] a "${type}" handler threw`, error); } } };
  let running = false, owner = null, last = null, addressed = new Set(), requests = [], timer = null, passes = 0, quiet = false, turns = 0, collisions = 0;

  const between = ([lo, hi], widen = 0) => lo + random() * (hi - lo) * Math.pow(T.collisionGrow, Math.min(3, widen));
  // The one station that has waited longest, when that is a whole round or more (one only: two would collide every time). It
  // goes ahead of a station another station named; a name said by somebody who is not a station (a person) still comes first.
  let eager = null, strong = false;
  const pickEager = () => {
    const due = [...stations.values()].filter(s => !s.passed && s.id !== last && turns - s.lastTurn >= stations.size), oldest = Math.min(...due.map(s => s.lastTurn));
    const pool = due.filter(s => s.lastTurn === oldest);
    eager = pool.length && !(strong && addressed.size) ? pool[Math.floor(random() * pool.length)].id : null;
  };
  const windowOf = s => (s.id === eager ? T.overdueMs : addressed.has(s.id) ? T.addressedMs : s.id === last ? T.lastMs : s.passed ? T.passedMs : T.waitMs);
  const disarm = () => { if (timer !== null) { clock.clearTimeout(timer); timer = null; } };
  const give = id => { disarm(); owner = id; for (const s of stations.values()) s.due = null; turns++; emit("busy", { owner: id }); emit("seize", { id, turn: turns }); };

  /** The line is idle: hand it to a request, or let everybody draw. `only`: the stations that draw again (after a collision). */
  function dialTone(only = null) {
    disarm();
    if (!running || owner !== null) return;
    if (requests.length) { give(requests.shift()); return; }
    if (quiet || !stations.size) return;
    const now = clock.now();
    if (!only) pickEager();
    for (const s of stations.values()) if (!only || only.includes(s.id)) { if (!only) s.widen = 0; s.due = now + between(windowOf(s)); }
    behind(); arm();
  }
  /** The one that spoke last, and those that passed, never get ahead of a station that has not had its say (collisions move waits about). */
  function behind() {
    const fresh = [...stations.values()].filter(s => s.due !== null && s.id !== last && !s.passed), latest = Math.max(...fresh.map(s => s.due));
    if (!fresh.length) return;
    for (const s of stations.values()) if (s.due !== null && (s.id === last || s.passed) && !(addressed.has(s.id) && s.id !== last) && s.due < latest + 2 * T.collisionMs) s.due = latest + 2 * T.collisionMs + between([100, 500]);
  }
  function arm() {
    disarm();
    const waiting = [...stations.values()].filter(s => s.due !== null).sort((a, b) => a.due - b.due);
    if (!waiting.length) return;
    timer = clock.setTimeout(expire, Math.max(0, waiting[0].due - clock.now()));
  }
  function expire() {
    timer = null;
    if (!running || owner !== null) return;
    if (requests.length) { give(requests.shift()); return; }
    const waiting = [...stations.values()].filter(s => s.due !== null).sort((a, b) => a.due - b.due), first = waiting[0];
    if (!first) return;
    if (first.due > clock.now() + 0.5) { arm(); return; }           // (a timer that fired early)
    const clash = waiting.filter(s => s.due - first.due <= T.collisionMs);
    if (clash.length > 1) {
      collisions++;
      for (const s of clash) s.widen++;
      emit("collision", { ids: clash.map(s => s.id) });
      const now = clock.now();
      for (const s of clash) s.due = now + between(T.waitMs, s.widen);   // the two that spoke at once draw again; the others keep their wait
      behind(); arm();
      return;
    }
    first.widen = 0;
    give(first.id);
  }

  return {
    on(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); return () => listeners.get(type)?.delete(fn); },
    /** A station that takes part in the draws. */
    join(id) { if (!stations.has(id)) stations.set(id, { id, due: null, widen: 0, passed: false, lastTurn: turns }); if (running && owner === null && !quiet) dialTone([id]); },
    leave(id) { stations.delete(id); addressed.delete(id); requests = requests.filter(r => r !== id); if (owner === id) this.release(id); else if (running && owner === null) arm(); },
    /** `id` (a station or not) gets the line at the next dial tone, before any draw. It also ends a quiet room. */
    request(id) { requests.push(id); quiet = false; passes = 0; if (running && owner === null) dialTone(); },
    start() { if (running) return; running = true; quiet = false; passes = 0; emit("idle", { last }); dialTone(); },
    stop() { running = false; disarm(); owner = null; requests = []; for (const s of stations.values()) s.due = null; },
    /**
     * The owner is done. `addressed`: the stations it called by name (they answer first); `passed`: it had nothing to say.
     * @param {string} id @param {{ addressed?: string[], passed?: boolean }} [r]
     */
    release(id, r = {}) {
      if (owner === null || owner !== id) return false;
      owner = null;
      const s = stations.get(id);
      if (s) s.lastTurn = turns;                                   // (a pass counts: it had its chance)
      if (r.passed) { if (s) s.passed = true; addressed.delete(id); passes++; turns--; }   // (asked, and had nothing to say: it is not asked again)
      else { passes = 0; last = id; strong = !s; addressed = new Set((r.addressed || []).filter(a => a !== id)); for (const x of stations.values()) x.passed = false; }
      emit("idle", { last: id, passed: !!r.passed });
      if (running && r.passed && stations.size && [...stations.values()].every(x => x.passed) && !requests.length) { quiet = true; emit("quiet", {}); return true; }
      dialTone();
      return true;
    },
    get state() { return owner === null ? "idle" : "busy"; }, get owner() { return owner; }, get last() { return last; },
    get running() { return running; }, get quiet() { return quiet; }, get turns() { return turns; }, get collisions() { return collisions; },
    /** For a display: each station's remaining wait in ms (null while the line is busy). */
    waits() { const now = clock.now(); return Object.fromEntries([...stations.values()].map(s => [s.id, s.due === null ? null : Math.max(0, Math.round(s.due - now))])); },
  };
}

/** The names of `names` that `text` says (whole words, any case), in the order of `names`. */
export function namesIn(text, names) {
  const t = String(text || "");
  return names.filter(n => new RegExp(`(^|[^\\p{L}\\p{N}])${String(n).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\p{L}\\p{N}]|$)`, "iu").test(t));
}

/** Is this reply a pass? ("PASS", "Pass.", "[pass]", "(pass)") */
export const isPass = text => /^[\s\[(*"'“]*pass[\s\])*"'”.!]*$/i.test(String(text || ""));

/**
 * One talker's own view of the room, as chat messages: what the others said are user messages ("Marcus: …", several in a row
 * joined into one), what it said itself are assistant messages. Only what was really spoken is added.
 * @param {{ maxMessages?: number }} [o]
 */
export function createView(o = {}) {
  const max = o.maxMessages ?? 40; let list = [];
  return {
    /** @param {string} speaker @param {string} text @param {boolean} own */
    add(speaker, text, own) {
      const t = String(text || "").trim(); if (!t) return;
      const tail = list[list.length - 1];
      if (own) { if (tail && tail.role === "assistant") tail.content += " " + t; else list.push({ role: "assistant", content: t }); }
      else { const line = `${speaker}: ${t}`; if (tail && tail.role === "user") tail.content += "\n" + line; else list.push({ role: "user", content: line }); }
      while (list.length > max || (list.length && list[0].role !== "user")) list = list.slice(1);
    },
    /** The messages to send after the system prompt: they always end with a user message (`nudge` when the talker spoke last). */
    messages(nudge = "(Nobody else has spoken since. Go on, or answer PASS.)") {
      const out = list.map(m => ({ ...m }));
      if (!out.length || out[out.length - 1].role !== "user") out.push({ role: "user", content: nudge });
      return out;
    },
    get length() { return list.length; },
  };
}
