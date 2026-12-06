// Only active while the player uses a camera in a live match. Simulation and HUD ticks remain independent.
export class CameraRenderBudget {
  private level = 0;
  private slow = 0;
  private fast = 0;
  private lastDraw = -Infinity;
  get scale() { return [1, .8, .6, .4][this.level]; }
  get limited() { return this.level > 0; }

  observe(age: number) {
    const before = this.level;
    this.slow = age > 120 ? this.slow + 1 : 0;
    this.fast = age < 45 ? this.fast + 1 : 0;
    if (this.slow >= 2 || age > 400) {
      this.level = Math.min(3, this.level + (age > 400 ? 2 : 1));
      this.slow = 0;
    } else if (this.fast >= 45) {
      this.level = Math.max(0, this.level - 1);
      this.fast = 0;
    }
    return before !== this.level;
  }
  allowDraw(now: number) {
    if (now - this.lastDraw < [0, 25, 40, 65][this.level]) return false;
    this.lastDraw = now;
    return true;
  }
  reset() {
    const changed = this.limited;
    this.level = this.slow = this.fast = 0;
    this.lastDraw = -Infinity;
    return changed;
  }
}
