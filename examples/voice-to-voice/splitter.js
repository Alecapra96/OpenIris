// @ts-check
// Streaming piece splitter: the model's text deltas go in, pieces of speech come out.
//
// A piece is what one call to the voice speaks. The FIRST piece is the first sentence alone, so speech starts as early as it
// can; LATER pieces hold two whole sentences (fewer seams in the voice), or are cut near `maxChars` when the model writes
// without stopping. A sentence shorter than `minChars` ("Sure.") waits and is spoken with the next one.
//
// The splitter only ever removes white space between pieces: joining the pieces with single spaces gives the input back.
// Face tags ("[smile]") are left in; a tag between two sentences opens the following piece, and a tag after the last
// sentence stays with it. Nothing is ever cut inside "[...]", closed or still arriving.
//
// Streaming safety: a sentence end is confirmed only when the text after it has arrived, because what follows decides
// ("Dr. Smith", "Well... I think so", "etc. and more"). Text is taken one character at a time, whatever the size of the
// deltas, so the pieces never depend on how the stream was cut up.
// No DOM, no dependencies: runs in node and in the browser.

/** @typedef {{ first?: number, sentences?: number, maxChars?: number, minChars?: number }} SplitOptions
 *  first: sentences in the first piece · sentences: sentences in each later piece · maxChars: past this a piece is cut at its
 *  last sentence end, clause break or space · minChars: a piece shorter than this waits for the next sentence */
export const SPLIT_DEFAULTS = Object.freeze({ first: 1, sentences: 2, maxChars: 200, minChars: 12 });

const TERMINATORS = ".!?…";
const CJK_TERMINATORS = "。！？";                  // these end a sentence without a space after them
const CLOSERS = "\"'”’)]»」』*_";                  // may follow the full stop and still belong to the sentence: He said "go."
const OPENERS = "\"'“‘(«「『*_";                   // skipped when looking at how the next sentence starts
const BRACKET_MAX = 40;                           // "[" with no "]" this soon (or before a line break) is just a character
const TAG = /\[[a-zA-Z]+\]/y;
const TAGS_ALL = /\[[a-zA-Z]+\]/g;
const SPACE = /\s/;
// a clause break: after , ; : (and closing quotes), or after a spaced dash
const CLAUSE = /[,;:]["'”’)\]]*\s+|\s+(?:[—–]|--?)\s+/g;

// Abbreviations whose full stop never ends a sentence (as written: "Gen." is a rank, "gen." might just be a word).
const NEVER_ENDS = new Set(["Dr", "Mr", "Mrs", "Ms", "Mx", "Prof", "St", "Mt", "Gen", "Col", "Lt", "Sgt", "Capt", "Rev", "Fig",
  "vs", "Vs", "approx", "Approx", "cf", "e.g", "E.g", "i.e", "I.e"]);
const WORD_BEFORE = /(?:^|[^\p{L}\p{N}.])(\p{L}[\p{L}.]*)$/u;      // the word (dots inside allowed: "e.g", "U.S") that a full stop follows
const LIST_MARKER = /(?:^|\n|[.!?…:;]\s+)\s*\(?\d{1,3}$/;           // "1." at the start of a line or a sentence

/**
 * Which characters are inside square brackets. id[i] is 0 outside, else the number of the bracket span that holds i (both
 * brackets included). `open` is the index of a trailing "[" that may still become a tag (-1: none).
 * @param {string} buf
 */
function bracketSpans(buf) {
  const id = new Uint16Array(buf.length);
  let open = -1, count = 0;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] !== "[") continue;
    let j = i + 1;
    while (j < buf.length && j - i <= BRACKET_MAX && buf[j] !== "]" && buf[j] !== "[" && buf[j] !== "\n") j++;
    if (j === buf.length && j - i <= BRACKET_MAX) { open = i; id.fill(++count, i); break; }   // still arriving: hands off
    if (buf[j] === "]") { id.fill(++count, i, j + 1); i = j; }
    else i = j - 1;                                                                           // a stray "[": ordinary text
  }
  return { id, open };
}

/**
 * The first character that matters at or after `from`: white space, whole [tags] and opening quotes are skipped.
 * null when the text ends first (or a tag is still arriving): the caller must wait for more.
 * @param {string} buf  @param {number} from  @param {{ id: Uint16Array, open: number }} spans
 * @returns {{ ch: string, at: number }|null}
 */
