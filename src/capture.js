import { SpeechSegmenter } from './vad.js'

const builtIn = /macbook|imac|mac (mini|studio|pro)|built[ -]?in|\binternal\b|内蔵|本体/i

function release(stream) {
  stream?.getTracks().forEach(track => track.stop())
}

// A permission prompt cannot be dismissed from JS. Stop any stream that
// arrives after the caller has cancelled, even if it arrives much later.
async function requestMic(deviceId, signal) {
  signal?.throwIfAborted()
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      ...(deviceId && { deviceId: { exact: deviceId } }),
      channelCount: 1,
      echoCancellation: true,
      autoGainControl: true,
      noiseSuppression: true,
    },
  })
  if (signal?.aborted) {
    release(stream)
    signal.throwIfAborted()
  }
  return stream
}

export async function createCapture({ deviceId, onChunk, onLevel, onEnded, signal, limitSeconds, onTimeout }) {
  signal?.throwIfAborted()
  if (!navigator.mediaDevices?.getUserMedia || !globalThis.AudioWorkletNode) {
    throw new Error('HTTPS または localhost で、マイクに対応したブラウザをお使いください。')
  }

  const context = new AudioContext()
  let stream, track, node, source, filter
  let stopping, finishDrain
  let paused = false
  const speech = new SpeechSegmenter(context.sampleRate, onChunk)

  function close() {
    signal?.removeEventListener('abort', stop)
    if (track) track.onended = null
    release(stream)
    source?.disconnect()
    filter?.disconnect()
    if (node) {
      node.onprocessorerror = null
      node.port.close()
      node.disconnect()
    }
    return context.close().catch(() => {})
  }

  async function prepare() {
    stream = await requestMic(deviceId, signal)
    // Device labels may be hidden until the initial permission grant.
    if (!deviceId && !builtIn.test(stream.getAudioTracks()[0].label)) {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices()
        const internal = devices.find(device =>
          device.kind === 'audioinput' && device.deviceId && builtIn.test(device.label))
        if (internal) {
          const preferred = await requestMic(internal.deviceId, signal)
          release(stream)
          stream = preferred
        }
      } catch {
        // Only auto-selection falls back to the already open system default.
      }
    }
    signal?.throwIfAborted()
    track = stream.getAudioTracks()[0]
    if (context.state !== 'running') await context.resume()
    await context.audioWorklet.addModule(new URL('./capture-worklet.js?no-inline', import.meta.url))
    signal?.throwIfAborted()
    if (track.readyState === 'ended') throw new Error('マイクの接続が切れました。')

    source = context.createMediaStreamSource(stream)
    node = new AudioWorkletNode(context, 'microphone', {
      channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1],
      processorOptions: { limitSeconds },
    })
    node.port.onmessage = ({ data }) => {
      if (data === 'stop') {
        finishDrain()
      } else if (data === 'timeout') {
        if (!stopping) {
          stop()
          onTimeout?.()
        }
      } else if (data === 'pause') {
        speech.flush()
      } else {
        const level = speech.push(data)
        if (!paused && !stopping) onLevel?.(level)
      }
    }
    track.onended = () => interrupted('マイクの接続が切れました。')
    node.onprocessorerror = () => interrupted('音声の取り込みが中断されました。')
    // Keep the device's native sample rate, then filter out frequencies
    // above the speech band before converting to Whisper's 16 kHz input.
    filter = context.createBiquadFilter()
    filter.type = 'lowpass'
    filter.frequency.value = Math.min(7000, context.sampleRate / 2)
    filter.Q.value = -3
    source.connect(filter).connect(node).connect(context.destination)
  }

  let cancel
  try {
    if (signal) {
      const aborted = new Promise((_, reject) => {
        cancel = () => reject(signal.reason)
        signal.addEventListener('abort', cancel, { once: true })
      })
      await Promise.race([prepare(), aborted])
      signal.throwIfAborted()
      signal.addEventListener('abort', stop, { once: true })
    } else {
      await prepare()
    }
  } catch (error) {
    await close()
    throw error
  } finally {
    if (cancel) signal.removeEventListener('abort', cancel)
  }

  function stop() {
    if (stopping) return stopping
    track.enabled = false
    stopping = new Promise(resolve => {
      // An interrupted context might no longer process messages.
      const timeout = setTimeout(resolve, 300)
      finishDrain = () => {
        clearTimeout(timeout)
        resolve()
      }
      node.port.postMessage('stop')
    }).then(() => speech.flush()).finally(close)
    onLevel?.(0)
    return stopping
  }

  function interrupted(message) {
    if (stopping) return
    stop()
    onEnded?.(new Error(message))
  }

  function setPaused(value) {
    if (paused === value || stopping) return
    paused = value
    track.enabled = !value
    node.port.postMessage(value ? 'pause' : 'record')
    if (value) onLevel?.(0)
  }

  return {
    label: track.label,
    extend: () => node.port.postMessage('extend'),
    pause: () => setPaused(true),
    resume: () => setPaused(false),
    stop,
  }
}
