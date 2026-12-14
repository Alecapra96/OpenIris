#!/usr/bin/env python3
"""Speak a line through the avatar.

    python3 say.py "Hello, [smile] I'm here."
    python3 say.py --interrupt "Actually, it's three o'clock."    # replace what is being said and what is queued
    echo "Text from a pipe." | python3 say.py

The server is AVATAR_URL (default http://127.0.0.1:8766); AVATAR_TOKEN if it was started with --token.
"""
import json
import os
import sys
import urllib.error
import urllib.request

BASE = os.environ.get("AVATAR_URL", "http://127.0.0.1:8766").rstrip("/")


def say(text, interrupt=False, timeout=10):
    """POST /v1/say. Returns (status, reply dict). Raises OSError when the server cannot be reached."""
    headers = {"Content-Type": "application/json"}
    if os.environ.get("AVATAR_TOKEN"):
        headers["Authorization"] = "Bearer " + os.environ["AVATAR_TOKEN"]
    body = {"text": text, **({"interrupt": True} if interrupt else {})}
    request = urllib.request.Request(BASE + "/v1/say", data=json.dumps(body).encode(), headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, json.loads(response.read() or b"{}")
    except urllib.error.HTTPError as error:  # the server answered, with a refusal
        try:
            return error.code, json.loads(error.read() or b"{}")
        except ValueError:
            return error.code, {}


def main():
    args = sys.argv[1:]
    interrupt = "--interrupt" in args
    text = " ".join(a for a in args if a != "--interrupt").strip()
    if not text and not sys.stdin.isatty():
        text = sys.stdin.read().strip()
    if not text:
        sys.exit('usage: python3 say.py [--interrupt] "text"   (or text on standard input)')
    try:
        status, reply = say(text, interrupt)
    except OSError as error:
        sys.exit(f"say failed: {error} (is the server running at {BASE}?)")
    print(json.dumps(reply))
    if status >= 400:
        sys.exit(1)
    # The person already heard a "one moment" clip: do not add an "on it" line of your own.
    if reply.get("after_filler"):
        print(f'after a filler: the person already heard "{reply["after_filler"]}"')


if __name__ == "__main__":
    main()
