// Palm rejection (Р-5.1, М-16): while the pen touches the screen, touch is ignored
// entirely; after the pen lifts, touch is accepted again after TOUCH_AFTER_PEN_MS.

export const TOUCH_AFTER_PEN_MS = 300;

export class PalmRejector {
  private penActive = false;
  private penUpAt = -Infinity;

  penDown(): void {
    this.penActive = true;
  }

  penUp(t: number): void {
    this.penActive = false;
    this.penUpAt = t;
  }

  get isPenActive(): boolean {
    return this.penActive;
  }

  /** May a touch that starts at time `t` be accepted? */
  touchAllowed(t: number): boolean {
    return !this.penActive && t - this.penUpAt >= TOUCH_AFTER_PEN_MS;
  }
}
