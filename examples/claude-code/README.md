# claude-code: the avatar for Claude Code

How to let a Claude Code session speak through the avatar and hear what is said to her, using
[`../agent-server`](../agent-server). Three small pieces: hooks for the "thinking" state, a command to speak, and a
background command to listen. Optionally an MCP server instead of the two commands.

**Tested:** every command below against the running agent-server and avatar page, and the MCP server with a scripted
JSON-RPC client. **Not tested: a live Claude Code session.** The hook shape was checked against the hooks reference at
https://code.claude.com/docs/en/hooks.

| File | What it is |
|---|---|
| `settings.example.json` | The hooks, to merge into your project's `.claude/settings.json`. |
| `CLAUDE.snippet.md` | The speaking and listening rules, to paste into your project's `CLAUDE.md`. |
| `voice-mcp.mjs` | Optional MCP server (stdio) with `say`, `interrupt` and `wait_for_speech` tools. |

The paths below assume this repository is your project folder. Elsewhere, change the paths to `examples/agent-server/`.

## Step by step

1. **Start the avatar.** `node examples/agent-server/server.mjs --filler on`, open the printed address, press Start.

2. **Hooks: thinking and idle.** Merge `settings.example.json` into `.claude/settings.json`:

   ```json
   {
     "hooks": {
       "UserPromptSubmit": [
         { "hooks": [{ "type": "command", "command": "node \"$CLAUDE_PROJECT_DIR\"/examples/agent-server/state.mjs thinking", "timeout": 5 }] }
       ],
       "Stop": [
         { "hooks": [{ "type": "command", "command": "node \"$CLAUDE_PROJECT_DIR\"/examples/agent-server/state.mjs idle", "timeout": 5 }] }
       ]
     }
   }
   ```

   `UserPromptSubmit` fires when you send a prompt, `Stop` when Claude finishes its turn. Neither takes a matcher.
   `timeout` is in seconds. `state.mjs` prints nothing (what a `UserPromptSubmit` hook prints is added to Claude's
   context) and always exits 0, so a stopped avatar server never blocks a prompt.

   A turn that starts from a monitor event instead of a typed prompt does not fire `UserPromptSubmit`. The page then
   shows her thinking by itself after a line, for as long as something is listening.

3. **Rules.** Paste `CLAUDE.snippet.md` into your `CLAUDE.md`.

4. **Speaking** is a shell command, run with the Bash tool:

   ```bash
   node examples/agent-server/say.mjs "Hello, [smile] I can talk now."
   ```

   Claude Code asks before running a new command. To skip that for this one, add an allow rule for it under
   `permissions` in `.claude/settings.json` (see Claude Code's permissions documentation for the rule syntax).

5. **Hearing.** Two ways:

   - **The Monitor tool** (best): ask Claude to monitor this command. It stays running, and each line it prints
     wakes Claude with one event:

     ```bash
     node examples/agent-server/listen.mjs
     ```

     A monitor ends when its time limit passes; the snippet tells Claude to arm it again. Nothing is lost in between
     as long as the same server runs: the follower asks for what it missed.

   - **Plain polling**, where there is no Monitor tool: run this now and then (for example from a background loop,
     `while true; do node examples/agent-server/listen.mjs --once; sleep 2; done`). Each run prints the events since
     the last run and exits. The first run prints nothing: it only marks the place.

6. **Talk.** Type a line in the avatar page, or use its Mic button.

## With the UCSB AI Commons gateway

The gateway speaks the Messages API, so Claude Code can use it directly. Nothing about the avatar changes:

```
ANTHROPIC_BASE_URL="$AICOMMONS_BASE_URL" ANTHROPIC_API_KEY="$AICOMMONS_API_KEY" claude
```

## The MCP server instead of the commands

Register it in your project's `.mcp.json` (or with `claude mcp add`; see Claude Code's MCP documentation):

```json
{ "mcpServers": { "voice": { "command": "node", "args": ["examples/claude-code/voice-mcp.mjs"] } } }
```

| Tool | Arguments | Result |
|---|---|---|
| `say` | `text`, `interrupt`? | `Queued to speak.` plus the queue and filler notes. |
| `interrupt` | — | `Stopped.` |
| `wait_for_speech` | `timeout_s`? (default 25, at most 50) | The `utterance` and `interrupted` events since the last call, one JSON object per line, as soon as there is one; empty after the timeout. |

`wait_for_speech` blocks the turn while it waits, so it suits a session whose only job is the conversation. With the
Monitor tool Claude can work on something else and still be woken. The server reads `AVATAR_URL` and `AVATAR_TOKEN`
from its environment. It speaks JSON-RPC 2.0, one message per line, and implements `initialize`, `ping`, `tools/list`
and `tools/call`.

## Tested

`node --test tests/agent-server.test.mjs`:

- the two hook commands (`state.mjs thinking`, `state.mjs idle`): the page shows thinking and idle; no output; exit 0
  with no server;
- `say.mjs` (arguments, standard input, `--interrupt`) and `listen.mjs` (follow and `--once`);
- `voice-mcp.mjs` end to end with a scripted client: `initialize`, `tools/list`, a `wait_for_speech` that times out
  empty, one that returns a line typed in the page, `say`, `interrupt`, a tool error, an unknown method.

Not tested: Claude Code loading the settings file, firing the hooks, running the Monitor tool or connecting to the
MCP server. `settings.example.json` follows the documented shape, but no Claude Code session read it here.
