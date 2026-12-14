#!/usr/bin/env node
// Hear the conversation: print one JSON line for each event the agent should see.
//
//   node listen.mjs                follow: stay running and print each event as it happens (reconnects by itself)
//   node listen.mjs --once         poll: print what arrived since the last run, then exit (for agents that poll)
//   node listen.mjs --types utterance,interrupted,filler,spoken      choose the events (default: utterance,interrupted)
//
// The server is AVATAR_URL (default http://127.0.0.1:8766); AVATAR_TOKEN if it was started with --token.
// --once remembers where it was in a small file in the system's temporary folder (one per server address);
// --state <file> names another file, for a second poller of the same server.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const args = process.argv.slice(2), once = args.includes("--once");
const option = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const types = option("--types") || "utterance,interrupted";
const base = (process.env.AVATAR_URL || "http://127.0.0.1:8766").replace(/\/+$/, ""), token = process.env.AVATAR_TOKEN;
const headers = token ? { Authorization: "Bearer " + token } : {};
const wanted = new Set(types.split(","));
const print = e => { if (wanted.has(e.type)) console.log(JSON.stringify(e)); };

if (once) {
  const file = option("--state") || path.join(os.tmpdir(), `openiris-listen-${crypto.createHash("sha256").update(base).digest("hex").slice(0, 12)}.json`);
  let was = null; try { was = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* first run */ }
  try {
    const r = await (await fetch(`${base}/v1/recent?since=${was?.seq ?? 0}&boot=${was?.boot ?? ""}`, { headers, signal: AbortSignal.timeout(5000) })).json();
    // The first run only notes where the conversation is now: old lines are not news. After a server restart everything it has is new.
    if (was) for (const e of r.events) print(e);
    fs.writeFileSync(file, JSON.stringify({ boot: r.boot, seq: r.seq }));
  } catch { /* the server is down: print nothing, try again on the next run */ }
  process.exit(0);
}

// follow
let boot = "", seq = -1;
process.stdout.on("error", () => process.exit(0));                 // whoever read our lines has gone
for (;;) {
  try {
    const res = await fetch(`${base}/v1/events?types=${encodeURIComponent(types)}${seq >= 0 ? `&since=${seq}&boot=${boot}` : ""}`, { headers });
    if (!res.ok) throw new Error(`the server answered ${res.status}`);
    const dec = new TextDecoder(); let buf = "";
    for await (const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true });
      for (let nl; (nl = buf.indexOf("\n")) >= 0;) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        if (!line.startsWith("data: ")) continue;                  // keepalive comments and "id:" lines
        const e = JSON.parse(line.slice(6));
        if (e.type === "hello") { if (e.boot !== boot) { boot = e.boot; seq = e.seq; } continue; }   // a new server: start from its present
        if (e.seq > seq) { seq = e.seq; print(e); }
      }
    }
  } catch { /* the server is down or restarting */ }
  await new Promise(r => setTimeout(r, 2000));
}
