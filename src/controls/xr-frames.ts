export default class XRFrames {
  private start = -1
  private last = -1
  private count = 0
  private slow = 0
  limited = false
  fps = 0

  constructor(private manager: BABYLON.WebXRSessionManager) {}

  tick() {
    const { currentTimestamp: now, session } = this.manager
    if (now === this.last) return
    const gap = now - this.last
    this.last = now
    if (this.start < 0 || gap > 250 || gap < 0 || session.visibilityState !== 'visible') {
      this.start = now
      this.count = this.fps = 0
      this.slow = 0
      return
    }
    this.count++
    const elapsed = now - this.start
    if (elapsed < 1000) return
    this.fps = Math.round((this.count * 1000) / elapsed)
    this.count = 0
    this.start = now
    const rate = this.manager.currentFrameRate
    if (!rate || this.limited) return
    // Ignore brief stalls. Never bounce between refresh rates during a session.
    this.slow = this.fps < rate * 0.95 ? this.slow + 1 : 0
    this.limited = this.slow >= 4
    if (this.limited && rate > 72 && this.manager.supportedFrameRates?.includes(72)) {
      void this.manager.updateTargetFrameRate(72).catch(() => {})
    }
  }

  get label() {
    const rate = this.manager.currentFrameRate
    return this.fps ? `${this.fps} fps` + (rate ? ` / ${Math.round(rate)} Hz` : '') : ''
  }
}
