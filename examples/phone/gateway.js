// Talking to a text model's OpenAI-compatible chat endpoint, straight from the browser: this page has no server of
// its own. One mechanism serves three kinds of address: the UCSB AI Commons gateway (POST
// <base>/v1/chat/completions, GET <base>/v1/models, Authorization: Bearer <key>), Hugging Face's router, or any
// https server of your own.
import { brainApi, canonTags, tidySpoken, createSentences, streamChat } from "../voice-to-voice/adapters/brain.js";
import { AVATARS } from "../agent-server/stage.js";

export const DEFAULT_MODEL = "claude-v5.5-sonnet";

/** The three address presets offered on the page: a base URL to start from, and a hint for the model field. */
export const PRESETS = {
  aicommons: { url: "https://<stage>.execute-api.us-west-2.amazonaws.com/v1", model: DEFAULT_MODEL },
  huggingface: { url: "https://router.huggingface.co/v1", model: "<provider>/<model>" },
  own: { url: "https://", model: "" },
};

/** Iris's manner for this example: a fictional, generic voice-assistant persona. Editable on the page before the call. */
export const IRIS_PERSONA = "You are Iris, a warm and helpful voice assistant with a face. You are on a phone call: the " +
  "person cannot see you, and they are listening rather than reading, so every reply should sound like something a " +
  "person would actually say out loud. Keep answers short, one to three plain sentences, with no markdown, no lists, " +
  "no headings and no emoji. If you do not know something, say so plainly instead of guessing. You enjoy the people " +
  "you talk with and you are a little playful, but you get to the point.";

/** Added to the persona, fixed: the one thing every reply may carry for the avatar to perform. */
export const FACE_HINT = "You have a face. A reply may carry one expression tag, at most one, right before the words " +
  "it goes with, from this list only: [smile], [warm], [nod], [curious], [brow], [hmm], [concern]. Tags are never read aloud.\n\n" +
  "You can also turn your head and change which face you speak with. Either of these may appear on its own, between " +
  "sentences, never inside one: [look:left], [look:right] or [look:center] turns your head that way (not spoken); " +
  `[switch:<name>] becomes a different avatar mid-call, keeping the same conversation (names: ${AVATARS.join(", ")} - ` +
  "use the exact name, lower case). Switch when the person asks for someone else by name, or any time it genuinely " +
  "fits the moment - but sparingly, not every reply, and say something as you do it rather than switching silently.";

/** Shown when the direct call fails the way a missing CORS header would (see the README's caveat). */
export const CORS_HELP = "Could not reach that address from this page. A browser only calls another address when it " +
  "answers with CORS headers for this page's origin. A server you don't control may need a setting of its own " +
  "turned on for this; see its own documentation. A server of your own can simply allow this page's origin.";

/** The system prompt actually sent: the editable persona box, plus the fixed face hint. */
export function systemPrompt(persona) {
  return [String(persona ?? IRIS_PERSONA).trim(), FACE_HINT].filter(Boolean).join("\n\n");
}

/**
 * The reply as it is written, one sentence at a time, so the avatar can start speaking the first sentence well before
 * the model has finished the rest. `stream: true` on the same OpenAI-compatible endpoint, split with the kit's own
 * streaming sentence splitter (as the voice-to-voice brain adapter does for its own text model).
 * @param {{ baseUrl: string, apiKey: string, model?: string, messages: Array<{role: string, content: string}>, signal?: AbortSignal, fetch?: typeof fetch }} o
 * @yields {string} one sentence (or a short run of them) at a time, in order
 */
export async function* streamReply(o) {
  const f = o.fetch || globalThis.fetch;
  const api = brainApi(o.baseUrl);   // throws a plain message for an address that is not http(s)
  const sentences = createSentences();
  let any = false;
  try {
    for await (const delta of streamChat(f, api, { messages: o.messages, model: (o.model || "").trim() || DEFAULT_MODEL, maxTokens: 300, temperature: 0.6, key: o.apiKey, signal: o.signal, thinking: false })) {
      for (const s of sentences.push(delta)) { any = true; yield s; }
    }
    for (const s of sentences.flush()) { any = true; yield s; }
  } catch (error) {
    if (o.signal?.aborted) throw error;
    if (any) throw error;   // she had already started speaking: report the failure as is, do not reclassify it
    // The server answered (just not with something streamChat accepted, e.g. a 400 for `stream: true` itself): that
    // is not a CORS problem, so it is left as is for askGateway to retry plainly, below.
    if (/refused the request/.test(error?.message)) throw error;
    // Nothing of the reply arrived at all, and this did not look like an HTTP answer either: a CORS refusal and a
    // plain network failure look the same from here, so this is the same guess `askGateway` makes below.
    throw Object.assign(new Error(CORS_HELP), { cors: true });
  }
}

/**
 * One plain (non-streamed) request to the gateway's OpenAI-compatible endpoint, for a server that does not support
 * `stream: true` the way `streamReply` asks for it. "Thinking off" is not offered on this endpoint the way it is on
 * the Messages API, so nothing extra is sent for it.
 * @param {{ baseUrl: string, apiKey: string, model?: string, messages: Array<{role: string, content: string}>, signal?: AbortSignal, fetch?: typeof fetch }} o
 * @returns {Promise<string>} the reply's raw text, tags and all
 */
export async function askGateway(o) {
  const f = o.fetch || globalThis.fetch;
  const api = brainApi(o.baseUrl);   // throws a plain message for an address that is not http(s)
  const body = { model: (o.model || "").trim() || DEFAULT_MODEL, messages: o.messages, stream: false, max_tokens: 300, temperature: 0.6 };
  let r;
  try {
    r = await f(api + "/chat/completions", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${o.apiKey || ""}` }, body: JSON.stringify(body), signal: o.signal });
  } catch (error) {
    if (o.signal?.aborted) throw error;
    // fetch() gives the same opaque rejection for a CORS refusal, a wrong host, and no network at all: there is no way
    // from here to tell them apart, so the one message covers the likely cause and points at the fix.
    throw Object.assign(new Error(CORS_HELP), { cors: true });
  }
  if (!r.ok) {
    let detail = ""; try { detail = (await r.json())?.error?.message; } catch { /* not JSON */ }
    throw new Error(detail || `The text model answered ${r.status}.`);
  }
  const data = await r.json().catch(() => ({}));
  const text = data?.choices?.[0]?.message?.content;
  if (!text) throw new Error("The text model's reply had no message in it.");
  return text;
}

/** The raw reply with any near-miss tag spelling corrected: what the avatar is given to speak (its own tag parser finds the rest). */
export const forAvatar = text => canonTags(text);
/** The same reply with every tag and any markdown taken out: what the transcript shows. */
export const forTranscript = text => tidySpoken(canonTags(text));
