#!/usr/bin/env python3
"""Thin WebSocket bridge for Sophon-Realtime v2 (GGUF): browser <-> the model's own engine.py (Brain + Session).

The engine in the model repo only talks to local audio devices (live.py) or WAV files (sim.py). This bridge feeds it
microphone audio that arrives over a WebSocket and sends back what it would have played. It adds no logic of its own:
turn-taking, thinking-while-speaking and barge-in are the engine's.

Protocol (shaped like speech.cpp's /v1/dialogue, so one browser client can drive both):
  client -> {"type":"start","sample_rate":16000|24000|48000, "instructions":"optional system prompt", "lang":"en"|"zh",
             "voice_wav_b64":"optional 3-12 s reference recording to clone"}
  client -> binary: PCM16 LE mono at sample_rate, any chunk size, in real time (the engine keeps wall-clock time)
  client -> {"type":"text","text":"..."}      a typed turn, answered by voice
  client -> {"type":"hang_up"}
  server -> {"type":"started","sample_rate":24000}
  server -> binary: PCM16 LE mono 24 kHz reply audio, to be queued and played in order
  server -> {"type":"stop"}                   flush the playback queue NOW (the user barged in, or the reply was merged/aborted)
  server -> {"type":"text","text":"..."}      each segment of the reply when it is handed to the talker (just ahead of its audio)
  server -> {"type":"event","event":{...}}    engine events: turn_check, reply_start, first_audio, reply_done, barge_in, ...
  server -> {"type":"end"} | {"type":"error","error":{"message":...}}
One conversation at a time (a second connection gets an error and is closed).

usage: sophon_bridge.py --root models/sophon --port 8904 --brain http://127.0.0.1:8902 --voice-url http://127.0.0.1:8903
  --root is the folder of the model repository (adventists-ai/Sophon-Realtime-v2-29B-GGUF): it holds engine.py and the tokenizer.

Not standard-library Python: it runs in the environment the model's own engine needs (numpy, scipy) plus `websockets`.
It was run in the lab this example comes from, against the real model (../SERVERS.md). It has not been run from this
repository, and no test here covers it: the page's side of the protocol is tested against a mock.
It is a lab bridge, not a server: one conversation at a time, and each conversation leaves two idle threads behind
(the engine has no shutdown), so restart it now and then.
"""
import argparse, asyncio, base64, json, os, sys, tempfile, threading, time
import numpy as np
from scipy.signal import resample_poly
import websockets

ap = argparse.ArgumentParser()
ap.add_argument("--root", required=True); ap.add_argument("--host", default="127.0.0.1"); ap.add_argument("--port", type=int, default=8904)
ap.add_argument("--brain", default="http://127.0.0.1:8902"); ap.add_argument("--voice-url", default="http://127.0.0.1:8903")
ap.add_argument("--lang", default="en"); ap.add_argument("--no-warmup", action="store_true")
A = ap.parse_args()
sys.path.insert(0, A.root)
from engine import Brain, Session, SR   # noqa: E402  (the model repo's engine, read before use)

print("bridge: loading tokenizer and warming the two servers up ...", flush=True)
t0 = time.time()
BRAIN = Brain(A.root, lang=A.lang, brain_url=A.brain, voice_url=A.voice_url)
DEFAULT_SYS = BRAIN.SYS
if not A.no_warmup: BRAIN.warmup()
print(f"bridge: ready in {time.time() - t0:.1f} s", flush=True)
BUSY = threading.Lock()
FR = 320  # 20 ms at 16 kHz


async def handle(ws):
    if not BUSY.acquire(blocking=False):
        await ws.send(json.dumps({"type": "error", "error": {"message": "conversation_in_progress"}})); return
    loop = asyncio.get_running_loop(); outq = asyncio.Queue(); tmp = None
    try:
        first = json.loads(await ws.recv())
        if first.get("type") != "start": raise ValueError("the first message must be {\"type\":\"start\"}")
        in_sr = int(first.get("sample_rate", SR))
        BRAIN.SYS = (first.get("instructions") or "").strip() or DEFAULT_SYS
        lang = first.get("lang", A.lang); BRAIN.lang = lang; BRAIN.tts_lang = "zh" if lang == "zh" else "en"
        BRAIN.vref = None
        if first.get("voice_wav_b64"): BRAIN.vref = first["voice_wav_b64"]
        BRAIN.A_key = None; BRAIN.A = None; BRAIN.th = None

        def put(x): loop.call_soon_threadsafe(outq.put_nowait, x)
        def play(a):   # called by the engine's worker threads
            if a is None: put({"type": "stop"})
            else: put((np.clip(np.asarray(a, np.float32), -1, 1) * 32767).astype("<i2").tobytes())
        def log(m):
            e = json.loads(m); e.pop("tb", None); put({"type": "event", "event": e})
        tts0 = Brain._tts_stream
        def tts(text, cancelled):   # surface each segment handed to the talker (what is really spoken), just before its audio
            put({"type": "text", "text": text})
            yield from tts0(BRAIN, text, cancelled)
        BRAIN._tts_stream = tts
        sess = Session(BRAIN, play, log=log)
        await ws.send(json.dumps({"type": "started", "sample_rate": 24000, "input_rate": in_sr}))

        async def sender():
            while True:
                x = await outq.get()
                if x is None: return
                await ws.send(x if isinstance(x, bytes) else json.dumps(x, ensure_ascii=False))
        st = asyncio.create_task(sender())
        buf = np.zeros(0, np.float32)
        async for m in ws:
            if isinstance(m, bytes):
                a = np.frombuffer(m[: len(m) // 2 * 2], "<i2").astype(np.float32) / 32768.0
                if in_sr != SR: a = resample_poly(a, SR, in_sr).astype(np.float32)
                buf = np.concatenate([buf, a])
                while len(buf) >= FR:
                    sess.feed(buf[:FR]); buf = buf[FR:]
            else:
                d = json.loads(m)
                if d.get("type") == "text": sess.type_text(d.get("text", ""))
                elif d.get("type") == "hang_up": break
        # hang up: cancel whatever is being said
        r = sess.reply
        if r is not None: r["cancel"] = True
        BRAIN.think_stop()
        outq.put_nowait({"type": "end"}); outq.put_nowait(None); await st
    except websockets.ConnectionClosed:
        pass
    except Exception as exc:  # noqa: BLE001
        try: await ws.send(json.dumps({"type": "error", "error": {"message": repr(exc)[:300]}}))
        except Exception: pass
    finally:
        try:
            r = sess.reply
            if r is not None: r["cancel"] = True
            BRAIN.think_stop()
        except Exception: pass
        BRAIN.__dict__.pop("_tts_stream", None)
        BUSY.release()


async def main():
    # origins=None: any Origin is accepted (the server is bound to 127.0.0.1; put a TLS proxy in front for remote use)
    async with websockets.serve(handle, A.host, A.port, max_size=None, origins=None):
        print(f"bridge: listening on ws://{A.host}:{A.port}/", flush=True)
        await asyncio.Future()

asyncio.run(main())
