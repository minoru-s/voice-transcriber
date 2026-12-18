import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { SpeechSegmenter } from '../src/vad.js'
import { createCapture } from '../src/capture.js'

function segmenter(rate = 48000) {
  const chunks = []
  const vad = new SpeechSegmenter(rate, (audio, start, end) => chunks.push({ audio, start, end }))
  function feed(count, amplitude) {
    const frame = Float32Array.from({ length: rate / 50 }, (_, i) =>
      amplitude * Math.sin(2 * Math.PI * 400 * i / rate))
    for (let i = 0; i < count; i++) vad.push(frame)
  }
  return { chunks, feed, vad }
}

test('silence, low-level noise and an isolated click do not trigger inference', () => {
  const { chunks, feed, vad } = segmenter()
  feed(120, 0)
  feed(1, 0.8)
  feed(200, 0.001)
  vad.flush()
  assert.equal(chunks.length, 0)
})

test('keeps pre-roll and brief pauses, emits 16kHz PCM after 600ms of quiet', () => {
  for (const rate of [16000, 44100, 48000, 96000]) {
    const { chunks, feed } = segmenter(rate)
    feed(50, 0)
    feed(20, 0.1)
    feed(10, 0)
    feed(20, 0.1)
    feed(29, 0)
    assert.equal(chunks.length, 0)
    feed(1, 0)
    const [{ audio, start, end }] = chunks
    assert.equal(start, 0.7)
    assert.equal(end, 2.6)
    assert.equal(audio.length, 30400)
    assert.ok(audio.every(Number.isFinite))
    assert.ok(Math.abs(audio[4810] - 0.1) < 0.001)
  }
})

test('long speech is split without overlap or missing audio', () => {
  const { chunks, feed, vad } = segmenter()
  feed(1610, 0.2)
  vad.flush()
  assert.equal(chunks.length, 3)
  let last = 0
  for (const { start, end, audio } of chunks) {
    assert.equal(start, last)
    assert.ok(audio.length <= 14 * 16000)
    last = end
  }
  assert.equal(last, 32.2)
})

// Exercise the actual worklet code with in-memory Web Audio and media devices.
function mockAudio(t) {
  const streams = []
  const messages = []
  let processor
  const media = {
    async getUserMedia({ audio }) {
      const id = audio.deviceId?.exact ?? 'external'
      const track = { label: id, enabled: true, stop() { this.stopped = true } }
      streams.push(track)
      return { getAudioTracks: () => [track], getTracks: () => [track] }
    },
    async enumerateDevices() {
      return [{ kind: 'audioinput', deviceId: 'internal', label: 'MacBook Proのマイク' }]
    },
  }
  class FakeNode {
    connect(next) { return next }
    disconnect() {}
    frequency = {}
    Q = {}
  }
  class Context {
    state = 'running'
    sampleRate = 48000
    audioWorklet = { addModule: async () => {} }
    createMediaStreamSource() { return new FakeNode() }
    createBiquadFilter() { return new FakeNode() }
    async close() { this.state = 'closed' }
  }
  class WorkletNode extends FakeNode {
    constructor(context, name, options) {
      super()
      this.port = {
        postMessage: data => processor.port.onmessage({ data }),
        close() {},
      }
      const port = {
        postMessage: data => {
          messages.push(typeof data === 'string' ? data : data.length)
          // The worklet can render again before the main thread sees timeout.
          queueMicrotask(() => this.port.onmessage({ data }))
        },
      }
      const source = readFileSync(new URL('../src/capture-worklet.js', import.meta.url), 'utf8')
      runInNewContext(source, {
        sampleRate: context.sampleRate,
        AudioWorkletProcessor: class { constructor() { this.port = port } },
        registerProcessor: (id, Processor) => {
          assert.equal(id, name)
          processor = new Processor(options)
        },
      })
    }
  }
  Object.assign(globalThis, { AudioContext: Context, AudioWorkletNode: WorkletNode })
  navigator.mediaDevices = media
  t.after(() => {
    delete globalThis.AudioContext
    delete globalThis.AudioWorkletNode
    delete navigator.mediaDevices
  })
  const speak = n => processor.process([[new Float32Array(n).fill(0.1)]])
  return { streams, media, speak, messages }
}

