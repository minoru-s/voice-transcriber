import { readFile, writeFile } from 'node:fs/promises';
import { modelDirs } from './prepare-model.mjs';
const packages = ['@huggingface/transformers','@huggingface/tokenizers','@huggingface/jinja',
  'lucide',
  'flatbuffers','long','protobufjs','platform'];
const parts = [
  'Kotonote — Third-party notices',
  'ONNX Runtime Web\n' + await readFile('scripts/LICENSE-onnxruntime.txt','utf8'),
];
for (const pkg of packages) {
  parts.push(pkg + '\n' + await readFile('node_modules/' + pkg + '/LICENSE','utf8'));
}
for (const model of modelDirs) {
  parts.push(model + '\n' + await readFile('public/models/' + model + '/NOTICE.txt','utf8'));
}
await writeFile('public/licenses.txt',parts.join('\n\n------------------------------\n\n'));
