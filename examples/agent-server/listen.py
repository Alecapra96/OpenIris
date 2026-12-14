#!/usr/bin/env python3
"""Hear the conversation: print one JSON line for each event the agent should see.

    python3 listen.py               # follow: stay running and print each event as it happens (reconnects by itself)
    python3 listen.py --once        # poll: print what arrived since the last run, then exit (for agents that poll)
    python3 listen.py --types utterance,interrupted,filler,spoken     # choose the events (default: utterance,interrupted)

The server is AVATAR_URL (default http://127.0.0.1:8766); AVATAR_TOKEN if it was started with --token.
--once remembers where it was in a small file in the system's temporary folder (one per server address);
--state FILE names another file, for a second poller of the same server.
"""
import hashlib
import json
import os
import sys
import tempfile
import time
import urllib.parse
import urllib.request

BASE = os.environ.get("AVATAR_URL", "http://127.0.0.1:8766").rstrip("/")
HEADERS = {"Authorization": "Bearer " + os.environ["AVATAR_TOKEN"]} if os.environ.get("AVATAR_TOKEN") else {}


def open_url(path, timeout):
    return urllib.request.urlopen(urllib.request.Request(BASE + path, headers=HEADERS), timeout=timeout)


def once(wanted, file=None):
    """Print the events since the last run. The first run only notes where the conversation is now."""
    name = "openiris-listen-" + hashlib.sha256(BASE.encode()).hexdigest()[:12] + ".json"
    file = file or os.path.join(tempfile.gettempdir(), name)
    try:
        with open(file) as f:
            was = json.load(f)
    except (OSError, ValueError):
        was = None
    try:
        query = urllib.parse.urlencode({"since": (was or {}).get("seq", 0), "boot": (was or {}).get("boot", "")})
        with open_url("/v1/recent?" + query, 5) as response:
            reply = json.loads(response.read())
    except (OSError, ValueError):
        return  # the server is down: print nothing, try again on the next run
    if was:
        for event in reply["events"]:
            if event.get("type") in wanted:
                print(json.dumps(event), flush=True)
    with open(file, "w") as f:
        json.dump({"boot": reply["boot"], "seq": reply["seq"]}, f)


def follow(types, wanted):
    """Stay on GET /v1/events and print each event as it arrives. Reconnects, and asks for what it missed."""
    boot, seq = "", -1
    while True:
        try:
            query = {"types": types, **({"since": seq, "boot": boot} if seq >= 0 else {})}
            # 40 s without a byte means the connection died: the server sends a keepalive every 15 s
            with open_url("/v1/events?" + urllib.parse.urlencode(query), 40) as stream:
                for raw in stream:
                    if not raw.startswith(b"data: "):
                        continue  # keepalive comments and "id:" lines
                    event = json.loads(raw[6:])
                    if event.get("type") == "hello":
                        if event.get("boot") != boot:  # a new server: start from its present
                            boot, seq = event.get("boot"), event.get("seq", 0)
                        continue
                    if event.get("seq", 0) > seq:
                        seq = event["seq"]
                        if event.get("type") in wanted:
                            print(json.dumps(event), flush=True)
        except BrokenPipeError:
            return  # whoever read our lines has gone
        except (OSError, ValueError):
            pass  # the server is down or restarting
        time.sleep(2)


def main():
    args = sys.argv[1:]
    option = lambda name: args[args.index(name) + 1] if name in args[:-1] else None
    types = option("--types") or "utterance,interrupted"
    wanted = set(types.split(","))
    try:
        once(wanted, option("--state")) if "--once" in args else follow(types, wanted)
    except (KeyboardInterrupt, BrokenPipeError):
        pass


if __name__ == "__main__":
    main()
