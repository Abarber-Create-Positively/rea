// Voice notes: record from the microphone, then write the recording as the
// kind of file LinkedIn's voice messages use (AAC audio in an .m4a container,
// mono, 48 kHz).

import { VOICE_MAX_MS } from "./linkedin.js";

const SAMPLE_RATE = 48_000;
const BITRATE = 128_000;

export class VoiceError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "VoiceError";
    this.code = code;
  }
}

/** Starts recording. Resolves once the microphone is live. */
export async function startRecording({
  onLevel = () => {},
  onAutoStop = () => {},
  maxMs = VOICE_MAX_MS,
} = {}) {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
      },
    });
  } catch (cause) {
    throw new VoiceError(
      cause?.name === "NotAllowedError"
        ? "Microphone access was not allowed"
        : "No microphone is available",
      "microphone",
    );
  }
  const recorder = new MediaRecorder(stream);
  const chunks = [];
  recorder.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data);

  const context = new AudioContext();
  const analyser = context.createAnalyser();
  analyser.fftSize = 256;
  context.createMediaStreamSource(stream).connect(analyser);
  const samples = new Uint8Array(analyser.fftSize);
  const meter = setInterval(() => {
    analyser.getByteTimeDomainData(samples);
    let peak = 0;
    for (const s of samples) peak = Math.max(peak, Math.abs(s - 128));
    onLevel(peak / 128);
  }, 80);

  const startedAt = performance.now();
  let finished = null;
  const finish = (keep) => {
    finished ??= new Promise((resolve) => {
      recorder.onstop = () => {
        clearInterval(meter);
        clearTimeout(limit);
        stream.getTracks().forEach((t) => t.stop());
        context.close();
        const durationMs = Math.min(
          maxMs,
          Math.round(performance.now() - startedAt),
        );
        resolve(
          keep
            ? {
                blob: new Blob(chunks, { type: recorder.mimeType }),
                durationMs,
              }
            : null,
        );
      };
      if (recorder.state !== "inactive") recorder.stop();
    });
    return finished;
  };
  const limit = setTimeout(() => finish(true).then(onAutoStop), maxMs);
  recorder.start(250);
  return { startedAt, stop: () => finish(true), cancel: () => finish(false) };
}

export async function canEncodeM4a() {
  if (typeof AudioEncoder === "undefined") return false;
  try {
    const { supported } = await AudioEncoder.isConfigSupported({
      codec: "mp4a.40.2",
      numberOfChannels: 1,
      sampleRate: SAMPLE_RATE,
      bitrate: BITRATE,
    });
    return Boolean(supported);
  } catch {
    return false;
  }
}

/** Converts a recording into the .m4a bytes LinkedIn voice messages use. */
export async function encodeM4a(blob) {
  if (!(await canEncodeM4a())) {
    throw new VoiceError(
      "This browser cannot create AAC audio, which LinkedIn voice messages need. Chrome on macOS or Windows can.",
      "unsupported",
    );
  }
  return encodeAudio(blob, { codec: "aac" });
}

/** Decodes any recording the browser can play and rewrites it as mono 48 kHz audio in an MP4 container. */
export async function encodeAudio(blob, { codec }) {
  const { AudioBufferSource, BufferTarget, Mp4OutputFormat, Output } =
    await import("../third_party/mediabunny/mediabunny.min.mjs");
  const context = new AudioContext();
  let decoded;
  try {
    decoded = await context.decodeAudioData(await blob.arrayBuffer());
  } catch {
    throw new VoiceError("The recording could not be read back", "decode");
  } finally {
    context.close();
  }
  const offline = new OfflineAudioContext(
    1,
    Math.ceil(decoded.duration * SAMPLE_RATE),
    SAMPLE_RATE,
  );
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start();
  const mono = await offline.startRendering();

  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: "in-memory" }),
    target: new BufferTarget(),
  });
  const track = new AudioBufferSource({ codec, bitrate: BITRATE });
  output.addAudioTrack(track);
  await output.start();
  await track.add(mono);
  await output.finalize();
  return {
    bytes: new Uint8Array(output.target.buffer),
    durationMs: Math.round(decoded.duration * 1000),
  };
}