function nextSignificant(buf, from, spans) {
  let k = from;
  while (k < buf.length) {
    const ch = buf[k];
    if (SPACE.test(ch) || OPENERS.includes(ch)) { k++; continue; }
    if (ch === "[") {
      if (spans.open === k) return null;
      TAG.lastIndex = k;
      const tag = TAG.exec(buf);
      k += tag ? tag[0].length : 1;
      continue;
    }
    return { ch: String.fromCodePoint(/** @type {number} */ (buf.codePointAt(k))), at: k };
  }
  return null;
}

/**
 * Does the run of terminators buf[i, j) end a sentence, given that white space follows it? `next` is the first significant
 * character after it. true / false, or null when one more character is needed to tell.
 * @param {string} buf  @param {number} i  @param {number} j  @param {{ ch: string, at: number }} next
 * @returns {boolean|null}
 */
function endsSentence(buf, i, j, next) {
  const run = buf.slice(i, j);
  if (/[!?]/.test(run)) return true;
  if (run === ".") {
    const before = buf.slice(0, i), word = (WORD_BEFORE.exec(before) || [])[1];
    if (word) {
      if (NEVER_ENDS.has(word)) return false;                                   // "Dr. Smith"
      if (word === "No" && /\d/.test(next.ch)) return false;                    // "No. 5"
      if (/^\p{Lu}$/u.test(word) && word !== "I") return false;                 // an initial: "J. K. Rowling" (but "So do I. Then ...")
      if (/^(?:\p{L}\.)+\p{L}$/u.test(word) && !/^[ap]\.m$/i.test(word)) return false;   // "U.S.", "e.g."; "a.m." may end a sentence
    } else if (LIST_MARKER.test(before)) return false;                          // "1. First"
    return !/\p{Ll}/u.test(next.ch);                                            // "etc. and more" goes on; "etc. Then" does not
  }
  // an ellipsis ("..." or "…") trails off more often than it ends: it ends a sentence only before a capital that is not "I"
  if (/[\p{Ll}\p{N}]/u.test(next.ch)) return false;                             // "Well... maybe"
  if (next.ch === "I") {
    const after = buf[next.at + 1];
    if (after === undefined) return null;
    return /[\p{L}\p{N}]/u.test(after);                                         // "Well... I think so" goes on; "Well... It works." does not
  }
  return true;
}

/**
 * The confirmed sentence ends of `buf`: { end: where the sentence stops, next: where the following text starts }.
 * Stops at the first one that cannot be decided yet.
 * @param {string} buf  @param {{ id: Uint16Array, open: number }} spans
 */
function sentenceEnds(buf, spans) {
  const out = [], n = buf.length;
  let i = 0;
  while (i < n) {
    const ch = buf[i];
    if (spans.id[i] || !(ch === "\n" || TERMINATORS.includes(ch) || CJK_TERMINATORS.includes(ch))) { i++; continue; }
    let end = i, mustSpace = false;
    if (TERMINATORS.includes(ch)) {
      while (end < n && TERMINATORS.includes(buf[end])) end++;
      mustSpace = true;
    } else if (ch !== "\n") while (end < n && CJK_TERMINATORS.includes(buf[end])) end++;
    const run = end;
    if (ch !== "\n") while (end < n && CLOSERS.includes(buf[end]) && !spans.id[end]) end++;
    let next = end;
    while (next < n && SPACE.test(buf[next])) next++;
    if (next === n) break;                                             // what follows has not arrived
    if (mustSpace && next === end) { i = run; continue; }              // "example.com", "3.14", "v2.0": no space, no sentence end
    const follows = nextSignificant(buf, next, spans);
    if (!follows) break;                                               // only tags follow so far: they may be the reply's last, and stay with it
    const lineBreak = buf.slice(end, next).includes("\n") || ch === "\n";
    const verdict = lineBreak || !mustSpace ? true : endsSentence(buf, i, run, follows);
    if (verdict === null) break;
    if (verdict && buf.slice(0, end).trim()) out.push({ end, next });
    i = next;
  }
  return out;
}

/** Length of what will be spoken, roughly: the text without its tags. */
const speechLength = (/** @type {string} */ s) => s.replace(TAGS_ALL, "").trim().length;

/**
 * Where to cut text that has passed `maxChars` without enough sentences: the last sentence end, else the last clause break
 * (not too near the start), else the last space; text with no space at all is cut hard at twice the limit.
 * @returns {{ end: number, next: number }|null}
 */
