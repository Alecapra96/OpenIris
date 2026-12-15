#!/usr/bin/env python3
"""Tiny WebSocket relay. Needed for Haru when the browser does not reach speech.cpp as 127.0.0.1/localhost:
`speech serve` answers /v1/dialogue only for Host 127.0.0.1|localhost|[::1] (403 host_not_allowed otherwise), which is
what a TLS reverse proxy such as `tailscale serve` forwards. This relay accepts any Host/Origin on its own port and
opens the upstream connection as a local client (Host 127.0.0.1, no Origin). Frames are passed through untouched.

usage: ws_relay.py --port 8911 --upstream ws://127.0.0.1:8901/v1/dialogue

Needs the `websockets` package (not standard-library Python). It was run in the lab this example comes from, with a
whole conversation passing through it (../SERVERS.md). It has not been run from this repository.
"""
import argparse, asyncio
import websockets

ap = argparse.ArgumentParser()
ap.add_argument("--host", default="127.0.0.1"); ap.add_argument("--port", type=int, default=8911)
ap.add_argument("--upstream", default="ws://127.0.0.1:8901/v1/dialogue")
A = ap.parse_args()


async def pump(src, dst):
    try:
        async for m in src: await dst.send(m)
    except websockets.ConnectionClosed:
        pass
    finally:
        await dst.close()


async def handle(ws):
    try:
        async with websockets.connect(A.upstream, max_size=None) as up:
            await asyncio.gather(pump(ws, up), pump(up, ws))
    except Exception as exc:  # noqa: BLE001  e.g. 409 conversation_in_progress from upstream
        try: await ws.close(1011, repr(exc)[:120])
        except Exception: pass


async def main():
    async with websockets.serve(handle, A.host, A.port, max_size=None, origins=None):
        print(f"ws_relay: ws://{A.host}:{A.port}/ -> {A.upstream}", flush=True)
        await asyncio.Future()

asyncio.run(main())
