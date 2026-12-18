import { defineConfig } from 'vite';
import { readFileSync } from 'node:fs';

const headers = {};
for (const line of readFileSync('public/_headers', 'utf8').split('\n').slice(1)) {
  if (!line.startsWith('  ')) break;
  const idx = line.indexOf(':');
  headers[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
}
const devHeaders = { ...headers };
delete devHeaders['Content-Security-Policy'];

export default defineConfig({
  server: { headers: devHeaders },
  preview: { headers },
  resolve: {
    alias: { 'onnxruntime-web/webgpu': 'onnxruntime-web/wasm' },
    conditions: ['module', 'browser', 'development|production', 'onnxruntime-web-use-extern-wasm'],
  },
  optimizeDeps: { exclude: ['@huggingface/transformers', 'onnxruntime-web'] },
  worker: { format: 'es' },
  build: { target: 'es2022' },
});
