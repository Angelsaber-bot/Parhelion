// Only measured motion enters these filters. Pose edges and loss bypass them.
export type MovementMode = 'displacement' | 'wrist' | 'micro';
export type AimMode = 'relative' | 'hybrid';
export const motionDefaults = {
  movement: 'displacement' as MovementMode, aiming: 'relative' as AimMode,
  angle: 12, sensitivity: 1, maxSpeed: 210, turnZone: .35,
};
export type MotionSettings = typeof motionDefaults;

export class OneEuro {
  private time = -Infinity;
  private raw = 0;
  private value = 0;
  private velocity = 0;
  reset() { this.time = -Infinity; }
  update(raw: number, time: number, beta: number) {
    const dt = (time - this.time) / 1000;
    this.time = time;
    if (!(dt > 0 && dt <= .18)) {
      this.velocity = 0;
      this.raw = this.value = raw;
      return raw;
    }
    const alpha = (hz: number) => 1 / (1 + 1 / (2 * Math.PI * hz * dt));
    this.velocity += alpha(1) * ((raw - this.raw) / dt - this.velocity);
    this.raw = raw;
    this.value += alpha(2 + beta * Math.abs(this.velocity)) * (raw - this.value);
    return this.value;
  }
}

type Vector = number[];
const dot = (a: Vector, b: Vector) => a.reduce((sum,n,i) => sum+n*b[i],0);
const cross = (a: Vector,b: Vector) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit = (v: Vector) => v.map(n => n/Math.hypot(...v));
export function palmNormal(view: number[]) {
  return cross(view.slice(0,3),view.slice(3));
}

// Resolve tilt against the neutral plane in camera axes. Rotation about the
// palm normal (finger heading) has no effect. Preview alone mirrors raw X.
export function wristTilt(rest: Vector, current: Vector) {
  const facing = rest[2] > 0 ? -1 : 1;
  const n = rest.map(v => v*facing), p = current.map(v => v*facing);
  const right = unit(cross([0,1,0],n)), up = cross(right,n);
  const depth = dot(n,p);
  return [right,up].map(axis => Math.atan2(dot(p,axis),depth)*180/Math.PI);
}

export class ExperimentalStick {
  private filters = [new OneEuro(),new OneEuro()];
  private last?: number[];
  private rest?: Vector;
  private since = 0;
  reset() {
    this.last = this.rest = undefined;
    this.filters.forEach(f => f.reset());
  }
  neutral(normal: Vector, t: number) {
    if (!this.rest || dot(this.rest,normal) < Math.cos(5*Math.PI/180)) {
      this.rest = normal; this.since = t;
    }
    return t-this.since >= 100 && Math.abs(this.rest[2]) > .20;
  }
  update(mode: MovementMode, delta: number[], normal: Vector | undefined, angle: number,
    zone: number, hysteresis: number, prior: number[], t: number) {
    const wrist = mode === 'wrist';
    const values = wrist && this.rest && normal ? wristTilt(this.rest,normal) : delta;
    const limit = wrist ? 45 : .85;
    if ((wrist && !normal) || values.some((v,i) => !Number.isFinite(v) ||
        Math.abs(v-(this.last?.[i] ?? 0)) > limit)) return;
    this.last = values;
    const enter = wrist ? angle : zone * 6;
    return values.map((raw,i) => {
      const release = enter * (1-hysteresis);
      if (Math.abs(raw) <= release) { this.filters[i].reset(); return 0; }
      const value = this.filters[i].update(raw,t,wrist ? .055 : 3);
      const threshold = Math.sign(raw) === prior[i] ? release : enter;
      return raw*value > 0 && Math.abs(value) >= threshold ? Math.sign(raw) : 0;
    });
  }
}
