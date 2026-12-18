// Only one recognition job runs at a time. Keep the model in its own worker so
// changing models or cancelling initialization releases the WebAssembly heap.
let worker, currentModel, cancel;

export function dispose() {
  cancel?.(new DOMException('Cancelled', 'AbortError'));
  worker?.terminate();
  worker = currentModel = null;
}

function request(payload, progress) {
  return new Promise((resolve, reject) => {
    let timer;
    const resetTimeout = () => {
      clearTimeout(timer);
      timer = setTimeout(() => fail(new Error('Timeout')), 180000);
    };
    resetTimeout();
    const clear = () => {
      clearTimeout(timer);
      worker.onerror = worker.onmessage = cancel = null;
    };
    function fail(error) {
      clear();
      reject(error);
    }
    cancel = fail;
    worker.onerror = fail;
    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') { resetTimeout(); return progress(data.percent); }
      if (data.type === 'failure') return fail(new Error('Whisper'));
      clear();
      resolve(data.text);
    };
    worker.postMessage(payload, payload.audio ? [payload.audio.buffer] : []);
  });
}

export async function prepare(model, progress) {
  if (currentModel === model) return;
  dispose();
  worker = new Worker(new URL('./recognizer.worker.js', import.meta.url), { type: 'module' });
  await request({ type: 'init', model }, progress);
  currentModel = model;
}

export function transcribe(audio, lang) {
  return request({ type: 'transcribe', audio, lang });
}
