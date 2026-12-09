// Invert the Arena projectile simulator on a level practice surface. Keep the
// lowest-error pitch label per distance bin on the ascending range branch.
import { writeFileSync } from 'node:fs';
import { ARENA_MAP } from '../../shared/maps/arenaMap.ts';
import { buildMap } from '../../shared/physics/map.ts';
import { launchGrenade, stepGrenade } from '../../shared/combat/grenade.ts';
import { aimDir } from '../../shared/sim.ts';

const map = buildMap({ ...ARENA_MAP.data, bounds: { min: [-80,-8,-80], max: [80,40,80] },
  objects: [{ id:'floor', role:'floor', type:'box', position:[0,-.5,0], size:[150,1,150], material:'stone', collision:true }],
  tactical: undefined });
const rolls: { distance: number; pitch: number }[] = [];
for (let step = -90; step <= 65; step++) {
  const pitch = step / 100;
  const g = launchGrenade(map, 0, '', 'A', 'frag', [0,1.45,0], aimDir(0,pitch), [0,0]);
  for (let t = 0; t < 300; t++) {
    const { landed } = stepGrenade(map, g);
    if (--g.fuse <= 0 && landed) { rolls.push({ distance: Math.hypot(g.x,g.z), pitch }); break; }
  }
}
if (!rolls.length) throw Error('No resolved Arena throws');
const pitches = Array.from({ length: Math.floor(Math.max(...rolls.map(r => r.distance))) + 1 }, (_, d) => rolls.reduce((a,b) =>
  Math.abs(a.distance-d) <= Math.abs(b.distance-d) ? a : b).pitch);
writeFileSync(new URL('../../shared/fragAim.json',import.meta.url), JSON.stringify(pitches)+'\n');
