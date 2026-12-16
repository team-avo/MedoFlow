/**
 * F7: the silence watch. Prompts after a minute of quiet, counts down, ends
 * once, and treats every uncertainty (hidden tab, suspended context, no Web
 * Audio at all) as a reason NOT to end the recording.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useSilentRecordingPrompt } from '@/hooks/useSilentRecordingPrompt'

/** A settable microphone: getFloatTimeDomainData fills a constant, so rms === level. */
class FakeAnalyser {
  fftSize = 2048
  smoothingTimeConstant = 0
  connected: unknown[] = []
  disconnected = 0
  constructor(public ctx: FakeAudioContext) {}
  getFloatTimeDomainData(buf: Float32Array) {
    buf.fill(this.ctx.level)
  }
  getByteTimeDomainData(buf: Uint8Array) {
    buf.fill(Math.round(128 + this.ctx.level * 128))
  }
  connect(node: unknown) {
    this.connected.push(node)
  }
  disconnect() {
    this.disconnected += 1
  }
}

class FakeSource {
  disconnected = 0
  connected: unknown[] = []
  connect(node: unknown) {
    this.connected.push(node)
  }
  disconnect() {
    this.disconnected += 1
  }
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = []
  state: AudioContextState = 'running'
  level = 0
  destination = { id: 'destination' }
  closed = 0
  resumed = 0
  analysers: FakeAnalyser[] = []
  sources: FakeSource[] = []
  constructor() {
    FakeAudioContext.instances.push(this)
  }
  createMediaStreamSource() {
    const s = new FakeSource()
    this.sources.push(s)
    return s
  }
  createAnalyser() {
    const a = new FakeAnalyser(this)
    this.analysers.push(a)
    return a
  }
  resume() {
    this.resumed += 1
    this.state = 'running'
    return Promise.resolve()
  }
  close() {
    this.closed += 1
    return Promise.resolve()
  }
}

const track = { stop: vi.fn() }
const stream = { getTracks: () => [track] } as unknown as MediaStream
const OPTS = { silenceMs: 60_000, promptMs: 20_000, snoozeMs: 600_000 }

let visibility: DocumentVisibilityState = 'visible'

const ctx = () => FakeAudioContext.instances[0]!

const runFor = (ms: number) => act(() => void vi.advanceTimersByTime(ms))

const setVisibility = (v: DocumentVisibilityState) => {
  visibility = v
  act(() => void document.dispatchEvent(new Event('visibilitychange')))
}

beforeEach(() => {
  vi.useFakeTimers()
  FakeAudioContext.instances = []
  track.stop.mockClear()
  visibility = 'visible'
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility,
  })
  vi.stubGlobal('AudioContext', FakeAudioContext)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const mount = (over: Partial<Parameters<typeof useSilentRecordingPrompt>[0]> = {}) => {
  const onAutoEnd = vi.fn()
  const hook = renderHook(
    (p: Parameters<typeof useSilentRecordingPrompt>[0]) => useSilentRecordingPrompt(p),
    { initialProps: { stream, active: true, onAutoEnd, ...OPTS, ...over } }
  )
  return { hook, onAutoEnd }
}

