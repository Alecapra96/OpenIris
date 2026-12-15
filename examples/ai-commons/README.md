# ai-commons: Claude on the UCSB AI Commons gateway as the text model

The examples that need a text model ask for an OpenAI-compatible chat endpoint, which is what a local llama.cpp server
offers. The UCSB AI Commons gateway speaks the Anthropic Messages API instead (`POST <base>/v1/messages`, header
`x-api-key`). This folder holds a small local bridge between the two, so that a Claude model on the gateway can be the
text model in any of them. The gateway serves text models only: the avatar's voice still comes from a speech server or
the browser.

| Where | How it connects | Needs the bridge |
|---|---|---|
| [`voice-to-voice`](../voice-to-voice/), [`room`](../room/), [`reflex`](../reflex/) | The page's text model address points at the bridge | Yes |
| [`agent-py`](../agent-py/) | agent.py has the gateway built in: `--backend-main aicommons` | No |
| [`claude-code`](../claude-code/) | Claude Code speaks the Messages API: `ANTHROPIC_BASE_URL` | No |
| [`agent-server`](../agent-server/), [`fillers`](../fillers/) | They speak what your agent sends them; no model of their own | No |

## Start the bridge

```
export AICOMMONS_BASE_URL="https://<stage>.execute-api.us-west-2.amazonaws.com/v1"
export AICOMMONS_API_KEY="<key>"
node examples/ai-commons/proxy.mjs                    # http://127.0.0.1:8770/v1
```

These are the same two variables agent.py reads. Options: `--port 8770`, `--host 127.0.0.1`, `--model claude-v5.5-haiku`,
`--effort low` (`none` to leave it out), `--thinking auto|off`.

Then give a page the bridge as its text model. With the kit's server passing requests on:

```
node scripts/serve.mjs --base / --proxy /lfm3=http://127.0.0.1:8900 --proxy /brain=http://127.0.0.1:8770
```

or in the page's address: `?brain=http://127.0.0.1:8770`. To pick another model for one page, put its name in the page's model box (voice-to-voice:
`&model=claude-v5.5-sonnet`); any model name that does not start with `claude` gets the bridge's default.

## What it does

- `POST /v1/chat/completions` (streamed or not) becomes `POST /v1/messages`. System messages move to the `system` field,
  the turns are put in the order the API requires, and the reply's text comes back as OpenAI chunks.
- `GET /v1/models` returns the gateway's model list.
- Sampling settings (`temperature` and the like) and llama.cpp's own fields are dropped: current Claude models reject them.
- Effort is `low` by default, because a spoken reply wants speed before depth. Thinking text is never passed on. A model
  that does not accept the effort or thinking setting is asked again without it.
- When the page hangs up (you interrupted the avatar), the request to the gateway is cancelled.
- Text only. Requests with tools are refused.

## The key

The key is read from the environment, sent to the gateway only, and never printed or logged. The bridge listens on this
machine only, and refuses requests from web pages of any other site, so a page elsewhere cannot spend your allowance.
Do not start it with `--host 0.0.0.0` on a shared network: anyone who can reach the port can use your key.

Every reply counts against your AI Commons allowance. The room example makes one request per seat per turn.

## Tested

`tests/ai-commons.test.mjs` runs the bridge against a stand-in gateway: the request translation, a streamed and a plain
reply, the model list, the retry without the effort setting, a wrong key, and the refusals. It has not been run against
the real gateway from this repository.
