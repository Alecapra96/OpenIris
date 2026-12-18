// pocket-tts-js 0.1.0 (MIT). Only the runtime and weights are fetched remotely.
import { PocketTTS, chunksToWavBlob } from "./pocket-tts/src/index.js";

export function setupVoice(stop, play) {
  const $ = id => document.getElementById(id);
  const box = $("voiceBox"), record = $("recordVoice"), create = $("createVoice");
  const sample = $("reference"), speak = $("speakVoice"), phrase = $("phrase");
  const status = message => { $("voiceStatus").textContent = message; };
  let engine, voice, pcm, recorder, timer, output, busy = false;

  function refresh() {
    record.disabled = busy;
    $("pickVoice").disabled = busy || !!recorder;
    phrase.disabled = busy;
    create.disabled = busy || !!recorder || !pcm || !phrase.value.trim();
    speak.hidden = !output || busy || !!recorder;
  }
  function discardOutput() {
    if (output) URL.revokeObjectURL(output);
    output = null;
    status("");
    refresh();
  }
  $("myVoice").onclick = () => {
    stop();
    box.showModal();
  };
  $("closeVoice").onclick = () => box.close();
  box.onclose = () => {
    sample.pause();
    if (recorder?.state === "recording") recorder.stop();
  };
  phrase.oninput = discardOutput;
  $("pickVoice").onclick = () => $("voiceFile").click();
  $("voiceFile").onchange = event => {
    const file = event.target.files[0];
    event.target.value = "";
    if (file) prepare(file);
  };

  async function prepare(blob) {
    busy = true;
    sample.pause();
    discardOutput();
    status("Preparando la muestra…");
    try {
      if (blob.size > 15 * 1024 * 1024) throw Error("Elegí un audio corto de hasta 15 MB.");
      const context = new OfflineAudioContext(1, 1, 24000);
      const decoded = await context.decodeAudioData(await blob.arrayBuffer());
      if (decoded.duration < 5) throw Error("Grabá al menos 5 segundos de voz.");
      const audio = decoded.getChannelData(0).slice(0, 15 * 24000);
      if (!audio.some(value => Math.abs(value) > .01)) throw Error("Casi no se escucha. Grabá más cerca del micrófono.");
      pcm = audio;
      voice = null;
      if (sample.src) URL.revokeObjectURL(sample.src);
      sample.src = URL.createObjectURL(chunksToWavBlob([pcm], 24000));
      sample.hidden = false;
      status("Muestra lista · " + (pcm.length / 24000).toFixed(1) + " s");
    } catch (error) {
      status(error.name === "EncodingError" ? "Probá con un archivo WAV o MP3." : error.message);
    } finally {
      busy = false;
      refresh();
    }
  }

  record.hidden = !navigator.mediaDevices?.getUserMedia || !window.MediaRecorder;
  record.onclick = async () => {
    if (recorder) {
      if (recorder.state === "recording") recorder.stop();
      return;
    }
    sample.pause();
    busy = true;
    refresh();
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!box.open) return;
      const parts = [];
      recorder = new MediaRecorder(stream);
      recorder.ondataavailable = event => parts.push(event.data);
      recorder.onstop = () => {
        clearInterval(timer);
        stream.getTracks().forEach(track => track.stop());
        const blob = new Blob(parts, { type: recorder.mimeType });
        recorder = null;
        record.textContent = "Grabar";
        prepare(blob);
      };
      recorder.start();
      const start = performance.now();
      record.textContent = "Terminar";
      status("Grabando…");
      timer = setInterval(() => {
        const seconds = Math.floor((performance.now() - start) / 1000);
        status("Grabando · " + seconds + " de 15 s");
        if (seconds >= 15 && recorder.state === "recording") recorder.stop();
      }, 250);
    } catch {
      recorder = null;
      status("No se pudo grabar. Revisá el permiso del micrófono o elegí un audio.");
    } finally {
      if (!recorder) stream?.getTracks().forEach(track => track.stop());
      busy = false;
      refresh();
    }
  };

  create.onclick = async () => {
    busy = true;
    sample.pause();
    discardOutput();
    try {
      if (!engine) {
        status("Cargando el modelo en español…");
        engine = new PocketTTS({ language: "spanish", voiceCloning: true });
        await engine.load(info => {
          if (info.total) status("Cargando " + info.label + " · " + Math.round(100 * info.loaded / info.total) + "%");
        });
      }
      status("Analizando tu voz…");
      voice ??= await engine.cloneVoice(pcm.slice(), { inputSampleRate: 24000, name: "personal" });
      const chunks = [];
      status("Generando la frase…");
      await engine.generate(phrase.value.trim(), { voice, onChunk: chunk => chunks.push(chunk) });
      if (!chunks.length) throw Error("Audio vacío");
      output = URL.createObjectURL(chunksToWavBlob(chunks, engine.sampleRate));
      status("Voz lista. Tocá Reproducir para ver el holograma.");
    } catch (error) {
      console.error("Pocket TTS", error.message);
      engine?.destroy();
      engine = voice = null;
      status("No se pudo generar. Revisá la conexión y probá con una frase corta.");
    } finally {
      busy = false;
      refresh();
    }
  };
  speak.onclick = () => {
    sample.pause();
    box.close();
    play(output);
  };
}
