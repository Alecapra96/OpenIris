# ai-commons: Claude on the UCSB AI Commons gateway as the text model

The gateway serves two interfaces for the same Claude models: the Anthropic Messages API (what agent.py and Claude Code
use) and an OpenAI-compatible chat endpoint (`POST <base>/v1/chat/completions`, `GET <base>/v1/models`, header
`Authorization: Bearer <key>`). The examples that need a text model ask for exactly that second kind of endpoint, so a
Claude model on the gateway can be their text model directly - no translation needed.

| Where | How it connects | Needs the proxy |
|---|---|---|
| [`voice-to-voice`](../voice-to-voice/), [`room`](../room/), [`reflex`](../reflex/) | The page's text model address points at the gateway (through the proxy below) | Yes, to keep the key off the page and to cross origins |
| [`agent-py`](../agent-py/) | agent.py has the gateway built in: `--backend-main aicommons` | No |
| [`claude-code`](../claude-code/) | Claude Code speaks the Messages API: `ANTHROPIC_BASE_URL` | No |
| [`agent-server`](../agent-server/), [`fillers`](../fillers/) | They speak what your agent sends them; no text model of their own | No |

## Why a proxy at all

The browser pages call their text model with `fetch`, from the page's own JavaScript. Three things stand in the way of
pointing that straight at the gateway:

- **The key.** Typing it into the page's model-key box would ship it to anyone who opens the page's network tab.
- **CORS.** A browser only lets a page call another origin when that origin answers with the right headers; the gateway
  is not expecting a browser page as its caller.
- **Mixed content.** The published site is served over `https`; it cannot call a plain `http` address such as a model
  running on your own machine, and the gateway's address may not match the page's origin either.

`proxy.mjs` is a small local server that stands between the page and the gateway: the page calls it instead, and it adds
the key and the gateway's address before passing the request on unchanged.

## Start the proxy

```
export AICOMMONS_BASE_URL="https://<stage>.execute-api.us-west-2.amazonaws.com/v1"
export AICOMMONS_API_KEY="<key>"
node examples/ai-commons/proxy.mjs                    # http://127.0.0.1:8770/v1
```

These are the same two variables agent.py reads. Options: `--port 8770`, `--host 127.0.0.1`, `--model claude-v5.5-sonnet`
(the default model, used whenever a page asks for a model that is not named `claude...`).

Then give a page the proxy as its text model. With the kit's server passing requests on:

```
node scripts/serve.mjs --base / --proxy /lfm3=http://127.0.0.1:8900 --proxy /brain=http://127.0.0.1:8770
```

or in the page's address: `?brain=http://127.0.0.1:8770`. To ask for a particular Claude model on one page, put its
name in the page's model box (voice-to-voice: `&model=claude-v5.5-sonnet`); that name is sent to the gateway as is.

## What it does

Everything else is a straight, streamed pass-through: whatever the page sends to `/v1/chat/completions` reaches the
gateway unchanged, and whatever the gateway answers (including a streamed reply) reaches the page unchanged. The proxy
only adds the `Authorization` header, substitutes the model name when the page did not ask for a Claude model by name,
and refuses a request from any page that is not on this machine.

## The key

The key is read from the environment, sent to the gateway only, and never printed or logged. The proxy listens on this
machine only, and refuses requests from web pages of any other site, so a page elsewhere cannot spend your allowance.
Do not start it with `--host 0.0.0.0` on a shared network: anyone who can reach the port can use your key.

Every reply counts against your AI Commons allowance. The room example makes one request per seat per turn.

## Tested

`tests/ai-commons.test.mjs` runs the proxy against a stand-in for the gateway's OpenAI-compatible endpoint: a streamed
and a plain reply passed through unchanged, the key added, a local model name swapped for the default, the model list,
a wrong key, and the refusals. It has not been run against the real gateway from this repository.
