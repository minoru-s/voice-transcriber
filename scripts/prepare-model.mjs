// Serve every model file from the app's own origin. Run after npm ci.
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'

const chunkSize = 20 * 1024 * 1024

// ONNX hashes are LFS object IDs. JSON hashes are pinned to the same Git tree.
const sharedFiles = [
  ['preprocessor_config.json', 339, 'a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d'],
  ['tokenizer.json', 2480466, '27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566'],
]

const models = [
  {
    model: 'whisper-base',
    revision: '27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c',
    files: [
      ['config.json', 2243, 'f4d0608f7d918166da7edb3e188de5ef1bfe70d9802e785d271fd88111e9cf4b'],
      ['generation_config.json', 3832, '61070cf8de25b1e9256e8e102ded49d8d24a8369ed36ef84fdf21549e68125a0'],
      ...sharedFiles,
      ['tokenizer_config.json', 282682, '2e036e4dbacfdeb7242c7d4ec4149f4a16e86026048f94d1637e3a8ee9c6a573'],
      ['onnx/encoder_model_quantized.onnx', 23201314, '5862993336bf33acd23736071aae2b32261d3b1b2f37780194460d4ef974dd46'],
      ['onnx/decoder_model_merged_quantized.onnx', 53693315, 'fa3ef9902734ce5ae6f9ef2bdb2ba9a6c4b5785b09f4f420ce036573dc9d090b'],
    ],
  },
  {
    model: 'whisper-small',
    revision: '36050c46d777d46dc4b5f43f6d90574fc38f8732',
    files: [
      ['config.json', 2227, '457854d452f17661e197d74aee12b8e74fb75ba30ebfaa7426d0d61ea1e08a18'],
      ['generation_config.json', 3893, 'f538b28220c6a6d6f1af1458d4141cacb4ef4963df3de98a19490440c412ddf0'],
      ...sharedFiles,
      ['tokenizer_config.json', 282683, '2a4c4281cf9f51ac6ccc406fdc711a087afe6530f671fa7b80953edc498275ce'],
      ['onnx/encoder_model_quantized.onnx', 92326160, 'a43a83f3c5361cd591cfa7c36f14b43cf7cb22f47a415cc14a8d557be800fa92'],
      ['onnx/decoder_model_merged_quantized.onnx', 156750845, 'ec07c3cbb64172c39791e26ee870a65ac22b458c36722bfe2776b3dbf741e0c9'],
    ],
  },
  {
    model: 'whisper-large-v3-turbo',
    revision: '360ebcde2559d60bb474678be3c1de9ef347d01a',
    license: 'MIT',
    files: [
      ['config.json', 1332, '35cd83669f75bc2867f3b3a4461850392d5e308cd6ea951c3700539883c28df1'],
      ['generation_config.json', 3897, '16f95291d2f47c944d3c2b19390bba7965666555c1ea2a0bdc850d1fab45612f'],
      ['preprocessor_config.json', 340, '7ccc62c6f2765af1f3b46c00c9b5894426835a05021c8b9c01eecb6dfb542711'],
      ['tokenizer.json', 2480617, '6d8cbd7cd0d8d5815e478dac67b85a26bbe77c1f5e0c6d76d1ce2abc0e5f21ca'],
      ['tokenizer_config.json', 282843, '844b642c73a91359722f47b35705f7174686df33d252695d8572cf9ac03a6389'],
      ['onnx/encoder_model_quantized.onnx', 644822195, 'd2f853dc3254fdc0079f55dd4433ea716ac98ec5574d3b475f288f2a77cebba9'],
      ['onnx/decoder_model_merged_quantized.onnx', 439936716, '61481bd3be3a445d5a4b9070e8f8b2c6cc4fbbbbdc9f0e7ed048a132b8b84e0d'],
    ],
  },
]

async function verifyParts(output, { size, parts }, sha256) {
  const hash = createHash('sha256')
  let remaining = size
  for (const part of parts) {
    let bytes
    try {
      bytes = await readFile(new URL(part, output))
    } catch (err) {
      if (err.code === 'ENOENT') return false
      throw err
    }
    if (bytes.length !== Math.min(chunkSize, remaining)) return false
    hash.update(bytes)
    remaining -= bytes.length
  }
  return remaining === 0 && hash.digest('hex') === sha256
}

async function prepare(output, baseUrl, [name, size, sha256]) {
  const parts = size <= chunkSize ? [name] :
    Array.from({ length: Math.ceil(size / chunkSize) }, (_, i) => `${name}.${i}`)
  const entry = { size, parts }
  if (!(await verifyParts(output, entry, sha256))) {
    console.log('Fetching', name)
    const response = await fetch(`${baseUrl}/${name}`, { signal: AbortSignal.timeout(900_000) })
    if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`)
    // Keep just one part in memory for each concurrent download.
    const buffer = Buffer.allocUnsafe(Math.min(chunkSize, size))
    let received = 0
    let used = 0
    let index = 0
    for await (const bytes of response.body) {
      received += bytes.length
      if (received > size) throw new Error(`${name}: invalid size`)
      for (let offset = 0; offset < bytes.length;) {
        const count = Math.min(buffer.length - used, bytes.length - offset)
        buffer.set(bytes.subarray(offset, offset + count), used)
        used += count
        offset += count
        if (used === buffer.length) {
          await writeFile(new URL(parts[index++], output), buffer)
          used = 0
        }
      }
    }
    if (received !== size) throw new Error(`${name}: incomplete download`)
    if (used) await writeFile(new URL(parts[index], output), buffer.subarray(0, used))
    if (!(await verifyParts(output, entry, sha256))) throw new Error(`${name}: invalid parts`)
  }
  console.log('Verified', name)
  return [name, entry]
}

export const modelDirs = models.map(({ model, revision }) => `${model}-${revision.slice(0, 8)}`)

for (const [index, { model, revision, files, license = 'Apache-2.0' }] of models.entries()) {
  console.log('Preparing', model)
  const source = `https://huggingface.co/onnx-community/${model}`
  const baseUrl = `${source}/resolve/${revision}`
  const output = new URL(`../public/models/${modelDirs[index]}/`, import.meta.url)
  await mkdir(new URL('onnx/', output), { recursive: true })
  const entries = await Promise.all(files.map(file => prepare(output, baseUrl, file)))
  if (license === 'Apache-2.0') {
    await copyFile(new URL('../node_modules/@huggingface/transformers/LICENSE', import.meta.url),
      new URL('LICENSE-APACHE-2.0.txt', output))
  }
  await writeFile(new URL('NOTICE.txt', output), `${model} multilingual, quantized ONNX
Source: ${source}/tree/${revision}
Base model: https://huggingface.co/openai/${model}
Base model card license: ${license === 'MIT' ? 'MIT (see below)' : 'Apache-2.0 (see LICENSE-APACHE-2.0.txt)'}
The ONNX files are split for distribution. Joining the parts in manifest order
restores the original byte streams. No weights were changed by Kotonote.

Original Whisper license: https://github.com/openai/whisper/blob/main/LICENSE

MIT License

Copyright (c) 2022 OpenAI

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`)
  await writeFile(new URL('manifest.json', output), JSON.stringify(Object.fromEntries(entries), null, 2) + '\n')
}
