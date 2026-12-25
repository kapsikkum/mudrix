const PIN_THRESHOLD_PX = 16;
const SMOOTH_PIN_WINDOW_MS = 900;

/** Pin intent is synchronous; delayed scroll/intersection events must not override user input. */
export class TimelinePinState {
  pinned = true;
  private lastTop = 0;
  private away = false;
  private smoothUntil = 0;

  recordScroll(top: number): void {
    this.lastTop = top;
  }

  pin(smooth: boolean, now: number): void {
    this.pinned = true;
    this.away = false;
    this.smoothUntil = smooth ? now + SMOOTH_PIN_WINDOW_MS : 0;
  }

  unpin(): void {
    this.pinned = false;
    this.away = true;
    this.smoothUntil = 0;
  }

  /** On its way to the bottom in a smooth scroll, which setting the position would cut short */
  isSmooth(now: number): boolean {
    return now < this.smoothUntil;
  }

  interrupt(): void {
    this.smoothUntil = 0;
  }

  scroll(top: number, distance: number, now: number): void {
    const movedUp = top < this.lastTop - 1;
    const movedDown = top > this.lastTop + 1;
    this.lastTop = top;
    if (distance <= PIN_THRESHOLD_PX && (!this.away || movedDown)) {
      this.pinned = true;
      this.away = false;
    } else if (movedUp && now >= this.smoothUntil) {
      this.unpin();
    }
  }
}
