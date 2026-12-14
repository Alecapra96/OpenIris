#!/usr/bin/env python3
"""Stream follower: print what the person says to the avatar, one JSON line per event.

    python3 -u voice_events.py

Made for a stream monitor: it stays running, prints each event as it happens and flushes every
line. It follows GET /v1/events of the agent-server (AVATAR_URL, default http://127.0.0.1:8766;
AVATAR_TOKEN if the server has a token), reconnects by itself and asks for what it missed.
Printed: `utterance` (what the person said or typed) and `interrupted` (they talked over the
avatar). VOICE_EVENT_TYPES chooses others, e.g. "utterance,interrupted,filler".
Standard library only.
"""

import json
import os
import sys
import time
import urllib.parse
import urllib.request

BASE = os.environ.get("AVATAR_URL", "http://127.0.0.1:8766").rstrip("/")
TYPES = os.environ.get("VOICE_EVENT_TYPES", "utterance,interrupted")


def follow():
    headers = {"Authorization": "Bearer " + os.environ["AVATAR_TOKEN"]} if os.environ.get("AVATAR_TOKEN") else {}
    wanted, boot, seq = set(TYPES.split(",")), "", -1
    while True:
        try:
            query = {"types": TYPES, **({"since": seq, "boot": boot} if seq >= 0 else {})}
            request = urllib.request.Request(BASE + "/v1/events?" + urllib.parse.urlencode(query), headers=headers)
            # 40 s without a byte means the connection died: the server sends a keepalive every 15 s
            with urllib.request.urlopen(request, timeout=40) as stream:
                for raw in stream:
                    if not raw.startswith(b"data: "):
                        continue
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
            return  # the harness stopped reading
        except (OSError, ValueError):
            pass  # the server is down or restarting
        time.sleep(2)


if __name__ == "__main__":
    try:
        follow()
    except (KeyboardInterrupt, BrokenPipeError):
        sys.exit(0)
