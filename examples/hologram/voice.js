// pocket-tts-js 0.1.0 (MIT). Only the runtime and weights are fetched remotely.
import { PocketTTS, chunksToWavBlob } from "./pocket-tts/src/index.js";

// Resolve writes only after commit, including on browsers with storage quotas.
async function savedSample(action, audio) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("openiris-hologram-voice", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("samples");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return new Promise((resolve, reject) => {
    const tx = db.transaction("samples", action === "get" ? "readonly" : "readwrite");
    const samples = tx.objectStore("samples");
    const request = action === "put" ? samples.put(audio, "micara") : samples[action]("micara");
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error);
    db.close();
  });
}

export function setupVoice(stop, play, avatarId) {
  const $ = id => document.getElementById(id);
  const box = $("voiceBox"), record = $("recordVoice"), create = $("createVoice");
  const sample = $("reference"), speak = $("speakVoice"), phrase = $("phrase");
  const status = message => { $("voiceStatus").textContent = message; };
  let engine, voice, pcm, recorder, timer, output, busy = false;
  const personal = avatarId === "micara";
  const recordingLink = personal && new URLSearchParams(location.search).get("voz") === "grabar";
  $("syntheticVoice").open = !personal;
  const storage = $("storageStatus");
  const model = $("voiceModel");
  const saved = "Muestra de Alejandro guardada en este navegador.";
  const empty = "La muestra de Alejandro se guarda en este navegador.";
  storage.textContent = personal ? empty : "Tu muestra queda en esta pestaña.";
  if (!personal) model.value = "spanish";

  function refresh() {
    record.disabled = busy;
    $("pickVoice").disabled = busy || !!recorder;
    phrase.disabled = busy;
    model.disabled = busy || !!recorder;
    $("originalVoice").hidden = !pcm || busy || !!recorder;
    $("removeVoice").hidden = !pcm || busy || !!recorder;
    $("saveWav").hidden = !pcm || busy || !!recorder;
    $("publishLine").hidden = !recordingLink || $("saveWav").hidden;
    $("recordTime").hidden = !recorder;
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
  model.onchange = () => {
    engine?.destroy();
    engine = voice = null;
    discardOutput();
  };
  function setSample(audio) {
    sample.pause();
    if (sample.src) URL.revokeObjectURL(sample.src);
    sample.removeAttribute("src");
    pcm = audio;
    voice = null;
    sample.hidden = !audio;
    if (audio) sample.src = URL.createObjectURL(chunksToWavBlob([audio], 24000));
    if (audio) $("saveWav").href = sample.src;
    else $("saveWav").removeAttribute("href");
    $("voiceHint").open = !audio;
    discardOutput();
  }
  if (personal) {
    busy = true;
    refresh();
    savedSample("get").then(audio => {
      if (!audio) return;
      setSample(audio);
      storage.textContent = saved;
      record.textContent = "Volver a grabar";
    }).catch(() => {
      storage.textContent = "Almacenamiento inaccesible. La muestra queda en esta pestaña.";
    }).finally(() => {
      busy = false;
      refresh();
    });
  }
  $("originalVoice").onclick = () => {
    sample.pause();
    box.close();
    play(sample.src);
  };
  $("removeVoice").onclick = async () => {
    busy = true;
    refresh();
    try {
      if (personal) await savedSample("delete");
      if (personal) storage.textContent = empty;
      setSample(null);
      record.textContent = "Grabar";
      engine?.destroy();
      engine = null;
    } catch {
      status("No se pudo borrar la muestra. Volvé a intentarlo.");
    } finally {
      busy = false;
      refresh();
    }
  };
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
      if (decoded.duration < .5) throw Error("Grabá una frase más larga.");
      const mono = new Float32Array(decoded.length);
      for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
        const data = decoded.getChannelData(channel);
        for (let i = 0; i < mono.length; i++) mono[i] += data[i] / decoded.numberOfChannels;
      }
      const first = mono.findIndex(v => Math.abs(v) > .01);
      if (first < 0) throw Error("Casi no se escucha. Grabá más cerca del micrófono.");
      const start = Math.max(0, first - 2400);
      const audio = mono.slice(start, start + 30 * 24000);
      let active = 0;
      for (let i = 0; i < audio.length; i += 480) {
        if (audio.subarray(i, i + 480).some(v => Math.abs(v) > .01)) active++;
      }
      if (active < 12) throw Error("Hay mucho silencio. Grabá una frase completa.");
      setSample(audio);
      record.textContent = "Volver a grabar";
      if (personal) {
        try {
          await savedSample("put", audio);
          storage.textContent = saved;
        } catch {
          storage.textContent = "No se pudo guardar. Esta toma queda solo en la pestaña.";
        }
      }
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
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false }
      });
      if (!box.open) return;
      const parts = [];
      recorder = new MediaRecorder(stream, { audioBitsPerSecond: 128000 });
      recorder.ondataavailable = event => parts.push(event.data);
      recorder.onstop = () => {
        clearInterval(timer);
        stream.getTracks().forEach(track => track.stop());
        const blob = new Blob(parts, { type: recorder.mimeType });
        recorder = null;
        record.textContent = "Grabar mi voz";
        prepare(blob);
      };
      recorder.start();
      $("voiceHint").open = true;
      $("recordTime").textContent = "0 / 30 s";
      $("voiceHint").scrollIntoView({ block: "start" });
      const start = performance.now();
      record.textContent = "Terminar";
      status("Grabando…");
      timer = setInterval(() => {
        const seconds = Math.floor((performance.now() - start) / 1000);
        $("recordTime").textContent = seconds + " / 30 s";
        if (seconds >= 30 && recorder.state === "recording") recorder.stop();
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
    if (pcm.length < 5 * 24000) {
      status("Para generar con IA necesitás al menos 5 segundos de voz.");
      return;
    }
    busy = true;
    sample.pause();
    discardOutput();
    try {
      if (!engine) {
        status("Cargando el modelo en español…");
        engine = new PocketTTS({ language: model.value, voiceCloning: true });
        await engine.load(info => {
          if (info.total) status("Cargando " + info.label + " · " + Math.round(100 * info.loaded / info.total) + "%");
        });
      }
      status("Analizando tu voz…");
      if (!voice) {
        const peak = pcm.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
        const gain = Math.min(8, .9 / peak);
        voice = await engine.cloneVoice(pcm.map(v => v * gain), { inputSampleRate: 24000, name: "personal" });
      }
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