function forcedCut(/** @type {string} */ buf, /** @type {{ id: Uint16Array, open: number }} */ spans,
  /** @type {Array<{ end: number, next: number }>} */ ends, /** @type {Required<SplitOptions>} */ o) {
  const inside = (/** @type {number} */ p) => p > 0 && spans.id[p] !== 0 && spans.id[p] === spans.id[p - 1];
  for (let k = ends.length - 1; k >= 0; k--) if (speechLength(buf.slice(0, ends[k].end)) >= o.minChars) return ends[k];
  let best = null, m;
  CLAUSE.lastIndex = 0;
  while ((m = CLAUSE.exec(buf))) {
    const p = m.index + m[0].length;
    if (p >= Math.max(o.minChars, o.maxChars / 4) && p < buf.length && !inside(p) && !spans.id[m.index]) best = { end: p, next: p };
  }
  if (best) return best;
  for (let p = buf.length - 1; p > 0; p--) {
    if (SPACE.test(buf[p]) && !spans.id[p] && buf.slice(0, p).trim()) {
      let next = p; while (next < buf.length && SPACE.test(buf[next])) next++;
      return { end: p, next };
    }
  }
  if (buf.length <= o.maxChars * 2) return null;
  let p = o.maxChars;
  if (inside(p)) { let start = p; while (start > 0 && spans.id[start - 1] === spans.id[p]) start--; if (start > 0) p = start; }
  const code = buf.charCodeAt(p);
  if (code >= 0xdc00 && code <= 0xdfff) p--;                           // never between the halves of a surrogate pair
  return p > 0 ? { end: p, next: p } : null;
}

const positive = (/** @type {unknown} */ v, /** @type {number} */ fallback, min = 1) =>
  (typeof v === "number" && Number.isFinite(v) ? Math.max(min, Math.floor(v)) : fallback);

/**
 * A splitter for one reply.
 * @param {SplitOptions} [opts]
 * @returns {{ push(delta: string): string[], flush(): string[], reset(): void, readonly pending: string }}
 *   push: the pieces completed by this delta (trimmed, tags left in) · flush: the rest, at the end of the stream (then the
 *   splitter is ready for the next reply) · pending: the text held back so far
 */
export function createSplitter(opts = {}) {
  /** @type {Required<SplitOptions>} */
  const o = {
    first: positive(opts.first, SPLIT_DEFAULTS.first), sentences: positive(opts.sentences, SPLIT_DEFAULTS.sentences),
    maxChars: positive(opts.maxChars, SPLIT_DEFAULTS.maxChars), minChars: positive(opts.minChars, SPLIT_DEFAULTS.minChars, 0),
  };
  let buf = "", made = 0, half = "";                  // half: a lone high surrogate at the end of a delta, waiting for its pair

  /** Moves every piece that is complete from `buf` to `out`. */
  function drain(/** @type {string[]} */ out) {
    for (;;) {
      const spans = bracketSpans(buf), ends = sentenceEnds(buf, spans), need = made === 0 ? o.first : o.sentences;
      let cut = null;
      for (let k = need - 1; k < ends.length && !cut; k++) if (speechLength(buf.slice(0, ends[k].end)) >= o.minChars) cut = ends[k];
      if (!cut && buf.length > o.maxChars) cut = forcedCut(buf, spans, ends, o);
      if (!cut) return;
      const piece = buf.slice(0, cut.end).trim();
      buf = buf.slice(cut.next).replace(/^\s+/, "");
      if (piece) { out.push(piece); made++; }
    }
  }

  return {
    push(delta) {
      /** @type {string[]} */
      const out = [];
      let text = half + String(delta ?? "");
      half = "";
      const last = text.charCodeAt(text.length - 1);
      if (last >= 0xd800 && last <= 0xdbff) { half = text[text.length - 1]; text = text.slice(0, -1); }
      for (const ch of text) {
        const space = SPACE.test(ch);
        if (space && !buf) continue;                  // a piece never starts with white space
        buf += ch;
        if (!space) drain(out);                       // only a visible character can confirm or force a cut
      }
      return out;
    },
    flush() {
      const rest = (buf + half).trim();
      buf = ""; half = ""; made = 0;
      return rest ? [rest] : [];
    },
    reset() { buf = ""; half = ""; made = 0; },
    get pending() { return buf + half; },
  };
}

/**
 * Splits a whole text at once (push, then flush).
 * @param {string} text  @param {SplitOptions} [opts]
 * @returns {string[]}
 */
export function splitAll(text, opts = {}) {
  const s = createSplitter(opts);
  return [...s.push(text), ...s.flush()];
}
