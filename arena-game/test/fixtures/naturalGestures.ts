import { gestureHand } from './gestureHand.ts';

// Deterministic camera-space variants. Relax one digit, then rotate and jitter the whole hand.
export function naturalGestures() {
  const labels = {spread:'open', joined:'joined', fist:'fist', thumbUp:'thumbUp', victory:'victory', indexUp:'indexUp'} as const;
  return (Object.keys(labels) as (keyof typeof labels)[]).flatMap(pose =>
    [.22,.36,.48].flatMap(bend => [-.55,.32].map(angle => {
      const straight = pose === 'spread' || pose === 'joined';
      const target = gestureHand(straight ? 'fist' : 'joined',0,0,1);
      const base = pose === 'victory' ? 13 : 17;
      const points = gestureHand(pose,0,0,1).map((p,i) => {
        const weight = i >= base && i < base+4 ? bend : 0;
        const x = p.x + weight*(target[i].x-p.x) + (pose === 'joined' && i >= 17 ? .002*(i-17) : 0);
        const y = p.y + weight*(target[i].y-p.y);
        return { x:.5+x*Math.cos(angle)-y*Math.sin(angle)+.0004*Math.sin(i),
          y:.5+4/3*(x*Math.sin(angle)+y*Math.cos(angle)+.0004*Math.cos(i)) };
      });
      return {label:labels[pose],points};
    })));
}
