"""The `say` tool: speak a line aloud through the avatar, from inside the agent's own process.

Copy this file to `.agent/tools/say.py` in the folder you run the agent from. The harness loads
every module there that has `fn` and `definition`. It posts to the agent-server of this kit
(AVATAR_URL, default http://127.0.0.1:8766; AVATAR_TOKEN if the server has a token).
Standard library only.
"""

import json
import os
import urllib.error
import urllib.request


def _post(path, body, timeout=10):
    base = os.environ.get("AVATAR_URL", "http://127.0.0.1:8766").rstrip("/")
    headers = {"Content-Type": "application/json"}
    if os.environ.get("AVATAR_TOKEN"):
        headers["Authorization"] = "Bearer " + os.environ["AVATAR_TOKEN"]
    request = urllib.request.Request(base + path, data=json.dumps(body).encode(), headers=headers)
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read() or b"{}")


def fn(text=None, interrupt=False):
    if not isinstance(text, str) or not text.strip():
        return "Error: 'text' is required: the words to speak."
    body = {"text": text.strip(), **({"interrupt": True} if interrupt else {})}
    try:
        reply = _post("/v1/say", body)
    except urllib.error.HTTPError as error:  # the server answered with a refusal (no page open, bad text)
        try:
            detail = json.loads(error.read()).get("error", "")
        except (ValueError, AttributeError):
            detail = ""
        return f"Error: say failed: {error.code} {detail}".rstrip()
    except (OSError, ValueError) as error:
        return f"Error: say failed: {error} (is the avatar server running?)"
    waiting, filled = reply.get("waiting"), reply.get("after_filler")
    ahead = f" {waiting} lines are ahead of it in the queue." if waiting else ""
    # The person already heard a "one moment" clip, so an "on it" line of my own would repeat it.
    heard = f' A filler clip already played ("{filled}"): no on-it line needed.' if filled else ""
    return f"Queued to speak.{ahead}{heard}"


definition = {
    "type": "function",
    "function": {
        "name": "say",
        "description": (
            "Speak text aloud through the avatar. Lines are queued and never overlap. Use it for "
            "everything the person should hear: plain spoken sentences, no markdown. Expression "
            "tags such as [smile], [nod], [brow], [concern] may stand before the word they belong to."
        ),
        "parameters": {
            "type": "object",
            "properties": {
                "text": {"type": "string", "description": "The words to speak."},
                "interrupt": {
                    "type": "boolean",
                    "description": "Replace what is being said and what is queued (a correction). Default false.",
                },
            },
            "required": ["text"],
        },
    },
}

_tier = "core"  # its schema is in every request: speaking must not wait for a tool search
_short = "speak a line aloud through the avatar"
_keywords = ["speak", "voice", "talk", "avatar"]
