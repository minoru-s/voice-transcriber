// Keep the audio thread light. Only send mono input, in 20 ms frames. The
// output stays zero-filled so the microphone is never played through speakers.
class MicrophoneProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super()
    this.frame = new Float32Array(Math.round(sampleRate / 50))
    this.used = 0
    this.state = 'record'
    // Independently cap captured samples when the tab's timers are throttled.
    this.limit = Math.round((options?.processorOptions?.limitSeconds ?? Infinity) * sampleRate)
    this.remaining = this.limit
    this.port.onmessage = ({ data }) => {
      if (data === 'extend') {
        this.remaining = this.limit
        return
      }
      this.state = data
      if (data !== 'record') {
        this.sendFrame()
        // The marker follows the last samples on the same ordered port.
        this.port.postMessage(data)
      }
    }
  }

  sendFrame() {
    if (!this.used) return
    const samples = this.frame.slice(0, this.used)
    this.port.postMessage(samples, [samples.buffer])
    this.used = 0
  }

  process([channels]) {
    if (this.state === 'stop') return false
    const mono = channels[0]
    if (this.state === 'record' && mono) {
      const count = Math.min(mono.length, this.remaining)
      for (let i = 0; i < count; i++) {
        this.frame[this.used++] = mono[i]
        if (this.used === this.frame.length) this.sendFrame()
      }
      this.remaining -= count
      if (this.remaining === 0) {
        this.state = 'timeout'
        this.sendFrame()
        this.port.postMessage('timeout')
      }
    }
    return true
  }
}

registerProcessor('microphone', MicrophoneProcessor)
