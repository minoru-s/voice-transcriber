// Input frames are 20 ms long, except at pause/stop. Durations and offsets
// come from sample counts, so they exclude pauses and ignore UI thread lag.
const PRE_ROLL = 15
const MIN_VOICE = 5
const NORMAL_GAP = 30
const SHORT_GAP = 9
const SOFT_LIMIT = 9 * 50
const HARD_LIMIT = 14 * 50

// The capture graph low-passes before downsampling. Interpolate across frame
// boundaries, including at non-integer sample rate ratios (e.g. 44.1 kHz).
function to16k(frames, length, rate) {
  const input = new Float32Array(length)
  let offset = 0
  for (const { samples } of frames) {
    input.set(samples, offset)
    offset += samples.length
  }
  if (rate === 16000) return input
  const output = new Float32Array(Math.round(length * 16000 / rate))
  for (let i = 0; i < output.length; i++) {
    const position = i * rate / 16000
    const left = Math.floor(position)
    const right = Math.min(left + 1, length - 1)
    output[i] = input[left] + (position - left) * (input[right] - input[left])
  }
  return output
}

// With uninterrupted speech, cut at a local minimum in the last two seconds
// and keep the remainder for the next chunk.
function quietestCut(frames) {
  let cut = frames.length - 1
  let minimum = Infinity
  for (let i = cut; i >= frames.length - 100; i--) {
    const energy = frames[i - 1].rms + frames[i].rms
    if (energy < minimum) {
      minimum = energy
      cut = i
    }
  }
  return cut
}

export class SpeechSegmenter {
  constructor(rate, onChunk) {
    this.rate = rate
    this.onChunk = onChunk
    this.position = 0
    this.noise = 0.001
    this.frames = []
    this.voiced = 0
    this.gap = 0
  }

  push(samples) {
    let energy = 0
    for (let i = 0; i < samples.length; i++) energy += samples[i] ** 2
    const rms = Math.sqrt(energy / samples.length)
    const threshold = Math.max(0.004, this.noise * 3)
    const voice = rms > threshold * (this.voiced ? 0.65 : 1)
    this.frames.push({ samples, rms, voice, start: this.position })
    this.position += samples.length

    if (voice) {
      this.voiced++
      this.gap = 0
    } else if (this.voiced) {
      this.gap++
    } else {
      this.noise += (rms - this.noise) * 0.04
      if (this.frames.length > PRE_ROLL) this.frames.shift()
    }

    const n = this.frames.length
    if (this.gap >= (n >= SOFT_LIMIT ? SHORT_GAP : NORMAL_GAP)) {
      this.flush()
    } else if (n >= HARD_LIMIT) {
      this.emit(quietestCut(this.frames))
    }

    // A compressed meter gives quiet voices enough visible movement.
    return Math.min(1, Math.max(0, (20 * Math.log10(rms) + 58) / 48))
  }

  emit(count) {
    const frames = this.frames.splice(0, count)
    const remaining = this.frames.filter(frame => frame.voice).length
    const voiced = this.voiced - remaining
    this.voiced = remaining
    this.gap = 0
    if (voiced < MIN_VOICE) return
    const start = frames[0].start
    const end = this.frames[0]?.start ?? this.position
    this.onChunk(to16k(frames, end - start, this.rate), start / this.rate, end / this.rate)
  }

  flush() {
    this.emit(this.frames.length)
  }
}
