import { env, pipeline } from '@huggingface/transformers';
import mjsPath from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import wasmPath from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';

const models = {
  base: 'whisper-base-27a07b4b',
  small: 'whisper-small-36050c46',
  turbo: 'whisper-large-v3-turbo-360ebcde',
};
let recognize;

// Start each part only when the consumer asks for data. Metadata-only probes
// must not trigger a second download, especially for the 1 GB Turbo model.
function assetStream(folder, { parts, size }) {
  let index = 0;
  let received = 0;
  let reader;
  return new ReadableStream({
    async pull(controller) {
      while (reader || index < parts.length) {
        if (!reader) {
          const part = parts[index++];
          const response = await fetch(folder + part);
          if (!response.ok) throw new Error('Asset unavailable: ' + part);
          reader = response.body.getReader();
        }
        const { value, done } = await reader.read();
        if (done) {
          reader = null;
          continue;
        }
        received += value.byteLength;
        if (received > size) throw new Error('Oversized asset: ' + parts[0]);
        controller.enqueue(value);
        return;
      }
      if (received !== size) throw new Error('Incomplete asset: ' + parts[0]);
      controller.close();
    },
    cancel() { return reader?.cancel(); },
  }, { highWaterMark: 0 });
}

async function setup(key = 'base') {
  const model = models[key];
  const folder = '/models/' + model + '/';
  const manifest = await (await fetch(folder + 'manifest.json')).json();
  const total = Object.values(manifest).reduce((sum, item) => sum + item.size, 0);
  let lastPercent = 0;

  env.allowLocalModels = true;
  env.allowRemoteModels = false;
  env.localModelPath = '/models/';
  env.useBrowserCache = false; // The versioned parts use HTTP caching directly.
  env.useWasmCache = false;
  env.fetch = async input => {
    const path = new URL(input, self.location.href).pathname;
    const name = path.slice(folder.length);
    if (!path.startsWith(folder) || !Object.hasOwn(manifest, name)) {
      return new Response(null, { status: 404 });
    }
    const entry = manifest[name];
    return new Response(assetStream(folder, entry), { headers: {
      'Content-Length': String(entry.size),
      'Content-Type': name.endsWith('.json') ? 'application/json' : 'application/octet-stream',
    } });
  };

  const wasm = env.backends.onnx.wasm;
  wasm.wasmPaths = {
    mjs: new URL(mjsPath, self.location.href).href,
    wasm: new URL(wasmPath, self.location.href).href,
  };
  wasm.numThreads = self.crossOriginIsolated
    ? Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 2)))
    : 1;
  recognize = await pipeline('automatic-speech-recognition', model, {
    device: 'wasm', dtype: 'q8', local_files_only: true,
    // With a progress callback, Transformers.js 4 reads the stream straight
    // into a buffer sized from Content-Length, avoiding extra full-size copies.
    progress_callback({ status, loaded }) {
      if (status !== 'progress_total') return;
      const percent = Math.min(98, Math.floor(loaded / total * 98));
      if (percent > lastPercent) {
        postMessage({ type: 'progress', percent });
        lastPercent = percent;
      }
    },
  });
  postMessage({ type: 'ready' });
}

// The UI sends at most one segment at a time, including during pause/stop.
self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'init') return await setup(data.model);
    const result = await recognize(data.audio, {
      language: data.lang === 'ja' ? 'japanese' : 'english',
      task: 'transcribe',
      max_new_tokens: Math.min(240, Math.ceil(data.audio.length / 16000 * 15) + 20),
      no_repeat_ngram_size: 8,
    });
    postMessage({ type: 'text', text: result.text.trim() });
  } catch (error) {
    console.error('Whisper', error);
    postMessage({ type: 'failure' });
  }
};
