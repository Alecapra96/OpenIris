# agent-py: the avatar for an agent.py agent

Files to drop into a project that runs [agent.py](https://github.com/mblakemore/agent), so the agent speaks through
the avatar and hears what is said to her. They talk to [`../agent-server`](../agent-server).

Checked against the harness's documentation and source; **not run with a live agent here**. What was run: every file
in this folder against the running agent-server (see "Tested").

| File | Goes to | What it is |
|---|---|---|
| `tools/say.py` | `.agent/tools/say.py` | The `say` tool. The harness loads every module in `.agent/tools/` that has `fn` and `definition`. `_tier = "core"` puts its schema in every request. |
| `agent_state.py` | `.agent/voice/agent_state.py` | Turn hook: tells the server when a turn starts and ends, so the avatar looks like she is thinking. |
| `voice_events.py` | `.agent/voice/voice_events.py` | Stream follower: prints one JSON line for each thing the person says. |
| `config.snippet.json` | merge into `.agent/config.json` | `tools.core` and `preferences.turn_hooks`. |
| `PROMPT.md` | your agent's instructions | The speaking rules. |

## Step by step

All paths are relative to the folder you run `agent.py` from. `KIT` is where this repository is.

1. **Start the avatar.** `node KIT/examples/agent-server/server.mjs --filler on`, open the printed address, press Start.

2. **Copy the files.**

   ```bash
   mkdir -p .agent/tools .agent/voice
   cp KIT/examples/agent-py/tools/say.py .agent/tools/
   cp KIT/examples/agent-py/agent_state.py KIT/examples/agent-py/voice_events.py .agent/voice/
   ```

3. **Merge `config.snippet.json` into `.agent/config.json`.**

   ```json
   {
     "tools": { "core": ["say", "monitor"] },
     "preferences": {
       "turn_hooks": {
         "start": "python3 .agent/voice/agent_state.py thinking",
         "end": "python3 .agent/voice/agent_state.py idle"
       }
     }
   }
   ```

   - `tools.core` moves tools to the core tier (schema in every request). `say` is core already through its `_tier`;
     `monitor` is a deferred tool by default, and the agent needs it in the next step.
   - `preferences.turn_hooks`: `start` runs before each turn and `end` after it. Hooks run in the working directory,
     get 5 seconds, their output is discarded, and a failing hook never stops the turn. The harness sets
     `AGENT_HOOK_PHASE` for them; `agent_state.py` uses it when it is `start` or `end`.

4. **Put the rules from `PROMPT.md` into the agent's instructions**, for example in `preferences.system_prompt`, or
   in whatever instructions file your agent already reads.

5. **Start the agent and have it arm the listener** (ask it to, or put the line in its instructions):

   ```
   monitor arm  command: python3 -u .agent/voice/voice_events.py  stream: true  label: voice  persist: true
   ```

   `stream: true` starts the command once and delivers each line it prints as it is printed. `persist: true` saves
   the monitor to `.agent/monitors.json` and re-arms it when the agent restarts. Lines reach the agent prefixed
   `[monitor:voice]`. Run one listener only.

6. **Talk.** Type a line in the avatar page. The agent should get the `utterance` and answer with `say`.

If the server is not on `http://127.0.0.1:8766`, set `AVATAR_URL` (and `AVATAR_TOKEN` if it has a token) in the
environment the agent starts in.

## With the UCSB AI Commons gateway

agent.py has the gateway built in, so the avatar needs nothing extra. Start the agent on it and the voice tools work
the same way:

```
export AICOMMONS_BASE_URL="https://<stage>.execute-api.us-west-2.amazonaws.com/v1"
export AICOMMONS_API_KEY="<key>"
python agent.py --backend-main aicommons --backend-summary aicommons "your task"
```

## What the agent sees

```
[monitor:voice] {"type": "utterance", "text": "Can you check why the build failed?", "typed": true, "seq": 12}
```

`say` answers `Queued to speak.`, plus `2 lines are ahead of it in the queue.` when it has to wait, plus
`A filler clip already played ("Sure, one moment."): no on-it line needed.` when the server's filler covered the wait
([`../fillers`](../fillers)). On failure it answers `Error: say failed: ...`; it never raises.

## Tested

`node --test tests/agent-server.test.mjs tests/fillers.test.mjs`, against the running agent-server and avatar page:

- `tools/say.py` loaded by path the way the harness's loader does it (`spec_from_file_location`, then `fn(**arguments)`):
  the line is spoken; a missing `text` and an unreachable server give an `Error: ...` string; the filler note appears
  after a filler;
- `agent_state.py thinking|idle`, with `AGENT_HOOK_PHASE` taking precedence, printing nothing, and exiting 0 with no server;
- `voice_events.py` printing a typed line.

Not tested: agent.py itself. The option names above (`tools.core`, `preferences.turn_hooks` with `start`/`end`, the
`monitor` tool's `command`, `stream`, `label`, `persist`, the `[monitor:<label>]` prefix, `_tier`, `.agent/tools/`)
were read from its `docs/config-reference.md`, `docs/how-it-works.md` and source. If your version differs, its
documentation wins.
