# OpenIris

Talking avatars for the browser. A photoreal head that speaks with your audio, drawn live with WebGL 2 from one JavaScript
module and one model file.

<table>
<tr>
<td align="center" width="16%"><a href="media/samples/iris.webm"><img src="media/samples/iris.webp" width="140" alt="Iris speaking"></a><br><b>Iris</b></td>
<td align="center" width="16%"><a href="media/samples/sofia.webm"><img src="media/samples/sofia.webp" width="140" alt="Sofia speaking"></a><br><b>Sofia</b></td>
<td align="center" width="16%"><a href="media/samples/marcus.webm"><img src="media/samples/marcus.webp" width="140" alt="Marcus speaking"></a><br><b>Marcus</b></td>
<td align="center" width="16%"><a href="media/samples/nova.webm"><img src="media/samples/nova.webp" width="140" alt="Nova speaking"></a><br><b>Nova</b></td>
<td align="center" width="16%"><a href="media/samples/nami.webm"><img src="media/samples/nami.webp" width="140" alt="Nami speaking"></a><br><b>Nami</b></td>
<td align="center" width="16%"><a href="media/samples/iris-360.webm"><img src="media/samples/iris-360.webp" width="140" alt="Iris seen from every side"></a><br><b>Iris, 360°</b></td>
</tr>
</table>

<sub>Recorded from the viewer in this repository. Click an avatar to hear it (a short WebM with sound).</sub>

**Live: [the demo](https://mblakemore.github.io/OpenIris/examples/basic/) · [all five at once](https://mblakemore.github.io/OpenIris/examples/basic/grid.html) · [hologram for your phone](https://mblakemore.github.io/OpenIris/examples/hologram/) · [filler clips](https://mblakemore.github.io/OpenIris/examples/fillers/) · [a room of avatars](https://mblakemore.github.io/OpenIris/examples/room/) · [mouth drivers](https://mblakemore.github.io/OpenIris/examples/mouth-drivers/)**

- **One module, one model file.** No build step, no dependencies, no server of its own. It runs in any browser with WebGL 2,
  phones included.
- **Lip sync from your audio.** Give it per-character timings from your speech service, or only the sound, or a microphone.
- **Alive between lines.** Breathing, blinks, gaze, head motion, a thinking look, and expressions a language model can ask
  for in its text: `[smile]`, `[brow]`, `[thinks]`.
- **Six models, three sizes each.** About 48 MB, 28 MB and 4 MB, so a phone can load one quickly. One model can be viewed
  from every side.
- **Yours to use.** Code under Apache-2.0, models under CC BY 4.0. Every avatar is a fictional character.

## Start

```sh
git clone https://github.com/mblakemore/OpenIris.git && cd OpenIris
npm run serve                 # http://127.0.0.1:8787/   (Node 22 or later; nothing to install)
```

Open `http://127.0.0.1:8787/examples/basic/`. Any static file server works as well.

## Add it to your project

**[The integration guide](docs/INTEGRATION.md)** covers everything: the minimal page, driving the mouth, the viewer's
options and methods, the behaviour module, speech, phones, a checklist and troubleshooting.

The short version: copy `viewer/` and one folder from `avatars/` into your site, then start from
[`examples/basic/minimal.html`](examples/basic/minimal.html).

## Examples

Each folder has its own README with the steps and what was tested.

| Example | Live | What it shows |
|---|---|---|
| [`examples/basic/`](examples/basic/) | [live](https://mblakemore.github.io/OpenIris/examples/basic/) | **The demo.** Drag her head, hear her speak, a guided tour of her expressions, all five avatars, and a grid that drives them with one voice. `minimal.html` is the page to copy. |
| [`examples/hologram/`](examples/hologram/) | [live](https://mblakemore.github.io/OpenIris/examples/hologram/) | **A hologram on your phone.** The 360° model shown four ways for a clear plastic pyramid standing on the screen. A cutting template is included. |
| [`examples/agent-server/`](examples/agent-server/) |  | **A voice for any agent.** A small local server: your agent posts a line and she says it; what you say or type comes back as events. |
| [`examples/agent-py/`](examples/agent-py/) |  | The same for [agent.py](https://github.com/mblakemore/agent): a `say` tool, turn hooks and an event monitor. |
| [`examples/claude-code/`](examples/claude-code/) |  | The same for Claude Code: hooks that show her thinking, and commands to speak and listen. |
| [`examples/fillers/`](examples/fillers/) | [live](https://mblakemore.github.io/OpenIris/examples/fillers/) | **Filler clips.** A short recorded "Sure, one moment." when the agent needs a few seconds, so the person knows they were heard. |
| [`examples/voice-to-voice/`](examples/voice-to-voice/) |  | **Spoken conversation on your own machine.** A small audio model listens and speaks, Qwen 4 on llama.cpp thinks, and you can talk over her. |
| [`examples/room/`](examples/room/) | [live](https://mblakemore.github.io/OpenIris/examples/room/) | **A room of avatars.** Two to nine avatars talk with each other over one shared line, one voice at a time, and you join by typing. One text model and one speech server serve every seat; the live link opens the connection screen for your own servers. |
| [`examples/phone/`](examples/phone/) | [live](https://mblakemore.github.io/OpenIris/examples/phone/) | **A phone call with the avatar.** No server of your own: your microphone and the browser's own voice talk straight to a text model you connect in the page (UCSB AI Commons, Hugging Face, or a server of your own), streamed sentence by sentence so she starts talking before the model has finished. |
| [`examples/reflex/`](examples/reflex/) | [live](https://mblakemore.github.io/OpenIris/examples/reflex/) | **A fast front for a slow agent.** A small text model answers small talk within about a second and hands everything else to your agent with a holding line. Works with the agent server. |
| [`examples/in-browser/`](examples/in-browser/) | [live](https://mblakemore.github.io/OpenIris/examples/in-browser/) | **The speech model in the tab.** LFM2.5-Audio runs in the browser on WebGPU: audio in, audio out, no server. The weights download on your click. |
| [`examples/mouth-drivers/`](examples/mouth-drivers/) | [live](https://mblakemore.github.io/OpenIris/examples/mouth-drivers/) | **Three ways to move the mouth.** True timings, shapes estimated from the audio, and loudness alone, side by side on one clip with the numbers. |
| [`examples/ai-commons/`](examples/ai-commons/) |  | **Claude on the UCSB AI Commons gateway** as the text model for the pages above: a small local proxy. agent.py and Claude Code connect to the gateway directly. |

## What is in the repository

| Folder | |
|---|---|
| `viewer/` | The viewer, the behaviour module and the aligner (text and audio to timings). |
| `avatars/` | The six models, a catalogue of them, and where each comes from ([`avatars/PROVENANCE.md`](avatars/PROVENANCE.md)). |
| `media/samples/` | A recorded line for each avatar, with timings. |
| `docs/` | The integration guide. |
| `examples/` | The examples above. |
| `tests/` | Browser tests for the examples: `npm install`, `npx playwright install chromium`, `npm test`. |

## License

- **Code:** Apache-2.0 (`LICENSE`, `NOTICE`).
- **Models, recordings and documentation:** CC BY 4.0 (`avatars/LICENSE`). Credit, with the avatar's own name:
  `"Iris" avatar by Mike Blakemore, from OpenIris (https://github.com/mblakemore/OpenIris), CC BY 4.0`.
- The viewer includes ports of two AMD FidelityFX shaders (MIT) and uses the CMU Pronouncing Dictionary (BSD-2-Clause);
  both are described in `NOTICE`.

The avatars are fictional characters. Please do not present one as a real person.
