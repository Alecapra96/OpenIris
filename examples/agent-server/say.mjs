#!/usr/bin/env node
// Speak a line through the avatar.
//
//   node say.mjs "Hello, [smile] I'm here."
//   node say.mjs --interrupt "Actually, it's three o'clock."     replace what is being said and what is queued
//   echo "Text from a pipe." | node say.mjs
//
// The server is AVATAR_URL (default http://127.0.0.1:8766); AVATAR_TOKEN if it was started with --token.
import { text as readAll } from "node:stream/consumers";

const args = process.argv.slice(2), interrupt = args.includes("--interrupt");
const words = args.filter(a => a !== "--interrupt").join(" ").trim() || (process.stdin.isTTY ? "" : (await readAll(process.stdin)).trim());
if (!words) { console.error('usage: node say.mjs [--interrupt] "text"   (or text on standard input)'); process.exit(2); }

const base = (process.env.AVATAR_URL || "http://127.0.0.1:8766").replace(/\/+$/, ""), token = process.env.AVATAR_TOKEN;
try {
  const res = await fetch(base + "/v1/say", {
    method: "POST", signal: AbortSignal.timeout(10000),
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: JSON.stringify({ text: words, ...(interrupt ? { interrupt: true } : {}) }),
  });
  const reply = await res.json().catch(() => ({}));
  console.log(JSON.stringify(reply));
  if (!res.ok) process.exit(1);
  // The person already heard a "one moment" clip: do not add an "on it" line of your own.
  if (reply.after_filler) console.log(`after a filler: the person already heard "${reply.after_filler}"`);
} catch (e) { console.error(`say failed: ${e.cause?.code || e.message} (is the server running at ${base}?)`); process.exit(1); }