test('prefers built-in mic and drains partial frames on pause/stop, excluding paused time', async t => {
  const { streams, speak } = mockAudio(t)
  const chunks = []
  const mic = await createCapture({ onChunk: (audio, start, end) => chunks.push([audio.length, start, end]) })
  assert.equal(mic.label, 'internal')
  assert.equal(streams[0].stopped, true)
  speak(12000)
  mic.pause()
  assert.equal(streams[1].enabled, false)
  speak(48000)
  mic.resume()
  speak(12000)
  await mic.stop()
  await mic.stop()
  assert.deepEqual(chunks, [[4000, 0, 0.25], [4000, 0.25, 0.5]])
  assert.equal(streams[1].stopped, true)
})

async function timedCapture(t, limitSeconds) {
  const audio = mockAudio(t)
  const chunks = []
  let timeouts = 0
  const mic = await createCapture({
    deviceId: 'usb', limitSeconds,
    onChunk: (audio, start, end) => chunks.push([audio.length, start, end]),
    onTimeout: () => timeouts++,
    onEnded: () => assert.fail('a time limit is not a disconnection'),
  })
  async function expectTimeout() {
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(timeouts, 1)
    assert.equal(audio.streams[0].stopped, true)
    assert.equal(audio.messages.filter(m => m === 'timeout').length, 1)
  }
  return { ...audio, mic, chunks, expectTimeout }
}

test('the worklet cuts a block at the sample limit, drains once and cannot send more audio', async t => {
  const { speak, messages, mic, chunks, expectTimeout } = await timedCapture(t, 0.25)
  speak(11999)
  assert.ok(!messages.includes('timeout'))
  speak(128) // Only one sample of this block fits in the 12,000 sample budget.
  assert.deepEqual(messages.slice(-2), [480, 'timeout'])
  const sent = messages.length
  speak(48000) // The main thread has not received the timeout message yet.
  assert.equal(messages.length, sent)
  await expectTimeout()
  assert.equal(speak(48000), false)
  await mic.stop()
  assert.deepEqual(chunks, [[4000, 0, 0.25]])
})

test('pausing freezes the remaining sample budget and resuming does not reset it', async t => {
  const { speak, messages, mic, chunks, expectTimeout } = await timedCapture(t, 0.5)
  speak(12000)
  mic.pause()
  speak(96000)
  assert.equal(messages.at(-1), 'pause')
  mic.resume()
  speak(11999)
  assert.ok(!messages.includes('timeout'))
  speak(1)
  await expectTimeout()
  assert.deepEqual(chunks, [[4000, 0, 0.25], [4000, 0.25, 0.5]])
})

for (const paused of [false, true]) {
  test('extend grants one fresh interval while ' + (paused ? 'paused' : 'recording'), async t => {
    const { speak, messages, mic, chunks, expectTimeout } = await timedCapture(t, 0.25)
    speak(9600)
    if (paused) mic.pause()
    mic.extend()
    if (paused) {
      speak(48000)
      assert.equal(messages.at(-1), 'pause')
      mic.resume()
    }
    speak(11999)
    assert.ok(!messages.includes('timeout'))
    speak(1)
    await expectTimeout()
    assert.deepEqual(chunks, paused ? [[3200, 0, 0.2], [4000, 0.2, 0.45]] : [[7200, 0, 0.45]])
  })
}

test('manual choice wins and disconnection signals onEnded only once', async t => {
  const { streams } = mockAudio(t)
  let ended = 0
  const mic = await createCapture({ deviceId: 'usb', onEnded: () => ended++ })
  assert.equal(mic.label, 'usb')
  streams[0].onended()
  await mic.stop()
  assert.equal(ended, 1)
  assert.equal(streams[0].stopped, true)
})

test('cancelling a pending permission prompt releases any later stream', async t => {
  const { media, streams } = mockAudio(t)
  const request = media.getUserMedia
  let grant
  media.getUserMedia = audio => new Promise(resolve => { grant = () => resolve(request(audio)) })
  const controller = new AbortController()
  const ready = createCapture({ signal: controller.signal })
  controller.abort()
  await assert.rejects(ready, { name: 'AbortError' })
  grant()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(streams[0].stopped, true)
})
