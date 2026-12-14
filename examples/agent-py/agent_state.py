#!/usr/bin/env python3
"""Turn hook: tell the avatar whether the agent is working, so she looks like she is thinking.

    python3 agent_state.py thinking     # a turn started
    python3 agent_state.py idle         # the turn ended

Run by the harness's `preferences.turn_hooks` (`start` and `end`). The harness also sets
AGENT_HOOK_PHASE; when it is `start` or `end` it wins over the argument, and any other phase
(summary_*, tool_*) is ignored. The hook never fails and prints nothing: the server being down
must not disturb a turn. One request with a 2 second timeout, well inside the 5 seconds the
harness gives a hook. Standard library only.
"""

import json
import os
import sys
import urllib.request

PHASES = {"start": True, "thinking": True, "end": False, "idle": False}


def main():
    phase = os.environ.get("AGENT_HOOK_PHASE", "").strip()
    mode = phase if phase in PHASES else (sys.argv[1] if len(sys.argv) > 1 else "")
    if mode not in PHASES:
        return
    base = os.environ.get("AVATAR_URL", "http://127.0.0.1:8766").rstrip("/")
    headers = {"Content-Type": "application/json"}
    if os.environ.get("AVATAR_TOKEN"):
        headers["Authorization"] = "Bearer " + os.environ["AVATAR_TOKEN"]
    body = json.dumps({"thinking": PHASES[mode]}).encode()
    try:
        urllib.request.urlopen(urllib.request.Request(base + "/v1/state", data=body, headers=headers), timeout=2).close()
    except Exception:
        pass


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