describe('useSilentRecordingPrompt', () => {
  it('prompts after a minute of silence, counts down, and ends exactly once', () => {
    const { hook, onAutoEnd } = mount()

    runFor(59_000)
    expect(hook.result.current.secondsLeft).toBeNull()

    runFor(1_000)
    expect(hook.result.current.secondsLeft).toBe(20)

    runFor(5_000)
    expect(hook.result.current.secondsLeft).toBe(15)
    expect(onAutoEnd).not.toHaveBeenCalled()

    runFor(15_000)
    expect(onAutoEnd).toHaveBeenCalledTimes(1)

    runFor(10_000)
    expect(onAutoEnd).toHaveBeenCalledTimes(1)
  })

  it('never prompts while someone is speaking', () => {
    const { hook, onAutoEnd } = mount()
    ctx().level = 0.1
    runFor(10 * 60_000)
    expect(hook.result.current.secondsLeft).toBeNull()
    expect(onAutoEnd).not.toHaveBeenCalled()
  })

  it('one burst of speech defers the prompt by a full window', () => {
    const { hook } = mount()
    runFor(59_000)
    ctx().level = 0.1
    runFor(500)
    ctx().level = 0
    runFor(500)
    expect(hook.result.current.secondsLeft).toBeNull()
    // The clock restarts from the burst, not from the start of the recording.
    runFor(60_000)
    expect(hook.result.current.secondsLeft).toBe(20)
  })

  it('"keep recording" buys ten quiet minutes, then asks once more', () => {
    const { hook, onAutoEnd } = mount()
    runFor(60_000)
    expect(hook.result.current.secondsLeft).toBe(20)

    act(() => hook.result.current.keepRecording())
    expect(hook.result.current.secondsLeft).toBeNull()

    runFor(9 * 60_000 + 59_000)
    expect(hook.result.current.secondsLeft).toBeNull()
    expect(onAutoEnd).not.toHaveBeenCalled()

    // The snooze lapses and a fresh minute of silence has to pass: the prompt
    // comes back rather than the recording ending outright.
    runFor(61_000)
    expect(hook.result.current.secondsLeft).toBe(20)
    expect(onAutoEnd).not.toHaveBeenCalled()
  })

  it('endNow ends immediately and only once', () => {
    const { hook, onAutoEnd } = mount()
    runFor(60_000)
    act(() => hook.result.current.endNow())
    act(() => hook.result.current.endNow())
    expect(onAutoEnd).toHaveBeenCalledTimes(1)
  })

  it('a hidden tab never auto-ends, and counting restarts when it comes back', () => {
    const { hook, onAutoEnd } = mount()
    setVisibility('hidden')
    runFor(10 * 60_000)
    expect(onAutoEnd).not.toHaveBeenCalled()
    expect(hook.result.current.secondsLeft).toBeNull()

    setVisibility('visible')
    runFor(59_000)
    expect(hook.result.current.secondsLeft).toBeNull()
    runFor(1_000)
    expect(hook.result.current.secondsLeft).toBe(20)
    expect(ctx().resumed).toBeGreaterThan(0)
  })

  it('a suspended audio context never auto-ends', () => {
    const { onAutoEnd } = mount()
    ctx().state = 'suspended'
    runFor(10 * 60_000)
    expect(onAutoEnd).not.toHaveBeenCalled()
  })

  it('never routes the microphone back to the speakers', () => {
    mount()
    const c = ctx()
    for (const a of c.analysers) {
      expect(a.connected).not.toContain(c.destination)
    }
    expect(c.sources[0]!.connected).toEqual(c.analysers)
  })

  it('closes its own context on teardown and leaves the recorder’s tracks alone', () => {
    const { hook } = mount()
    const c = ctx()
    hook.rerender({ stream, active: false, onAutoEnd: vi.fn(), ...OPTS })
    expect(c.closed).toBe(1)
    expect(c.sources[0]!.disconnected).toBe(1)
    expect(track.stop).not.toHaveBeenCalled()
  })

  it('reports itself unsupported, and never ends, without Web Audio', () => {
    vi.stubGlobal('AudioContext', undefined)
    const { hook, onAutoEnd } = mount()
    expect(hook.result.current.supported).toBe(false)
    runFor(10 * 60_000)
    expect(onAutoEnd).not.toHaveBeenCalled()
  })

  it('does nothing at all while no recording is running', () => {
    const { hook, onAutoEnd } = mount({ active: false })
    runFor(10 * 60_000)
    expect(onAutoEnd).not.toHaveBeenCalled()
    expect(hook.result.current.secondsLeft).toBeNull()
    expect(FakeAudioContext.instances).toHaveLength(0)
  })
})
