#!/usr/bin/env python3
"""Tell the avatar whether the agent is working:  python3 state.py thinking | idle

Made for hooks: it prints nothing, never fails (exit 0 even when the server is down) and gives up after 2 seconds.
"""
import json
import os
import sys
import urllib.request


def post_state(thinking, timeout=2):
    """POST /v1/state. Returns True when the server took it; never raises."""
    base = os.environ.get("AVATAR_URL", "http://127.0.0.1:8766").rstrip("/")
    headers = {"Content-Type": "application/json"}
    if os.environ.get("AVATAR_TOKEN"):
        headers["Authorization"] = "Bearer " + os.environ["AVATAR_TOKEN"]
    request = urllib.request.Request(base + "/v1/state", data=json.dumps({"thinking": bool(thinking)}).encode(), headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status == 200
    except Exception:  # no server, a refusal, a timeout: a status light must never break the agent
        return False


if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in ("thinking", "idle"):
        sys.exit("usage: python3 state.py thinking|idle")
    post_state(sys.argv[1] == "thinking")
